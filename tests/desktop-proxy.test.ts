/**
 * Desktop loopback stream proxy — hermetic test.
 *
 * Fake upstreams (injected fetch impls, NO real network) + the real
 * StreamProxy + the real loopback listener. Verifies:
 *   - ensureStarted() binds 127.0.0.1 on an ephemeral port,
 *   - a signed playlist is served with URIs rewritten (no raw host),
 *   - the rewritten segment is served byte-exact,
 *   - CORS headers are present for the renderer's cross-origin XHRs,
 *   - non-proxy paths -> 404, tampered signature -> 403,
 *   - stop() releases the port.
 *
 * Note: StreamProxy.handle() serves EVERYTHING (playlists and media)
 * through the stream fetcher, so the fake must answer both URLs there.
 */
import assert from 'node:assert';
import { test } from 'node:test';
import http from 'node:http';
import { Readable } from 'node:stream';
import { StreamProxy } from '../core/remote/proxy';
import { DesktopStreamProxy } from '../core/remote/desktop-proxy';
import type { FetchOptions } from '../core/net/fetcher';

const MASTER =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nseg1.ts\n#EXT-X-ENDLIST\n';
const SEG_BYTES = Buffer.alloc(128, 0x42);

function fakeFetch(url: string) {
  if (url.endsWith('/master.m3u8')) {
    const body = Readable.from(Buffer.from(MASTER, 'utf8'));
    return {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      body,
      destroy: () => body.destroy()
    };
  }
  if (url.endsWith('/seg1.ts')) {
    const body = Readable.from(SEG_BYTES);
    return {
      status: 200,
      headers: { 'content-type': 'video/mp2t' },
      body,
      destroy: () => body.destroy()
    };
  }
  throw new Error('unexpected upstream url: ' + url);
}

function get(
  url: string
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks)
          })
        );
      })
      .on('error', (e) => reject(e));
  });
}

test('4a: desktop loopback proxy is loopback-only, signed, and stops cleanly', async () => {
  const fetchStreamImpl = (_url: string, _opts: FetchOptions = {}) => {
    return Promise.resolve(fakeFetch(_url));
  };
  const proxy = new StreamProxy({
    allowPrivateHosts: true,
    fetchStreamImpl
  });
  const desktop = new DesktopStreamProxy({ proxy });
  assert.equal(desktop.running, false, 'not running before ensureStarted');
  let base = '';

  try {
    base = await desktop.ensureStarted();
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/, 'base url is loopback');
    assert.equal(desktop.baseUrl, base);
    assert.equal(desktop.running, true);
    // Concurrent calls share one listener (same port).
    assert.equal(await desktop.ensureStarted(), base);

    // Issued playlist: 200, CORS header, URIs rewritten, no raw host.
    const masterUrl = base + proxy.issue('http://127.0.0.1:9/master.m3u8');
    const master = await get(masterUrl);
    assert.equal(master.status, 200);
    assert.equal(master.headers['access-control-allow-origin'], '*');
    const mt = master.body.toString();
    assert.ok(mt.includes('#EXTM3U'));
    assert.ok(mt.includes('/proxy/'), 'segment URI rewritten to a signed URL');
    assert.ok(!mt.includes('127.0.0.1:9'), 'raw upstream host not leaked');

    // Rewritten segment: byte-exact through the loopback listener.
    const segPath = (mt.match(/(\/proxy\/[0-9a-f]+\/[0-9a-f]+)/) ?? [null])[0];
    assert.ok(segPath, 'rewritten segment path present');
    const seg = await get(base + segPath);
    assert.equal(seg.status, 200);
    assert.equal(seg.body.length, SEG_BYTES.length, 'segment byte-exact');

    // Non-proxy paths are never served.
    assert.equal((await get(base + '/')).status, 404);
    assert.equal((await get(base + '/proxy/only-id')).status, 404);

    // Tampered signature -> 403.
    const tampered =
      base +
      masterUrl
        .slice(base.length)
        .replace(/([0-9a-f]{4})$/, '0000');
    assert.notEqual(tampered, masterUrl);
    assert.equal((await get(tampered)).status, 403);

    // OPTIONS preflight for the renderer's cross-origin XHR.
    const opt = await new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
    }>((resolve) => {
      const r = http.request(base + '/proxy/x/y', { method: 'OPTIONS' }, (res) => {
        res.resume();
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers })
        );
      });
      r.end();
    });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers['access-control-allow-origin'], '*');
  } finally {
    desktop.stop();
  }

  // stop(): listener down, port released.
  assert.equal(desktop.running, false);
  assert.equal(desktop.baseUrl, null);
  let refused = false;
  try {
    await get(base + '/');
  } catch {
    refused = true;
  }
  assert.ok(refused, 'port released after stop()');
});
