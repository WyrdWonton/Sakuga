/**
 * The title-language option.
 *
 * AniList titles can be shown in the language the user picks (Settings >
 * Anime data > Title language): Romaji (the default — every title stays
 * exactly what it was before the option existed), English, or the native
 * title. This file covers the whole path:
 *
 *  - the pure helpers (chains, fallbacks, sanitising),
 *  - the normalise pref (every AniList surface goes through titleOf),
 *  - the Discover cache keys (a row cached under one language is never
 *    served under another — including the in-memory schedule cache),
 *  - migration 33 (the variant columns) and the backfill (stored once,
 *    batched, retried only when it failed),
 *  - toEntryInfo (the display pick and the search names),
 *  - the library search (a row is findable in any language),
 *  - the settings round-trip (default + a hand-edited file).
 *
 * Offline throughout: the AniList calls go through tests/anilist-stub.ts,
 * the database through a temp dir per test.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { addManga } from '../db/manga';
import { loadSettings } from '../core/settings';
import {
  TITLE_LANGUAGES,
  TITLE_LANGUAGE_LABELS,
  pickTitle,
  sanitizeTitleLanguage
} from '../shared/title-language';
import {
  mediaToAnimeMeta,
  setTitleLanguagePref,
  titleLanguage
} from '../core/anilist/normalize';
import type { AnilistMedia } from '../core/anilist/types';
import {
  clearAnilistDiscoverCache,
  detailCacheKey,
  genreAnimeCacheKey,
  genresCacheKey,
  getSchedule,
  recommendationsCacheKey,
  relationsCacheKey,
  scheduleCacheKey,
  seasonCacheKey,
  topCacheKey,
  trailerCacheKey
} from '../core/anilist/discover';
import {
  VARIANT_BATCH,
  backfillLibraryVariants,
  fetchTitleVariants,
  type VariantFetch
} from '../core/anilist/variants';
import { toEntryInfo } from '../core/ipc';
import {
  defaultLibraryView,
  filterLibrary
} from '../shared/library-filter';
import type { LibraryEntryInfo } from '../shared/ipc';
import { anilistStub, fixture } from './anilist-stub';

function fresh(): void {
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-title-lang-'));
  db.openDb(dir);
  clearAnilistDiscoverCache();
}

/** A media node shaped like the AniList documents answer (all three titles). */
function mediaWithTitles(title: {
  romaji?: string | null;
  english?: string | null;
  native?: string | null;
}): AnilistMedia {
  return { id: 21, title } as AnilistMedia;
}

// ---------------------------------------------------------------------------
// the pure helpers
// ---------------------------------------------------------------------------

test('sanitizeTitleLanguage keeps the three choices and defaults everything else', () => {
  assert.equal(sanitizeTitleLanguage('romaji'), 'romaji');
  assert.equal(sanitizeTitleLanguage('english'), 'english');
  assert.equal(sanitizeTitleLanguage('native'), 'native');
  assert.equal(sanitizeTitleLanguage(undefined), 'romaji');
  assert.equal(sanitizeTitleLanguage(null), 'romaji');
  assert.equal(sanitizeTitleLanguage('ENGLISH'), 'romaji');
  assert.equal(sanitizeTitleLanguage(' Klingon '), 'romaji');
  assert.equal(sanitizeTitleLanguage(42), 'romaji');
});

