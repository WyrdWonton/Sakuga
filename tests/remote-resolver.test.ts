/**
 * mobile + remote harness checks (remote half).
 *
 * Plain Node, no Electron, no external network: it starts the REAL Step 2b
 * fixture origins (tests/fixtures/resolver/server.mjs) whose media origin
 * refuses every request that lacks the player page's cookie AND a non-empty
 * Referer (403 otherwise). A StreamProxy is wired exactly the way main.ts
 * wires it for resolved streams:
 *   - sessionFetchImpl carries the session's cookie + the webRequest Referer
 *     (simulating the resolver capture session's cookie jar + header
 *     injection — a plain fetch without them always 403s),
 *   - resolverSessionFor marks the fixture media origin as served by that
 *     session.
 *
 * A paired phone-emulated client (Bearer token, exactly like the mobile
 * harness' phone) requests a resolved hls stream and receives proxy URLs.
 * The playlist, key and segment are then fetched through the proxy with a
 * valid signature (the gated fixture must serve them) and rejected with a
 * tampered signature. This is the hermetic counterpart to the full-app
 * test:mobile resolver phase.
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
import { CoverCache } from '../core/covers';
import type { FetchStreamHandle } from '../core/net/fetcher';
import type { IpcHandler } from '../core/log/ipc-log';
import type { Logger } from '../core/log/logger';
import { startResolverFixture, FIXTURE_COOKIE } from './fixtures/resolver/server.mjs';

type ResolverFixture = Awaited<ReturnType<typeof startResolverFixture>>;

const quietLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
} as unknown as Logger;

function tmpRenderer(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-resolver-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  return dir;
}

function req(
  port: number,
  method: string,
  url: string,
  opts: Record<string, unknown> = {}
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  buf: Buffer;
} | Error> {
  const isOpts = 'body' in opts || 'headers' in opts;
  const body = isOpts && typeof opts.body === 'string' ? opts.body : undefined;
  const headers = isOpts
    ? (opts.headers as Record<string, string> | undefined)
    : (opts as Record<string, string>);
  return new Promise((resolve) => {
    const r = http.request(
      { host: '127.0.0.1', port, method, path: url, headers, agent: false },
      (res) => {
        // Collect as Buffer: the body may be binary (encrypted TS segments).
        // A string build would collapse invalid UTF-8 into U+FFFD and the
        // byte count would be wrong.
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c as Buffer));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: buf.toString(),
            buf
          });
        });
      }
    );
    r.on('error', (e) => resolve(e as Error));
    if (body) r.write(body);
    r.end();
  });
}

const ok = (x: { status: number } | Error): asserts x is { status: number } => {
  assert.ok(!(x instanceof Error), x instanceof Error ? (x as Error).message : 'ok');
};

/** Bare /proxy/<id>/<sig> lines (playlist/segment references) — excludes the
 *  quoted EXT-X-KEY URI, which sits on a comment line. */
function proxyTokens(body: string): string[] {
  return body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\/proxy\/[a-f0-9]+\/[a-f0-9]+$/.test(l));
}

/** The EXT-X-KEY URI="..." value (a rewritten /proxy/ path). */
function keyUri(body: string): string {
  const m = body.match(/URI="([^"]+)"/);
  return m ? m[1] : '';
}

async function control(url: string, headers: Record<string, string> = {}): Promise<number> {
  try {
    const r = await fetch(url, { headers, redirect: 'manual' });
    const status = r.status;
    await r.body?.cancel().catch(() => {});
    return status;
  } catch {
    return 0;
  }
}

interface Env {
  fixture: ResolverFixture;
  srv: RemoteServer;
  port: number;
  token: string;
  proxy: StreamProxy;
}

let env: Env | null = null;

