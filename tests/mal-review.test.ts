/**
 * Step 6c: MAL review data — mal_map verdict/candidates, mal_skip, and the
 * combined review list. Hermetic, temp dir.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { listMalReview } from '../core/mal/review';
import { runMalMatch } from '../core/mal/match';
import { chainStub, fixture } from './discover-stub';

function fresh(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-db-'));
  db.openDb(dir);
}

function finish(): void {
  db.closeDb();
}

test('mal_map: verdict + candidates stored and round-trip', () => {
  fresh();
  db.addLibrary('mock', 'frieren', 'Frieren', '');
  db.addLibrary('mock', 'gintama', 'Gintama', '');
  const id1 = db.getLibraryEntry('mock', 'frieren')!.id;
  const id2 = db.getLibraryEntry('mock', 'gintama')!.id;
  db.upsertMalMap(id1, 5114, 'Sousou no Frieren', 39, {
    verdict: 'uncertain',
    candidates: [
      { malId: 5114, title: 'Sousou no Frieren', episodes: 39 },
      { malId: 61111, title: 'Frieren: Beyond Journey S2', episodes: null }
    ]
  });
  db.upsertMalMap(id2, 1910, 'Gintama', null, {
    confirmed: true,
    verdict: 'matched',
    candidates: []
  });
  const rows = db.listMalMap();
  const r1 = rows.find((r) => r.library_id === id1)!;
  assert.equal(r1.verdict, 'uncertain');
  assert.equal(r1.confirmed, false);
  assert.equal(r1.candidates.length, 2);
  assert.equal(r1.candidates[0].malId, 5114);
  const r2 = rows.find((r) => r.library_id === id2)!;
  assert.equal(r2.verdict, 'matched');
  assert.equal(r2.confirmed, true);
  assert.deepEqual(r2.candidates, []);
  // Re-upsert without candidates must keep the old candidates (COALESCE).
  db.upsertMalMap(id1, 5114, 'Sousou no Frieren', 39, {
    verdict: 'uncertain'
  });
  assert.equal(
    db.listMalMap().find((r) => r.library_id === id1)!.candidates.length,
    2
  );
  finish();
});

test('mal_skip: skip/unskip round-trip, idempotent, cascades', () => {
  fresh();
  db.addLibrary('mock', 'naruto', 'Naruto', '');
  const id = db.getLibraryEntry('mock', 'naruto')!.id;
  db.skipMalEntry(id);
  db.skipMalEntry(id); // idempotent
  assert.deepEqual(db.listMalSkip(), [id]);
  db.unskipMalEntry(id);
  assert.deepEqual(db.listMalSkip(), []);
  db.skipMalEntry(id);
  db.removeLibrary('mock', 'naruto');
  assert.deepEqual(db.listMalSkip(), []);
  finish();
});

test('review list: joins library + mal_map + skip flags', () => {
  fresh();
  db.addLibrary('mock', 'a', 'Alpha', '', 'watching');
  db.addLibrary('mock', 'b', 'Beta', '', 'completed');
  db.addLibrary('mock', 'c', 'Gamma', '', 'dropped');
  const ia = db.getLibraryEntry('mock', 'a')!.id;
  const ib = db.getLibraryEntry('mock', 'b')!.id;
  db.upsertMalMap(ia, 5114, 'Alpha MAL', 12, {
    confirmed: true,
    verdict: 'matched',
    candidates: []
  });
  db.upsertMalMap(ib, 6000, 'Beta MAL', null, {
    verdict: 'uncertain',
    candidates: [{ malId: 6000, title: 'Beta MAL', episodes: null }]
  });
  db.skipMalEntry(ib);
  const rows = listMalReview();
  assert.equal(rows.length, 3);
  const a = rows.find((r) => r.libraryId === ia)!;
  assert.equal(a.mal?.verdict, 'matched');
  assert.equal(a.mal?.confirmed, true);
  assert.equal(a.skipped, false);
  const b = rows.find((r) => r.libraryId === ib)!;
  assert.equal(b.skipped, true);
  assert.equal(b.mal?.verdict, 'uncertain');
  assert.equal(b.watched, 0);
  const gamma = rows.find((r) => r.title === 'Gamma')!;
  assert.equal(gamma.mal, null);
  assert.equal(gamma.skipped, false);
  finish();
});

// ---- the match runner can land in either id space ----

function mediaStub(): unknown {
  // The chain's search document answers with two candidates: a title AniList
  // knows that MyAnimeList does not (idMal null), and one both providers have.
  const body = JSON.parse(JSON.stringify(fixture('search.json'))) as {
    data: { Page: { media: Record<string, unknown>[] } };
  };
  const mk = (
    id: number,
    idMal: number | null,
    title: string,
    episodes: number
  ): Record<string, unknown> => ({
    id,
    idMal,
    isAdult: false,
    type: 'ANIME',
    title: { romaji: title, english: null, native: null },
    coverImage: { extraLarge: null, large: null },
    format: 'TV',
    status: 'FINISHED',
    episodes,
    duration: 24,
    season: 'winter',
    seasonYear: 2006,
    averageScore: 70,
    popularity: 100,
    genres: ['Drama'],
    nextAiringEpisode: null
  });
  body.data.Page.media = [
    mk(90400, null, 'A Story Only AniList Tells', 12),
    mk(5114, 5114, 'Fullmetal Alchemist', 51)
  ];
  return body;
}

test('runMalMatch: an AniList-only title is matched into the AniList space', async () => {
  fresh();
  db.addLibrary('mock', 'only-anilist', 'A Story Only AniList Tells', '', 'watching');
  db.addLibrary('mock', 'both-ids', 'Fullmetal Alchemist', '', 'watching');

  const s = chainStub({ anilist: { status: 200, body: mediaStub() } });
  const summary = await runMalMatch(null, () => {}, s.deps);
  assert.equal(
    summary.serviceDown,
    false,
    'AniList answered, so the run finished instead of giving up'
  );
  assert.equal(summary.matched, 2, JSON.stringify(summary));
  assert.equal(
    s.malCalls.length,
    0,
    'the official MyAnimeList API was not asked: AniList answered first'
  );

  const rows = new Map(db.listMalMap().map((m) => [m.title, m]));
  const only = rows.get('A Story Only AniList Tells')!;
  assert.equal(only.id_space, 'anilist', 'no idMal means no MyAnimeList id');
  assert.equal(only.mal_id, 90400, 'the AniList id is what mal_id holds');
  assert.equal(only.anilist_id, 90400, 'and it is named as an AniList id too');
  assert.deepEqual(
    only.candidates.map((c) => ({ malId: c.malId, anilistId: c.anilistId })),
    [
      { malId: 90400, anilistId: 90400 },
      { malId: 5114, anilistId: 5114 }
    ],
    'the review screen keeps both ids for every candidate it offers'
  );

  const both = rows.get('Fullmetal Alchemist')!;
  assert.equal(both.id_space, 'mal', 'a title both providers have stays MAL-space');
  assert.equal(both.mal_id, 5114);
  assert.equal(both.anilist_id, 5114, 'and still remembers the AniList id');
  finish();
});

test('runMalMatch: a candidate with no id in either space cannot be stored', async () => {
  fresh();
  db.addLibrary('mock', 'no-id', 'Unknowable Title', '', 'watching');
  const body = mediaStub() as { data: { Page: { media: Record<string, unknown>[] } } };
  body.data.Page.media.forEach((m) => {
    m.idMal = null;
  });
  body.data.Page.media[0].id = 0; // no usable id in either direction
  body.data.Page.media[0].title = {
    romaji: 'Unknowable Title',
    english: null,
    native: null
  };
  const s = chainStub({ anilist: { status: 200, body } });
  const summary = await runMalMatch(null, () => {}, s.deps);
  assert.equal(summary.unmatched, 1, JSON.stringify(summary));
  assert.equal(db.listMalMap().length, 0, 'nothing was written for it');
  finish();
});
