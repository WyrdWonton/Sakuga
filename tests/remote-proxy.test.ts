/**
 * stream proxy + cover route. Plain Node, ephemeral ports,
 * temp DB + temp renderer dir, real RemoteAuthService pairing, fake
 * loopback upstream. No Electron, no external network: every DNS lookup
 * in the SSRF tests goes through an injected resolver, and upstream
 * fetches either hit a loopback server (full-stack tests) or an
 * injected fake fetchStream (proxy-level tests).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import * as db from '../db/db';
import { RemoteServer } from '../core/remote/server';
import { createRemoteApi } from '../core/remote/api';
import { RemoteAuthService } from '../core/remote/auth';
import { StreamProxy } from '../core/remote/proxy';
import { createSsrfCheck, isPrivateAddress, type IpResolver } from '../core/remote/ssrf';
import { CoverCache, coverKey } from '../core/covers';
import type { FetchOptions, FetchStreamHandle } from '../core/net/fetcher';
import type { IpcHandler } from '../core/log/ipc-log';
import type { Logger } from '../core/log/logger';

const quietLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
} as unknown as Logger;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function tmpRenderer(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-proxy-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  return dir;
}

function req(
  port: number,
  method: string,
  url: string,
  opts: Record<string, unknown> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string } | Error> {
  // Callers pass either a raw headers object or a { body, headers } opts object.
  const isOpts = 'body' in opts || 'headers' in opts;
  const body = isOpts && typeof opts.body === 'string' ? opts.body : undefined;
  const headers = isOpts
    ? (opts.headers as Record<string, string> | undefined)
    : (opts as Record<string, string>);
  return new Promise((resolve) => {
    const r = http.request(
      { host: '127.0.0.1', port, method, path: url, headers, agent: false },
      (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b })
        );
      }
    );
    r.on('error', (e) => resolve(e as Error));
    if (body) r.write(body);
    r.end();
  });
}

/** Like req(), but resolves as soon as response headers arrive (for
 *  long-lived proxied streams that never send a final body chunk). */
function openStream(
  port: number,
  path: string,
  headers: Record<string, string> = {}
): Promise<
  { status: number; resHeaders: http.IncomingHttpHeaders; destroy: () => void } | Error
> {
  return new Promise((resolve) => {
    const r = http.request(
      { host: '127.0.0.1', port, method: 'GET', path, headers, agent: false },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          resHeaders: res.headers,
          destroy: () => r.destroy()
        });
      }
    );
    r.on('error', (e) => resolve(e as Error));
    r.end();
  });
}

const ok = (x: { status: number } | Error): asserts x is { status: number } => {
  assert.ok(!(x instanceof Error), x instanceof Error ? (x as Error).message : 'ok');
};

async function waitFor(fn: () => boolean, ms: number, step = 20): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return fn();
}

// ---- proxy-level helpers (no RemoteServer, no auth) ----

/** Minimal HTTP server that routes /proxy/<id>/<sig> straight into
 *  StreamProxy.handle, exactly like the api.proxy hook does. */
function startProxyServer(
  proxy: StreamProxy
): Promise<{ port: number; close: () => Promise<void> }> {
  const srv = http.createServer((r, res) => {
    const u = new URL(r.url ?? '/', 'http://localhost');
    const parts = u.pathname.slice('/proxy/'.length).split('/').filter(Boolean);
    if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid request.' }));
      return;
    }
    void proxy.handle(parts[0], parts[1], r, res).catch(() => {
      try {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Proxy failed.' }));
        }
      } catch {
        /* socket already gone */
      }
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const a = srv.address();
      resolve({
        port: typeof a === 'object' && a !== null ? a.port : 0,
        close: () =>
          new Promise<void>((r) => {
            srv.close(() => r());
          })
      });
    });
  });
}

type FakeUp = { status: number; headers: Record<string, string>; body: Buffer };