async function withFixture(): Promise<Env> {
  if (env) return env;
  db.closeDb();
  const baseDir = process.env.SAKUGA_DATA_DIR ?? os.tmpdir();
  const dbDir = fs.mkdtempSync(path.join(baseDir, 'sakuga-remote-resolver-db-'));
  db.openDb(dbDir);
  const fixture = await startResolverFixture();

  // The "resolver session" arm: a real fetch that carries the session's
  // cookie + the webRequest Referer (exactly what the capture partition's
  // cookie jar + the driver's resolver-playback-N handler provide in
  // production). A plain fetch without them is refused by the gate.
  const referer = fixture.player.base + '/click';
  const sessionFetchImpl = async (
    _partition: string,
    url: string,
    opts: { headers: Record<string, string>; timeoutMs: number }
  ): Promise<FetchStreamHandle> => {
    const headers: Record<string, string> = { ...opts.headers };
    headers['Referer'] = referer;
    headers['Cookie'] = FIXTURE_COOKIE;
    const res = await fetch(url, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(opts.timeoutMs)
    });
    const h: Record<string, string | string[] | undefined> = {};
    res.headers.forEach((value, key) => {
      const prev = h[key];
      h[key] = prev === undefined ? value : Array.isArray(prev) ? [...prev, value] : [prev, value];
    });
    const body = res.body
      ? Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream)
      : Readable.from([]);
    return {
      status: res.status,
      headers: h,
      body,
      destroy: () => {
        if (res.body) void res.body.cancel().catch(() => {});
      }
    };
  };

  const partition = 'sakuga-resolver-test';
  const proxy = new StreamProxy({
    log: quietLogger,
    allowPrivateHosts: true,
    maxConcurrent: 4,
    sessionFetchImpl,
    resolverSessionFor: (u: string) => (u.startsWith(fixture.media.base) ? partition : null)
  });

  const handlers = new Map<string, IpcHandler>();
  handlers.set('anime:stream', (_e, ...args) => {
    const kind = String(args[0] ?? 'resolved');
    if (kind === 'resolved')
      return {
        url: fixture.media.base + '/master.m3u8',
        type: 'hls',
        headers: {},
        subtitles: [],
        resolved: true
      };
    throw new Error('bad kind: ' + kind);
  });

  const coverDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-resolver-covers-'));
  const covers = new CoverCache({
    dir: coverDir,
    capBytes: () => 10 * 1024 * 1024,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => new ArrayBuffer(0)
    })
  });

  const service = new RemoteAuthService(quietLogger);
  const appInfo = { name: 'Sakuga', version: '0.5.0' };
  const srv = new RemoteServer({
    rendererDir: tmpRenderer(),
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
    body: JSON.stringify({ value: p.code, label: 'Resolver Phone' })
  });
  ok(pairRes);
  assert.equal(pairRes.status, 200);
  const paired = JSON.parse(pairRes.body) as { ok: boolean; token: string };
  assert.equal(paired.ok, true);

  env = { fixture, srv, port, token: paired.token, proxy };
  return env;
}

test('3d: a paired phone client gets a resolved hls stream of proxy URLs', async () => {
  const e = await withFixture();
  const r = await req(e.port, 'POST', '/api/invoke', {
    body: JSON.stringify({ channel: 'anime:stream', args: ['resolved'] }),
    headers: { Authorization: `Bearer ${e.token}` }
  });
  ok(r);
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body) as { ok: boolean; result: Record<string, unknown> };
  assert.equal(j.ok, true);
  assert.equal(j.result.type, 'hls');
  assert.ok(
    String(j.result.url).startsWith('/proxy/'),
    'resolved hls url must be a proxy path, got ' + j.result.url
  );
  assert.equal(j.result.resolved, true);
});

