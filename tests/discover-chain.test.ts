/**
 * the provider CHAIN, offline.
 *
 * What is decided here is not what AniList or the official API returns (the
 * layer tests assert that) but the ORDER and the HONESTY of the fallback:
 *
 *  - AniList is asked first for every section, and when it answers the
 *    official API is never contacted at all;
 *  - the official API is only ever contacted with a sanitized Client ID, and
 *    only for the sections it actually has an endpoint for;
 *  - rows are labelled with the provider that produced them, and a section
 *    that falls back says so (`via: 'mal'`);
 *  - a failure writes nothing, so the next attempt asks again;
 *  - the provider breaker, when a hard network failure marks AniList down,
 *    stops the app from opening a single extra socket to it.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import type { ChainDeps } from '../core/mal/discover';
import { malCacheGet } from '../core/mal/cache';
import { isOpen, resetProviderBreaker } from '../core/net/provider-health';
import {
  clearAnilistDiscoverCache,
  genreAnimeCacheKey,
  genresCacheKey,
  scheduleCacheKey,
  seasonCacheKey,
  topCacheKey
} from '../core/anilist/discover';
import {
  detailVia,
  discoverErrorText,
  genreAnimeVia,
  genresVia,
  getMalAnime,
  randomVia,
  recommendationsVia,
  relationsVia,
  scheduleVia,
  searchMalAnimes,
  seasonVia,
  topVia,
  trailerVia
} from '../core/mal/discover';
import {
  CLIENT_ID,
  OFFICIAL_ALL_BAD,
  OFFICIAL_FRIMEREN,
  OFFICIAL_NO_BROADCAST,
  chainStub,
  officialList,
  type Respond
} from './discover-stub';
import { fixture, singlePage } from './anilist-stub';

function fresh(): void {
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-chain-'));
  db.openDb(dir);
  clearAnilistDiscoverCache();
  resetProviderBreaker();
}

const ok = (name: string) => ({ status: 200, body: fixture(name) });

/** AniList answers everything, from its real captured payloads. */
const ALL_GOOD: Respond = (call) => {
  if (/airingSchedules\(/.test(call.query)) return singlePage('discover-schedule.json');
  if (/GenreCollection/.test(call.query)) return ok('genres.json');
  if (/genre: \$genre/.test(call.query)) return ok('genre-p1.json');
  if (/search: \$search/.test(call.query)) return ok('search.json');
  if (/season: \$season/.test(call.query)) return ok('discover-season.json');
  if (/studios \{/.test(call.query)) return ok('media-detail.json');
  if (/relations\s*\{/.test(call.query)) return ok('media-relations.json');
  if (/recommendations\(/.test(call.query)) return ok('media-recommendations.json');
  if (/trailer\s*\{/.test(call.query)) return ok('media-trailer.json');
  if (/^\s*Media\(id: \$id, type: ANIME\)/m.test(call.query)) return ok('random-id.json');
  return ok('discover-top-popular.json');
};

/** The official answer every section-fallback test uses. */
const MAL_OK = officialList(OFFICIAL_FRIMEREN, OFFICIAL_NO_BROADCAST);

// ---------------------------------------------------------------------------
// Order: AniList first, and nothing else when it answers
// ---------------------------------------------------------------------------

test('every pane takes AniList first, and the official API is never contacted (even with a Client ID)', async () => {
  fresh();
  const s = chainStub({ anilist: ALL_GOOD, mal: MAL_OK });
  const checks: Array<[string, () => Promise<unknown>]> = [
    ['season', () => seasonVia('fall', 2026, CLIENT_ID, s.deps)],
    ['schedule', () => scheduleVia(CLIENT_ID, s.deps)],
    ['top', () => topVia('popular', 1, CLIENT_ID, s.deps)],
    ['genreAnime', () => genreAnimeVia('Action', 1, CLIENT_ID, s.deps)],
    ['genres', () => genresVia(CLIENT_ID, s.deps)],
    ['random', () => randomVia(null, null, CLIENT_ID, s.deps)],
    ['relations', () => relationsVia({ anilistId: 5114 }, s.deps)],
    ['recommendations', () => recommendationsVia({ anilistId: 19603 }, s.deps)],
    ['trailer', () => trailerVia({ anilistId: 9253 }, s.deps)],
    ['detail', () => detailVia({ anilistId: 9253 }, CLIENT_ID, s.deps)],
    ['search', () => searchMalAnimes('one piece', CLIENT_ID, s.deps)]
  ];
  for (const [name, run] of checks) {
    const got = await run();
    assert.ok(got !== null, `${name}: AniList answered, so the chain answered`);
    if (got && typeof got === 'object' && 'via' in got)
      assert.equal((got as { via: string }).via, 'anilist', `${name}: labelled anilist`);
  }
  assert.equal(s.malCalls.length, 0, 'the official API stayed untouched');
  assert.ok(s.anilistCalls.length >= checks.length, 'each pane did ask AniList');
});

test('the schedule and genre lists are asked once per visit at most, never per weekday', async () => {
  fresh();
  const s = chainStub({
    anilist: (call) => {
      if (/airingSchedules\(/.test(call.query)) return singlePage('discover-schedule.json');
      if (/GenreCollection/.test(call.query)) return ok('genres.json');
      return ok('discover-top-popular.json');
    }
  });
  const a = await scheduleVia(null, s.deps);
  const b = await scheduleVia(null, s.deps);
  const g1 = await genresVia(null, s.deps);
  const g2 = await genresVia(null, s.deps);
  assert.deepEqual(b!.entries, a!.entries);
  assert.deepEqual(g2!.entries, g1!.entries);
  assert.equal(
    s.anilistCalls.filter((c) => /airingSchedules\(/.test(c.query)).length,
    1,
    'one schedule request for the whole seven-day grid'
  );
  assert.equal(
    s.anilistCalls.filter((c) => /GenreCollection/.test(c.query)).length,
    1,
    'the genre chips are read from the copy kept in memory between visits'
  );
});

test('a season pane visit is ONE request, and the row it leaves behind is the row it showed', async () => {
  fresh();
  const s = chainStub({ anilist: ALL_GOOD });
  const first = await seasonVia('fall', 2026, CLIENT_ID, s.deps);
  const afterFirst = s.anilistCalls.length;
  const again = await seasonVia('fall', 2026, CLIENT_ID, s.deps);
  assert.equal(afterFirst, 1, 'one season = one GraphQL call (the old mirror needed several)');
  assert.equal(s.anilistCalls.length, afterFirst + 1, 'a visit re-asks once, never per page');
  assert.deepEqual(again!.entries, first!.entries);
  assert.equal(again!.via, 'anilist');
  assert.equal(again!.savedAt, null, 'a fresh row is not labelled as a saved copy');
  const row = malCacheGet<{ entries: unknown[]; via: string }>(seasonCacheKey());
  assert.deepEqual(row!.entries, first!.entries, 'the saved copy can back up the next failure');
});

// ---------------------------------------------------------------------------
// AniList down: what the chain is allowed to do next
// ---------------------------------------------------------------------------

test('AniList down + no Client ID: nothing else exists, and the official API is asked zero times', async () => {
  fresh();
  const s = chainStub(); // default responder: 503 on every call
  const runs: Array<[string, () => Promise<unknown>]> = [
    ['season', () => seasonVia('winter', 2026, null, s.deps)],
    ['schedule', () => scheduleVia(null, s.deps)],
    ['top', () => topVia('airing', 1, null, s.deps)],
    ['genreAnime', () => genreAnimeVia('Action', 1, null, s.deps)],
    ['genres', () => genresVia(null, s.deps)],
    ['random', () => randomVia(null, null, null, s.deps)],
    ['detail', () => detailVia({ malId: 50363 }, null, s.deps)],
    ['relations', () => relationsVia({ malId: 50363 }, s.deps)],
    ['search', () => searchMalAnimes('frieren', null, s.deps)]
  ];
  for (const [name, run] of runs) {
    const got = await run();
    const empty =
      got === null ||
      (got && typeof got === 'object' && 'animes' in got && (got as { animes: unknown[] }).animes.length === 0);
    assert.ok(empty, `${name}: no provider, no data — null, never an empty list pretending`);
  }
  assert.equal(s.malCalls.length, 0, 'the official API needs credentials the user never set');
});

test('AniList down + Client ID: the season pane falls back to the official list, labelled mal', async () => {
  fresh();
  const s = chainStub({ mal: MAL_OK });
  const got = await seasonVia('fall', 2026, CLIENT_ID, s.deps);
  assert.ok(got);
  assert.equal(got.via, 'mal');
  assert.equal(got.savedAt, null, 'this is a live answer, not a saved copy');
  assert.ok(got.entries.length >= 1);
  assert.equal(got.entries[0].malId, 50363);
  assert.equal(got.entries[0].anilistId, null, 'a MAL row never invents an AniList id');
  assert.ok(got.entries[0].title.length > 0);
  assert.ok(s.malCalls[0].url.includes('/v2/anime/season/2026/fall?fields='));
  assert.equal(s.malCalls[0].clientId, CLIENT_ID);
  // and the fallback answer is what the disk keeps, tagged with its provider
  const row = malCacheGet<{ entries: unknown[]; via: string }>(seasonCacheKey());
  assert.equal(row!.via, 'mal');
});

test('a Client ID that is not 32 hex characters is not a Client ID', async () => {
  fresh();
  const s = chainStub({ mal: MAL_OK });
  const got = await seasonVia('fall', 2026, 'hunter2', s.deps);
  assert.equal(got, null);
  assert.equal(s.malCalls.length, 0, 'the setting is rejected before any request');
});

test('the genre list has no official equivalent: AniList down means the chips come from disk', async () => {
  fresh();
  const s = chainStub({ mal: MAL_OK });
  assert.equal(await genresVia(CLIENT_ID, s.deps), null);
  assert.equal(s.malCalls.length, 0, 'no genre endpoint is guessed at');
  const row = await genresVia(CLIENT_ID, s.deps);
  assert.equal(row, null, 'a failed genre fetch is not cached, so nothing is invented');
});

test('the official ranking is not paged: only page 1 of a top list has a backup', async () => {
  fresh();
  const s = chainStub({ mal: MAL_OK });
  assert.equal(await topVia('popular', 2, CLIENT_ID, s.deps), null);
  assert.equal(s.malCalls.length, 0, 'page 2 is not answered by a page-1 endpoint');
  const p1 = await topVia('popular', 1, CLIENT_ID, s.deps);
  assert.equal(p1!.via, 'mal');
  assert.equal(
    malCacheGet(topCacheKey('popular', 2)),
    null,
    'page 1 is never written under the page 2 key'
  );
});

test('relations, recommendations and the trailer exist on AniList only', async () => {
  fresh();
  const s = chainStub({ mal: MAL_OK });
  assert.equal(await relationsVia({ malId: 50363 }, s.deps), null);
  assert.equal(await recommendationsVia({ malId: 50363 }, s.deps), null);
  assert.equal(await trailerVia({ malId: 50363 }, s.deps), null);
  assert.equal(s.malCalls.length, 0);
});

test('the schedule grid falls back to the official season list, and only titles with a day and time become rows', async () => {
  fresh();
  const s = chainStub({ mal: MAL_OK });
  const got = await scheduleVia(CLIENT_ID, s.deps);
  assert.ok(got);
  assert.equal(got.via, 'mal');
  // OFFICIAL_FRIMEREN has a broadcast block; OFFICIAL_NO_BROADCAST does not.
  assert.equal(got.entries.length, 1);
  assert.equal(got.entries[0].malId, 50363);
  assert.equal(got.entries[0].day, 'friday');
  assert.equal(
    malCacheGet(scheduleCacheKey())!.entries.length,
    1,
    'the row the grid shows is the row that gets saved'
  );
});

test('the official API is asked for a detail lookup only when the reference carries a MAL id', async () => {
  fresh();
  const s = chainStub({ mal: { status: 200, body: OFFICIAL_FRIMEREN } });
  assert.equal(await detailVia({ anilistId: 9253 }, CLIENT_ID, s.deps), null);
  assert.equal(s.malCalls.length, 0, 'an AniList-only id cannot be looked up on MAL');
  const byMal = await detailVia({ malId: 50363 }, CLIENT_ID, s.deps);
  assert.ok(byMal);
  assert.equal(byMal.malId, 50363);
  assert.equal(byMal.anilistId, null);
  assert.ok(s.malCalls[0].url.includes('/v2/anime/50363?fields='));
});

test('a Details lookup that still keys on a MAL id gets a MalAnime with the MAL id it asked for', async () => {
  fresh();
  const s = chainStub({ mal: { status: 200, body: OFFICIAL_FRIMEREN } });
  const row = await getMalAnime(50363, CLIENT_ID, s.deps);
  assert.ok(row);
  assert.equal(row.malId, 50363);
  assert.equal(row.title, "Frieren: Beyond Journey's End");
  assert.equal(await getMalAnime(0, CLIENT_ID, s.deps), null, 'id 0 never reaches a provider');
});

test('a MAL answer with no usable id is dropped, not shown as a blank card', async () => {
  fresh();
  const s = chainStub({ mal: officialList(OFFICIAL_ALL_BAD) });
  assert.equal(await seasonVia('fall', 2026, CLIENT_ID, s.deps), null);
  assert.equal(malCacheGet(seasonCacheKey()), null, 'nothing half-parsed was written');
});

// ---------------------------------------------------------------------------
// Failures must not be remembered as answers
// ---------------------------------------------------------------------------

test('a failed chain writes no cache row: the next attempt asks again and can win', async () => {
  fresh();
  const down = chainStub();
  assert.equal(await topVia('popular', 1, null, down.deps), null);
  assert.equal(malCacheGet(topCacheKey('popular', 1)), null);
  const up = chainStub({ anilist: ok('discover-top-popular.json') });
  const got = await topVia('popular', 1, null, up.deps);
  assert.ok(got);
  assert.equal(got.via, 'anilist');
  assert.ok(got.entries.length > 0);
});

test('an empty answer is a real answer for the UI but is not stored as if it were data', async () => {
  fresh();
  const s = chainStub({
    anilist: { status: 200, body: { data: { Page: { pageInfo: { hasNextPage: false }, media: [] } } } }
  });
  const got = await topVia('popular', 1, null, s.deps);
  assert.ok(got, 'an empty list is not the same as a provider failure');
  assert.equal(got.entries.length, 0);
  const row = malCacheGet(topCacheKey('popular', 1));
  if (row !== null) assert.equal(row.entries.length, 0, 'the saved copy is equally empty');
});

test('the provider breaker: one hard network failure stops AniList being re-asked, and the chain still answers', async () => {
  fresh();
  const s = chainStub({ mal: MAL_OK });
  let anilistAttempts = 0;
  // Only a transport that throws looks like the network failure the breaker is
  // for; a 503 is an answer and must not mark a provider down.
  const deps: ChainDeps = {
    ...s.deps,
    fetchImpl: async () => {
      anilistAttempts += 1;
      throw new Error('socket hang up');
    },
    anilist: { useBreaker: true, backoffMs: 1, sleep: async () => {} }
  };
  const first = await seasonVia('fall', 2026, CLIENT_ID, deps);
  assert.ok(isOpen('anilist'), 'the provider is marked down after a network failure');
  assert.equal(first!.via, 'mal', 'the other provider answers instead, in the same call');
  const attempts = anilistAttempts;
  const again = await seasonVia('fall', 2026, CLIENT_ID, deps);
  assert.equal(
    anilistAttempts,
    attempts,
    'a provider known to be down is skipped: no extra socket, no timeout to wait out'
  );
  assert.equal(again!.via, 'mal');
  assert.deepEqual(again!.entries, first!.entries);
  resetProviderBreaker();
});

// ---------------------------------------------------------------------------
// Error text: what the UI tells the user about the chain that failed
// ---------------------------------------------------------------------------

test('the failure message names what was actually tried', () => {
  assert.match(
    discoverErrorText(false, true),
    /MyAnimeList Client ID in Settings enables an official backup/
  );
  assert.match(discoverErrorText(true, true), /Neither AniList nor the official MyAnimeList API/);
  const only = discoverErrorText(true, false);
  assert.match(only, /no MyAnimeList API equivalent/);
  assert.doesNotMatch(only, /backup/, 'a section with one source promises nothing');
});

// ---------------------------------------------------------------------------
// Search chain (the library "add" box and the global search field)
// ---------------------------------------------------------------------------

test('search: AniList results are kept under the query and re-read on the next keystroke', async () => {
  fresh();
  const s = chainStub({ anilist: ok('search.json'), mal: MAL_OK });
  const first = await searchMalAnimes('Frieren   beyond', CLIENT_ID, s.deps);
  assert.equal(first.source, 'anilist');
  assert.ok(first.animes.length > 0);
  const calls = s.anilistCalls.length;
  const again = await searchMalAnimes('frieren  BEYOND', CLIENT_ID, s.deps);
  assert.equal(s.anilistCalls.length, calls, 'case and spacing do not defeat the cache');
  assert.equal(again.source, 'anilist');
  assert.equal(again.animes.length, first.animes.length);
});

test('search: with AniList silent the official API answers, labelled mal, and the query is shortened first', async () => {
  fresh();
  const s = chainStub({ mal: MAL_OK });
  const got = await searchMalAnimes(
    'frieren beyond journey\u2019s end where the story continues afterwards',
    CLIENT_ID,
    s.deps
  );
  assert.equal(got.source, 'mal');
  assert.equal(got.animes.length, 2);
  assert.ok(got.animes[0].malId === 50363);
  const url = new URL(s.malCalls[0].url);
  const q = url.searchParams.get('q')!;
  assert.ok(q.length < 56, 'the official API 400s on long queries; the chain pre-cuts');
  assert.ok(!url.search.includes(CLIENT_ID));
});

test('search: blank input is not a search', async () => {
  fresh();
  const s = chainStub({ anilist: ok('search.json') });
  for (const q of ['', '   ', '\n\t']) {
    const got = await searchMalAnimes(q, CLIENT_ID, s.deps);
    assert.deepEqual(got, { animes: [], source: null });
  }
  assert.equal(s.anilistCalls.length, 0);
  assert.equal(s.malCalls.length, 0);
});

// ---------------------------------------------------------------------------
// Random pane: the one section whose fallback is a real list, not another API
// ---------------------------------------------------------------------------

test('random: a drawn id the provider cannot confirm falls back to a real list, same provider', async () => {
  fresh();
  const s = chainStub({
    anilist: (call, n) =>
      /^\s*Media\(id: \$id, type: ANIME\)/m.test(call.query)
        ? { status: 404, body: { errors: [{ message: 'Not Found: Media (id: 99999)' }] } }
        : n <= 5
          ? { status: 404, body: { errors: [{ message: 'Not Found' }] } }
          : ok('discover-top-popular.json')
  });
  const got = await randomVia(null, null, CLIENT_ID, s.deps);
  assert.ok(got, 'the pane still shows something');
  assert.equal(got.via, 'anilist');
  assert.ok(got.entries.length > 0);
  assert.equal(s.malCalls.length, 0, 'a 404 is not an outage: the official API is never asked');
});

test('random: with AniList down there is nothing to draw, and nothing is invented', async () => {
  fresh();
  const s = chainStub({ mal: MAL_OK });
  assert.equal(await randomVia('Action', 'airing', CLIENT_ID, s.deps), null);
  assert.equal(s.malCalls.length, 0);
});

// ---------------------------------------------------------------------------
// Genre paging: the key must carry the genre and the page
// ---------------------------------------------------------------------------

test('genre rows are keyed by genre and page, so page 2 is not page 1', async () => {
  fresh();
  const s = chainStub({
    anilist: (call) =>
      call.variables && call.variables.page === 2 ? ok('genre-p2.json') : ok('genre-p1.json')
  });
  const p1 = await genreAnimeVia('Action', 1, CLIENT_ID, s.deps);
  const p2 = await genreAnimeVia('Action', 2, CLIENT_ID, s.deps);
  const other = await genreAnimeVia('Comedy', 1, CLIENT_ID, s.deps);
  assert.ok(p1 && p2 && other);
  assert.notDeepEqual(p1!.entries.map((e) => e.anilistId), p2!.entries.map((e) => e.anilistId));
  assert.equal(
    malCacheGet(genreAnimeCacheKey('Action', 1))!.entries.length,
    p1!.entries.length
  );
  assert.ok(malCacheGet(genreAnimeCacheKey('Action', 2)));
  assert.ok(malCacheGet(genreAnimeCacheKey('Comedy', 1)));
});

test('a genre page stays one request, and its saved copy is the page it showed', async () => {
  fresh();
  const s = chainStub({ anilist: ok('genre-p1.json') });
  const first = await genreAnimeVia('Drama', 1, CLIENT_ID, s.deps);
  await genreAnimeVia('Drama', 1, CLIENT_ID, s.deps);
  assert.equal(s.anilistCalls.length, 2, 'one page visit = one request, never a walk');
  const row = malCacheGet<{ entries: unknown[]; via: string }>(genreAnimeCacheKey('Drama', 1))!;
  assert.deepEqual(row.entries, first!.entries);
  assert.equal(row.via, 'anilist');
});

// ---------------------------------------------------------------------------
// Relations / recommendations / trailer from the detail pane
// ---------------------------------------------------------------------------

test('the detail pane gets relations, recommendations and a trailer from one provider, all labelled', async () => {
  fresh();
  const s = chainStub({ anilist: ALL_GOOD });
  const rel = await relationsVia({ anilistId: 5114 }, s.deps);
  const rec = await recommendationsVia({ anilistId: 19603 }, s.deps);
  const tr = await trailerVia({ anilistId: 9253 }, s.deps);
  assert.equal(rel!.via, 'anilist');
  assert.ok(rel!.entries.length > 0);
  assert.equal(rec!.via, 'anilist');
  assert.ok(rec!.entries.length > 0);
  assert.ok(rec!.entries.length <= 8, 'the recommendation list is capped, not dumped');
  assert.ok(typeof tr === 'string' && tr.startsWith('https://www.youtube.com/watch?v='));
  assert.equal(s.malCalls.length, 0);
});

test('an id the detail pane only knows as a MAL id is sent to the by-MAL-id documents', async () => {
  fresh();
  const s = chainStub({
    anilist: (call) =>
      /idMal: \$idMal/.test(call.query) ? ok('media-detail-by-mal.json') : ok('media-detail.json')
  });
  const meta = await detailVia({ malId: 22297 }, CLIENT_ID, s.deps);
  assert.ok(meta);
  assert.equal(meta.malId, 22297);
  assert.equal(meta.anilistId, 19603, 'AniList knows the MAL id that was asked for');
  assert.ok(
    s.anilistCalls.every((c) => /idMal: \$idMal/.test(c.query)),
    'every call for a MAL-only reference used the by-MAL-id document'
  );
});
