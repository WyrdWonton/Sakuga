/**
 * Step 6b: MAL candidate scorer — pure functions, no DB, no network.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import type { MalAnime } from '../shared/mal';
import {
  candidateSeason,
  classifyMalMatch,
  findSeason,
  scoreMalCandidates,
  stripSeasonSuffix
} from '../shared/mal-match';

function mal(p: Partial<MalAnime> & { malId: number; title: string }): MalAnime {
  return {
    malId: p.malId,
    title: p.title,
    altTitles: p.altTitles ?? [],
    episodes: p.episodes ?? null,
    status: p.status ?? '',
    mediaType: p.mediaType ?? 'tv',
    genres: p.genres ?? [],
    synopsis: p.synopsis ?? '',
    score: p.score ?? null,
    studios: p.studios ?? [],
    coverUrl: p.coverUrl ?? '',
    season: p.season ?? '',
    year: p.year ?? null
  };
}

test('stripSeasonSuffix: season/part/ordinal/S# forms and year tails', () => {
  assert.deepEqual(stripSeasonSuffix('Gintama Season 2'), {
    base: 'Gintama',
    season: 2
  });
  assert.deepEqual(stripSeasonSuffix('My Hero Academia Part 2'), {
    base: 'My Hero Academia',
    season: 2
  });
  assert.deepEqual(stripSeasonSuffix('One Piece 2nd Season'), {
    base: 'One Piece',
    season: 2
  });
  assert.deepEqual(stripSeasonSuffix('Naruto S2'), { base: 'Naruto', season: 2 });
  assert.deepEqual(stripSeasonSuffix('Frieren Season 3 (2025)'), {
    base: 'Frieren',
    season: 3
  });
  assert.deepEqual(stripSeasonSuffix("Frieren: Beyond Journey's End"), {
    base: "Frieren: Beyond Journey's End",
    season: null
  });
  assert.deepEqual(stripSeasonSuffix('Fruits Basket (2019)'), {
    base: 'Fruits Basket',
    season: null
  });
});

test('findSeason: word ordinals, S# form, null when absent', () => {
  assert.equal(findSeason('Season 3'), 3);
  assert.equal(findSeason('third season'), 3);
  assert.equal(findSeason('Part 1'), 1);
  assert.equal(findSeason('S12'), 12);
  assert.equal(findSeason('Gintama'), null);
});

test('scoreMalCandidates: alt titles beat main titles; season suffix disambiguates', () => {
  // "Frieren" should match the entry whose ALT title is "Frieren".
  const c = scoreMalCandidates('Frieren', [
    mal({ malId: 61111, title: 'Frieren Season 2' }),
    mal({ malId: 5114, title: 'Sousou no Frieren', altTitles: ['Frieren'] })
  ]);
  assert.equal(c[0].mal.malId, 5114);
  // A "Season 2" query prefers the season-2 entry over the unmarked one.
  const c2 = scoreMalCandidates('Frieren Season 2', [
    mal({ malId: 5114, title: 'Sousou no Frieren', altTitles: ['Frieren'] }),
    mal({ malId: 61111, title: 'Frieren Season 2' })
  ]);
  assert.equal(c2[0].mal.malId, 61111);
  assert.ok(c2[0].score > c2[1].score);
});

test('episode count and media type break ties in the scorer', () => {
  const c = scoreMalCandidates(
    'Show',
    [
      mal({ malId: 2, title: 'Show', episodes: 24 }),
      mal({ malId: 1, title: 'Show', episodes: 12 })
    ],
    { episodes: 12, mediaType: 'tv' }
  );
  assert.equal(c[0].mal.malId, 1);
  assert.ok(c[0].score > c[1].score);

  const t = scoreMalCandidates(
    'Show',
    [
      mal({ malId: 1, title: 'Show', mediaType: 'movie' }),
      mal({ malId: 2, title: 'Show', mediaType: 'tv' })
    ],
    { mediaType: 'tv' }
  );
  assert.equal(t[0].mal.malId, 2);
});

test('classifyMalMatch: confident single winner is matched', () => {
  const r = classifyMalMatch('Attack on Titan', [
    mal({ malId: 16498, title: 'Shingeki no Kyojin', altTitles: ['Attack on Titan'], episodes: 25 })
  ]);
  assert.equal(r.verdict, 'matched');
  assert.equal(r.mal?.malId, 16498);
  assert.equal(r.candidates[0].malId, 16498);
});

test('classifyMalMatch: ambiguous or weak hits are uncertain, not matched', () => {
  // Two identical candidates: no clear winner.
  const tie = classifyMalMatch('Frieren', [
    mal({ malId: 1, title: 'Frieren' }),
    mal({ malId: 2, title: 'Frieren' })
  ]);
  assert.equal(tie.verdict, 'uncertain');
  // Plausible but below the matched bar (0.667 < 0.75).
  const weak = classifyMalMatch('One Piece', [
    mal({ malId: 2, title: 'One Piece Film Red' }),
    mal({ malId: 3, title: 'One Piece (TV)' })
  ]);
  assert.equal(weak.verdict, 'uncertain');
  // Season marked on the candidate but not on the query: ambiguous.
  const seasonOnly = classifyMalMatch('Frieren', [
    mal({ malId: 61111, title: 'Frieren Season 2' })
  ]);
  assert.equal(seasonOnly.verdict, 'uncertain');
});

test('classifyMalMatch: nothing plausible is unmatched', () => {
  const r = classifyMalMatch('Completely Unrelated Show', [
    mal({ malId: 1, title: 'Frieren' })
  ]);
  assert.equal(r.verdict, 'unmatched');
  assert.equal(r.mal, null);
  assert.deepEqual(classifyMalMatch('Frieren', []), {
    verdict: 'unmatched',
    mal: null,
    candidates: [],
    score: 0
  });
});

test('classifyMalMatch: candidate list is capped at 5, best first', () => {
  // Seven plausible season entries (all score 0.9, tied): the candidate
  // list must come back capped at 5.
  const cands = Array.from({ length: 7 }, (_, i) =>
    mal({ malId: i + 1, title: `Frieren S${i + 1}` })
  );
  const r = classifyMalMatch('Frieren', cands);
  assert.equal(r.candidates.length, 5);
});

test('candidateSeason: title first, then alt titles', () => {
  assert.equal(
    candidateSeason(mal({ malId: 1, title: 'Frieren', altTitles: ['Frieren Season 2'] })),
    2
  );
  assert.equal(candidateSeason(mal({ malId: 2, title: 'Gintama' })), null);
});
