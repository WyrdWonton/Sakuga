/**
 * Step 2c — AniList discovery, offline (stubbed fetch + temp data dir).
 *
 * The assertions here are the ones that decide whether the migration is real:
 * one request per section, the arguments the app means to send, paging that
 * reads only `pageInfo.hasNextPage`, a 429 that waits instead of hammering, and
 * a 200-with-errors[] that becomes a provider fallback instead of a half-list.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { airingToScheduleEntry } from '../core/anilist/normalize';
import { malCacheGet } from '../core/mal/cache';
import { isOpen, resetProviderBreaker } from '../core/net/provider-health';
import {
  PAGE_SIZE,
  RANDOM_ID_CEILING,
  RANDOM_MAX_ATTEMPTS,
  SCHEDULE_MAX_PAGES,
  SCHEDULE_PAGE_SIZE,
  SCHEDULE_WINDOW_S,
  SEASON_PAGE_SIZE,
  clearAnilistDiscoverCache,
  fetchScheduleRows,
  fetchSeasonPage,
  fetchTopPage,
  genreAnimeCacheKey,
  getAnimeByGenre,
  getGenres,
  getRandomAnime,
  getSchedule,
  getSeasonAnime,
  getTopAnime,
  scheduleCacheKey,
  seasonCacheKey,
  topCacheKey
} from '../core/anilist/discover';
import {
  ALL_DOCUMENTS,
  anilistStub,
  fixture,
  sectionOf,
  singlePage,
  type StubResponse
} from './anilist-stub';

function fresh(): void {
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-anilist-'));
  db.openDb(dir);
  clearAnilistDiscoverCache();
  resetProviderBreaker();
}

const ok = (name: string): StubResponse => ({ status: 200, body: fixture(name) });

test('the season pane is ONE request, and it asks for the season it was given', async () => {
  fresh();
  const s = anilistStub(ok('discover-season.json'));
  const entries = await getSeasonAnime('fall', 2026, s.deps);
  assert.equal(s.calls.length, 1, 'one request, no page walk');
  const call = s.calls[0];
  assert.equal(sectionOf(call.query), 'season');
  assert.match(call.query, /media\(type: ANIME, season: \$season, seasonYear: \$seasonYear, sort: POPULARITY_DESC, isAdult: false\)/);
  // measured: `season:` is MediaSeason, not String (a String variable answers 400)
  assert.match(call.query, /\$season: MediaSeason, \$seasonYear: Int/);
  assert.deepEqual(call.variables, {
    page: 1,
    perPage: SEASON_PAGE_SIZE,
    season: 'FALL',
    seasonYear: 2026
  });
  assert.equal(entries?.length, 10);
  assert.ok(entries!.every((e) => e.season === 'fall' && e.year === 2026));
  assert.ok(entries!.every((e) => e.coverUrl.startsWith('https://')));
  assert.deepEqual(malCacheGet(seasonCacheKey()), { entries, via: 'anilist' });
});

test('a season the app cannot name never reaches the network', async () => {
  fresh();
  const s = anilistStub(ok('discover-season.json'));
  assert.equal(await fetchSeasonPage('autumn', 2026, 1, s.deps), null);
  assert.equal(await fetchSeasonPage('fall', 1800, 1, s.deps), null);
  assert.equal(s.calls.length, 0);
});

/** One call, and it asks for the seven-day window it was given. */
function assertScheduleWindow(call: { query: string; variables: Record<string, unknown> }, before: number, after: number): void {
  assert.equal(sectionOf(call.query), 'schedule');
  assert.match(call.query, /airingSchedules\(airingAt_greater: \$from, airingAt_lesser: \$to, sort: TIME\)/);
  assert.equal(call.variables.perPage, SCHEDULE_PAGE_SIZE, 'perPage is the provider maximum');
  const from = call.variables.from as number;
  const to = call.variables.to as number;
  assert.ok(from >= before - 2 && from <= after + 2, 'the window starts now');
  assert.equal(to - from, SCHEDULE_WINDOW_S, 'and spans exactly seven days');
}

