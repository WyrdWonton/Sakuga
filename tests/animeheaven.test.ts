/**
 * AnimeHeaven extension test — OFFLINE.
 *
 * The site changes its episode playback keys and rotates the CDN host of its
 * second player source on every request, so a live-network test would be a
 * flaky parser test. This file drives the extension through real page markup
 * (verbatim slices of animeheaven.me saved under tests/fixtures/animeheaven)
 * with global fetch stubbed, and asserts the parsing/id/stream wiring plus
 * every error path. The live behaviour is covered separately by
 * tests/live/animeheaven.live.ts (npm run test:live).
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadExtensions } from '../core/extensions/loader';

const FIX = path.join(__dirname, 'fixtures', 'animeheaven');
const EXT = path.join(__dirname, '..', 'extensions', 'animeheaven', 'index.js');
const nodeRequire = createRequire(__filename);

function fixture(name: string): string {
  return fs.readFileSync(path.join(FIX, name), 'utf8');
}

type Call = { url: string; cookie?: string; referer?: string };

let ext: any;
let calls: Call[];
let realFetch: typeof globalThis.fetch;

function loadExt() {
  // A FRESH instance per test. The extension caches gate pages and episode
  // keys at module scope, and a plain import would reuse them (query strings
  // do not defeat the CommonJS cache), which would make the caching and
  // network-failure tests meaningless.
  delete nodeRequire.cache[nodeRequire.resolve(EXT)];
  return nodeRequire(EXT);
}

function stubFetch(pages: Record<string, () => string>) {
  globalThis.fetch = (async (url: any, init: any) => {
    const u = String(url);
    const headers: Record<string, string> = { ...((init && init.headers) || {}) };
    calls.push({
      url: u,
      cookie: headers['Cookie'] || headers['cookie'],
      referer: headers['Referer'] || headers['referer']
    });
    for (const key of Object.keys(pages)) {
      if (u.includes(key)) {
        return {
          ok: true,
          status: 200,
          text: async () => pages[key](),
          json: async () => JSON.parse(pages[key]())
        } as any;
      }
    }
    return { ok: false, status: 404, text: async () => '' } as any;
  }) as any;
}

beforeEach(() => {
  realFetch = globalThis.fetch;
  calls = [];
  ext = loadExt();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const PAGES = {
  search: () => fixture('search.html'),
  latest: () => fixture('latest.html'),
  'anime.php': () => fixture('details.html'),
  'gate.php': () => fixture('gate.html'),
  decoy: () => fixture('gate-with-comment.html')
};

test('metadata and required methods exist', () => {
  assert.equal(ext.metadata.id, 'animeheaven');
  assert.ok(ext.metadata.name.length > 0);
  assert.ok(ext.metadata.baseUrl.startsWith('https://'));
  for (const m of ['search', 'getDetails', 'getEpisodes', 'getServers', 'getStream', 'getLatest']) {
    assert.equal(typeof ext[m], 'function', m + ' must be implemented');
  }
});

test('search parses the result cards (id, absolute cover, url)', async () => {
  stubFetch({ 'search.php': PAGES.search });
  const hits = await ext.search('overlord', 1);
  assert.equal(hits.error, undefined, hits.message);
  assert.equal(hits.length, 5, 'fixture holds five result cards');
  const first = hits[0];
  assert.equal(first.id, '9236m');
  assert.equal(first.title, 'Overlord');
  assert.equal(first.url, 'https://animeheaven.me/anime.php?9236m');
  assert.equal(first.cover, 'https://animeheaven.me/image.php?vxcws');
  // movie titles keep their full name
  assert.ok(hits.some((h: any) => /Overlord Movie/.test(h.title)));
  // search.php is single-page: nothing past page 1
  assert.deepEqual(await ext.search('overlord', 2), []);
});

test('search with no query returns [] without touching the network', async () => {
  stubFetch({});
  assert.deepEqual(await ext.search('   ', 1), []);
  assert.equal(calls.length, 0);
});

test('getLatest parses the New Episodes feed and dedupes shows', async () => {
  stubFetch({ 'new.php': PAGES.latest });
  const items = await ext.getLatest(1);
  assert.equal(items.error, undefined, items.message);
  assert.ok(items.length >= 3);
  assert.equal(new Set(items.map((i: any) => i.id)).size, items.length, 'ids must be unique');
  assert.equal(items[0].id, 'usmn1');
  assert.ok(items[0].cover.startsWith('https://animeheaven.me/image.php?'));
  assert.deepEqual(await ext.getLatest(2), []);
});

test('getDetails returns title, synopsis, cover, genres and a derived status', async () => {
  stubFetch({ 'anime.php': PAGES['anime.php'] });
  const d = await ext.getDetails('9236m');
  assert.equal(d.error, undefined, d.message);
  assert.equal(d.title, 'Overlord');
  assert.ok(d.description.length > 80, 'synopsis expected');
  assert.ok(!/<[a-z]/.test(d.description), 'synopsis must be plain text');
  assert.ok(d.cover.startsWith('https://animeheaven.me/image.php?'));
  assert.ok(d.genres.includes('Action') && d.genres.includes('Adventure'));
  assert.deepEqual(new Set(d.genres).size, d.genres.length, 'genres must be unique');
  assert.ok(['airing', 'completed', 'unknown'].includes(d.status));
});

test('getEpisodes lists every playable episode, numbered ascending, gaps kept', async () => {
  stubFetch({ 'anime.php': PAGES['anime.php'] });
  const eps = await ext.getEpisodes('9236m');
  assert.equal(eps.error, undefined, eps.message);
  assert.equal(eps.length, 13, 'the show page lists 13 playable episodes');
  assert.deepEqual(eps.map((e: any) => e.number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.equal(eps[0].id, '9236m:1', 'episode id is <showId>:<number>');
  assert.ok(eps.every((e: any) => typeof e.title === 'string' && e.title.length > 0));
});

test('episode ids never embed the rotating playback key', async () => {
  stubFetch({ 'anime.php': PAGES['anime.php'] });
  const eps = await ext.getEpisodes('9236m');
  assert.ok(eps.every((e: any) => !/[0-9a-f]{32}/.test(e.id)), 'keys must not leak into ids');
});

test('getServers offers the player sources and skips the dead &error fallbacks', async () => {
  stubFetch({ 'anime.php': PAGES['anime.php'], 'gate.php': PAGES['gate.php'] });
  const servers = await ext.getServers('9236m:1');
  assert.equal(servers.error, undefined, servers.message);
  // this gate page repeats one usable url and adds two &error fallbacks
  assert.equal(servers.length, 1, 'only the usable source is offered');
  assert.ok(servers.every((s: any) => !/&error/.test(s.id)), 'no dead fallbacks offered');
  assert.equal(JSON.parse(servers[0].id).i, 0);
  // the gate request carries the cookie the site's own handler would set
  const gate = calls.find((c) => c.url.includes('gate.php'));
  assert.ok(gate && /key=[0-9a-f]{32}/.test(gate.cookie || ''), 'gate needs the key cookie');
});

test('the commented-out decoy CDN in a gate page is never offered or played', async () => {
  stubFetch({ 'anime.php': PAGES['anime.php'], 'gate.php': PAGES.decoy });
  // this real page carries a commented <source> for a decoy host that serves
  // an 88 KB stub file, then the <video> chain: co (the episode), ct&error,
  // ck&error2 and a duplicate co
  const servers = await ext.getServers('9236m:1');
  assert.equal(servers.error, undefined, servers.message);
  assert.equal(servers.length, 1, 'decoy and error sources are dropped');
  const stream = await ext.getStream(servers[0].id);
  assert.equal(stream.error, undefined, stream.message);
  assert.ok(!stream.url.includes('ax.animeheaven.me'), 'decoy host is never played');
  assert.ok(stream.url.includes('co.animeheaven.me'), 'the real episode CDN is played');
  assert.equal(stream.type, 'mp4');
  // one gate fetch serves both the listing and the playback
  assert.equal(calls.filter((c) => c.url.includes('gate.php')).length, 1);
});

test('getStream returns the chosen source as a plain mp4 and reuses the gate page', async () => {
  stubFetch({ 'anime.php': PAGES['anime.php'], 'gate.php': PAGES['gate.php'] });
  const servers = await ext.getServers('9236m:7');
  const a = await ext.getStream(servers[0].id);
  assert.equal(a.error, undefined, a.message);
  assert.equal(a.type, 'mp4');
  assert.ok(a.url.startsWith('https://') && a.url.includes('video.mp4'));
  // the site's own player headers ride along (verified harmless, useful if the
  // CDN ever starts checking)
  assert.equal(a.headers.Referer, 'https://animeheaven.me/gate.php');
  assert.equal(a.headers.Origin, 'https://animeheaven.me');
  // cached gate page: exactly one gate fetch for listing + playback
  assert.equal(calls.filter((c) => c.url.includes('gate.php')).length, 1);
});

test('an out-of-range server index falls back to the primary source instead of failing', async () => {
  stubFetch({ 'anime.php': PAGES['anime.php'], 'gate.php': PAGES['gate.php'] });
  const st = await ext.getStream(JSON.stringify({ a: '9236m', n: 1, i: 9 }));
  assert.equal(st.error, undefined, st.message);
  assert.ok(st.url.includes('video.mp4'));
});

test('unknown episode numbers on a known show produce a clean error', async () => {
  stubFetch({ 'anime.php': PAGES['anime.php'], 'gate.php': PAGES['gate.php'] });
  const servers = await ext.getServers('9236m:999');
  assert.equal(servers.error, true);
  assert.match(servers.message, /not available/i);
});

test('every method returns an error object (never throws) on network failure', async () => {
  globalThis.fetch = (async () => {
    throw new Error('boom');
  }) as any;
  for (const [name, args] of [
    ['search', ['x', 1]],
    ['getLatest', [1]],
    ['getDetails', ['9236m']],
    ['getEpisodes', ['9236m']],
    ['getServers', ['9236m:1']],
    ['getStream', ['{"a":"9236m","n":1,"i":0}']]
  ] as const) {
    const r = await ext[name](...(args as any[]));
    assert.equal(r.error, true, name + ' must return { error: true }');
    assert.ok(typeof r.message === 'string' && r.message.length > 0, name + ' needs a message');
    assert.ok(r.message.includes(name), name + ' message should name the method');
  }
});

test('malformed ids are rejected without a network call', async () => {
  stubFetch({});
  for (const bad of ['', 'not-json', 'a:b:c', '9236m:x']) {
    const r = await ext.getServers(bad);
    assert.equal(r.error, true, 'getServers(' + bad + ') should fail');
  }
  assert.equal(calls.length, 0, 'validation must happen before fetching');
  const s = await ext.getStream('nonsense');
  assert.equal(s.error, true);
});

test('a show page with no episode anchors reports "no episodes" instead of an empty list', async () => {
  stubFetch({ 'anime.php': () => "<div class='info bc1'>nothing playable here</div>" });
  const eps = await ext.getEpisodes('9236m');
  assert.equal(eps.error, true);
  assert.match(eps.message, /no episodes/i);
});

test('the shipped registry lists animeheaven as an enabled source', () => {
  const reg = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'extensions', 'registry.json'), 'utf8')
  );
  const entry = reg.extensions.find((e: any) => e.folder === 'animeheaven');
  assert.ok(entry, 'animeheaven must be in extensions/registry.json');
  assert.equal(entry.enabled, true);
});

test('the extension loads through the real loader (no syntax/deps problems)', () => {
  const report = loadExtensions(path.join(__dirname, '..', 'extensions'), 30000);
  const ids = report.loaded.map((e: any) => e.metadata.id);
  assert.ok(ids.includes('animeheaven'), 'loader failures: ' + JSON.stringify(report.failures));
});
