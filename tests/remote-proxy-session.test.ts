/**
 * proxy entries routed through the resolver capture session
 * (Entry.via === 'resolver-session'). Plain Node, no Electron, no external
 * network: the "session fetch" is an injected fake (exactly the shape main.ts
 * wires in production), upstreams are fake fetch results, and the SSRF check
 * uses an injected resolver.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import {
  StreamProxy,
  rewriteStreamForRemote
} from '../core/remote/proxy';
import { createSsrfCheck, type IpResolver } from '../core/remote/ssrf';
import type { FetchStreamHandle } from '../core/net/fetcher';

type Up = { status: number; headers: Record<string, string>; body: Buffer };

/** Fake "resolver session" fetch: records every call (partition + url +
 *  wire headers), serves from a table. */
function makeFakeSessionFetch(
  impl: (partition: string, url: string) => Up | undefined
) {
  const calls: Array<{
    partition: string;
    url: string;
    headers: Record<string, string>;
  }> = [];
  const sessionFetchImpl = async (
    partition: string,
    url: string,
    opts: { headers: Record<string, string>; timeoutMs: number }
  ): Promise<FetchStreamHandle> => {
    calls.push({ partition, url, headers: { ...opts.headers } });
    const r = impl(partition, url);
    if (!r) throw new Error('unexpected session url: ' + url);
    const body = Readable.from(r.body);
    return {
      status: r.status,
      headers: { ...r.headers } as Record<string, string | string[] | undefined>,
      body,
      destroy: () => body.destroy()
    };
  };
  return { sessionFetchImpl, calls };
}

/** Plain extension fetcher fake (same role as makeFakeFetch in
 *  remote-proxy.test.ts): any call to an unknown URL fails the test. */
function makePlainFetch(impl: (url: string) => Up | undefined) {
  const calls: string[] = [];
  const fetchStreamImpl = async (url: string): Promise<FetchStreamHandle> => {
    calls.push(url);
    const r = impl(url);
    if (!r) throw new Error('unexpected plain url: ' + url);
    const body = Readable.from(r.body);
    return {
      status: r.status,
      headers: { ...r.headers } as Record<string, string | string[] | undefined>,
      body,
      destroy: () => body.destroy()
    };
  };
  return { fetchStreamImpl, calls };
}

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
        close: () => new Promise<void>((r) => srv.close(() => r()))
      });
    });
  });
}

function req(
  port: number,
  path: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string } | Error> {
  return new Promise((resolve) => {
    const r = http.request(
      { host: '127.0.0.1', port, method: 'GET', path, headers, agent: false },
      (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b })
        );
      }
    );
    r.on('error', (e) => resolve(e as Error));
    r.end();
  });
}

const ok = (x: { status: number } | Error): asserts x is { status: number } => {
  assert.ok(!(x instanceof Error), x instanceof Error ? (x as Error).message : 'ok');
};

const MEDIA = 'https://media.example/streams/index.m3u8';
const MEDIA_HOST_HEADERS = {
  Referer: 'https://anikoto.com/watch/123',
  Origin: 'https://anikoto.com',
  'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'
};