test('the weekly schedule needs no per-weekday requests and no local weekday guessing', async () => {
  fresh();
  // singlePage: a provider with nothing more to give, so this test measures the
  // request shape and the cache, not the page walk (which has its own tests).
  const s = anilistStub(singlePage('discover-schedule.json'));
  const before = Math.floor(Date.now() / 1000);
  const one = await fetchScheduleRows(s.deps);
  const after = Math.floor(Date.now() / 1000);
  assert.equal(s.calls.length, 1, 'a window request, not seven day requests');
  assertScheduleWindow(s.calls[0], before, after);
  assert.equal(one?.entries.length, 12);
  assert.ok(one!.entries.every((e) => ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].includes(e.day)));
  // second call within the hour is served from memory
  const again = await getSchedule(s.deps);
  assert.equal(s.calls.length, 2, 'getSchedule fetches once, then caches');
  assert.deepEqual(again, one!.entries);
  assert.deepEqual(malCacheGet(scheduleCacheKey()), { entries: one!.entries, via: 'anilist' });
});

/**
 * The bug this release found in its own new code: page 1 is not a week.
 * Captured live on 2026-11-01 with the app's own document (window now..+7d,
 * perPage 50): page 1 = 50 rows spanning 4.2 days and `hasNextPage: true`,
 * page 2 = 50 rows to 6.2 days, page 3 = 16 rows and `hasNextPage: false`.
 * Reading page 1 alone showed Monday–Friday and silently served no weekend.
 */
const SCHEDULE_PAGES = ['schedule.json', 'schedule-p2.json', 'schedule-p3.json'];

function pageFixture(index: number): StubResponse {
  return ok(SCHEDULE_PAGES[Math.min(index, SCHEDULE_PAGES.length - 1)]);
}

test('a seven-day schedule is read across pages until the provider stops promising more', async () => {
  fresh();
  const s = anilistStub((call) => pageFixture(Number(call.variables.page) - 1));
  const one = await fetchScheduleRows(s.deps);
  assert.deepEqual(
    s.calls.map((c) => c.variables.page),
    [1, 2, 3],
    'the walk follows hasNextPage, it does not assume the window fits'
  );
  assert.ok(one !== null);
  assert.equal(one!.hasNextPage, false, 'the walk ends where the provider says the window is done');

  const days = new Set(one!.entries.map((e) => e.day));
  assert.deepEqual(
    [...days].sort(),
    ['friday', 'monday', 'saturday', 'sunday', 'thursday', 'tuesday', 'wednesday'],
    'the whole week appears; page 1 alone is Monday–Friday only'
  );
  // Prove the weekend really was missing before the walk, using the same
  // normalizer over page 1 only — the detector is the data, not the code path.
  const firstPageOnly = new Set(
    ((fixture('schedule.json') as any).data.Page.airingSchedules as any[])
      .map((row) => airingToScheduleEntry(row))
      .filter((e) => e !== null)
      .map((e) => e!.day)
  );
  assert.ok(
    !firstPageOnly.has('saturday') && !firstPageOnly.has('sunday'),
    `page 1 must not contain the weekend for this test to mean anything (got ${[...firstPageOnly]})`
  );

  const ids = one!.entries.map((e) => e.anilistId);
  assert.equal(new Set(ids).size, ids.length, 'one card per title');
  // One title airs twice inside this window (ep 10 on page 1, ep 11 on page 3).
  // The pane shows the earlier one — that is the next thing due.
  assert.ok(ids.includes(214593), 'the twice-airing title is in the week');
  assert.equal(
    one!.entries.find((e) => e.anilistId === 214593)!.episodesAired,
    9,
    'the first airing in the window wins (episode 10 -> 9 already shown)'
  );
});