test('pickTitle follows the language chain and falls back through every variant', () => {
  const full = {
    romaji: 'Frieren',
    english: "Frieren: Beyond Journey's End",
    native: 'フリーレン'
  };
  assert.equal(pickTitle(full, 'romaji'), 'Frieren');
  assert.equal(pickTitle(full, 'english'), "Frieren: Beyond Journey's End");
  assert.equal(pickTitle(full, 'native'), 'フリーレン');
  // an unknown choice is the default, not an empty title
  assert.equal(pickTitle(full, 'nonsense'), 'Frieren');
  // every chain ends romaji → english → native, so a gap never empties a title
  const romajiOnly = { romaji: 'Naruto', english: null, native: null };
  assert.equal(pickTitle(romajiOnly, 'english'), 'Naruto');
  assert.equal(pickTitle(romajiOnly, 'native'), 'Naruto');
  const englishOnly = { romaji: null, english: 'English only', native: null };
  assert.equal(pickTitle(englishOnly, 'romaji'), 'English only');
  assert.equal(pickTitle(englishOnly, 'native'), 'English only');
  // whitespace is not a title; nothing at all is ''
  assert.equal(pickTitle({ romaji: '  X  ' }, 'native'), 'X');
  assert.equal(pickTitle({ romaji: '   ', english: 'Y' }, 'romaji'), 'Y');
  assert.equal(pickTitle({}, 'english'), '');
  assert.equal(pickTitle(null, 'english'), '');
  assert.equal(pickTitle(undefined, 'native'), '');
});

test('the label table covers every choice exactly once', () => {
  assert.deepEqual([...TITLE_LANGUAGES].sort(), ['english', 'native', 'romaji']);
  for (const l of TITLE_LANGUAGES) {
    assert.ok(TITLE_LANGUAGE_LABELS[l].trim() !== '', `${l} has a label`);
  }
});

// ---------------------------------------------------------------------------
// the normalise pref
// ---------------------------------------------------------------------------

test('the default pref is romaji — every AniList title stays exactly as before', () => {
  setTitleLanguagePref('romaji');
  assert.equal(titleLanguage(), 'romaji');
  const meta = mediaToAnimeMeta(
    mediaWithTitles({ romaji: 'Frieren', english: 'Frieren: Beyond', native: 'フリーレン' })
  );
  assert.equal(meta.title, 'Frieren');
});

test('each language picks its field and falls back when the entry has no variant', () => {
  const full = mediaWithTitles({
    romaji: 'Frieren',
    english: "Frieren: Beyond Journey's End",
    native: 'フリーレン'
  });
  setTitleLanguagePref('english');
  assert.equal(mediaToAnimeMeta(full).title, "Frieren: Beyond Journey's End");
  setTitleLanguagePref('native');
  assert.equal(mediaToAnimeMeta(full).title, 'フリーレン');
  // a title with gaps still answers: english setting, no english → romaji
  setTitleLanguagePref('english');
  assert.equal(
    mediaToAnimeMeta(mediaWithTitles({ romaji: 'Naruto', english: null, native: null })).title,
    'Naruto'
  );
  // native setting, no native and no english → romaji
  setTitleLanguagePref('native');
  assert.equal(
    mediaToAnimeMeta(mediaWithTitles({ romaji: 'Naruto' })).title,
    'Naruto'
  );
  setTitleLanguagePref('romaji');
});

test('a junk pref value falls back to romaji instead of losing titles', () => {
  setTitleLanguagePref('Klingon');
  assert.equal(titleLanguage(), 'romaji');
  assert.equal(
    mediaToAnimeMeta(mediaWithTitles({ romaji: 'R', english: 'E', native: 'N' })).title,
    'R'
  );
  setTitleLanguagePref(undefined);
  assert.equal(titleLanguage(), 'romaji');
  setTitleLanguagePref('romaji');
});

test('the matcher names do not depend on the display setting', () => {
  // The display setting decides WHICH title is shown; the matcher must keep
  // every name in every language, or a source row named in romaji would stop
  // matching an entry shown in english (and the reverse).
  const m = mediaWithTitles({
    romaji: 'Sousou no Frieren',
    english: "Frieren: Beyond Journey's End",
    native: 'フリーレンの葬い'
  });
  m.synonyms = ['Frieren'];
  setTitleLanguagePref('romaji');
  const underRomaji = mediaToAnimeMeta(m).altTitles;
  setTitleLanguagePref('english');
  const underEnglish = mediaToAnimeMeta(m).altTitles;
  setTitleLanguagePref('native');
  const underNative = mediaToAnimeMeta(m).altTitles;
  assert.deepEqual(underEnglish, underRomaji, 'the name set is the same whatever is displayed');
  assert.deepEqual(underNative, underRomaji);
  for (const name of ['Sousou no Frieren', "Frieren: Beyond Journey's End", 'フリーレンの葬い', 'Frieren']) {
    assert.ok(underRomaji.includes(name), `${name} is in the matcher's names`);
  }
  setTitleLanguagePref('romaji');
});