test('3b: resolved streams ride the resolver session; non-resolved stay plain', async () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXTINF:6.0,',
    'seg0.ts',
    '#EXT-ENDLIST',
    ''
  ].join('\n');
  const ses = makeFakeSessionFetch((_p, u) => {
    if (u === MEDIA)
      return {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        body: Buffer.from(playlist)
      };
    if (u === 'https://media.example/streams/seg0.ts')
      return { status: 200, headers: { 'content-type': 'video/mp2t' }, body: Buffer.from('SEG0DATA') };
    return undefined;
  });
  const plainUrl = 'http://plain.example/s.m3u8';
  const plain = makePlainFetch((u) =>
    u === plainUrl
      ? { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' }, body: Buffer.from('#EXTM3U\n') }
      : undefined
  );
  const proxy = new StreamProxy({
    allowPrivateHosts: true,
    fetchStreamImpl: plain.fetchStreamImpl,
    sessionFetchImpl: ses.sessionFetchImpl,
    resolverSessionFor: (u) => (u === MEDIA ? 'sakuga-resolver-1' : null)
  });

  const rewritten = rewriteStreamForRemote(
    'anime:stream',
    {
      ok: true,
      result: {
        url: MEDIA,
        type: 'hls',
        resolved: true,
        embedUrl: 'https://embed.example/v.html',
        headers: { ...MEDIA_HOST_HEADERS },
        subtitles: [{ lang: 'en', label: 'English', url: 'https://media.example/streams/subs/en.vtt' }]
      }
    },
    proxy
  );
  const h = rewritten.result as Record<string, unknown>;
  const masterPath = String(h.url);
  assert.ok(masterPath.startsWith('/proxy/'), 'resolved url must be a proxy path');
  const subs = h.subtitles as Array<Record<string, unknown>>;
  assert.ok(String(subs[0].url).startsWith('/proxy/'), 'resolved subtitle must be proxied');

  const srv = await startProxyServer(proxy);
  try {
    const master = await req(srv.port, masterPath);
    ok(master);
    assert.equal(master.status, 200);
    assert.match(String(master.headers['content-type']), /mpegurl/i);
    const segPath = master.body
      .split('\n')
      .find((l) => l.trim() !== '' && !l.trim().startsWith('#'))!;
    assert.ok(segPath.startsWith('/proxy/'), 'segment line must be rewritten');
    const seg = await req(srv.port, segPath);
    ok(seg);
    assert.equal(seg.status, 200);
    assert.equal(seg.body, 'SEG0DATA');
    // Everything above must have gone through the session arm.
    assert.equal(ses.calls.length, 2, 'master + segment via session');
    assert.ok(
      ses.calls.every((c) => c.partition === 'sakuga-resolver-1'),
      'every call on the capture partition'
    );
    assert.deepStrictEqual(plain.calls, [], 'plain fetcher must not be used');

    // Control: a non-resolved stream on the same proxy stays on the plain arm.
    const plainRewrite = rewriteStreamForRemote(
      'anime:stream',
      { ok: true, result: { url: plainUrl, type: 'hls', headers: {} } },
      proxy
    );
    const p = plainRewrite.result as Record<string, unknown>;
    const pr = await req(srv.port, String(p.url));
    ok(pr);
    assert.equal(pr.status, 200);
    assert.equal(plain.calls.length, 1, 'plain arm used for non-resolved');
  } finally {
    await srv.close();
  }
});

