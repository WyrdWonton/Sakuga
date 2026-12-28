/**
 * Cache separation between providers (offline, temp data dir).
 *
 * A row written by one provider must never be served as another provider's
 * shape. Rows written before an earlier version already live in users' `mal_cache` tables
 * under the unversioned keys, so the AniList layer writes `v3:`-namespaced
 * keys and the old rows stay untouched until their own TTL drops them.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { MAL_CACHE_TTL_MS, malCacheGet, malCacheGetStale, malCacheSet } from '../core/mal/cache';
import {
  genreAnimeCacheKey,
  genresCacheKey,
  scheduleCacheKey,
  seasonCacheKey,
  topCacheKey,
  clearAnilistDiscoverCache,
  getAnimeByGenre,
  getGenres,
  getSchedule,
  getSeasonAnime,
  getTopAnime
} from '../core/anilist/discover';
import { normPage, withStaleFallback } from '../core/net/discover-cache';
import { anilistStub, fixture } from './anilist-stub';
import type { AnimeMeta } from '../shared/mal';

function fresh(): void {
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-keys-'));
  db.openDb(dir);
  clearAnilistDiscoverCache();
}

/** Key spellings used before an earlier version (no namespace, no AniList-shaped rows). */
const legacyKeys = {
  season: 'seasonNow',
  schedule: 'schedule',
  topPopular1: 'top:popular:1',
  topAiring2: 'top:airing:2',
  genres: 'genres',
  genreAnime1: 'genreAnime:1:1'
};

/** A row shaped like the older payload (provider-flavoured entries). */
const legacyRow = {
  entries: [{ mal_id: 123, title: 'Old Saved Row', images: { jpg: { image_url: 'x' } } }],
  via: 'other'
};

test('AniList keys are namespaced and never collide with the older keys', () => {
  const newKeys = [
    seasonCacheKey(),
    scheduleCacheKey(),
    topCacheKey('popular', 1),
    topCacheKey('airing', 2),
    genresCacheKey(),
    genreAnimeCacheKey('Action', 1)
  ];
  const oldKeys = Object.values(legacyKeys);
  assert.equal(new Set(newKeys).size, newKeys.length, 'one key per kind/page/genre');
  for (const k of newKeys) assert.match(k, /^v3:/, `${k} is namespaced`);
  for (const k of oldKeys) assert.doesNotMatch(k, /^v3:/, `${k} is a legacy key`);
  assert.equal(newKeys.filter((k) => oldKeys.includes(k)).length, 0, 'no overlap');
  assert.ok(genreAnimeCacheKey('Action', 1) !== genreAnimeCacheKey('Drama', 1));
  assert.ok(genreAnimeCacheKey('Action', 1) !== genreAnimeCacheKey('Action', 2));
});

test('page arguments are normalised into the key, so junk pages cannot fork the cache', () => {
  assert.equal(normPage(0), 1);
  assert.equal(normPage(-4), 1);
  assert.equal(normPage(Number.NaN), 1);
  assert.equal(normPage(2.5), 1);
  assert.equal(topCacheKey('popular', 0), topCacheKey('popular', 1));
  assert.equal(topCacheKey('popular', -1), topCacheKey('popular', 1));
  assert.equal(genreAnimeCacheKey('Action', 0), genreAnimeCacheKey('Action', 1));
  // the title-language segment sits between the kind and the page;
  // the default pref keeps it 'romaji'.
  assert.equal(topCacheKey('popular', 3), 'v3:top:popular:romaji:3');
});

