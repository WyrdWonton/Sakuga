/**
 * AnimeHeaven LIVE test — requires internet. Runs with the rest of the live
 * suite (`npm run test:live`).
 *
 * These tests verify against the real site:
 *  - search / details / episodes / servers / stream round-trips,
 *  - the played url really is a playable MP4 that supports seeking
 *    (Range -> 206), which is the whole point of adding this source,
 *  - no server entry ever hands the player a dead fallback url.
 *
 * It never asserts exact result counts (the site adds episodes constantly);
 * it asserts structure and playability.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const nodeRequire = createRequire(__filename);
// the extension is plain CommonJS: require it (no top-level await, which the
// project's CJS test build does not support)
const ext = nodeRequire('../../extensions/animeheaven/index.js');

/**
 * The site's show ids are short opaque codes; resolve one by search instead of
 * hard-coding it so the tests only break if the show itself disappears.
 */
let overlord: { id: string; title: string } | null = null;
async function overlordShow() {
  if (overlord) return overlord;
  const hits = await ext.search('overlord', 1);
  assert.equal(hits.error, undefined, hits.message);
  const hit = hits.find((h: any) => h.title === 'Overlord');
  assert.ok(hit, 'Overlord must be findable on the live site');
  overlord = { id: hit.id, title: hit.title };
  return overlord;
}

test('live: search finds Overlord and every hit is openable', async () => {
  const hits = await ext.search('overlord', 1);
  assert.equal(hits.error, undefined, hits.message);
  assert.ok(hits.length >= 2, 'expected several Overlord titles');
  assert.ok(hits.every((h: any) => /^[a-z0-9]+$/.test(h.id)), 'ids are site codes');
  assert.ok(hits.every((h: any) => h.url.startsWith('https://animeheaven.me/anime.php?')));
  assert.ok(hits.some((h: any) => h.title === 'Overlord'));
  // cover must be fetchable: the UI shows it or hides it, a 404 cover is a bug
  const cover = await fetch(hits[0].cover, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  assert.ok(cover.ok || cover.status === 302, 'cover fetch: ' + cover.status);
});

test('live: details + episodes for a known show', async () => {
  const hits = await ext.search('overlord', 1);
  const show = hits.find((h: any) => h.title === 'Overlord');
  const details = await ext.getDetails(show.id);
  assert.equal(details.error, undefined, details.message);
  assert.ok(details.description.length > 80);
  assert.ok(Array.isArray(details.genres) && details.genres.length >= 2);

  const eps = await ext.getEpisodes(show.id);
  assert.equal(eps.error, undefined, eps.message);
  assert.ok(eps.length >= 13, 'Overlord S1 has 13 episodes');
  assert.equal(eps[0].id, show.id + ':1');
  assert.deepEqual(
    eps.map((e: any) => e.number),
    [...eps.map((e: any) => e.number)].sort((a, b) => a - b),
    'episode numbers ascend'
  );
});

test('live: one piece long run keeps gaps and reaches 4 digits', async () => {
  const hits = await ext.search('one piece', 1);
  const op = hits.find((h: any) => h.title === 'One Piece');
  assert.ok(op, 'One Piece must be findable');
  const eps = await ext.getEpisodes(op.id);
  assert.equal(eps.error, undefined, eps.message);
  assert.ok(eps.length > 250, 'One Piece has hundreds of listed episodes');
  assert.ok(eps[eps.length - 1].number > 1000, 'long-run numbering is preserved');
});

test('live: getServers returns real urls and getStream plays the chosen one', async () => {
  const show = await overlordShow();
  const eps = await ext.getEpisodes(show.id);
  assert.equal(eps.error, undefined, eps.message);
  const ep = eps[0];
  const servers = await ext.getServers(ep.id);
  assert.equal(servers.error, undefined, servers.message);
  assert.ok(servers.length >= 1, 'at least one usable source');
  assert.equal(servers.length, new Set(servers.map((s: any) => s.id)).size, 'servers are unique');
  assert.ok(servers.every((s: any) => !/&error/.test(s.id)), 'no dead fallbacks offered');
  for (const s of servers) {
    const stream = await ext.getStream(s.id);
    assert.equal(stream.error, undefined, stream.message);
    assert.equal(stream.type, 'mp4', 'this source is plain MP4 (no DRM/m3u8)');
    assert.match(stream.url, /^https:\/\/[a-z]{2}\.animeheaven\.me\/video\.mp4\?[0-9a-f&]+$/);
  }
});

test('live: the stream url is fetchable, seeks, and is a real episode (not a stub)', async () => {
  const show = await overlordShow();
  const servers = await ext.getServers(show.id + ':1');
  assert.equal(servers.error, undefined, servers.message);
  const stream = await ext.getStream(servers[0].id);
  assert.equal(stream.error, undefined, stream.message);

  // the headers the extension returns ride along, exactly as the resolver
  // sends them (the CDN does not require them, but this is the real path)
  const headers = {
    'User-Agent': 'Mozilla/5.0',
    Range: 'bytes=0-65535',
    ...(stream.headers || {})
  };
  const res = await fetch(stream.url, { headers });
  assert.equal(res.status, 206, 'seeking (Range -> 206) must work for resume to work');
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  const total = Number((res.headers.get('content-range') || '').split('/')[1]);
  assert.ok(Number.isFinite(total) && total > 5_000_000, 'episode file must be megabytes, not a stub');
  const first = new Uint8Array(await res.arrayBuffer());
  // ftyp box near the start: proof it is an MP4 and not an HTML error page
  const head = Buffer.from(first.slice(4, 12)).toString('latin1');
  assert.ok(head.includes('ftyp'), 'stream must be an MP4, saw header ' + JSON.stringify(head));
});

test('live: mid-file seek works (resume deep into an episode)', async () => {
  const show = await overlordShow();
  const servers = await ext.getServers(show.id + ':1');
  assert.equal(servers.error, undefined, servers.message);
  const stream = await ext.getStream(servers[0].id);
  assert.equal(stream.error, undefined, stream.message);
  const res = await fetch(stream.url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Range: 'bytes=2000000-2004095' }
  });
  assert.equal(res.status, 206);
  assert.equal((await res.arrayBuffer()).byteLength, 4096);
});

test('live: a bogus episode id fails cleanly (never throws)', async () => {
  const servers = await ext.getServers('zzzz9:1');
  assert.equal(servers.error, true, 'unknown show should report an error');
  assert.ok(typeof servers.message === 'string' && servers.message.length > 0);
});