test('3b: every HLS URI form is rewritten and served through the session', async () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="subs/en.vtt"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
    'v360.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720',
    'v720.m3u8',
    ''
  ].join('\n');
  const child = (w: string) =>
    [
      '#EXTM3U',
      `#EXT-X-KEY:METHOD=AES-128,URI="key-${w}.bin",IV=0x000102030405060708090a0b0c0d0e0f`,
      `#EXT-X-MAP:URI="init-${w}.mp4"`,
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6.0,',
      `seg-${w}-001.ts`,
      '#EXTINF:6.0,',
      `seg-${w}-002.ts`,
      '#EXT-ENDLIST',
      ''
    ].join('\n');
  const table: Record<string, Up> = {
    'https://media.example/m/master.m3u8': {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      body: Buffer.from(master)
    },
    'https://media.example/m/v360.m3u8': {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      body: Buffer.from(child('360'))
    },
    'https://media.example/m/v720.m3u8': {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      body: Buffer.from(child('720'))
    },
    'https://media.example/m/subs/en.vtt': {
      status: 200,
      headers: { 'content-type': 'text/vtt' },
      body: Buffer.from('WEBVTT\n\nc1\n00:00:00.000 --> 00:00:02.000\nhello\n')
    }
  };
  for (const w of ['360', '720']) {
    table[`https://media.example/m/key-${w}.bin`] = {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from(`KEY-${w}`)
    };
    table[`https://media.example/m/init-${w}.mp4`] = {
      status: 200,
      headers: { 'content-type': 'video/mp4' },
      body: Buffer.from(`INIT-${w}`)
    };
    for (const n of ['001', '002']) {
      table[`https://media.example/m/seg-${w}-${n}.ts`] = {
        status: 200,
        headers: { 'content-type': 'video/mp2t' },
        body: Buffer.from(`SEG-${w}-${n}`)
      };
    }
  }
  const ses = makeFakeSessionFetch((_p, u) => table[u]);
  const proxy = new StreamProxy({
    allowPrivateHosts: true,
    sessionFetchImpl: ses.sessionFetchImpl,
    resolverSessionFor: () => 'sakuga-resolver-7'
  });
  const rewritten = rewriteStreamForRemote(
    'anime:stream',
    {
      ok: true,
      result: {
        url: 'https://media.example/m/master.m3u8',
        type: 'hls',
        resolved: true,
        embedUrl: 'https://embed.example/v.html',
        headers: { ...MEDIA_HOST_HEADERS }
      }
    },
    proxy
  );
  const srv = await startProxyServer(proxy);
  try {
    const masterRes = await req(srv.port, String(rewritten.result.url));
    ok(masterRes);
    assert.equal(masterRes.status, 200);
    for (const raw of ['v360.m3u8', 'v720.m3u8', 'subs/en.vtt', 'media.example']) {
      assert.ok(!masterRes.body.includes(raw), `raw name must be rewritten: ${raw}`);
    }
    const mlines = masterRes.body.split('\n');
    const iSub = mlines.findIndex((l) => l.startsWith('#EXT-X-MEDIA'));
    const subUri = /URI="([^"]+)"/.exec(mlines[iSub])?.[1];
    assert.ok(subUri?.startsWith('/proxy/'), 'EXT-X-MEDIA subtitle URI rewritten');
    const i360 = mlines.findIndex((l) => l.includes('BANDWIDTH=800000'));
    const i720 = mlines.findIndex((l) => l.includes('BANDWIDTH=1400000'));
    const child360 = mlines[i360 + 1].trim();
    const child720 = mlines[i720 + 1].trim();
    assert.ok(child360.startsWith('/proxy/'));
    assert.ok(child720.startsWith('/proxy/'));

    for (const [w, childPath] of [
      ['360', child360],
      ['720', child720]
    ] as const) {
      const c = await req(srv.port, childPath);
      ok(c);
      assert.equal(c.status, 200);
      for (const raw of [
        `key-${w}.bin`,
        `init-${w}.mp4`,
        `seg-${w}-001.ts`,
        `seg-${w}-002.ts`,
        'media.example'
      ]) {
        assert.ok(!c.body.includes(raw), `raw name must be rewritten (${w}): ${raw}`);
      }
      const uris = c.body.match(/URI="([^"]+)"/g) ?? [];
      assert.ok(uris.length >= 2, 'key + map URIs rewritten');
      assert.ok(
        uris.every((u) => u.includes('/proxy/')),
        'all URI="..." attributes are proxy paths'
      );
      // Fetch the relative key, the map, and a segment through the proxy.
      const clines = c.body.split('\n');
      const iKey = clines.findIndex((l) => l.startsWith('#EXT-X-KEY'));
      const iMap = clines.findIndex((l) => l.startsWith('#EXT-X-MAP'));
      const iInf = clines.findIndex((l) => l.startsWith('#EXTINF'));
      const keyPath = /URI="([^"]+)"/.exec(clines[iKey])?.[1]!;
      const mapPath = /URI="([^"]+)"/.exec(clines[iMap])?.[1]!;
      const segPath = clines[iInf + 1].trim();
      const key = await req(srv.port, keyPath);
      ok(key);
      assert.equal(key.status, 200);
      assert.equal(key.body, `KEY-${w}`);
      const map = await req(srv.port, mapPath);
      ok(map);
      assert.equal(map.status, 200);
      assert.equal(map.body, `INIT-${w}`);
      const seg = await req(srv.port, segPath);
      ok(seg);
      assert.equal(seg.status, 200);
      assert.equal(seg.body, `SEG-${w}-001`);
    }
    const sub = await req(srv.port, subUri!);
    ok(sub);
    assert.equal(sub.status, 200);
    assert.match(sub.body, /WEBVTT/);

    // Every hop (master, both children, key + map + segment per child,
    // subtitle) went through the session arm — and only it.
    assert.ok(ses.calls.length >= 10, 'all URIs fetched via the session');
    assert.ok(
      ses.calls.every((c) => c.partition === 'sakuga-resolver-7'),
      'every call on the capture partition'
    );
  } finally {
    await srv.close();
  }
});