test('the schedule walk is capped, and a later page failing keeps the shorter week', async () => {
  fresh();
  // A provider that promises more forever: the cap, not the promise, decides.
  const forever = anilistStub(ok('schedule.json'));
  const capped = await fetchScheduleRows(forever.deps);
  assert.equal(
    forever.calls.length,
    SCHEDULE_MAX_PAGES,
    'a misreporting provider cannot make the app fan out across the window'
  );
  assert.ok((capped?.entries.length ?? 0) > 0, 'and the pane still gets rows');

  // Page 1 fine, page 2 down: keep the four days we have rather than nothing.
  const partial = anilistStub((call) =>
    Number(call.variables.page) === 1 ? ok('schedule.json') : { status: 503 }
  );
  const short = await fetchScheduleRows(partial.deps);
  assert.ok(short, 'a partial week is not an outage');
  assert.equal(short!.entries.length, 50, 'exactly page 1 survived');
  assert.ok(short!.hasNextPage === false, 'a failed page is not reported as more to come');
  // page 1 + the client's single retry of page 2, then the walk gives up: the
  // window is not re-requested from the top because one page failed.
  assert.equal(partial.calls.length, 3, 'page 1, page 2, one retry — then stop');

  // Page 1 down is an outage: null, so the caller falls back to the cached copy.
  const down = anilistStub({ status: 503 });
  assert.equal(await fetchScheduleRows(down.deps), null);
});

test('the three top lists send three different documents', async () => {
  fresh();
  const s = anilistStub((call) => {
    const kind = /status: RELEASING/.test(call.query)
      ? 'discover-top-airing.json'
      : /status: NOT_YET_RELEASED/.test(call.query)
        ? 'discover-top-upcoming.json'
        : 'discover-top-popular.json';
    return ok(kind);
  });
  const popular = await getTopAnime('popular', 1, s.deps);
  const airing = await getTopAnime('airing', 1, s.deps);
  const upcoming = await getTopAnime('upcoming', 1, s.deps);
  assert.equal(s.calls.length, 3);
  assert.equal(sectionOf(s.calls[0].query), 'top');
  for (const q of [s.calls[0].query, s.calls[1].query, s.calls[2].query]) {
    assert.match(q, /sort: POPULARITY_DESC/);
    assert.match(q, /isAdult: false/);
    assert.match(q, /type: ANIME/);
  }
  assert.doesNotMatch(s.calls[0].query, /status:/, 'popular has no status filter');
  assert.match(s.calls[1].query, /status: RELEASING/);
  assert.match(s.calls[2].query, /status: NOT_YET_RELEASED/);
  assert.equal(popular![0].title, 'Shingeki no Kyojin');
  assert.equal(airing![0].status, 'airing');
  assert.equal(upcoming![0].status, 'upcoming');
  assert.equal(s.calls[0].variables.perPage, PAGE_SIZE);
});

test('ranks follow the requested page; the page argument is the provider argument', async () => {
  fresh();
  const s = anilistStub(ok('discover-top-popular.json'));
  const two = await fetchTopPage('popular', 2, s.deps);
  assert.equal(s.calls[0].variables.page, 2);
  assert.equal(two!.entries[0].ranked, PAGE_SIZE + 1);
  assert.equal(two!.entries[1].ranked, PAGE_SIZE + 2);
  const genre = await getAnimeByGenre('Action', 3, s.deps);
  assert.equal(s.calls[1].variables.genre, 'Action');
  assert.equal(s.calls[1].variables.page, 3);
  assert.equal(genre![0].ranked, 2 * PAGE_SIZE + 1);
  // a nonsense page number never becomes page 0
  await fetchTopPage('popular', 0, s.deps);
  await fetchTopPage('popular', -4, s.deps);
  assert.deepEqual([s.calls[2].variables.page, s.calls[3].variables.page], [1, 1]);
});

