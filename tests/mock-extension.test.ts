/**
 * Mock extension pipeline test: search -> details -> episodes -> servers
 * -> stream, plus error paths. The mock uses hardcoded data so this test
 * is offline-safe.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadExtensions } from '../core/extensions/loader';
import path from 'node:path';

const ROOT = path.join(__dirname, '..', 'extensions');
const CATALOG_LEN = 5; // must match the CATALOG size in extensions/mock/index.js
// the mock loads only with SAKUGA_ENABLE_MOCK=1 (this file is a harness).
process.env.SAKUGA_ENABLE_MOCK = '1';
const report = loadExtensions(ROOT, 10000);
const mock = report.loaded.find((e) => e.metadata.id === 'mock');

test('mock extension is loaded from the extensions dir', () => {
  assert.ok(mock, `mock not loaded; failures: ${JSON.stringify(report.failures)}`);
});

test('search finds known titles and respects page semantics', async () => {
  assert.ok(mock);
  const hits = await mock!.search('naruto', 1);
  assert.equal(hits.error, undefined);
  assert.ok((hits as any[]).length >= 1);
  const first = (hits as any[])[0];
  assert.equal(first.id, 'naruto-shippuden');
  assert.ok(first.url.startsWith('https://'));
  assert.ok(first.cover.startsWith('https://'));
  // page 2 of the mock has no results
  const page2 = await mock!.search('naruto', 2);
  assert.deepEqual(page2 as any[], []);
  // empty query returns the whole catalog
  const all = await mock!.search('', 1);
  assert.ok((all as any[]).length >= 4);
});

test('details, episodes, servers, stream resolve for a known anime', async () => {
  assert.ok(mock);
  const details = await mock!.getDetails('frieren');
  assert.equal((details as any).title, 'Sousou no Frieren');
  assert.ok((details as any).genres.length > 0);

  const eps = await mock!.getEpisodes('frieren');
  assert.ok((eps as any[]).length >= 10);
  assert.equal((eps as any[])[0].number, 1);

  const servers = await mock!.getServers((eps as any[])[0].id);
  assert.ok((servers as any[]).length >= 2);
  const names = (servers as any[]).map((s) => s.name);
  assert.ok(names.includes('Mock HLS') && names.includes('Mock MP4'));

  const hls = await mock!.getStream('mock-hls');
  assert.equal((hls as any).type, 'hls');
  assert.match((hls as any).url, /\.m3u8$/);

  const mp4 = await mock!.getStream('mock-mp4');
  assert.equal((mp4 as any).type, 'mp4');
});

test('unknown ids return error objects, never throw', async () => {
  assert.ok(mock);
  const d = await mock!.getDetails('does-not-exist');
  assert.equal(d.error, true);
  assert.match((d as any).message, /not found/);

  const s = await mock!.getServers('garbage');
  assert.equal(s.error, true);

  const st = await mock!.getStream('nope');
  assert.equal(st.error, true);
  assert.match((st as any).message, /Unknown server/);
});

test('getLatest (optional) returns newest-first entries with AnimeEntry shape', async () => {
  assert.ok(mock);
  assert.equal(typeof mock!.getLatest, 'function');
  const latest = await mock!.getLatest!(1);
  assert.equal(latest.error, undefined);
  const arr = latest as any[];
  assert.equal(arr.length, CATALOG_LEN);
  // newest first => reversed catalog order
  assert.equal(arr[0].id, 'violet-evergarden');
  assert.equal(arr[arr.length - 1].id, 'naruto-shippuden');
  for (const e of arr) {
    assert.ok(typeof e.title === 'string' && e.title.length > 0);
    assert.ok(typeof e.id === 'string' && e.id.length > 0);
    assert.ok(typeof e.url === 'string' && e.url.startsWith('https://'));
    assert.ok(typeof e.cover === 'string' && e.cover.startsWith('https://'));
  }
  // the mock's latest feed now spans 4 pages (the row fill and the
  // "Show more" continuation need a deterministic multi-page feed). This
  // REPLACES the old "page 2 of the mock has no results" assertion —
  // superseded, not relaxed: the feed still ends, at a named page (5).
  const page2 = await mock!.getLatest!(2);
  assert.equal((page2 as any[]).length, CATALOG_LEN);
  assert.equal((page2 as any[])[0].id, 'naruto-shippuden'); // oldest first: opposite of page 1
  const past = await mock!.getLatest!(5);
  assert.deepEqual(past as any[], []);
});
