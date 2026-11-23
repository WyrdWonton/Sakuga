/**
 * ReAnime.to extension test. This hits the LIVE site (it is a real source,
 * not the offline mock), so it verifies that browse/search returns real
 * results and that the id wiring (anime -> episodes -> servers -> stream)
 * resolves end to end.
 *
 * NOTE: each test loads the extension itself via getReanime(). A module-level
 * `const` derived from loadExtensions() proved flaky under tsx + node:test on
 * this box (intermittent "X is not defined" in test closures); loading inside
 * the test is cheap (synchronous require + fs) and avoids the issue.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadExtensions } from '../core/extensions/loader';
import path from 'node:path';

function getReanime() {
  const root = path.join(__dirname, '..', 'extensions');
  const report = loadExtensions(root, 30000);
  const ext = report.loaded.find((e) => e.metadata.id === 'reanime');
  if (!ext) {
    throw new Error('reanime not loaded: ' + JSON.stringify(report.failures));
  }
  return ext;
}

test('reanime extension is loaded from the extensions dir', () => {
  const ext = getReanime();
  assert.ok(ext);
  assert.equal(ext.metadata.id, 'reanime');
});

test('search returns real results for "naruto"', async () => {
  const ext = getReanime();
  const hits = await ext.search('naruto', 1);
  assert.equal(
    (hits as any).error,
    undefined,
    `search error: ${(hits as any).message}`
  );
  const arr = hits as any[];
  assert.ok(arr.length > 0, 'expected at least one real result');
  const first = arr[0];
  assert.ok(typeof first.title === 'string' && first.title.length > 0);
  assert.ok(first.cover.startsWith('http'), 'cover should be an absolute url');
  assert.ok(first.id.length > 0);
  assert.ok(first.url.startsWith('https://reanime.to/anime/'));
  assert.ok(arr.some((r) => /naruto/i.test(r.title)), 'a Naruto title expected');
});

test('full pipeline resolves: details -> episodes -> servers -> stream', async () => {
  const ext = getReanime();
  const hits = await ext.search('naruto', 1);
  const arr = hits as any[];
  // Prefer the main series (known to have flix servers); fall back to first.
  const target = arr.find((r) => r.id === 'naruto-shippuden-rtyjpy') || arr[0];
  assert.ok(target, 'no search result to use');

  const details = (await ext.getDetails(target.id)) as any;
  assert.equal(details.error, undefined, `details: ${details.message}`);
  assert.ok(details.title.length > 0);
  assert.ok(details.cover.startsWith('http'));

  const eps = (await ext.getEpisodes(target.id)) as any;
  assert.equal(eps.error, undefined, `episodes: ${eps && eps.message}`);
  assert.ok(Array.isArray(eps) && eps.length >= 10, 'expected a long episode list');
  assert.equal(eps[0].number, 1);
  assert.ok(/^\d+:\d+$/.test(eps[0].id), 'episode id should be <anilist>:<n>');

  const servers = (await ext.getServers(eps[0].id)) as any;
  assert.equal(servers.error, undefined, `servers: ${servers && servers.message}`);
  assert.ok(Array.isArray(servers) && servers.length >= 1, 'expected servers');
  assert.ok(servers[0].name.length > 0);

  const stream = (await ext.getStream(servers[0].id)) as any;
  assert.equal(stream.error, undefined, `stream: ${stream && stream.message}`);
  assert.equal(stream.type, 'embed');
  assert.ok(stream.url.startsWith('https://'), 'embed url should be absolute');
});

test('bad inputs return error objects, never throw', async () => {
  const ext = getReanime();
  const d = await ext.getDetails('');
  assert.equal((d as any).error, true);
  const s = await ext.getServers('garbage-no-colon');
  assert.equal((s as any).error, true);
  const st = await ext.getStream('not-json');
  assert.equal((st as any).error, true);
});

// sub and dub rows share one flixcloud link; dub is `a=1`.
test('dub servers get a=1, sub servers never do (offline)', () => {
  const ext = require('../extensions/reanime/index.js');
  const link = 'https://flixcloud.cc/e/t1l0mvvm0a03?v=1';
  assert.equal(ext._embedLink(link, 'sub'), link);
  assert.equal(ext._embedLink(link, 'dub'), 'https://flixcloud.cc/e/t1l0mvvm0a03?v=1&a=1');
  assert.equal(ext._embedLink('https://flixcloud.cc/e/x', 'dub'), 'https://flixcloud.cc/e/x?a=1');
});

test('getStream: a dub server id resolves to the a=1 link (offline)', async () => {
  const ext = getReanime();
  const link = 'https://flixcloud.cc/e/abc?v=2';
  const dub = (await ext.getStream(JSON.stringify({ l: link, a: 'dub' }))) as any;
  const sub = (await ext.getStream(JSON.stringify({ l: link, a: 'sub' }))) as any;
  assert.equal(dub.url, link + '&a=1');
  assert.equal(sub.url, link);
});

// "new on site" is cursor-paged over plain HTTP, so Browse can
// show more than 12 cards.
test('getLatest has a page 2 with different titles (live)', async () => {
  const ext = getReanime();
  const p1 = (await ext.getLatest!(1)) as any[];
  const p2 = (await ext.getLatest!(2)) as any[];
  assert.ok(Array.isArray(p1) && p1.length > 0, 'page 1');
  assert.ok(Array.isArray(p2) && p2.length > 0, 'page 2');
  const ids = new Set(p1.map((a) => a.id));
  assert.ok(p2.some((a) => !ids.has(a.id)), 'page 2 repeats page 1');
});