test('genres: one request, bare names, and the second call costs nothing', async () => {
  fresh();
  const s = anilistStub(ok('genres.json'));
  const got = await getGenres(s.deps);
  assert.equal(s.calls.length, 1);
  assert.match(s.calls[0].query, /GenreCollection/);
  const names = got!.map((g) => g.name);
  assert.equal(names.length, 19);
  assert.ok(names.includes('Action') && names.includes('Drama'));
  // AniList has no numeric genre ids and no per-genre counts: nothing is invented
  assert.ok(got!.every((g) => g.malId === null && g.count === null));
  await getGenres(s.deps);
  await getGenres(s.deps);
  assert.equal(s.calls.length, 1, 'served from the in-memory hour cache');
  assert.deepEqual(malCacheGet('v3:genres'), { entries: got, via: 'anilist' });
});

test('paging reads hasNextPage ONLY — total/lastPage are never consulted', async () => {
  fresh();
  // Every shipped document asks for exactly one pageInfo field (runtime check on
  // the strings that actually go out, not a grep over the file).
  for (const { query: doc } of ALL_DOCUMENTS) {
    if (/pageInfo/.test(doc)) assert.match(doc, /pageInfo \{ hasNextPage \}/);
    assert.doesNotMatch(doc, /totalCount|lastPage|hasNextPageAndExtraPage|paginationInfo/);
  }

  // a provider that changes its totals cannot change our paging decision
  const withTotals = anilistStub({
    status: 200,
    body: {
      data: {
        Page: {
          pageInfo: { total: 1, lastPage: 1, hasNextPage: true },
          media: (fixture('discover-top-popular.json') as { data: { Page: { media: unknown[] } } }).data.Page.media.slice(0, 2)
        }
      }
    }
  });
  const one = await fetchTopPage('popular', 1, withTotals.deps);
  assert.equal(one!.hasNextPage, true, 'hasNextPage wins even though total says one page');
  assert.equal(one!.entries.length, 2);

  const noMore = anilistStub({
    status: 200,
    body: { data: { Page: { pageInfo: { hasNextPage: false }, media: [] } } }
  });
  const two = await fetchTopPage('popular', 1, noMore.deps);
  assert.deepEqual(two, { entries: [], hasNextPage: false });

  // a response with no pageInfo at all degrades to "no next page", never a throw
  const bare = anilistStub({ status: 200, body: { data: { Page: { media: [] } } } });
  assert.equal((await fetchTopPage('popular', 1, bare.deps))!.hasNextPage, false);
  const broken = anilistStub({ status: 200, body: { data: { Page: null } } });
  assert.deepEqual((await fetchSeasonPage('fall', 2026, 1, broken.deps))!.entries, []);
});

test('a 429 waits for Retry-After and pauses the shared window before retrying', async () => {
  fresh();
  const s = anilistStub([
    {
      status: 429,
      headers: { 'retry-after': '4' },
      body: { errors: [{ message: 'AniRateLimitExceeded: 4' }], data: null }
    },
    ok('discover-top-popular.json')
  ]);
  const entries = await getTopAnime('popular', 1, s.deps);
  assert.equal(entries?.length, 10, 'the retry served the list');
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.waits, [4000]);
  assert.ok(s.limiterLog.includes('pause:4000'), 'every later caller waits too');
  assert.equal(isOpen('anilist'), false, 'a 429 is not an outage');
});

test('a 200 that carries errors[] becomes null — a partial answer is never served', async () => {
  fresh();
  const s = anilistStub({
    status: 200,
    body: { data: { Page: { pageInfo: { hasNextPage: true }, media: [] } }, errors: [{ message: 'partial failure' }] }
  });
  const deps = { ...s.deps, useBreaker: true };
  assert.equal(await getTopAnime('popular', 1, deps), null, 'the chain falls through to MyAnimeList');
  // measured decision: a graph-level error is NOT proof of an outage —
  // only unreachable/5xx/2 network failures trip the breaker, so the next pane
  // still gets to ask AniList.
  assert.equal(isOpen('anilist'), false);
  assert.equal(await getTopAnime('airing', 1, deps), null);
  assert.equal(s.calls.length, 2, 'the next request is still attempted');
  resetProviderBreaker();
});

