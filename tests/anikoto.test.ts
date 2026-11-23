/**
 * Anikoto extension test. This hits the LIVE site (it is a real source,
 * not the offline mock), so it verifies that search returns real results and
 * that the id wiring (anime -> episodes -> servers -> stream) resolves end to
 * end.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadExtensions } from '../core/extensions/loader';
import path from 'node:path';

function getAnikoto() {
  const root = path.join(__dirname, '..', 'extensions');
  const report = loadExtensions(root, 30000);
  const ext = report.loaded.find((e) => e.metadata.id === 'anikoto');
  if (!ext) {
    throw new Error('anikoto not loaded: ' + JSON.stringify(report.failures));
  }
  return ext;
}

test('anikoto extension is loaded from the extensions dir', () => {
  const ext = getAnikoto();
  assert.ok(ext);
  assert.equal(ext.metadata.id, 'anikoto');
});

test('search returns real results for "naruto"', async () => {
  const ext = getAnikoto();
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
  // anikototv.to 301s to anikototv.bz and the site's own links use the new host.
  assert.match(first.url, /^https:\/\/anikototv\.[a-z]+\/watch\//);
  assert.ok(arr.some((r) => /naruto/i.test(r.title)), 'a Naruto title expected');
});

test('full pipeline resolves: details -> episodes -> servers -> stream', async () => {
  const ext = getAnikoto();
  const hits = await ext.search('naruto', 1);
  const arr = hits as any[];
  // Prefer the main series; fall back to the first result.
  const target =
    arr.find((r) => /naruto$/i.test(r.title)) || arr[0];
  assert.ok(target, 'no search result to use');

  const details = (await ext.getDetails(target.id)) as any;
  assert.equal(details.error, undefined, `details: ${details.message}`);
  assert.ok(details.title.length > 0);
  assert.ok(details.cover.startsWith('http'));

  const eps = (await ext.getEpisodes(target.id)) as any;
  assert.equal(eps.error, undefined, `episodes: ${eps && eps.message}`);
  assert.ok(Array.isArray(eps) && eps.length >= 10, 'expected a long episode list');
  assert.equal(eps[0].number, 1);
  assert.ok(/^\d+:\d+$/.test(eps[0].id), 'episode id should be <showId>:<n>');

  const servers = (await ext.getServers(eps[0].id)) as any;
  assert.equal(servers.error, undefined, `servers: ${servers && servers.message}`);
  assert.ok(Array.isArray(servers) && servers.length >= 1, 'expected servers');
  assert.ok(servers[0].name.length > 0);

  const stream = (await ext.getStream(servers[0].id)) as any;
  assert.equal(stream.error, undefined, `stream: ${stream && stream.message}`);
  assert.ok(stream.type === 'embed' || stream.type === 'hls' || stream.type === 'mp4');
  assert.ok(stream.url.startsWith('https://'), 'stream url should be absolute');
});

test('bad inputs return error objects, never throw', async () => {
  const ext = getAnikoto();
  const d = await ext.getDetails('');
  assert.equal((d as any).error, true);
  const s = await ext.getServers('garbage-no-colon');
  assert.equal((s as any).error, true);
  const st = await ext.getStream('not-json');
  assert.equal((st as any).error, true);
});