test('3b: the session arm keeps Range/custom headers, never raw Referer/Origin/UA', async () => {
  const seg = 'https://media.example/streams/seg0.ts';
  const ses = makeFakeSessionFetch((_p, u) =>
    u === seg
      ? {
          status: 206,
          headers: {
            'content-type': 'video/mp2t',
            'content-range': 'bytes 0-99/1024',
            'content-length': '100'
          },
          body: Buffer.alloc(100, 65)
        }
      : undefined
  );
  const proxy = new StreamProxy({
    allowPrivateHosts: true,
    sessionFetchImpl: ses.sessionFetchImpl
  });
  const p = proxy.issueSession(
    seg,
    {
      ...MEDIA_HOST_HEADERS,
      'X-Stream-Key': 'k1'
    },
    'sakuga-resolver-9'
  );
  const srv = await startProxyServer(proxy);
  try {
    const r = await req(srv.port, p, { Range: 'bytes=0-99' });
    ok(r);
    assert.equal(r.status, 206, 'Range/206 must pass through the session arm');
    assert.equal(r.headers['content-range'], 'bytes 0-99/1024');
    const call = ses.calls[0];
    assert.ok(call, 'session arm used');
    assert.equal(call.headers['Range'], 'bytes=0-99');
    assert.equal(call.headers['X-Stream-Key'], 'k1');
    const keys = Object.keys(call.headers).map((k) => k.toLowerCase());
    for (const forbidden of ['referer', 'origin', 'user-agent']) {
      assert.ok(!keys.includes(forbidden), `${forbidden} must not ride the fetch init`);
    }
  } finally {
    await srv.close();
  }
});

