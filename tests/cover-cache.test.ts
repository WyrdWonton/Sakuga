/**
 * Cover image cache. Offline: the fetcher is injected.
 * Covers hashing, de-duplication, the 4-fetch concurrency limit, LRU
 * eviction, failure handling, clearing, and the restart refetch path
 * via the manifest.
 */
import assert from 'node:assert';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  CoverCache,
  coverKey,
  coverProtocolUrl,
  type CoverFetchResult
} from '../core/covers';

type FetchInit = { headers: Record<string, string>; signal: AbortSignal };

interface FakeStats {
  count: number;
  maxActive: number;
}

function makeFetcher(opts: {
  delayMs?: number;
  fail?: () => boolean;
  body?: (url: string) => Buffer;
  type?: string;
} = {}): {
  fetch: (url: string, init: FetchInit) => Promise<CoverFetchResult>;
  stats: FakeStats;
} {
  const stats: FakeStats = { count: 0, maxActive: 0 };
  let active = 0;
  const fetch = async (url: string, init: FetchInit): Promise<CoverFetchResult> => {
    stats.count += 1;
    active += 1;
    stats.maxActive = Math.max(stats.maxActive, active);
    try {
      await new Promise((r) => setTimeout(r, opts.delayMs ?? 0));
      if (opts.fail?.()) throw new Error('network down');
      const buf = (opts.body ?? ((u) => Buffer.from(`img:${u}`)))(url);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      return {
        ok: true,
        status: 200,
        headers: {
          get: (n: string) =>
            n.toLowerCase() === 'content-type' ? (opts.type ?? 'image/png') : null
        },
        arrayBuffer: async () => ab
      };
    } finally {
      active -= 1;
    }
  };
  return { fetch, stats };
}

function tmpdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-covers-'));
}

async function waitUntil(fn: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 5));
  }
}

test('keys covers by sha256 of the URL', () => {
  const url = 'https://cdn.example.com/covers/a.png?w=250';
  const expected = crypto.createHash('sha256').update(url, 'utf8').digest('hex');
  assert.equal(coverKey(url), expected);
  assert.equal(coverProtocolUrl(url), `covercache://${expected}`);
  assert.notEqual(coverKey(url), coverKey(`${url}/`));
});

test('caches a cover to disk and serves it back', async () => {
  const dir = tmpdir();
  const { fetch, stats } = makeFetcher({ body: () => Buffer.from('hello-cover'), type: 'image/jpeg' });
  const cache = new CoverCache({ dir, fetchImpl: fetch, capBytes: () => 100 * 1024 * 1024 });
  const url = 'https://x.example/1.jpg';
  assert.equal(cache.urlFor(url), coverProtocolUrl(url));
  await waitUntil(() => cache.info().fileCount === 1);
  const served = await cache.serve(coverKey(url));
  assert.equal(served.ok, true);
  assert.equal(Buffer.from(served.body!).toString(), 'hello-cover');
  assert.equal(served.contentType, 'image/jpeg');
  assert.equal(cache.info().sizeBytes, Buffer.byteLength('hello-cover'));
  // A second urlFor for the same URL must not fetch again.
  cache.urlFor(url);
  assert.equal(stats.count, 1);
});

test('de-duplicates in-flight requests for the same cover', async () => {
  const { fetch, stats } = makeFetcher({ delayMs: 40 });
  const cache = new CoverCache({ dir: tmpdir(), fetchImpl: fetch, capBytes: () => 1024 * 1024 });
  const url = 'https://x.example/dup.jpg';
  cache.urlFor(url);
  cache.urlFor(url);
  await waitUntil(() => cache.info().fileCount === 1);
  assert.equal(stats.count, 1);
});

test('limits concurrent fetches to 4', async () => {
  const { fetch, stats } = makeFetcher({ delayMs: 25 });
  const cache = new CoverCache({ dir: tmpdir(), fetchImpl: fetch, capBytes: () => 1024 * 1024 * 100 });
  for (let i = 0; i < 8; i += 1) cache.urlFor(`https://x.example/c${i}.jpg`);
  await waitUntil(() => cache.info().fileCount === 8, 5000);
  assert.equal(stats.count, 8);
  assert.ok(stats.maxActive <= 4, `expected maxActive <= 4, got ${stats.maxActive}`);
});