// ---------------------------------------------------------------------------
// the Discover cache keys
// ---------------------------------------------------------------------------

test('Discover cache keys carry the title language', () => {
  setTitleLanguagePref('romaji');
  assert.equal(seasonCacheKey(), 'v3:season:romaji');
  assert.equal(scheduleCacheKey(), 'v3:schedule:romaji');
  assert.equal(topCacheKey('popular', 1), 'v3:top:popular:romaji:1');
  assert.equal(genreAnimeCacheKey('Action', 2), 'v3:genreAnime:Action:romaji:2');
  setTitleLanguagePref('english');
  assert.equal(seasonCacheKey(), 'v3:season:english');
  assert.notEqual(seasonCacheKey(), 'v3:season:romaji', 'a language switch never reuses a row');
  assert.equal(topCacheKey('popular', 1), 'v3:top:popular:english:1');
  // an explicit language wins over the pref (the key functions are pure)
  assert.equal(seasonCacheKey('native'), 'v3:season:native');
  // genre NAMES and trailer urls hold no titles: no language segment
  assert.equal(genresCacheKey(), 'v3:genres');
  const ref = { anilistId: 21, media: 'ANIME' as const };
  setTitleLanguagePref('romaji');
  assert.equal(detailCacheKey(ref), 'v3:detail:romaji:anilist:21');
  assert.equal(relationsCacheKey(ref), 'v4:relations:romaji:anilist:21');
  assert.equal(recommendationsCacheKey(ref), 'v3:recommendations:romaji:anilist:21');
  assert.equal(trailerCacheKey(ref), 'v3:trailer:anilist:21');
  setTitleLanguagePref('english');
  assert.equal(detailCacheKey(ref), 'v3:detail:english:anilist:21');
  assert.equal(trailerCacheKey(ref), 'v3:trailer:anilist:21', 'the trailer key is language-free');
  setTitleLanguagePref('romaji');
});

test('the in-memory schedule cache remembers the language it was filled under', async () => {
  fresh();
  const s = anilistStub({ status: 200, body: fixture('discover-schedule.json') });
  setTitleLanguagePref('romaji');
  const a = await getSchedule(s.deps);
  assert.ok(a && a.length > 0, 'the schedule answered');
  const callsAfterFirst = s.calls.length;
  setTitleLanguagePref('english');
  const b = await getSchedule(s.deps);
  assert.ok(b && b.length > 0);
  assert.ok(
    s.calls.length > callsAfterFirst,
    'the second language is a real request, not the memory cache'
  );
  // the fixture carries entries with an English title: at least one shown
  // title changed with the setting
  assert.ok(
    a!.some((e, i) => b![i] && b![i].title !== e.title),
    'at least one schedule title follows the setting'
  );
  setTitleLanguagePref('romaji');
});

// ---------------------------------------------------------------------------
// migration 33 + the backfill
// ---------------------------------------------------------------------------

test('migration 33 adds the variant columns to library', () => {
  fresh();
  assert.equal(db.LATEST_DB_VERSION, 33, 'the variants migration is the latest');
  const cols = db
    .getDb()
    .prepare(`SELECT name FROM pragma_table_info('library')`)
    .all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  for (const c of ['title_romaji', 'title_english', 'title_native', 'title_variants_at']) {
    assert.ok(names.has(c), `library has ${c}`);
  }
});