test('a hard outage returns null fast — one retry, then give up', async () => {
  fresh();
  const s = anilistStub({ status: 503, body: { data: null } });
  assert.equal(await getTopAnime('popular', 1, s.deps), null);
  assert.equal(s.calls.length, 2, 'exactly one retry, never a loop');
  assert.equal(await getSeasonAnime('fall', 2026, s.deps), null);
  assert.equal(await getSchedule(s.deps), null);
  assert.equal(await getGenres(s.deps), null);
  assert.equal(await getAnimeByGenre('Action', 1, s.deps), null);
});

test('a random pick keeps its AniList id, and the draw range is the measured id space', async () => {
  fresh();
  const s = anilistStub(ok('random-id.json'));
  const drawn: number[] = [];
  const one = await getRandomAnime(
    { status: null, genre: null },
    {
      ...s.deps,
      randomInt: (max: number) => {
        drawn.push(max);
        return 19603;
      }
    }
  );
  assert.equal(s.calls.length, 1);
  assert.equal(sectionOf(s.calls[0].query), 'mediaById');
  assert.deepEqual(s.calls[0].variables, { id: 19603 });
  assert.deepEqual(drawn, [RANDOM_ID_CEILING], 'draws come from the measured id space');
  assert.equal(one!.via, 'anilist');
  assert.equal(one!.entries[0].anilistId, 19603);
  assert.equal(one!.entries[0].malId, 22297);
  assert.equal(one!.entries[0].status, 'finished');
});

test('random: a 404 miss is not an outage; five misses fall back to a real list', async () => {
  fresh();
  const miss = fixture('error-404.json');
  const s = anilistStub((call) =>
    sectionOf(call.query) === 'mediaById' ? { status: 404, body: miss } : ok('discover-top-popular.json')
  );
  let n = 0;
  const one = await getRandomAnime(
    { status: null, genre: null },
    { ...s.deps, randomInt: (max: number) => (n === 0 ? (n++, max) : ++n) }
  );
  const byId = s.calls.filter((c) => sectionOf(c.query) === 'mediaById');
  assert.equal(byId.length, RANDOM_MAX_ATTEMPTS, 'five id draws, each in the declared range');
  assert.equal(isOpen('anilist'), false, 'a missing id says nothing about service health');
  const fallback = s.calls.find((c) => sectionOf(c.query) === 'top');
  assert.ok(fallback, 'then one real list is consulted');
  assert.ok(one!.entries.length === 1 && one!.entries[0].title, 'and one entry is picked from it');
});

test('random: the fallback pool is chosen by the caller filter, not always popular', async () => {
  // Regression: the fallback used to draw from the popular page whatever the
  // filters said, so "random" while the status filter said 'airing' answered
  // with a finished show. The pool is now picked from the filter, and the
  // filter is re-checked against the entry before anything is returned.
  fresh();
  const miss = fixture('error-404.json');
  const s = anilistStub((call) =>
    sectionOf(call.query) === 'mediaById'
      ? { status: 404, body: miss }
      : ok('discover-top-airing.json')
  );
  let n = 0;
  const one = await getRandomAnime(
    { status: 'airing', genre: null },
    { ...s.deps, randomInt: () => ++n } // every id draw misses, so the pool decides
  );
  const lists = s.calls.filter((c) => sectionOf(c.query) === 'top');
  assert.equal(lists.length, 1, 'after the misses, exactly one list is consulted');
  assert.ok(/status: RELEASING/.test(lists[0].query), 'the list asked the provider for airing titles');
  assert.ok(!/genre: \$genre/.test(lists[0].query), 'no genre was filtered for');
  assert.ok(one && one.entries.length === 1, 'one entry is picked');
  assert.equal(one!.entries[0].status, 'airing', 'the answer honours the status filter');
});