test('a legacy row is never served as an AniList row', async () => {
  fresh();
  for (const k of Object.values(legacyKeys)) malCacheSet(k, legacyRow);

  const s = anilistStub((call) => {
    if (/season: \$season/.test(call.query)) return { status: 200, body: fixture('discover-season.json') };
    if (/airingSchedules\(/.test(call.query)) return { status: 200, body: fixture('discover-schedule.json') };
    if (/GenreCollection/.test(call.query)) return { status: 200, body: fixture('genres.json') };
    return { status: 200, body: fixture('discover-top-popular.json') };
  });

  const season = await getSeasonAnime('fall', 2026, s.deps);
  const top = await getTopAnime('popular', 1, s.deps);
  const genres = await getGenres(s.deps);
  const schedule = await getSchedule(s.deps);
  const genreAnime = await getAnimeByGenre('Action', 1, s.deps);

  for (const list of [season, top, genres, schedule, genreAnime]) {
    assert.ok(list && list.length > 0, 'every pane got fresh AniList data');
    assert.ok(
      !JSON.stringify(list).includes('Old Saved Row'),
      'a legacy row leaked into an AniList list'
    );
  }
  // the legacy rows are still there, untouched, under their own keys
  for (const k of Object.values(legacyKeys)) {
    assert.deepEqual(malCacheGet(k), legacyRow, `${k} must survive untouched`);
  }
  // and the AniList rows are tagged anilist
  for (const k of [seasonCacheKey(), topCacheKey('popular', 1), genresCacheKey(), scheduleCacheKey(), genreAnimeCacheKey('Action', 1)]) {
    const row = malCacheGet<{ entries: unknown[]; via: string }>(k);
    assert.equal(row!.via, 'anilist', `${k} is tagged`);
    assert.ok(row!.entries.length > 0);
  }
});

test('AniList rows round-trip through the DB without gaining or losing fields', async () => {
  fresh();
  const s = anilistStub({ status: 200, body: fixture('discover-season.json') });
  const live = await getSeasonAnime('fall', 2026, s.deps);
  const stored = malCacheGet<{ entries: AnimeMeta[]; via: string }>(seasonCacheKey())!;
  assert.deepEqual(stored, { entries: live, via: 'anilist' });
  // the AniList shape carries BOTH ids and nothing provider-specific
  for (const e of stored.entries) {
    assert.ok(Object.prototype.hasOwnProperty.call(e, 'anilistId'));
    assert.ok(Object.prototype.hasOwnProperty.call(e, 'malId'));
    assert.ok(!('mal_id' in e) && !('images' in e) && !('media_type' in e), 'no provider-shaped fields');
    assert.equal(typeof e.coverUrl, 'string');
    assert.ok(Array.isArray(e.genres) && Array.isArray(e.altTitles));
  }
});

test('stale-while-error: a failed AniList fetch still shows the last AniList copy', async () => {
  fresh();
  const good = anilistStub({ status: 200, body: fixture('discover-top-popular.json') });
  await getTopAnime('popular', 1, good.deps);

  const dead = anilistStub({ status: 503, body: { data: null } });
  const one = await withStaleFallback(topCacheKey('popular', 1), () =>
    getTopAnime('popular', 1, dead.deps).then((entries) => (entries === null ? null : { entries, via: 'anilist' as const }))
  );
  assert.ok(one, 'the saved copy is served instead of a dead pane');
  assert.equal(one!.via, 'anilist', 'labelled with the provider that saved it');
  assert.ok(one!.savedAt && one!.savedAt <= Date.now(), 'and with the moment it was fetched');
  assert.equal(one!.entries.length, 10);

  // a row that is not a tagged { entries, via } pair is refused, never
  // relabelled as some provider's fresh-looking list
  malCacheSet('v3:top:airing:1', [{ mal_id: 1, title: 'shapeless row' }]);
  const two = await withStaleFallback('v3:top:airing:1', () =>
    getTopAnime('airing', 1, dead.deps).then((entries) => (entries === null ? null : { entries, via: 'anilist' as const }))
  );
  assert.equal(two, null, 'a shapeless row is not served as if AniList produced it');

  // nothing cached and nothing live => null, never an empty list pretending to be data
  const three = await withStaleFallback('v3:top:upcoming:1', () =>
    getTopAnime('upcoming', 1, dead.deps).then((entries) => (entries === null ? null : { entries, via: 'anilist' as const }))
  );
  assert.equal(three, null);
});

test('an expired AniList row is not served as fresh data (TTL unchanged)', async () => {
  fresh();
  const key = topCacheKey('popular', 1);
  const body = fixture('discover-top-popular.json');
  const s = anilistStub({ status: 200, body });
  await getTopAnime('popular', 1, s.deps);
  // age the row past the TTL without touching the TTL constant
  getDbAgeRow(key, MAL_CACHE_TTL_MS + 60_000);
  // the stale reader still sees it (a failed live fetch may still show an
  // expired copy, labelled with when it was fetched) ...
  const stale = malCacheGetStale(key);
  assert.ok(stale, 'the stale reader still sees an expired row');
  assert.equal((stale!.value as { via: string }).via, 'anilist');
  // ... while the fresh reader refuses it, so an expired row is never shown as live
  assert.equal(malCacheGet(key), null, 'malCacheGet refuses an expired row');
  const again = await getTopAnime('popular', 1, s.deps);
  assert.equal(s.calls.length, 2, 'an expired row means a real request, not a cached list');
  assert.equal(again!.length, 10);
});

function getDbAgeRow(key: string, ageMs: number): void {
  db.getDb().prepare('UPDATE mal_cache SET fetched_at = ? WHERE key = ?').run(Date.now() - ageMs, key);
}