test('the backfill stores the variants once and then stops asking', async () => {
  fresh();
  db.addLibraryForTitle(9253, 'anikoto', '88', 'Steins;Gate', 'c.png', 'watching');
  db.addLibraryForTitle(21, 'anikoto', '90', 'Frieren', 'f.png', 'watching');
  // an unmatched row is NOT a candidate: there is no AniList title behind it
  db.addLibraryEntry('anikoto', '99', 'Unknown Show', 'u.png');
  const cands = db.libraryVariantCandidates('anime');
  assert.equal(cands.length, 2, 'only the matched rows are candidates');

  const seen: number[][] = [];
  const stub: VariantFetch = async (ids) => {
    seen.push([...ids]);
    return new Map(
      ids.map((id) => [
        id,
        { anilistId: id, romaji: `R${id}`, english: `E${id}`, native: `N${id}` }
      ])
    );
  };
  const r = await backfillLibraryVariants('anime', stub);
  assert.equal(r.asked, 2);
  assert.equal(r.stored, 2);
  assert.equal(r.absent, 0);
  assert.equal(r.failedBatches, 0);
  assert.equal(seen.length, 1, 'two ids fit one page');
  assert.deepEqual([...(seen[0] ?? [])].sort(), [21, 9253], 'both ids in the one batch');
  assert.equal(db.libraryVariantCandidates('anime').length, 0, 'nothing left to ask');

  const row = db.getLibraryEntry('anikoto', '88');
  assert.ok(row);
  assert.equal(row!.title_english, 'E9253');
  assert.equal(row!.title_romaji, 'R9253');
  assert.equal(row!.title_native, 'N9253');
  assert.ok((row!.title_variants_at ?? 0) > 0, 'the fetch is stamped');

  // a second pass asks for nothing
  const again = await backfillLibraryVariants('anime', async () => {
    throw new Error('must not be asked again');
  });
  assert.equal(again.asked, 0);
});

test('a failed batch stamps nothing and the next pass retries it', async () => {
  fresh();
  db.addLibraryForTitle(9253, 'anikoto', '88', 'Steins;Gate', 'c.png', 'watching');
  const down = await backfillLibraryVariants('anime', async () => null);
  assert.equal(down.failedBatches, 1);
  assert.equal(down.stored, 0);
  assert.equal(db.libraryVariantCandidates('anime').length, 1, 'still a candidate');
  assert.equal(db.getLibraryEntry('anikoto', '88')!.title_variants_at, null);

  const up = await backfillLibraryVariants('anime', async (ids) => {
    assert.deepEqual(ids, [9253], 'the retry asks for the same id');
    return new Map([[9253, { anilistId: 9253, romaji: null, english: null, native: null }]]);
  });
  assert.equal(up.stored, 1);
  assert.equal(db.libraryVariantCandidates('anime').length, 0);
});

test('an id AniList did not return is stamped absent, not retried forever', async () => {
  fresh();
  db.addLibraryForTitle(9253, 'anikoto', '88', 'Steins;Gate', 'c.png', 'watching');
  // a successful batch with no rows for the id (removed, or hidden)
  const r = await backfillLibraryVariants('anime', async () => new Map());
  assert.equal(r.absent, 1);
  assert.equal(r.stored, 0);
  const row = db.getLibraryEntry('anikoto', '88')!;
  assert.ok((row.title_variants_at ?? 0) > 0, 'stamped: there is no answer coming');
  assert.equal(row.title_english, null);
  assert.equal(db.libraryVariantCandidates('anime').length, 0);
});