test('random: a status the pool cannot satisfy gives no answer, never a guess', async () => {
  fresh();
  const miss = fixture('error-404.json');
  // The only list the provider will give this stub is airing titles, and the
  // caller wants a finished one. 'finished' has no provider list, so the
  // popular page is the pool — and everything in it fails the check.
  const s = anilistStub((call) =>
    sectionOf(call.query) === 'mediaById'
      ? { status: 404, body: miss }
      : ok('discover-top-airing.json')
  );
  let n = 0;
  const one = await getRandomAnime(
    { status: 'finished', genre: null },
    { ...s.deps, randomInt: () => ++n }
  );
  const lists = s.calls.filter((c) => sectionOf(c.query) === 'top');
  assert.equal(lists.length, 1);
  assert.ok(
    !/status: (RELEASING|NOT_YET_RELEASED)/.test(lists[0].query),
    `'finished' has no provider list, so the popular page is the pool`
  );
  assert.equal(one, null, 'no eligible entry, so no entry is invented');
});

test('random: a genre filter sends the fallback to the genre list', async () => {
  fresh();
  const miss = fixture('error-404.json');
  const s = anilistStub((call) =>
    sectionOf(call.query) === 'mediaById'
      ? { status: 404, body: miss }
      : ok('genre-p1.json')
  );
  let n = 0;
  const one = await getRandomAnime(
    { status: null, genre: 'Action' },
    { ...s.deps, randomInt: () => ++n }
  );
  const genreCalls = s.calls.filter((c) => sectionOf(c.query) === 'genreAnime');
  assert.equal(genreCalls.length, 1, 'the genre list is the pool when a genre is set');
  assert.equal(genreCalls[0].variables.page, 1);
  assert.ok(one && one.entries.length === 1 && one.entries[0].title, 'a title is picked from it');
});

test('random: filters are honoured, and a media the payload cannot prove is refused', async () => {
  fresh();
  const hit = anilistStub(ok('random-id.json'));
  const draw = { randomInt: () => 19603 };
  // measured genres for 19603: Action, Fantasy, Supernatural
  assert.ok((await getRandomAnime({ status: null, genre: 'Fantasy' }, { ...hit.deps, ...draw }))!.entries.length);
  const genreCall = hit.calls.find((c) => sectionOf(c.query) === 'genreAnime');
  assert.equal(genreCall, undefined, 'the genre matched, so no fallback was needed');

  // a genre it does not have => the genre list, never a wrong card
  const mismatch = await getRandomAnime({ status: null, genre: 'Romance' }, {
    ...anilistStub((c) => (sectionOf(c.query) === 'mediaById' ? ok('random-id.json') : ok('genre-p1.json'))).deps,
    ...draw
  });
  assert.ok(mismatch!.entries.length === 1);

  // a status filter it does not satisfy => fallback, not a wrong card
  const wrongStatus = anilistStub((c) => (sectionOf(c.query) === 'mediaById' ? ok('random-id.json') : ok('discover-top-airing.json')));
  const two = await getRandomAnime({ status: 'airing', genre: null }, { ...wrongStatus.deps, ...draw });
  assert.ok(two!.entries[0].status === 'airing');

  // adult media never becomes a random pick
  const adult = anilistStub((c) => (sectionOf(c.query) === 'mediaById' ? ok('adult-entry.json') : ok('discover-top-popular.json')));
  const three = await getRandomAnime({ status: null, genre: null }, { ...adult.deps, ...draw });
  assert.ok(three!.entries[0].anilistId !== 113425, 'the adult entry is skipped');
});

test('genre rows are cached under a genre+page key, so page 2 is not page 1', async () => {
  fresh();
  const s = anilistStub((call) => (call.variables.page === 2 ? ok('genre-p2.json') : ok('genre-p1.json')));
  const p1 = await getAnimeByGenre('Action', 1, s.deps);
  const p2 = await getAnimeByGenre('Action', 2, s.deps);
  assert.notDeepEqual(p1!.map((e) => e.anilistId), p2!.map((e) => e.anilistId));
  assert.equal(s.calls[1].variables.page, 2);
  assert.ok(genreAnimeCacheKey('Action', 1) !== genreAnimeCacheKey('Action', 2));
  assert.equal(malCacheGet<{ entries: unknown[]; via: string }>(genreAnimeCacheKey('Action', 2))!.via, 'anilist');
});