test('evicts least recently used covers above the size cap', async () => {
  const dir = tmpdir();
  const { fetch } = makeFetcher({ delayMs: 8, body: () => Buffer.alloc(100_000, 7) });
  const cap = 250_000;
  const cache = new CoverCache({ dir, fetchImpl: fetch, capBytes: () => cap });
  const a = 'https://x.example/a.jpg';
  const b = 'https://x.example/b.jpg';
  const c = 'https://x.example/c.jpg';
  cache.urlFor(a);
  await waitUntil(() => fs.existsSync(path.join(dir, coverKey(a))));
  cache.urlFor(b);
  await waitUntil(() => fs.existsSync(path.join(dir, coverKey(b))));
  cache.urlFor(c);
  await waitUntil(() => fs.existsSync(path.join(dir, coverKey(c))));
  await waitUntil(() => !fs.existsSync(path.join(dir, coverKey(a))));
  assert.ok(!fs.existsSync(path.join(dir, coverKey(a))), 'oldest cover should be evicted');
  assert.ok(fs.existsSync(path.join(dir, coverKey(b))));
  assert.ok(fs.existsSync(path.join(dir, coverKey(c))));
  assert.ok(cache.info().sizeBytes <= cap);
});

test('serves a cover on the FIRST request by waiting for the in-flight fetch', async () => {
  // The cold race: urlFor returns the protocol URL synchronously and the
  // protocol handler calls serve right away. The older shape answered 404
  // here (no file, no manifest entry yet) — the control case below proves a
  // hash that was never requested still answers 404, so the fix cannot be
  // "always wait".
  const dir = tmpdir();
  const { fetch } = makeFetcher({ delayMs: 40 });
  const cache = new CoverCache({ dir, fetchImpl: fetch, capBytes: () => 1024 * 1024 });
  const url = 'https://x.example/cold.jpg';
  const key = coverKey(url);
  cache.urlFor(url);
  const served = await cache.serve(key);
  assert.equal(served.ok, true);
  assert.equal(Buffer.from(served.body!).toString(), `img:${url}`);
  assert.ok(fs.existsSync(path.join(dir, key)));
  const never = await cache.serve(coverKey('https://x.example/untouched.jpg'));
  assert.equal(never.ok, false);
  assert.equal(never.status, 404);
});

test('the first paint of a page asks for every cover at once and none is refused', async () => {
  // The user's report (second round): "the first cards on the first page of
  // every source have no posters on initial load; a second time they are".
  // Measured shape: a first paint asks for a page's worth of covers
  // synchronously (the cards call urlFor as they render), the pool is capped at
  // MAX_CONCURRENT, so the covers at the back of the burst wait for the waves
  // in front of them before their own fetch even starts. A 12-cover page at a
  // 5.2s-per-fetch fixture puts the last covers 15.6s deep — past one fetch's
  // 15s timeout, which is exactly the blank-tiles-then-fine-on-reload symptom
  // (the reload is a cache hit, so nothing has to be fetched).
  // Control: with the one-fetch ceiling, covers 9-12 answer 503 here; the
  // fixture's own numbers are unchanged by that revert.
  const dir = tmpdir();
  const { fetch, stats } = makeFetcher({ delayMs: 5200 });
  const cache = new CoverCache({ dir, fetchImpl: fetch, capBytes: () => 10 * 1024 * 1024 });
  const urls = Array.from({ length: 12 }, (_, i) => `https://cdn.example/page1/c${i}.jpg`);
  for (const u of urls) cache.urlFor(u); // the burst, as the cards make it
  const served = await Promise.all(urls.map((u) => cache.serve(coverKey(u))));
  const refused = served.filter((s) => !s.ok);
  assert.equal(
    refused.length,
    0,
    `${refused.length} of ${urls.length} first-paint covers were refused while still queued`
  );
  assert.equal(stats.count, urls.length);
  await waitUntil(() => cache.info().fileCount === urls.length, 30_000);
});

test('a cover whose fetch outlives ONE fetch timeout is still served at first request', async () => {
  // The queue-aware bound's teeth: one fetch's own timeout is NOT the bound
  // a cold request may wait, because a page's covers are one burst and this
  // one's turn comes after the wave in front of it. Control: with the
  // one-fetch ceiling (the 15s of the pre-5c code) this same fixture answers
  // 503 — the blank tile the user reported.
  const dir = tmpdir();
  const { fetch } = makeFetcher({ delayMs: 16_000 });
  const cache = new CoverCache({ dir, fetchImpl: fetch, capBytes: () => 1024 * 1024 });
  const url = 'https://cdn.example/slow/one.jpg';
  cache.urlFor(url);
  const served = await cache.serve(coverKey(url));
  assert.equal(served.ok, true);
  assert.equal(Buffer.from(served.body!).toString(), `img:${url}`);
});