test('3b: SSRF rules still apply to via-session entries', async () => {
  const ses = makeFakeSessionFetch((_p, u) =>
    u === 'http://ok.example/a'
      ? { status: 302, headers: { location: 'http://192.168.1.5/secret' }, body: Buffer.alloc(0) }
      : u === 'http://ok.example/ok.m3u8'
        ? { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' }, body: Buffer.from('#EXTM3U\n') }
        : undefined
  );
  const resolver: IpResolver = async (h) =>
    h === 'ok.example' ? ['93.184.216.34'] : ['192.168.1.5'];
  const proxy = new StreamProxy({
    ssrfCheck: createSsrfCheck({ resolver }),
    sessionFetchImpl: ses.sessionFetchImpl
  });

  // Private host: rejected before any fetch.
  const p1 = proxy.issueSession('http://evil.example/stream.m3u8', {}, 'sakuga-resolver-1');
  // Redirect to a private host: re-checked on hop 2.
  const p2 = proxy.issueSession('http://ok.example/a', {}, 'sakuga-resolver-1');
  // Public host: allowed through the session arm.
  const p3 = proxy.issueSession('http://ok.example/ok.m3u8', {}, 'sakuga-resolver-1');

  const srv = await startProxyServer(proxy);
  try {
    const r1 = await req(srv.port, p1);
    ok(r1);
    assert.equal(r1.status, 403);
    assert.match(r1.body, /not allowed/);

    const r2 = await req(srv.port, p2);
    ok(r2);
    assert.equal(r2.status, 403, 'redirect target must be re-checked');
    assert.match(r2.body, /not allowed/);

    const r3 = await req(srv.port, p3);
    ok(r3);
    assert.equal(r3.status, 200);
  } finally {
    await srv.close();
  }
  // Only hop 1 of the redirect + the public playlist were fetched.
  assert.deepStrictEqual(
    ses.calls.map((c) => c.url).sort(),
    ['http://ok.example/a', 'http://ok.example/ok.m3u8'].sort()
  );
});

test('3b: a dead session (cleared cookie jar) fails cleanly and the proxy stays up', async () => {
  // Arm 1: the session itself rejects (partition gone / fetch failure).
  let failures = 0;
  const plainUrl = 'http://plain.example/s.m3u8';
  const plain = makePlainFetch((u) =>
    u === plainUrl
      ? { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' }, body: Buffer.from('#EXTM3U\n') }
      : undefined
  );
  const proxy = new StreamProxy({
    allowPrivateHosts: true,
    fetchStreamImpl: plain.fetchStreamImpl,
    sessionFetchImpl: async (_p, _u, _o) => {
      failures++;
      throw new Error('resolver session no longer available');
    }
  });
  const p = proxy.issueSession(
    'https://media.example/streams/seg0.ts',
    { ...MEDIA_HOST_HEADERS },
    'sakuga-resolver-1'
  );
  const plainEntry = proxy.issue(plainUrl);

  const srv = await startProxyServer(proxy);
  try {
    const r = await req(srv.port, p);
    ok(r);
    assert.equal(r.status, 502, 'clean JSON failure, not a crash');
    assert.match(r.body, /Upstream fetch failed/);
    assert.equal(failures, 1);
    // The proxy is still serving other entries.
    const r2 = await req(srv.port, plainEntry);
    ok(r2);
    assert.equal(r2.status, 200);

    // Arm 2: the session answers, but the cookie jar is empty -> 403 upstream
    // -> the same clean 502.
    const ses403 = makeFakeSessionFetch(() => ({
      status: 403,
      headers: {},
      body: Buffer.from('Forbidden')
    }));
    const proxy403 = new StreamProxy({
      allowPrivateHosts: true,
      sessionFetchImpl: ses403.sessionFetchImpl
    });
    const p403 = proxy403.issueSession(
      'https://media.example/streams/seg0.ts',
      {},
      'sakuga-resolver-1'
    );
    const srv403 = await startProxyServer(proxy403);
    try {
      const r3 = await req(srv403.port, p403);
      ok(r3);
      assert.equal(r3.status, 502, 'cookie-less 403 surfaces as a clean 502');
      assert.match(r3.body, /Upstream fetch failed/);
    } finally {
      await srv403.close();
    }
  } finally {
    await srv.close();
  }
});

test('3b: tampered signatures are rejected on via-session entries', async () => {
  const seg = 'https://media.example/streams/seg0.ts';
  const ses = makeFakeSessionFetch((_p) => ({
    status: 200,
    headers: { 'content-type': 'video/mp2t' },
    body: Buffer.from('SEG0DATA')
  }));
  const proxy = new StreamProxy({
    allowPrivateHosts: true,
    sessionFetchImpl: ses.sessionFetchImpl
  });
  const p = proxy.issueSession(seg, { ...MEDIA_HOST_HEADERS }, 'sakuga-resolver-1');
  const srv = await startProxyServer(proxy);
  try {
    const good = await req(srv.port, p);
    ok(good);
    assert.equal(good.status, 200);
    assert.equal(good.body, 'SEG0DATA');
    const parts = p.split('/'); // ['', 'proxy', <id>, <sig>]
    const id = parts[2];
    const sig = parts.slice(3).join('/');
    const flipped = sig.slice(0, sig.length - 1) + (sig.endsWith('0') ? '1' : '0');
    const r = await req(srv.port, `/proxy/${id}/${flipped}`);
    ok(r);
    assert.equal(r.status, 403, 'tampered signature must be rejected');
    assert.equal(ses.calls.length, 1, 'no extra upstream fetch for the tampered url');
  } finally {
    await srv.close();
  }
});