function makeFakeFetch(impl: (url: string) => FakeUp | undefined) {
  const calls: string[] = [];
  const fetchStreamImpl = (
    url: string,
    _opts?: FetchOptions
  ): Promise<FetchStreamHandle> => {
    calls.push(url);
    const r = impl(url);
    if (!r) return Promise.reject(new Error('unexpected upstream url: ' + url));
    const body = Readable.from(r.body);
    return Promise.resolve({
      status: r.status,
      headers: { ...r.headers },
      body,
      destroy: () => body.destroy()
    });
  };
  return { fetchStreamImpl, calls };
}

// ---- SSRF (pure + proxy-level, injected resolver — no real DNS) ----

test('1f: ssrf check rejects loopback/private/link-local/tailscale, allows public', async () => {
  const resolver: IpResolver = async (h) => {
    if (h === 'public.example') return ['93.184.216.34'];
    if (h === 'evil.example') return ['192.168.1.5'];
    throw new Error('NXDOMAIN');
  };
  const check = createSsrfCheck({ resolver });

  const rejected: string[] = [
    'http://127.0.0.1/stream', // loopback
    'http://10.0.0.5/a', // RFC1918
    'http://172.16.0.1/a', // RFC1918 edge
    'http://172.31.255.255/a', // RFC1918 edge
    'http://192.168.1.5/a', // RFC1918
    'http://169.254.169.254/latest/meta-data', // link-local / cloud metadata
    'http://100.64.0.1/a', // Tailscale CGNAT
    'http://100.127.255.255/a', // Tailscale CGNAT edge
    'http://0.0.0.0/a',
    'http://224.0.0.1/a', // multicast
    'http://[::1]/a',
    'http://[fe80::1]/a',
    'http://[fd7a::1]/a', // Tailscale IPv6
    'http://[fc00::1]/a', // ULA
    'http://[ff02::1]/a', // multicast
    'http://[::ffff:192.168.0.10]/a', // IPv4-mapped private
    'http://[::ffff:127.0.0.1]/a', // IPv4-mapped loopback
    'ftp://93.184.216.34/a', // bad scheme
    'http://evil.example/a', // hostname -> private
    'http://nodns.example/a', // dns failure
    'data:text/plain,hi' // bad scheme
  ];
  for (const u of rejected) {
    await assert.rejects(check(u), `expected rejection for ${u}`);
  }

  const allowed: string[] = [
    'http://8.8.8.8/a',
    'http://93.184.216.34/a',
    'http://[2001:4860:4860::8888]/a',
    'http://public.example/a',
    'http://100.128.0.1/a', // just outside Tailscale CGNAT
    'http://172.32.0.1/a', // just outside RFC1918 172.16/12
    'http://11.0.0.1/a' // just outside 10/8
  ];
  for (const u of allowed) await check(u);

  // Boundary sanity on the exported pure function.
  assert.equal(isPrivateAddress('127.0.0.1'), true);
  assert.equal(isPrivateAddress('192.168.0.1'), true);
  assert.equal(isPrivateAddress('169.254.0.1'), true);
  assert.equal(isPrivateAddress('100.64.0.1'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
  assert.equal(isPrivateAddress('::1'), true);
  assert.equal(isPrivateAddress('fd7a::1'), true);
  assert.equal(isPrivateAddress('[2001:4860:4860::8888]'), false);
});

test('1f: proxy rejects a hostname that resolves to a private address (no upstream fetch)', async () => {
  const fake = makeFakeFetch(() => undefined); // any call would fail the test
  const check = createSsrfCheck({
    resolver: async () => ['192.168.1.5']
  });
  const proxy = new StreamProxy({ ssrfCheck: check, fetchStreamImpl: fake.fetchStreamImpl });
  const p = proxy.issue('http://evil.example/stream.m3u8');
  const srv = await startProxyServer(proxy);
  try {
    const r = await req(srv.port, 'GET', p);
    ok(r);
    assert.equal(r.status, 403);
    assert.match(r.body, /not allowed/);
  } finally {
    await srv.close();
  }
  assert.deepStrictEqual(fake.calls, [], 'upstream must never be fetched');
});

test('1f: proxy rejects a redirect to a private address', async () => {
  const fake = makeFakeFetch((url) => {
    if (url === 'http://ok.example/a')
      return {
        status: 302,
        headers: { location: 'http://192.168.1.5/secret' },
        body: Buffer.alloc(0)
      };
    return undefined;
  });
  const resolver: IpResolver = async (h) =>
    h === 'ok.example' ? ['93.184.216.34'] : Promise.reject(new Error('NXDOMAIN'));
  const proxy = new StreamProxy({
    ssrfCheck: createSsrfCheck({ resolver }),
    fetchStreamImpl: fake.fetchStreamImpl
  });
  const p = proxy.issue('http://ok.example/a');
  const srv = await startProxyServer(proxy);
  try {
    const r = await req(srv.port, 'GET', p);
    ok(r);
    assert.equal(r.status, 403, 'redirect target must be re-checked');
    assert.match(r.body, /not allowed/);
  } finally {
    await srv.close();
  }
  assert.equal(fake.calls.length, 1, 'only the first hop may be fetched');
});

test('1f: proxy follows redirects between public hosts and serves the body', async () => {
  const fake = makeFakeFetch((url) => {
    if (url === 'http://ok.example/a')
      return { status: 302, headers: { location: '/b' }, body: Buffer.alloc(0) };
    if (url === 'http://ok.example/b')
      return { status: 302, headers: { location: '/c' }, body: Buffer.alloc(0) };
    if (url === 'http://ok.example/c')
      return {
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: Buffer.from('FINAL-BODY')
      };
    return undefined;
  });
  const resolver: IpResolver = async () => ['93.184.216.34'];
  const proxy = new StreamProxy({
    ssrfCheck: createSsrfCheck({ resolver }),
    fetchStreamImpl: fake.fetchStreamImpl
  });
  const p = proxy.issue('http://ok.example/a');
  const srv = await startProxyServer(proxy);
  try {
    const r = await req(srv.port, 'GET', p);
    ok(r);
    assert.equal(r.status, 200);
    assert.equal(r.body, 'FINAL-BODY');
  } finally {
    await srv.close();
  }
  assert.deepStrictEqual(fake.calls, [
    'http://ok.example/a',
    'http://ok.example/b',
    'http://ok.example/c'
  ]);
});

test('1f: proxy rejects tampered, unknown, and expired signatures', async () => {
  const fake = makeFakeFetch(() => ({
    status: 200,
    headers: { 'content-type': 'text/plain' },
    body: Buffer.from('X')
  }));
  const proxy = new StreamProxy({
    allowPrivateHosts: true,
    ttlMs: 150,
    fetchStreamImpl: fake.fetchStreamImpl
  });
  const p = proxy.issue('http://ok.example/a');
  const srv = await startProxyServer(proxy);
  try {
    const good = await req(srv.port, 'GET', p);
    ok(good);
    assert.equal(good.status, 200);
    assert.equal(good.body, 'X');

    const seg = p.split('/'); // ['', 'proxy', id, sig]
    const id = seg[2];
    const sig = seg[3];
    const flipped = sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0');

    const tampered = await req(srv.port, 'GET', `/proxy/${id}/${flipped}`);
    ok(tampered);
    assert.equal(tampered.status, 403, 'tampered signature');

    const unknown = await req(srv.port, 'GET', `/proxy/${'0'.repeat(32)}/${sig}`);
    ok(unknown);
    assert.equal(unknown.status, 403, 'unknown id');

    const shortSig = await req(srv.port, 'GET', `/proxy/${id}/abc`);
    ok(shortSig);
    assert.equal(shortSig.status, 403, 'short signature');

    await sleep(220); // past ttlMs
    const expired = await req(srv.port, 'GET', p);
    ok(expired);
    assert.equal(expired.status, 403, 'expired url');
    assert.match(expired.body, /Invalid or expired/);
  } finally {
    await srv.close();
  }
  assert.equal(proxy.active, 0);
});

test('1f: playlist over the size cap is rejected', async () => {
  const big = Buffer.alloc(2048, 1);
  const fake = makeFakeFetch((url) =>
    url.endsWith('.m3u8')
      ? {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
          body: big
        }
      : undefined
  );
  const proxy = new StreamProxy({
    allowPrivateHosts: true,
    maxPlaylistBytes: 1024,
    fetchStreamImpl: fake.fetchStreamImpl
  });
  const p = proxy.issue('http://ok.example/big.m3u8');
  const srv = await startProxyServer(proxy);
  try {
    const r = await req(srv.port, 'GET', p);
    ok(r);
    assert.equal(r.status, 502);
  } finally {
    await srv.close();
  }
});

// ---- full stack: RemoteServer + auth + fake loopback upstream ----

function makeBytes(tag: string, len: number): Buffer {
  const b = Buffer.alloc(len);
  const s = Buffer.from(tag, 'utf8');
  for (let i = 0; i < len; i++) b[i] = s[i % s.length];
  return b;
}

interface Upstream {
  port: number;
  seg001: Buffer;
  seg002: Buffer;
  video: Buffer;
  close: () => Promise<void>;
  hang: { opens: number; closes: number };
}

async function startFakeUpstream(): Promise<Upstream> {
  const seg001 = makeBytes('SEG-001', 1024);
  const seg002 = makeBytes('SEG-002', 1024);
  const video = makeBytes('VID', 2048);
  const hang = { opens: 0, closes: 0 };
  let port = 0;
  const up = (p: string) => `http://127.0.0.1:${port}${p}`;

  const masterText = () =>
    [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
      'v360/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720',
      'v720/index.m3u8',
      ''
    ].join('\n');
  const v360Text = () =>
    [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:10',
      `#EXT-X-KEY:METHOD=AES-128,URI="${up('/key-360.bin')}",IV=0x${'ab'.repeat(16)}`,
      '#EXT-X-MAP:URI="init-360.mp4"',
      '#EXTINF:10.0,',
      'seg-001.ts',
      '#EXT-X-ENDLIST',
      ''
    ].join('\n');
  const v720Text = () =>
    [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:10',
      '#EXT-X-KEY:METHOD=AES-128,URI="key-720.bin"',
      '#EXT-X-MAP:URI="init-720.mp4"',
      '#EXTINF:10.0,',
      'seg-001.ts',
      '#EXTINF:10.0,',
      'seg-002.ts',
      '#EXT-X-ENDLIST',
      ''
    ].join('\n');

  const rangeOrFull = (
    res: http.ServerResponse,
    range: string | undefined,
    body: Buffer,
    ct: string
  ): void => {
    if (typeof range === 'string') {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m && (m[1] !== '' || m[2] !== '')) {
        const start = m[1] === '' ? 0 : Number(m[1]);
        const end =
          m[2] === '' ? body.length - 1 : Math.min(Number(m[2]), body.length - 1);
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${body.length}`,
          'Content-Type': ct,
          'Content-Length': end - start + 1
        });
        res.end(body.subarray(start, end + 1));
        return;
      }
    }
    res.writeHead(200, { 'Content-Type': ct, 'Content-Length': body.length });
    res.end(body);
  };

  const srv = http.createServer((r, res) => {
    const u = new URL(r.url ?? '/', 'http://localhost');
    const p = u.pathname;
    const range = r.headers['range'];
    if (p === '/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(masterText());
      return;
    }
    if (p === '/v360/index.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(v360Text());
      return;
    }
    if (p === '/v720/index.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(v720Text());
      return;
    }
    if (p === '/seg-001.ts') return void rangeOrFull(res, range, seg001, 'video/mp2t');
    if (p === '/seg-002.ts') return void rangeOrFull(res, range, seg002, 'video/mp2t');
    // Variant playlists live in subdirs; their relative seg/key/map refs
    // resolve against the subdir.
    if (p === '/v360/seg-001.ts') return void rangeOrFull(res, range, seg001, 'video/mp2t');
    if (p === '/v720/seg-001.ts') return void rangeOrFull(res, range, seg001, 'video/mp2t');
    if (p === '/v720/seg-002.ts') return void rangeOrFull(res, range, seg002, 'video/mp2t');
    if (p === '/key-360.bin' || p === '/v720/key-720.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.alloc(16, 7));
      return;
    }
    if (p === '/v360/init-360.mp4' || p === '/v720/init-720.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(Buffer.from('INIT-MP4'));
      return;
    }
    if (p === '/video.mp4') return void rangeOrFull(res, range, video, 'video/mp4');
    if (p === '/subs/en.vtt') {
      res.writeHead(200, { 'Content-Type': 'text/vtt' });
      res.end('WEBVTT\n\ncue-1');
      return;
    }
    if (p === '/redir.ts') {
      res.writeHead(302, { location: '/seg-001.ts' });
      res.end();
      return;
    }
    if (p === '/hang.ts') {
      hang.opens++;
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.flushHeaders();
      r.on('close', () => {
        hang.closes++;
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('nope');
  });

  await new Promise<void>((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const a = srv.address();
      port = typeof a === 'object' && a !== null ? a.port : 0;
      resolve();
    });
  });
  return {
    port,
    seg001,
    seg002,
    video,
    hang,
    close: () =>
      new Promise<void>((resolve) => {
        srv.close(() => resolve());
      })
  };
}

interface FullEnv {
  srv: RemoteServer;
  port: number;
  token: string;
  proxy: StreamProxy;
  upstream: Upstream;
  covers: CoverCache;
  coverUrl: string;
}

let shared: FullEnv | null = null;

async function full(): Promise<FullEnv> {
  if (shared) return shared;
  db.closeDb();
  // guard: with SAKUGA_DATA_DIR set, openDb refuses dirs outside it.
  const baseDir = process.env.SAKUGA_DATA_DIR ?? os.tmpdir();
  const dbDir = fs.mkdtempSync(path.join(baseDir, 'sakuga-remote-proxy-db-'));
  db.openDb(dbDir);
  const renderer = tmpRenderer();
  const upstream = await startFakeUpstream();
  const up = (p: string) => `http://127.0.0.1:${upstream.port}${p}`;

  const handlers = new Map<string, IpcHandler>();
  handlers.set('anime:stream', (_e, ...args) => {
    const kind = String(args[0] ?? 'hls');
    if (kind === 'hls')
      return {
        url: up('/master.m3u8'),
        type: 'hls',
        headers: { 'User-Agent': 'sakuga-test' },
        subtitles: [{ lang: 'en', label: 'English', url: up('/subs/en.vtt') }]
      };
    if (kind === 'mp4') return { url: up('/video.mp4'), type: 'mp4' };
    if (kind === 'embed') return { url: 'https://embed.example.com/v.html', type: 'embed' };
    if (kind === 'hang') return { url: up('/hang.ts'), type: 'mp4' };
    if (kind === 'redir') return { url: up('/redir.ts'), type: 'mp4' };
    throw new Error('bad kind: ' + kind);
  });

  const coverDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-proxy-covers-'));
  const coverUrl = 'http://cdn.example.org/covers/one.png';
  const covBytes = Buffer.from('COVERBYTES-1f', 'utf8');
  const covers = new CoverCache({
    dir: coverDir,
    capBytes: () => 10 * 1024 * 1024,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: {
        get: (n: string) => (n.toLowerCase() === 'content-type' ? 'image/png' : null)
      },
      arrayBuffer: async () => {
        const ab = new ArrayBuffer(covBytes.length);
        new Uint8Array(ab).set(covBytes);
        return ab;
      }
    })
  });
  covers.urlFor(coverUrl); // warms in the background

  const proxy = new StreamProxy({ allowPrivateHosts: true, maxConcurrent: 2 });
  const service = new RemoteAuthService(quietLogger);
  const appInfo = { name: 'Sakuga', version: '0.3.0' };
  const srv = new RemoteServer({
    rendererDir: renderer,
    logger: quietLogger,
    settings: () => ({
      remoteEnabled: true,
      remoteMode: 'local',
      remotePort: 0,
      remoteKeepAwake: false,
      remoteExtraHosts: []
    }),
    appInfo,
    handlers: () => handlers,
    auth: service,
    api: createRemoteApi({ appInfo, handlers: () => handlers, logger: quietLogger, proxy, covers })
  });
  await srv.start(0);
  const port = srv.currentStatus.port;

  const p = service.createPairing();
  const pairRes = await req(port, 'POST', '/api/pair', {
    body: JSON.stringify({ value: p.code, label: 'Proxy Phone' })
  });
  ok(pairRes);
  assert.equal(pairRes.status, 200, 'pairing should succeed');
  const paired = JSON.parse(pairRes.body) as { ok: boolean; token: string };
  assert.equal(paired.ok, true);
  shared = { srv, port, token: paired.token, proxy, upstream, covers, coverUrl };
  return shared;
}

async function invoke(
  env: FullEnv,
  kind: string
): Promise<{ ok: boolean; result: Record<string, unknown> }> {
  const r = await req(env.port, 'POST', '/api/invoke', {
    body: JSON.stringify({ channel: 'anime:stream', args: [kind] }),
    headers: { Authorization: `Bearer ${env.token}` }
  });
  ok(r);
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body) as { ok: boolean; result: Record<string, unknown> };
  assert.equal(j.ok, true, 'invoke should succeed: ' + r.body);
  return j;
}

const authOf = (env: FullEnv) => ({ Authorization: `Bearer ${env.token}` });

test('1f: invoke rewrites hls/mp4 stream + subtitle URLs; embed is not proxied', async () => {
  const env = await full();
  const hls = await invoke(env, 'hls');
  const h = hls.result;
  assert.ok(String(h.url).startsWith('/proxy/'), 'hls url must be a proxy path');
  assert.equal(h.type, 'hls');
  const subs = h.subtitles as Array<Record<string, unknown>>;
  assert.equal(subs[0].lang, 'en');
  assert.ok(String(subs[0].url).startsWith('/proxy/'), 'subtitle url must be proxied');

  const mp4 = await invoke(env, 'mp4');
  assert.ok(String(mp4.result.url).startsWith('/proxy/'));
  assert.equal(mp4.result.type, 'mp4');

  const emb = await invoke(env, 'embed');
  assert.equal(emb.result.url, 'https://embed.example.com/v.html', 'embed must NOT be proxied');
  assert.equal(emb.result.type, 'embed');
});

test('1f: playlist chain — variant playlists, keys, maps, and segments are rewritten', async () => {
  const env = await full();
  const hls = await invoke(env, 'hls');
  const master = await req(env.port, 'GET', String(hls.result.url), authOf(env));
  ok(master);
  assert.equal(master.status, 200);
  assert.match(String(master.headers['content-type']), /mpegurl/i);
  assert.ok(master.body.startsWith('#EXTM3U'));
  assert.ok(!master.body.includes('127.0.0.1'), 'no raw upstream host in master');
  assert.ok(!master.body.includes('index.m3u8'), 'child names must be rewritten');

  const lines = master.body.split('\n');
  const i360 = lines.findIndex((l) => l.includes('BANDWIDTH=800000'));
  const i720 = lines.findIndex((l) => l.includes('BANDWIDTH=1400000'));
  assert.ok(i360 >= 0 && i720 >= 0);
  const child360 = lines[i360 + 1].trim();
  const child720 = lines[i720 + 1].trim();
  assert.ok(child360.startsWith('/proxy/'));
  assert.ok(child720.startsWith('/proxy/'));

  // 360 child: the #EXT-X-KEY URI was an ABSOLUTE upstream URL.
  const c360 = await req(env.port, 'GET', child360, authOf(env));
  ok(c360);
  assert.equal(c360.status, 200);
  assert.ok(!c360.body.includes('127.0.0.1'), 'absolute key URL must be rewritten');
  assert.match(c360.body, /URI="\/proxy\/[0-9a-f]{32}\/[0-9a-f]{64}"/);

  // 720 child: relative key + map + segments.
  const c720 = await req(env.port, 'GET', child720, authOf(env));
  ok(c720);
  assert.equal(c720.status, 200);
  for (const raw of ['seg-001.ts', 'seg-002.ts', 'key-720.bin', 'init-720.mp4', '127.0.0.1']) {
    assert.ok(!c720.body.includes(raw), `raw name must be rewritten: ${raw}`);
  }
  const uriRewrites = c720.body.match(/URI="\/proxy\/[0-9a-f]{32}\/[0-9a-f]{64}"/g) ?? [];
  assert.ok(uriRewrites.length >= 2, 'key + map URIs rewritten');

  // Fetch a rewritten segment and compare bytes with the upstream.
  const cl = c720.body.split('\n');
  const iInf = cl.findIndex((l) => l.startsWith('#EXTINF'));
  const segPath = cl[iInf + 1].trim();
  assert.ok(segPath.startsWith('/proxy/'));
  const seg = await req(env.port, 'GET', segPath, authOf(env));
  ok(seg);
  assert.equal(seg.status, 200);
  assert.match(String(seg.headers['content-type']), /video\/mp2t/);
  assert.ok(Buffer.from(seg.body, 'utf8').equals(env.upstream.seg001), 'segment bytes');

  // Subtitle proxy path.
  const subPath = String(
    (hls.result.subtitles as Array<Record<string, unknown>>)[0].url
  );
  const sv = await req(env.port, 'GET', subPath, authOf(env));
  ok(sv);
  assert.equal(sv.status, 200);
  assert.ok(sv.body.startsWith('WEBVTT'));
});

test('1f: range requests get 206 + content-range; plain GETs get full 200', async () => {
  const env = await full();
  const mp4 = await invoke(env, 'mp4');
  const p = String(mp4.result.url);

  const fullGet = await req(env.port, 'GET', p, authOf(env));
  ok(fullGet);
  assert.equal(fullGet.status, 200);
  assert.match(String(fullGet.headers['content-type']), /video\/mp4/);
  assert.ok(Buffer.from(fullGet.body, 'utf8').equals(env.upstream.video));

  const part = await req(env.port, 'GET', p, {
    ...authOf(env),
    Range: 'bytes=100-199'
  });
  ok(part);
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-range'], `bytes 100-199/${env.upstream.video.length}`);
  assert.ok(
    Buffer.from(part.body, 'utf8').equals(env.upstream.video.subarray(100, 200)),
    'partial bytes'
  );

  const tail = await req(env.port, 'GET', p, { ...authOf(env), Range: 'bytes=999-' });
  ok(tail);
  assert.equal(tail.status, 206);
  assert.ok(
    Buffer.from(tail.body, 'utf8').equals(env.upstream.video.subarray(999)),
    'tail bytes'
  );
});

test('1f: concurrency cap — extra proxied request gets 503, slots are released', async () => {
  const env = await full();
  const a = await invoke(env, 'hang');
  const b = await invoke(env, 'hang');
  const c = await invoke(env, 'hang');
  const pa = String(a.result.url);
  const pb = String(b.result.url);
  const pc = String(c.result.url);

  const s1 = await openStream(env.port, pa, authOf(env));
  ok(s1);
  assert.equal(s1.status, 200);
  const s2 = await openStream(env.port, pb, authOf(env));
  ok(s2);
  assert.equal(s2.status, 200);
  assert.equal(env.proxy.active, 2);

  const r3 = await req(env.port, 'GET', pc, authOf(env));
  ok(r3);
  assert.equal(r3.status, 503);
  assert.match(r3.body, /Too many proxied requests/);

  (s1 as { destroy: () => void }).destroy();
  (s2 as { destroy: () => void }).destroy();
  await waitFor(() => env.proxy.active === 0, 3000);
  assert.equal(env.proxy.active, 0, 'slots must be released on disconnect');

  const s4 = await openStream(env.port, pc, authOf(env));
  ok(s4);
  assert.equal(s4.status, 200);
  (s4 as { destroy: () => void }).destroy();
  await waitFor(() => env.proxy.active === 0, 3000);
  assert.equal(env.proxy.active, 0);
});

test('1f: client disconnect aborts the upstream fetch', async () => {
  const env = await full();
  const h = await invoke(env, 'hang');
  const opensBefore = env.upstream.hang.opens;
  const closesBefore = env.upstream.hang.closes;
  const s = await openStream(env.port, String(h.result.url), authOf(env));
  ok(s);
  assert.equal(env.upstream.hang.opens, opensBefore + 1);
  (s as { destroy: () => void }).destroy();
  await waitFor(
    () => env.upstream.hang.closes >= closesBefore + 1,
    3000
  );
  assert.ok(
    env.upstream.hang.closes >= closesBefore + 1,
    'upstream socket must be closed when the phone disconnects'
  );
});

test('1f: upstream redirects are followed for proxied media', async () => {
  const env = await full();
  const r = await invoke(env, 'redir');
  const res = await req(env.port, 'GET', String(r.result.url), authOf(env));
  ok(res);
  assert.equal(res.status, 200);
  assert.ok(Buffer.from(res.body, 'utf8').equals(env.upstream.seg001));
});

test('1f: /proxy and /cover require auth; cached cover is served; unknown cover 404s', async () => {
  const env = await full();
  const hls = await invoke(env, 'hls');

  const noAuth = await req(env.port, 'GET', String(hls.result.url));
  ok(noAuth);
  assert.equal(noAuth.status, 401, '/proxy/ without a token');

  const hash = coverKey(env.coverUrl);
  const covNoAuth = await req(env.port, 'GET', `/cover/${hash}`);
  ok(covNoAuth);
  assert.equal(covNoAuth.status, 401, '/cover/ without a token');

  let warmed = false;
  const end = Date.now() + 3000;
  while (!warmed && Date.now() < end) {
    const s = await env.covers.serve(hash);
    warmed = s.ok;
    if (!warmed) await sleep(25);
  }
  assert.ok(warmed, 'cover must warm from the fake fetcher');

  const cov = await req(env.port, 'GET', `/cover/${hash}`, authOf(env));
  ok(cov);
  assert.equal(cov.status, 200);
  assert.equal(cov.body, 'COVERBYTES-1f');
  assert.match(String(cov.headers['content-type']), /image\/png/);
  assert.match(String(cov.headers['cache-control']), /immutable/);

  const missing = coverKey('http://cdn.example.org/covers/missing.png');
  const cov404 = await req(env.port, 'GET', `/cover/${missing}`, authOf(env));
  ok(cov404);
  assert.equal(cov404.status, 404);
});

test('1f: teardown', async () => {
  if (shared) {
    const s = shared;
    shared = null;
    await s.srv.stop();
    await s.upstream.close();
    db.closeDb();
  }
});