test('3d: playlist, key and segment are served through the proxy (valid sig)', async () => {
  const e = await withFixture();
  const auth = { Authorization: `Bearer ${e.token}` };

  // 1. The master playlist.
  const r = await req(e.port, 'POST', '/api/invoke', {
    body: JSON.stringify({ channel: 'anime:stream', args: ['resolved'] }),
    headers: auth
  });
  ok(r);
  const j = JSON.parse(r.body) as { result: Record<string, unknown> };
  const masterPath = String(j.result.url);

  const master = await req(e.port, 'GET', masterPath, auth);
  ok(master);
  assert.equal(master.status, 200, 'master playlist through the proxy');
  assert.match(String(master.headers['content-type']), /mpegurl/i);
  assert.ok(master.body.startsWith('#EXTM3U'));
  assert.ok(!master.body.includes('127.0.0.1'), 'no raw upstream host in the master');
  const [mediaPath] = proxyTokens(master.body);
  assert.ok(mediaPath, 'master must reference the media playlist via the proxy');

  // 2. The media playlist.
  const media = await req(e.port, 'GET', mediaPath, auth);
  ok(media);
  assert.equal(media.status, 200, 'media playlist through the proxy');
  assert.ok(media.body.includes('#EXT-X-KEY'), 'media playlist must keep the key line');
  const keyPath = keyUri(media.body);
  assert.ok(keyPath.startsWith('/proxy/'), 'key URI must be a proxy path, got ' + keyPath);
  const segPaths = proxyTokens(media.body);
  assert.ok(segPaths.length >= 2, 'media playlist must reference segments via the proxy');

  // 3. The key.
  const key = await req(e.port, 'GET', keyPath, auth);
  ok(key);
  assert.equal(key.status, 200, 'key.bin through the proxy');
  assert.equal(key.body.length, 16, 'key.bin is 16 bytes');

  // 4. A segment — byte-exact against the fixture's own seg1 payload
  // (the fixture defines the truth; no magic size constants).
  const seg = await req(e.port, 'GET', segPaths[0], auth);
  ok(seg);
  assert.equal(seg.status, 200, 'segment through the proxy');
  const seg1 = Buffer.from(
    fs.readFileSync(
      path.join(__dirname, 'fixtures/resolver/segments/seg00.b64'),
      'utf8'
    ),
    'base64'
  );
  assert.ok(
    seg.buf.equals(seg1),
    'segment is the fixture seg1 payload byte-exact'
  );

  // The gated fixture must have served every hop (no 403) — proof the
  // session arm carried the cookie + Referer.
  const hits = e.fixture.media.stats.hits;
  assert.ok((hits['/master.m3u8'] ?? 0) >= 1, 'master hit the media origin');
  assert.ok((hits['/media.m3u8'] ?? 0) >= 1, 'media playlist hit the media origin');
  assert.ok((hits['/key.bin'] ?? 0) >= 1, 'key hit the media origin');
  assert.ok((hits['/seg1.ts'] ?? 0) >= 1, 'seg1 hit the media origin');
  assert.equal(e.fixture.media.stats.forbidden, 0, 'no 403s: the gate was satisfied');
});

test('3d: a tampered signature is rejected on the proxy chain', async () => {
  const e = await withFixture();
  const auth = { Authorization: `Bearer ${e.token}` };
  const r = await req(e.port, 'POST', '/api/invoke', {
    body: JSON.stringify({ channel: 'anime:stream', args: ['resolved'] }),
    headers: auth
  });
  ok(r);
  const j = JSON.parse(r.body) as { result: Record<string, unknown> };
  const masterPath = String(j.result.url);
  const master = await req(e.port, 'GET', masterPath, auth);
  ok(master);
  const [mediaPath] = proxyTokens(master.body);
  const parts = mediaPath.split('/');
  const id = parts[2];
  const sig = parts.slice(3).join('/');
  const flipped = sig.slice(0, sig.length - 1) + (sig.endsWith('0') ? '1' : '0');
  const tampered = await req(e.port, 'GET', `/proxy/${id}/${flipped}`, auth);
  ok(tampered);
  assert.equal(tampered.status, 403, 'tampered signature must be rejected');
});

test('3d: the fixture gate still refuses a cookie-less fetch (control)', async () => {
  const e = await withFixture();
  const noCookie = await control(e.fixture.media.base + '/master.m3u8', {
    Referer: e.fixture.player.base + '/click'
  });
  assert.equal(noCookie, 403, 'without the cookie the gate refuses');
  const withCookie = await control(e.fixture.media.base + '/master.m3u8', {
    Referer: e.fixture.player.base + '/click',
    Cookie: FIXTURE_COOKIE
  });
  assert.equal(withCookie, 200, 'with cookie + referer the gate opens');
});

test.after(async () => {
  if (env) {
    try {
      await env.srv.stop();
    } catch {
      /* ignore */
    }
    await env.fixture.close();
    db.closeDb();
    env = null;
  }
});
