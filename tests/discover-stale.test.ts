/**
 * (stale-while-error) after the provider migration: when a live
 * Discover fetch fails, the last copy saved on disk is served, tagged with the
 * moment it was fetched. All fetches are injected; nothing touches the network.
 *
 * The rows saved by an earlier version are `{ entries, via }` under `v3:` keys. A row this
 * code did not write is refused rather than relabelled — see the last test.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import {
  genreAnimeCacheKey,
  genresCacheKey,
  scheduleCacheKey,
  seasonCacheKey,
  topCacheKey
} from '../core/anilist/discover';
import {
  clearAnilistDiscoverCache,
  genreAnimeVia,
  genresVia,
  getMalAnime,
  recommendationsVia,
  relationsVia,
  scheduleVia,
  seasonVia,
  topVia,
  trailerVia
} from '../core/mal/discover';
import { malCacheGetStale, malCacheSet } from '../core/mal/cache';
import { withStaleFallback } from '../core/net/discover-cache';
import type { GenreEntry, ScheduleEntry, TopAnimeEntry } from '../shared/ipc';
import { CLIENT_ID, chainStub, fixture, officialList, OFFICIAL_FRIMEREN,
  singlePage
} from './discover-stub';
import { resetProviderBreaker } from '../core/net/provider-health';

function fresh(): void {
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-stale-'));
  db.openDb(dir);
  clearAnilistDiscoverCache();
  resetProviderBreaker();
}

/** Make a cache row older than the 7-day TTL without rewriting its shape. */
function age(key: string, ms: number): void {
  db.getDb()
    .prepare('UPDATE mal_cache SET fetched_at = ? WHERE key = ?')
    .run(Date.now() - ms, key);
}

const ok = (name: string) => ({ status: 200, body: fixture(name) });

test('withStaleFallback: a fresh answer wins and is tagged as fresh', async () => {
  fresh();
  malCacheSet('k1', { entries: ['old'], via: 'anilist' });
  const res = await withStaleFallback<string>('k1', async () => ({
    entries: ['new'],
    via: 'mal'
  }));
  assert.deepEqual(res, { entries: ['new'], via: 'mal', savedAt: null });
});

test('withStaleFallback: no live answer and no saved copy is null, not an empty list', async () => {
  fresh();
  assert.equal(
    await withStaleFallback<string>('missing', async () => null),
    null,
    'the UI has to be able to tell "nothing" apart from "empty"'
  );
});

test('withStaleFallback: an EXPIRED copy is served, tagged with when it was fetched', async () => {
  fresh();
  malCacheSet('k2', { entries: ['saved'], via: 'anilist' });
  age('k2', 8 * 24 * 60 * 60 * 1000); // past the 7-day TTL
  const before = Date.now();
  const res = await withStaleFallback<string>('k2', async () => null);
  assert.ok(res, 'expected the stale copy');
  assert.deepEqual(res.entries, ['saved']);
  assert.ok(res.savedAt !== null);
  assert.ok(res.savedAt < before, 'savedAt is when the copy was fetched');
  assert.ok(Date.now() - res.savedAt > 7 * 24 * 60 * 60 * 1000);
});

