/**
 * the official MyAnimeList API half of the provider chain.
 *
 * These are the assertions that used to live inside tests/discover-fallback.test.ts
 * (Jikan-era, deleted with Jikan), plus the shape coverage that half of them
 * never had. They run on literals, not captures: the REST API needs a Client ID
 * the build machine does not have, so they assert OUR mapping of the v2 field
 * set that `seasonListUrl()`/`rankingUrl()` ask for. They are not proof the live
 * API answers — `tests/mal-official.live.ts` is, when a Client ID is configured.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  currentSeasonKey,
  officialMetas,
  parseAirTime,
  rankingUrl,
  scheduleFromSeasonList,
  seasonListUrl,
  topEntryFromMal
} from '../core/mal/discover';
import {
  CLIENT_ID,
  OFFICIAL_ALL_BAD,
  OFFICIAL_FRIMEREN,
  OFFICIAL_MADE_UP,
  OFFICIAL_NO_BROADCAST
} from './discover-stub';

test('URL builders pin the exact official query parameters', () => {
  assert.equal(
    seasonListUrl(2024, 'summer'),
    'https://api.myanimelist.net/v2/anime/season/2024/summer' +
      '?fields=id,title,alternative_titles,num_episodes,status,media_type,start_season,' +
      'genres,synopsis,mean,studios,broadcast&limit=100'
  );
  // paging: the first page carries no offset, later pages do
  assert.ok(!seasonListUrl(2024, 'summer', 0).includes('offset'));
  assert.ok(seasonListUrl(2024, 'summer', 100).endsWith('&offset=100'));
  assert.match(rankingUrl('popular'), /^https:\/\/api\.myanimelist\.net\/v2\/anime\/ranking\?ranking_type=bypopularity&fields=/);
  assert.match(rankingUrl('airing'), /ranking_type=airing&fields=/);
  assert.match(rankingUrl('upcoming'), /ranking_type=upcoming&fields=/);
  assert.match(rankingUrl('airing'), /&limit=100$/);
});

test('currentSeasonKey uses the MAL calendar (winter is named for the year it ends)', () => {
  assert.deepEqual(currentSeasonKey(new Date('2026-07-29T00:00:00Z')), {
    year: 2026,
    season: 'summer'
  });
  assert.deepEqual(currentSeasonKey(new Date('2026-12-30T00:00:00Z')), {
    year: 2027,
    season: 'winter'
  });
  assert.deepEqual(currentSeasonKey(new Date('2026-01-05T00:00:00Z')), {
    year: 2026,
    season: 'winter'
  });
});

test('broadcast times are converted to UTC, never passed through as local', () => {
  assert.deepEqual(parseAirTime('23:00', 'JST'), { hour: 14, minute: 0 });
  assert.deepEqual(parseAirTime('00:30', 'KST'), { hour: 15, minute: 30 });
  assert.deepEqual(parseAirTime('08:00', 'UTC'), { hour: 8, minute: 0 });
  assert.deepEqual(parseAirTime('08:00', 'GMT+09:00'), { hour: 23, minute: 0 });
  assert.equal(parseAirTime('25:00', 'JST'), null);
  assert.equal(parseAirTime('made up', 'JST'), null);
  assert.equal(parseAirTime(42, 'JST'), null);
});

test('schedule rows come only from titles that carry a day and a time', () => {
  const rows = scheduleFromSeasonList([
    OFFICIAL_FRIMEREN,
    OFFICIAL_NO_BROADCAST, // no broadcast block at all
    OFFICIAL_ALL_BAD, // wrong types everywhere
    { id: 23, title: '   ', broadcast: { day_of_the_week: 'monday', start_time: '01:00' } },
    { id: 24, title: 'No day', broadcast: { start_time: '01:00' } }
  ]);
  assert.equal(rows.length, 1, 'a grid row is never invented');
  assert.deepEqual(rows[0], {
    malId: 50363,
    anilistId: null,
    title: "Frieren: Beyond Journey's End",
    cover: 'https://cdn.myanimelist.net/images/anime/5/c4/149247l.jpg',
    day: 'friday',
    utcHour: 14,
    utcMinute: 0,
    status: 'currently_airing',
    episodesAired: null, // the official season list never reports progress
    episodesExpected: 28
  });
});

test('a ranking node -> a top row (rank read from the official nesting)', () => {
  const node = {
    ...OFFICIAL_FRIMEREN,
    ranking: { rank: 3, ranking_type: 'bypopularity', all_count: 100, type: 'tv' }
  };
  assert.deepEqual(topEntryFromMal(node), {
    malId: 50363,
    anilistId: null,
    title: "Frieren: Beyond Journey's End",
    cover: 'https://cdn.myanimelist.net/images/anime/5/c4/149247l.jpg',
    score: 9.1,
    ranked: 3,
    episodes: 28,
    status: 'currently_airing'
  });
  // a flat `ranked` number is also accepted; a node with no rank at all keeps null
  assert.equal(topEntryFromMal({ ...OFFICIAL_FRIMEREN, ranked: 7 })!.ranked, 7);
  assert.equal(topEntryFromMal(OFFICIAL_FRIMEREN)!.ranked, null);
  // id/title guards
  assert.equal(topEntryFromMal(OFFICIAL_ALL_BAD), null);
  assert.equal(topEntryFromMal({ id: -1, title: 'Negative id' }), null);
});

test('season nodes -> AnimeMeta through normalizeMal, and nothing is invented', () => {
  const [frieren] = officialMetas([OFFICIAL_FRIMEREN, OFFICIAL_ALL_BAD, OFFICIAL_MADE_UP]);
  assert.equal(officialMetas([OFFICIAL_FRIMEREN, OFFICIAL_ALL_BAD, OFFICIAL_MADE_UP]).length, 2);
  assert.equal(frieren.malId, 50363);
  assert.equal(frieren.anilistId, null, 'an official answer never carries an AniList id');
  assert.equal(frieren.title, "Frieren: Beyond Journey's End");
  assert.equal(frieren.episodes, 28);
  assert.equal(frieren.status, 'airing', 'currently_airing -> airing');
  assert.equal(frieren.mediaType, 'tv');
  assert.deepEqual(frieren.genres, ['Action', 'Adventure']);
  assert.deepEqual(frieren.studios, ['Madhouse']);
  assert.equal(frieren.score, 9.1);
  assert.equal(frieren.season, 'fall');
  assert.equal(frieren.year, 2023);
  assert.equal(frieren.coverUrl, 'https://cdn.myanimelist.net/images/anime/5/c4/149247l.jpg');
  // alt titles: en + ja + synonyms, de-duplicated, the main title excluded
  assert.ok(frieren.altTitles.includes('Sousou no Frieren'));
  assert.ok(!frieren.altTitles.includes("Frieren: Beyond Journey's End"));

  // unknown enum values become 'unknown'/'' rather than a made-up label
  const [odd] = officialMetas([OFFICIAL_MADE_UP]);
  assert.equal(odd.status, '', 'an unrecognised status is empty, not guessed');
  assert.equal(odd.mediaType, 'unknown');
  assert.equal(odd.score, null, 'mean 0 means "no score"');
  assert.equal(odd.episodes, null, 'num_episodes 0 means "unknown", not a 0-episode show');
});

test('the Client ID that reaches the official API is the sanitized one', async () => {
  // sanitizeMalClientId is what every chain call runs the setting through; a
  // Client ID with whitespace stays usable, a made-up one is rejected.
  const { sanitizeMalClientId } = await import('../shared/mal');
  assert.equal(sanitizeMalClientId(`  ${CLIENT_ID}  `), CLIENT_ID);
  assert.equal(sanitizeMalClientId('made up'), null);
  assert.equal(sanitizeMalClientId(''), null);
  assert.equal(sanitizeMalClientId(undefined), null);
});
