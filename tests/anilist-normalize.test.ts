/**
 * AniList → app shapes (offline, fixture-driven).
 *
 * Every fixture in tests/fixtures/anilist/ is a real captured payload. These
 * tests pin the mapping the UI consumes, including the two things that decide
 * the migration's success: relation/recommendation nodes carry BOTH the AniList
 * and the MAL id (and non-anime nodes are dropped), and an entry whose `idMal`
 * is null stays usable.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import type { AnilistMedia, AnilistMediaEdge } from '../core/anilist/types';
import {
  altTitlesAnilist,
  airingToScheduleEntry,
  coverOfAnilist,
  formatToMediaType,
  isAdultBlocked,
  mediaToAnimeMeta,
  mediaToTopEntry,
  recommendationsToEntries,
  relationsToEntries,
  scoreOf,
  seasonToUi,
  statusToUi,
  stripAnilistHtml,
  studiosOf,
  trailerToUrl,
  yearOf
} from '../core/anilist/normalize';

const DIR = path.join(__dirname, 'fixtures', 'anilist');

/**
 * Fixtures are loaded untyped on purpose: these tests assert the shape of the
 * payload itself, and a compile-time type here would hide the very thing they
 * check (which fields the real API sends).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
const media = (file: string): any =>
  JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8')).data.Media;
const page = (file: string): any =>
  JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8')).data.Page;

const detail = media('detail.json'); // Steins;Gate — AniList 9253, MAL 9253
const fma = media('relations.json'); // Fullmetal Alchemist: Brotherhood — 5114
const recs = media('recommendations.json'); // same media, recommendations block
const adult = media('adult-entry.json'); // 113425, isAdult true, MAL 40750
const noMalId = page('search-no-malid.json').media[0]; // 162314, idMal null

test('mediaToAnimeMeta maps a full Media payload (AniList 9253 = Steins;Gate)', () => {
  const m = mediaToAnimeMeta(detail);
  assert.equal(m.anilistId, 9253);
  assert.equal(m.malId, 9253); // measured: AniList mirrors the MAL id for old entries
  assert.equal(m.title, 'Steins;Gate');
  assert.equal(m.coverUrl, detail.coverImage.extraLarge ?? detail.coverImage.large);
  assert.ok(m.coverUrl.startsWith('https://'));
  assert.equal(m.mediaType, 'tv');
  assert.equal(m.status, 'finished');
  assert.equal(m.season, 'spring');
  assert.equal(m.year, 2011);
  assert.equal(m.episodes, 24);
  assert.equal(m.score, 8.9); // averageScore 89 -> 8.9
  assert.deepEqual(m.genres, ['Drama', 'Psychological', 'Sci-Fi', 'Thriller']);
  assert.equal(m.studios[0], 'WHITE FOX'); // the isMain studio, first
  assert.ok(m.studios.includes('Frontier Works'));
});

test('alt titles keep the AniList name fields MAL does not carry', () => {
  const alt = altTitlesAnilist(detail);
  assert.ok(alt.includes('シュタインズ・ゲート')); // native
  assert.ok(alt.includes('S;G')); // synonym
  assert.ok(alt.includes('命运石之门')); // synonym (CJK)
  // The matcher's name set is EVERY title AniList carries, whatever the
  // display setting shows: a source row named in romaji still matches an
  // entry shown in english, and vice versa. Consumers that show these
  // names drop the one already shown (the title page filters it out).
  assert.ok(alt.includes('Steins;Gate'), 'romaji is in the set too');
  assert.deepEqual(altTitlesAnilist({}), []);
  // every title field, in romaji → english → native order, then synonyms
  assert.deepEqual(
    altTitlesAnilist({ title: { romaji: 'A', english: 'B', native: 'C' } }),
    ['A', 'B', 'C']
  );
  assert.deepEqual(
    altTitlesAnilist({
      title: { romaji: 'A', english: 'A', native: '' },
      synonyms: ['A ', 'B', 'b']
    }),
    ['A', 'B'],
    'deduped case-insensitively, trimmed'
  );
  assert.equal(
    mediaToAnimeMeta({ id: 1, title: { romaji: '', english: 'Eng only', native: '' } }).title,
    'Eng only'
  );
});

test('synopsis is plain text — tags gone, <br> survives as a line break', () => {
  const s = mediaToAnimeMeta(detail).synopsis;
  assert.ok(s.length > 100, 'a description exists');
  assert.ok(!/<[a-zA-Z/]/.test(s), `no html tags left: ${s.slice(0, 80)}`);
  assert.ok(!/&amp;|&#\d+;/.test(s), 'no double-escaped entities');
  assert.ok(detail.description.includes('<br>'), 'the fixture really contains <br>');
  assert.ok(!s.includes('<br>'));
  assert.ok(s.includes('\n'), 'the break survived as a newline');
  // italics are stripped without losing the text
  assert.ok(adult.description.includes('<i>'), 'the fixture really contains italics');
  const a = mediaToAnimeMeta(adult).synopsis;
  assert.ok(!/<[a-zA-Z/]/.test(a) && a.length > 100);
});

test('studios: the main studio comes first, input order otherwise preserved', () => {
  assert.deepEqual(studiosOf(detail).slice(0, 2), ['WHITE FOX', 'Frontier Works']);
  assert.deepEqual(studiosOf({ studios: null }), []);
  assert.deepEqual(
    studiosOf({ studios: { edges: [{ isMain: false, node: { id: 7, name: ' B ' } }, { node: null }] } }),
    ['B']
  );
  assert.deepEqual(
    studiosOf({ studios: { nodes: [{ id: 1, name: 'X' }, { id: 2, name: 'x' }] } }),
    ['X'],
    'duplicates fold case-insensitively'
  );
});

test('score: 0 or null means unscored, otherwise /10 with one decimal', () => {
  assert.equal(scoreOf({ averageScore: 74 }), 7.4);
  assert.equal(scoreOf({ averageScore: 89 }), 8.9);
  assert.equal(scoreOf({ averageScore: 57 }), 5.7);
  assert.equal(scoreOf({ averageScore: 0 }), null);
  assert.equal(scoreOf({ averageScore: null }), null);
  assert.equal(scoreOf({}), null);
  assert.equal(scoreOf({ averageScore: 'x' as unknown as number }), null);
});

test('status covers the AniList keys and stays provider-consistent', () => {
  assert.equal(statusToUi('FINISHED'), 'finished');
  assert.equal(statusToUi('RELEASING'), 'airing');
  assert.equal(statusToUi('NOT_YET_RELEASED'), 'upcoming');
  // FINISHING is still broadcasting, so it is 'airing'; HIATUS is not, and the
  // MAL side never mapped Jikan's 'hiatus' either -> unknown, same as before.
  assert.equal(statusToUi('FINISHING'), 'airing');
  assert.equal(statusToUi('HIATUS'), '');
  assert.equal(statusToUi('CANCELLED'), '');
  assert.equal(statusToUi(null), '');
  assert.equal(statusToUi('SOMETHING_NEW'), '');
  // measured: the enum name is spelled HIAATUS upstream; the mapper keys off the
  // response value, so an unknown key degrades to '' rather than throwing
  assert.equal(statusToUi('HIAATUS'), '');
});

test('format maps every documented value; unknown values become unknown', () => {
  assert.equal(formatToMediaType('TV'), 'tv');
  assert.equal(formatToMediaType('TV_SHORT'), 'tv');
  assert.equal(formatToMediaType('MOVIE'), 'movie');
  assert.equal(formatToMediaType('SPECIAL'), 'special');
  assert.equal(formatToMediaType('OVA'), 'ova');
  assert.equal(formatToMediaType('ONA'), 'ova');
  assert.equal(formatToMediaType('MUSIC'), 'music');
  // manga formats are known now (the manga side shows them)
  assert.equal(formatToMediaType('MANGA'), 'manga');
  assert.equal(formatToMediaType('NOVEL'), 'novel');
  assert.equal(formatToMediaType('ONE_SHOT'), 'one shot');
  assert.equal(formatToMediaType(null), 'unknown');
  assert.equal(seasonToUi('WINTER'), 'winter');
  assert.equal(seasonToUi('FALL'), 'fall');
  assert.equal(seasonToUi(null), '');
  assert.equal(yearOf({ seasonYear: 2011 }), 2011);
  assert.equal(yearOf({ seasonYear: null }), null);
});

test('an entry with idMal null keeps its AniList id and still produces a card', () => {
  const m = mediaToAnimeMeta(noMalId);
  assert.equal(m.anilistId, 162314);
  assert.equal(m.malId, null);
  assert.equal(m.title, 'Shingeki no Kyojin: The Final Season - Kanketsu-hen Kouhen');
  // measured: AniList calls this SPECIAL where the MAL row said TV
  assert.equal(m.mediaType, 'special');
  assert.ok(m.coverUrl.startsWith('https://'));
  assert.equal(m.coverUrl, noMalId.coverImage.extraLarge);
});

test('coverOfAnilist prefers the biggest https url and never passes a plain string through', () => {
  assert.equal(
    coverOfAnilist({ coverImage: { extraLarge: 'https://xl', large: 'https://lg', medium: 'https://md' } }),
    'https://xl'
  );
  assert.equal(coverOfAnilist({ coverImage: { large: 'https://lg', medium: 'https://md' } }), 'https://lg');
  assert.equal(coverOfAnilist({ coverImage: { medium: 'http://insecure' } }), '');
  assert.equal(coverOfAnilist({ coverImage: null }), '');
  assert.equal(coverOfAnilist({}), '');
});

test('adult entries are blocked at the mapper, not only in the query', () => {
  assert.equal(isAdultBlocked(detail), false);
  assert.equal(isAdultBlocked(adult), true);
  assert.equal(isAdultBlocked({ isAdult: false }), false);
  assert.equal(isAdultBlocked({}), false);
  assert.equal(mediaToTopEntry(adult, 1), null);
  // the adult entry is a real title with ids that differ — measured
  const m = mediaToAnimeMeta(adult);
  assert.equal(m.anilistId, 113425);
  assert.equal(m.malId, 40750);
  assert.equal(mediaToAnimeMeta(fma).anilistId, 5114);
});

test('top list rows: rank is the caller-given position, ids kept apart', () => {
  const rows = page('discover-top-popular.json').media
    .map((m: AnilistMedia, i: number) => mediaToTopEntry(m, i + 1))
    .filter((e: unknown) => e !== null);
  assert.equal(rows.length, 10);
  assert.equal(rows[0].anilistId, 16498);
  assert.equal(rows[0].malId, 16498);
  assert.equal(rows[0].ranked, 1);
  assert.equal(rows[1].ranked, 2);
  assert.equal(rows[0].title, 'Shingeki no Kyojin');
  assert.equal(rows[0].score, 8.5);
  assert.equal(rows[0].status, 'finished');
  assert.ok(rows[0].cover.startsWith('https://'));
  assert.equal(mediaToTopEntry(page('discover-top-popular.json').media[0])?.ranked, null);
});

test('a schedule row becomes the union shape the desktop grid already renders', () => {
  const rows = page('discover-schedule.json').airingSchedules;
  const e = airingToScheduleEntry(rows[0]);
  assert.ok(e, 'the first fixture row maps');
  assert.equal(e.anilistId, 218938);
  assert.equal(e.malId, 65184);
  assert.equal(e.title, 'Hotaru no Yomeiri: Choitashi');
  assert.equal(e.day, 'monday'); // 2026-11-02T09:00:00Z
  assert.equal(e.utcHour, 9);
  assert.equal(e.utcMinute, 0);
  assert.equal(e.status, 'airing'); // media.status RELEASING
  assert.equal(e.episodesAired, 3); // next episode is #4 => 3 already shown
  assert.equal(e.episodesExpected, null); // media.episodes was null (still running)
  assert.ok(e.cover.startsWith('https://'));
  const e2 = airingToScheduleEntry(rows[1]);
  assert.ok(e2, 'the second fixture row maps');
  assert.deepEqual([e2.day, e2.utcHour, e2.utcMinute], ['monday', 12, 30]);
  assert.equal(e2.episodesExpected, 12);
  // Sunday / late-week timestamps land on the right day key
  assert.equal(airingToScheduleEntry({ airingAt: 1793624400, episode: 6, media: rows[0].media })!.day, 'monday');
  assert.equal(airingToScheduleEntry({ airingAt: 1767225600, episode: 1, media: rows[0].media })!.day, 'thursday');
  // no episode yet => nothing has aired (null, not a made-up 0)
  assert.equal(airingToScheduleEntry({ airingAt: 1793610000, episode: null, media: rows[0].media })!.episodesAired, null);
  assert.equal(
    airingToScheduleEntry({ airingAt: null as unknown as number, episode: 1, media: rows[0].media }),
    null
  );
  // The schedule query cannot filter adults at AniList (no mediaOption), so the
  // adult rule lives HERE: an adult media row never reaches the grid.
  assert.equal(
    airingToScheduleEntry({
      airingAt: 1793610000,
      episode: 2,
      media: { ...rows[0].media, isAdult: true }
    }),
    null
  );
  assert.equal(airingToScheduleEntry({ airingAt: 1793610000, episode: 1, media: adult }), null);
});

test('relations: anime nodes only, both ids per entry, labels from relationType', () => {
  // measured: FMA:B has 6 relation edges, one of them the source MANGA
  assert.equal(fma.relations.edges.length, 6);
  const entries = relationsToEntries(fma);
  assert.equal(entries.length, 5);
  assert.deepEqual(
    entries.map((e) => e.anilistId),
    [6421, 9135, 121, 7902, 195600]
  );
  assert.deepEqual(
    entries.map((e) => e.malId),
    [6421, 9135, 121, 7902, 62001]
  );
  assert.deepEqual(
    entries.map((e) => e.relation),
    ['Side story', 'Side story', 'Alternative version', 'Spin-off', 'Character']
  );
  assert.ok(entries.every((e) => e.title && e.cover.startsWith('https://')));
  // Steins;Gate: 12 edges, 4 of them non-anime (novels/manga) — dropped
  assert.equal(detail.relations.edges.filter((e: AnilistMediaEdge) => e.node?.type !== 'ANIME').length, 4);
  assert.deepEqual(
    relationsToEntries(detail).map((e) => e.relation),
    [
      'Sequel',
      'Side story',
      'Alternative version',
      'Side story',
      'Character',
      'Other',
      'Other',
      'Other'
    ]
  );
  assert.deepEqual(relationsToEntries({ relations: null }), []);
  assert.deepEqual(relationsToEntries({}), []);
  // an unknown relationType keeps a readable label instead of being dropped
  assert.equal(
    relationsToEntries({
      relations: {
        edges: [{ relationType: 'SOMETHING_NEW', node: { id: 1, type: 'ANIME', title: { romaji: 'X' } } }]
      } as unknown as AnilistMedia['relations']
    })[0].relation,
    'something new'
  );
});

test('recommendations: both ids, deduped by AniList id, null blocks skipped', () => {
  const nodes = recs.recommendations.nodes;
  const entries = recommendationsToEntries(recs);
  assert.equal(entries.length, nodes.length);
  assert.equal(entries[0].anilistId, 11061);
  assert.equal(entries[0].malId, 11061);
  // measured: these two ids genuinely differ
  assert.equal(entries[1].anilistId, 104578);
  assert.equal(entries[1].malId, 38524);
  assert.equal(
    recommendationsToEntries({
      recommendations: { nodes: [nodes[0], { ...nodes[0] }] }
    }).length,
    1,
    'a duplicate node folds away'
  );
  assert.deepEqual(
    recommendationsToEntries({ recommendations: { nodes: [{ mediaRecommendation: null }] } }),
    []
  );
  assert.deepEqual(
    recommendationsToEntries({
      recommendations: { nodes: [{ mediaRecommendation: { ...nodes[0].mediaRecommendation, type: 'MANGA' } }] }
    }),
    [],
    'a non-anime recommendation never becomes a card'
  );
});

test('trailerToUrl: youtube and dailymotion map, anything else is no trailer', () => {
  assert.equal(trailerToUrl(media('trailer.json')), 'https://www.youtube.com/watch?v=1ac3_YdSSy0');
  assert.equal(trailerToUrl({ trailer: { id: 'x1', site: 'dailymotion' } }), 'https://www.dailymotion.com/video/x1');
  assert.equal(trailerToUrl({ trailer: { id: 'x1', site: 'vimeo' } }), null);
  assert.equal(trailerToUrl({ trailer: { site: 'youtube' } }), null);
  assert.equal(trailerToUrl({ trailer: null }), null);
  assert.equal(trailerToUrl({}), null);
});

test('stripAnilistHtml: <br> keeps a line break, </p> keeps a blank line, other tags vanish', () => {
  assert.equal(stripAnilistHtml('a<br>b'), 'a\nb');
  assert.equal(stripAnilistHtml('a<br/><br/>b'), 'a\n\nb');
  assert.equal(stripAnilistHtml('<p>one</p><p>two</p>'), 'one\n\ntwo');
  assert.equal(stripAnilistHtml('<em>S;G</em> &amp; R&amp;G'), 'S;G & R&G');
  assert.equal(stripAnilistHtml('&#39;quoted&#39; &nbsp;ok'), "'quoted' ok");
  assert.equal(stripAnilistHtml('a  \nb\n\n\n\nc'), 'a\nb\n\nc');
  assert.equal(stripAnilistHtml(null), '');
  assert.equal(stripAnilistHtml(undefined), '');
});