test('a successful chain mirrors what it showed into mal_cache, labelled with its provider', async () => {
  fresh();
  const s = chainStub({
    anilist: (call) => {
      if (/airingSchedules\(/.test(call.query)) return singlePage('discover-schedule.json');
      if (/GenreCollection/.test(call.query)) return ok('genres.json');
      if (/genre: \$genre/.test(call.query)) return ok('genre-p1.json');
      if (/season: \$season/.test(call.query)) return ok('discover-season.json');
      return ok('discover-top-popular.json');
    }
  });
  const sched = await scheduleVia(null, s.deps);
  const top = await topVia('popular', 1, null, s.deps);
  const genres = await genresVia(null, s.deps);
  const byGenre = await genreAnimeVia('Action', 2, null, s.deps);
  const season = await seasonVia('fall', 2026, null, s.deps);
  for (const [name, got] of [
    ['schedule', sched],
    ['top', top],
    ['genres', genres],
    ['genreAnime', byGenre],
    ['season', season]
  ] as const) {
    assert.ok(got, `${name} answered`);
    assert.equal(got.savedAt, null, `${name}: live data is not tagged as saved`);
  }
  const rows = {
    schedule: malCacheGetStale<{ entries: ScheduleEntry[]; via: string }>(scheduleCacheKey()),
    top: malCacheGetStale<{ entries: TopAnimeEntry[]; via: string }>(topCacheKey('popular', 1)),
    genres: malCacheGetStale<{ entries: GenreEntry[]; via: string }>(genresCacheKey()),
    genreAnime: malCacheGetStale<{ entries: TopAnimeEntry[]; via: string }>(
      genreAnimeCacheKey('Action', 2)
    ),
    season: malCacheGetStale<{ entries: unknown[]; via: string }>(seasonCacheKey())
  };
  assert.ok(rows.schedule, 'a schedule row exists to fall back on');
  assert.equal(rows.schedule.value.entries.length, sched!.entries.length);
  assert.equal(rows.schedule.value.via, 'anilist');
  assert.equal(rows.top.value.entries.length, top!.entries.length);
  assert.equal(rows.genres.value.entries.length, genres!.entries.length);
  assert.equal(rows.genreAnime.value.entries.length, byGenre!.entries.length);
  assert.equal(rows.season.value.entries.length, season!.entries.length);
});

test('a live failure serves the saved schedule, tagged, and the row survives the read', async () => {
  fresh();
  const up = chainStub({ anilist: singlePage('discover-schedule.json') });
  const first = await scheduleVia(null, up.deps);
  assert.ok(first && first.entries.length > 0);
  const count = first!.entries.length;

  age(scheduleCacheKey(), 8 * 24 * 60 * 60 * 1000);
  // The schedule pane also keeps an in-memory hour copy; dropping it is what
  // makes this the "the app restarted and the provider is down" case.
  clearAnilistDiscoverCache();
  const down = chainStub(); // AniList 503; no Client ID, so nothing else to ask
  const res = await scheduleVia(null, down.deps);
  assert.ok(res, 'the pane still shows something');
  assert.equal(res.entries.length, count);
  assert.equal(res.via, 'anilist', 'the copy keeps the provider that produced it');
  assert.ok(res.savedAt !== null && res.savedAt > 0, 'the copy is labelled with its age');
  assert.ok(
    malCacheGetStale<ScheduleEntry[]>(scheduleCacheKey()),
    'reading a saved copy never deletes it'
  );
});

test('the saved copy of a top list keeps its rank numbers, so the grid does not renumber them', async () => {
  fresh();
  const up = chainStub({ anilist: ok('discover-top-upcoming.json') });
  const live = await topVia('upcoming', 1, null, up.deps);
  assert.ok(live && live.entries.length > 0);
  age(topCacheKey('upcoming', 1), 8 * 24 * 60 * 60 * 1000);
  const stale = await topVia('upcoming', 1, null, chainStub().deps);
  assert.deepEqual(
    stale!.entries.map((e) => e.ranked),
    live!.entries.map((e) => e.ranked)
  );
  assert.ok(stale!.entries.every((e) => typeof e.ranked === 'number'));
});

test('the Details pane keeps relations, recommendations and its trailer through an outage', async () => {
  fresh();
  const up = chainStub({
    anilist: (call) => {
      if (/relations\s*\{/.test(call.query)) return ok('media-relations.json');
      if (/recommendations\(/.test(call.query)) return ok('media-recommendations.json');
      return ok('media-trailer.json');
    }
  });
  const rel = await relationsVia({ anilistId: 5114 }, up.deps);
  const rec = await recommendationsVia({ anilistId: 19603 }, up.deps);
  const trailer = await trailerVia({ anilistId: 9253 }, up.deps);
  assert.ok(rel!.entries.length > 0 && rec!.entries.length > 0 && typeof trailer === 'string');

  const down = chainStub();
  // Detail sections have their own cache keys and TTL: inside the window the
  // pane does not re-ask at all, so an outage changes nothing on screen. The
  // `via` tag comes from the saved row, so the provider chip stays honest.
  const relAgain = await relationsVia({ anilistId: 5114 }, down.deps);
  assert.ok(relAgain, 'the saved relations list is served');
  assert.deepEqual(relAgain!.entries.map((e) => e.title), rel!.entries.map((e) => e.title));
  const recAgain = await recommendationsVia({ anilistId: 19603 }, down.deps);
  assert.ok(recAgain && recAgain.entries.length > 0);
  const trailerAgain = await trailerVia({ anilistId: 9253 }, down.deps);
  assert.equal(trailerAgain, trailer, 'a saved trailer url is still a trailer url');
});

test('a details row saved by AniList survives an outage and keeps its MAL id for the library', async () => {
  fresh();
  const up = chainStub({ anilist: ok('media-detail.json') });
  const first = await getMalAnime(9253, null, up.deps);
  assert.ok(first);
  assert.equal(first.malId, 9253);
  const down = chainStub();
  const again = await getMalAnime(9253, null, down.deps);
  assert.ok(again, 'the Details pane opens during an outage');
  assert.equal(again.title, first.title);
  assert.equal(again.malId, 9253);
});

test('a row this code did not write is refused rather than relabelled', async () => {
  fresh();
  // Shapes that existed before an earlier version wrote {entries, via}: a bare array, and
  // a tagged row from a provider that no longer exists. Serving either as
  // AniList data would render cards the app cannot account for.
  malCacheSet(topCacheKey('popular', 1), [
    { mal_id: 1, title: 'Bare array row', images: {} }
  ] as unknown as never);
  assert.equal(await topVia('popular', 1, null, chainStub().deps), null);

  db.getDb()
    .prepare('DELETE FROM mal_cache WHERE key = ?')
    .run(topCacheKey('popular', 1));
  malCacheSet(topCacheKey('popular', 1), {
    entries: [{ malId: 1, title: 'Foreign provider row' }],
    via: 'other-provider'
  } as unknown as never);
  const got = await topVia('popular', 1, null, chainStub().deps);
  assert.equal(got, null, 'a row with an unknown provider is not silently relabelled');
});

test('a saved official-API row keeps saying mal after the fallback', async () => {
  fresh();
  const s = chainStub({ mal: officialList(OFFICIAL_FRIMEREN) });
  const live = await seasonVia('fall', 2026, CLIENT_ID, s.deps);
  assert.equal(live!.via, 'mal');
  age(seasonCacheKey(), 8 * 24 * 60 * 60 * 1000);
  const stale = await seasonVia('fall', 2026, CLIENT_ID, chainStub().deps);
  assert.equal(stale!.via, 'mal');
  assert.ok(stale!.savedAt !== null);
  assert.equal(stale!.entries[0].malId, 50363);
  assert.equal(stale!.entries[0].anilistId, null, 'a MAL copy gains no AniList id with age');
});