test('the backfill pages in batches of VARIANT_BATCH and is per medium', async () => {
  fresh();
  const n = VARIANT_BATCH + 10;
  for (let i = 0; i < n; i++) {
    db.addLibraryForTitle(1000 + i, 'anikoto', String(i), `Show ${i}`, 'c.png', 'watching');
  }
  // one manga entry: the anime pass must not touch it
  addManga({
    sourceId: 'weebcentral',
    mangaId: 'w1',
    title: 'Manga One',
    cover: 'm.png',
    anilistId: 555
  });
  assert.equal(db.libraryVariantCandidates('anime').length, n);
  assert.equal(db.libraryVariantCandidates('manga').length, 1);

  const sizes: number[] = [];
  const r = await backfillLibraryVariants('anime', async (ids) => {
    sizes.push(ids.length);
    return new Map(
      ids.map((id) => [id, { anilistId: id, romaji: null, english: null, native: null }])
    );
  });
  assert.deepEqual(sizes, [VARIANT_BATCH, 10], 'one page per batch');
  assert.equal(r.stored, n);
  assert.equal(db.libraryVariantCandidates('manga').length, 1, 'manga untouched');

  const m = await backfillLibraryVariants('manga', async (ids) => {
    assert.deepEqual(ids, [555]);
    return new Map([[555, { anilistId: 555, romaji: null, english: null, native: null }]]);
  });
  assert.equal(m.stored, 1);
  assert.equal(db.libraryVariantCandidates('manga').length, 0);
});

test('fetchTitleVariants asks id_in per medium, trims, and answers null on failure', async () => {
  const s = anilistStub({
    status: 200,
    body: {
      data: {
        Page: {
          media: [
            { id: 1, title: { romaji: ' A ', english: '', native: null } },
            { id: 2, title: null }
          ]
        }
      }
    }
  });
  const got = await fetchTitleVariants([1, 2], 'anime', s.deps);
  assert.ok(got);
  assert.equal(got!.get(1)!.romaji, 'A', 'trimmed');
  assert.equal(got!.get(1)!.english, null, 'empty is null');
  assert.equal(got!.get(2)!.romaji, null, 'a null title is all nulls');
  const call = s.calls[0]!;
  assert.deepEqual(call.variables.ids, [1, 2]);
  assert.equal(call.variables.type, 'ANIME');
  assert.match(call.query, /id_in: \$ids/);

  const manga = anilistStub({
    status: 200,
    body: { data: { Page: { media: [{ id: 7, title: { romaji: 'M', english: null, native: null } }] } } }
  });
  const gm = await fetchTitleVariants([7], 'manga', manga.deps);
  assert.equal(gm!.get(7)!.romaji, 'M');
  assert.equal(manga.calls[0]!.variables.type, 'MANGA');

  const dead = anilistStub({ status: 503, body: { data: null } });
  assert.equal(await fetchTitleVariants([1], 'anime', dead.deps), null, 'no answer is null');
});

// ---------------------------------------------------------------------------
// toEntryInfo: the display pick and the search names
// ---------------------------------------------------------------------------

function entryInfoFor(sourceId: string, animeId: string): LibraryEntryInfo {
  const row = db.getLibraryEntry(sourceId, animeId);
  assert.ok(row, 'the row exists');
  return toEntryInfo(row!);
}

test('toEntryInfo shows the stored words by default and the variant under a setting', () => {
  fresh();
  db.addLibraryForTitle(9253, 'anikoto', '88', 'Steins;Gate 0', 'c.png', 'watching');
  const row = db.getLibraryEntry('anikoto', '88')!;
  db.storeTitleVariants(row.id, {
    romaji: 'Steins;Gate 0',
    english: 'Steins;Gate 0',
    native: 'シュタインズ・ゲート ZERO'
  });

  setTitleLanguagePref('romaji');
  assert.equal(entryInfoFor('anikoto', '88').title, 'Steins;Gate 0');
  setTitleLanguagePref('english');
  assert.equal(entryInfoFor('anikoto', '88').title, 'Steins;Gate 0');
  setTitleLanguagePref('native');
  assert.equal(entryInfoFor('anikoto', '88').title, 'シュタインズ・ゲート ZERO');
  setTitleLanguagePref('romaji');
});

test('a setting with no variant for the entry keeps the stored words', () => {
  fresh();
  db.addLibraryForTitle(9253, 'anikoto', '88', 'Steins;Gate', 'c.png', 'watching');
  const row = db.getLibraryEntry('anikoto', '88')!;
  // fetched, but AniList has no English for this title
  db.storeTitleVariants(row.id, { romaji: 'Steins;Gate', english: null, native: null });
  setTitleLanguagePref('english');
  assert.equal(entryInfoFor('anikoto', '88').title, 'Steins;Gate');
  // never fetched at all (the backfill has not answered yet)
  db.storeTitleVariants(row.id, null);
  setTitleLanguagePref('native');
  assert.equal(entryInfoFor('anikoto', '88').title, 'Steins;Gate');
  setTitleLanguagePref('romaji');
});