test('a fetch that outlives even its wave allowance is refused once, and the refusal is logged', async () => {
  // The bound must stay a bound: the answer stays a refusal, and it is
  // RECORDED (the app gate counts that record at the tested windows; a
  // check that never fires would otherwise read as clean).
  const dir = tmpdir();
  const { fetch } = makeFetcher({ delayMs: 32_000 });
  const logged: Array<string> = [];
  const cache = new CoverCache({
    dir,
    fetchImpl: fetch,
    capBytes: () => 1024 * 1024,
    log: (m) => void logged.push(m)
  });
  const url = 'https://cdn.example/hangs/one.jpg';
  cache.urlFor(url);
  const refused = await cache.serve(coverKey(url));
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 503);
  assert.ok(
    logged.some((m) => m.indexOf('still queued past its bound') >= 0),
    'the refusal that is only a bound must be recorded, not silent'
  );
  assert.equal(cache.info().fileCount, 0);
});

test('handles fetch failures, reports them, and retries on the next request', async () => {
  const dir = tmpdir();
  let failing = true;
  const { fetch, stats } = makeFetcher({ delayMs: 3, fail: () => failing });
  const cache = new CoverCache({ dir, fetchImpl: fetch, capBytes: () => 1024 * 1024 });
  const url = 'https://x.example/bad.jpg';
  const key = coverKey(url);
  cache.urlFor(url);
  await waitUntil(() => stats.count >= 1);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(cache.info().fileCount, 0);
  assert.ok(!fs.existsSync(path.join(dir, key)));
  // Rewritten for an earlier version (the same intent, the stricter observable shape): with
  // the manifest entry registered before the fetch starts, the failed serve
  // itself retries (so 3 fetches, and the failure answer is the honest 503 the
  // upstream fetch produced, not a 404 "I don't know this cover").
  const failed = await cache.serve(key);
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 503);
  const unknown = await cache.serve(coverKey('https://x.example/never.jpg'));
  assert.equal(unknown.ok, false);
  assert.equal(unknown.status, 404);
  failing = false;
  cache.urlFor(url);
  await waitUntil(() => cache.info().fileCount === 1);
  const ok = await cache.serve(key);
  assert.equal(ok.ok, true);
  assert.equal(stats.count, 3);
});

test('clear removes all cached covers', async () => {
  const dir = tmpdir();
  const { fetch } = makeFetcher();
  const cache = new CoverCache({ dir, fetchImpl: fetch, capBytes: () => 1024 * 1024 });
  cache.urlFor('https://x.example/1.jpg');
  cache.urlFor('https://x.example/2.jpg');
  await waitUntil(() => cache.info().fileCount === 2);
  const removed = cache.clear();
  assert.equal(removed, 2);
  assert.equal(cache.info().fileCount, 0);
  const left = fs.readdirSync(dir).filter((n) => /^[a-f0-9]{64}$/.test(n));
  assert.equal(left.length, 0);
});

test('refetches a known cover after restart using the manifest', async () => {
  const dir = tmpdir();
  const first = makeFetcher({ body: () => Buffer.from('v1') });
  const cache1 = new CoverCache({ dir, fetchImpl: first.fetch, capBytes: () => 10 * 1024 * 1024 });
  const url = 'https://x.example/restart.jpg';
  const key = coverKey(url);
  cache1.urlFor(url);
  await waitUntil(() => cache1.info().fileCount === 1);
  fs.rmSync(path.join(dir, key)); // simulate the file being lost
  const second = makeFetcher({ body: () => Buffer.from('v2') });
  const cache2 = new CoverCache({ dir, fetchImpl: second.fetch, capBytes: () => 10 * 1024 * 1024 });
  const served = await cache2.serve(key);
  assert.equal(served.ok, true);
  assert.equal(Buffer.from(served.body!).toString(), 'v2');
  assert.equal(second.stats.count, 1);
  assert.ok(fs.existsSync(path.join(dir, key)));
});