test('an unmatched entry keeps its own words whatever the setting says', () => {
  fresh();
  db.addLibraryEntry('anikoto', '99', 'Unknown Show', 'u.png');
  setTitleLanguagePref('english');
  const info = entryInfoFor('anikoto', '99');
  assert.equal(info.title, 'Unknown Show');
  assert.equal(info.anilistId, null);
  assert.deepEqual(info.searchTitles, ['Unknown Show']);
  setTitleLanguagePref('romaji');
});

test('searchTitles carries every name the entry answers to, deduped', () => {
  fresh();
  db.addLibraryForTitle(9253, 'anikoto', '88', 'Steins;Gate', 'c.png', 'watching');
  const row = db.getLibraryEntry('anikoto', '88')!;
  db.storeTitleVariants(row.id, {
    romaji: 'Steins;Gate',
    english: 'Steins;Gate',
    native: 'シュタインズ・ゲート'
  });
  const info = entryInfoFor('anikoto', '88');
  assert.deepEqual(info.searchTitles, ['Steins;Gate', 'シュタインズ・ゲート']);
});

// ---------------------------------------------------------------------------
// the library search
// ---------------------------------------------------------------------------

function info(over: Partial<LibraryEntryInfo>): LibraryEntryInfo {
  return {
    id: 1,
    sourceId: 'anikoto',
    animeId: '88',
    title: 'x',
    cover: 'c',
    bookshelfIds: [],
    status: 'watching',
    knownEpisodeCount: null,
    completedEpisodes: 0,
    lastEpisodeId: null,
    lastEpisodeNumber: null,
    lastSourceId: null,
    lastAnimeId: null,
    lastPosition: 0,
    lastDuration: 0,
    lastWatchedAt: 0,
    addedAt: 0,
    malId: null,
    anilistId: null,
    aliases: [],
    score: null,
    notes: '',
    startedAt: null,
    finishedAt: null,
    favorite: false,
    tags: [],
    ...over
  };
}

test('the library search finds a row by any of its names, not only the shown one', () => {
  const entries = [
    info({
      id: 1,
      title: 'フリーレン',
      searchTitles: ['フリーレン', 'Frieren', "Frieren: Beyond Journey's End"]
    }),
    info({ id: 2, title: 'Other Show', searchTitles: ['Other Show'] })
  ];
  const view = { ...defaultLibraryView(), search: 'frieren' };
  const got = filterLibrary(entries, view);
  assert.equal(got.length, 1, 'the romaji-known row is found under the english name');
  assert.equal(got[0]!.id, 1);
  // the shown title still matches, and an absent searchTitles does not crash
  const view2 = { ...defaultLibraryView(), search: 'フリー' };
  assert.equal(filterLibrary(entries, view2).length, 1);
  const view3 = { ...defaultLibraryView(), search: 'other' };
  assert.equal(filterLibrary(entries, view3)[0]!.id, 2);
  const legacy = info({ id: 3, title: 'No Search Titles' });
  assert.equal(filterLibrary([legacy], { ...defaultLibraryView(), search: 'search' }).length, 1);
});

// ---------------------------------------------------------------------------
// the settings round-trip
// ---------------------------------------------------------------------------

test('settings default to romaji and a hand-edited file is sanitized on load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-title-settings-'));
  assert.equal(loadSettings(dir).titleLanguage, 'romaji');
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({ titleLanguage: 'english' })
  );
  assert.equal(loadSettings(dir).titleLanguage, 'english');
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({ titleLanguage: ' Klingon ' })
  );
  assert.equal(loadSettings(dir).titleLanguage, 'romaji');
  fs.rmSync(dir, { recursive: true, force: true });
});