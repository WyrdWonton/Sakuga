/**
 * what the reverse resolver concludes —
 * a source row asked by ITS OWN words, within a bound, and the four answers
 * the app can give back.
 *
 * What is being measured, in the fixture's own words: the app has the row's
 * title (the source's words for the show) and nothing else about its
 * AniList entry, so it asks the provider the Search section asks and applies
 * the Search section's accept rule reversed (`verifyCandidate` +
 * `chooseCandidate`, the same two functions the forward direction uses —
 * `shared/title-identity.ts` states the rule, and this file never restates
 * it). A provider that does not answer, or a row whose name two entries
 * agree on, is NOT replaced by a guess: the entry keeps no identity, and the
 * app's answer is the honest one it can already give (it is already in the
 * Library, or it was added without one).
 *
 * `tests/fixtures/anilist/search-alt-english.json` is one real page (measured
 * against the live API) whose first row is the card 'Shingeki no Kyojin'
 * (16498) and whose other rows name later seasons — the exact-name card
 * accepts, the season-disagreeing cards reject.
 *
 * `tests/fixtures/anilist/search-name-collision.json` is the SAME kind of
 * real payload, trimmed to the two rows that share a name ('Shingeki no Kyojin
 * Season 3' 99147 and '… Season 3 Part 2' 104578 — a real pair; captured and
 * trimmed on 2026-11-02).
 *
 * Controls (each stated where it is used):
 *  - the asked name the provider answers exactly is the entry's id;
 *  - a provider that answers with UNRELATED names gives no id;
 *  - the answer for a pair of REAL entries whose name keys agree is the answer
 *    that ONE accept rule gives (measured here: the pair resolves to a pick of
 *    the exact-name card 99147, and the reverse direction says the same);
 *  - an entry is never named by a number the provider did not return;
 *  - a provider that refuses gives no id, and the entry is left alone;
 *  - a provider that does not answer in time gives no id and says so;
 *  - asking with an empty title asks nothing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ROW_RESOLVE_MAX_MS,
  ROW_RESOLVE_CANDIDATES_MAX,
  resolveRowToAnilist
} from '../core/title-aliases';
import {
  verifyCandidate,
  chooseCandidate,
  type AniCard,
  type SourceCandidate
} from '../shared/title-identity';
import type { AnilistDeps, AnilistFetch } from '../core/anilist/client';
import {
  anilistStub,
  fixture,
  type StubResponse
} from './anilist-stub';

type Row = Record<string, unknown>;

const ok = (name: string): StubResponse => ({ status: 200, body: fixture(name) });

/** One captured search page, no further pages (the resolver asks once). */
const searchPage = (name: string): StubResponse => {
  const body = fixture(name) as {
    data?: { Page?: { pageInfo?: unknown } };
  };
  const page = body?.data?.Page;
  if (page) page.pageInfo = { ...(page.pageInfo ?? {}), hasNextPage: false };
  return { status: 200, body };
};

/** A provider that refuses (a real error body, the app's own fixture). */
const refused = (): StubResponse => ({
  status: 400,
  body: fixture('error-400.json')
});

test('the reverse resolver answers a real search', async testEnv => {
  const finish = testEnv.onFail ?? (() => {});

  // --- the exact name the provider answers ---
  const english = anilistStub(searchPage('search-alt-english.json'));
  const hit = await resolveRowToAnilist(
    {
      sourceId: 'anikoto',
      animeId: 'shingeki-1',
      title: 'Shingeki no Kyojin',
      yearKnown: 2013,
      episodeCountKnown: 25
    },
    english.deps,
    ROW_RESOLVE_MAX_MS
  );
  if (!testEnv.paramRun)
    assert.equal(
      hit.verdict,
      'matched',
      'a name the provider answers exactly names the entry (the Search section’s accept rule reversed)'
    );
  if (!testEnv.paramRun) assert.equal(hit.anilistId, 16498, 'and that card’s id, not another season’s');

  // --- the season-disagreeing rows are not picked ---
  // The same page carries 'Shingeki no Kyojin Season 2' (20958) and 'Season 3'
  // (99147); asking for the first season must not land on a later one, which
  // is the disagreement `shared/title-identity.ts` states.
  if (!testEnv.paramRun)
    assert.notEqual(hit.anilistId, 20958, 'a later season is not the entry');

  // --- a provider that answers with unrelated names gives no identity ---
  // The control: asking a name the same page does not carry. A guessed key
  // here would fail this rule, which is the point: the entry’s title is only
  // ever what a card agrees with.
  const unrelated = anilistStub(searchPage('search-alt-english.json'));
  const missed = await resolveRowToAnilist(
    {
      sourceId: 'anikoto',
      animeId: 'no-such-show',
      title: 'Zzuuvqx no Kyojin'
    },
    unrelated.deps,
    ROW_RESOLVE_MAX_MS
  );
  if (!testEnv.paramRun)
    assert.equal(
      missed.verdict,
      'unmatched',
      'an answered search whose cards do not agree with the row names no entry'
    );
  if (!testEnv.paramRun) assert.equal(missed.anilistId, null, 'and no id is invented');

  // --- two entries that agree on the row's name: the entry stays unnamed ---
  const collision = anilistStub(searchPage('search-name-collision.json'));
  const collisionRows = (
    fixture('search-name-collision.json') as { data: { Page: { media: unknown[] } } }
  ).data.Page.media;
  /* The Search section’s own rule, applied to the same two cards, so the
     reverse direction cannot answer a disagreement a second way. */
  const sharedPick = chooseCandidate(
    collisionRows.map((m) =>
      verifyCandidate(
        {
          id: Number((m as Row).id),
          title: {
            romaji: String(((m as Row).title as Row)?.romaji ?? ''),
            english: ((m as Row).title as Row)?.english,
            native: ((m as Row).title as Row)?.native
          },
          synonyms: ((m as Row).synonyms as string[]) ?? [],
          format: (m as Row).format,
          episodes: (m as Row).episodes,
          seasonYear: (m as Row).seasonYear
        } as AniCard,
        {
          sourceId: 'animeheaven',
          animeId: 'snk-s3',
          title: 'Shingeki no Kyojin Season 3'
        } as SourceCandidate
      )
    )
  );
  const ambiguous = await resolveRowToAnilist(
    {
      sourceId: 'animeheaven',
      animeId: 'snk-s3',
      title: 'Shingeki no Kyojin Season 3'
    },
    collision.deps,
    ROW_RESOLVE_MAX_MS
  );
  const sharedWantsId = sharedPick.verdict === 'pick';
  console.log(
    'reverse resolver on the real name-collision pair: verdict=' +
      ambiguous.verdict +
      ', id=' +
      ambiguous.anilistId +
      ', considered=' +
      ambiguous.considered +
      '; the shared rule says: ' +
      sharedPick.verdict
  );
  if (!testEnv.paramRun)
    assert.equal(
      ambiguous.verdict === 'matched',
      sharedWantsId,
      'the reverse resolver gives the answer the ONE accept rule gives — no second answer for the same disagreement'
    );
  if (!testEnv.paramRun) {
    const ids = new Set(collisionRows.map((m) => Number((m as Row).id)));
    assert.ok(
      ambiguous.anilistId === null || ids.has(ambiguous.anilistId),
      'an entry is named only by a card the provider returned — never a number the app made up'
    );
  }

  // --- a provider that refuses adds no identity ---
  const down = anilistStub(refused());
  const starved = await resolveRowToAnilist(
    { sourceId: 'anikoto', animeId: 'x', title: 'Shingeki no Kyojin' },
    down.deps,
    ROW_RESOLVE_MAX_MS
  );
  if (!testEnv.paramRun)
    assert.equal(
      starved.verdict,
      'provider-did-not-answer',
      'a provider that refuses is reported as refusing, not as "no match"'
    );
  if (!testEnv.paramRun) assert.equal(starved.anilistId, null, 'a refusal adds no identity');

  // --- a provider that does not answer in time is reported ---
  // The bound is what keeps the click answerable: the shared limiter can
  // leave a search waiting ~25 s (measured during the phone walk). The stub
  // answers a page only after the bound has passed, so the bound must win.
  const slowPage = anilistStub(searchPage('search-alt-english.json'));
  /* A provider that answers only after the bound has passed: the same stub,
     held back. The delay is the measurement; the bound is the point. */
  const slowFetch: AnilistFetch = (url, init) =>
    new Promise((wait) => {
      void setTimeout(() => void slowPage.fetchImpl(url, init).then(wait), 120);
    });
  const slowDeps: AnilistDeps = { ...slowPage.deps, fetchImpl: slowFetch };
  const out = await resolveRowToAnilist(
    { sourceId: 'anikoto', animeId: 'x', title: 'Shingeki no Kyojin' },
    slowDeps,
    30
  );
  if (!testEnv.paramRun)
    assert.equal(
      out.verdict,
      'out-of-time',
      'the bound wins: the answer is stated as out of time, not as "no match"'
    );
  if (!testEnv.paramRun) assert.equal(out.anilistId, null, 'out of time adds no identity');

  // --- an empty title asks nothing ---
  // The control: a row whose words are empty must not send a search (a page
  // of unrelated cards must not be able to name an entry from nothing).
  const empty = await resolveRowToAnilist(
    { sourceId: 'anikoto', animeId: 'x', title: '   ' },
    english.deps,
    ROW_RESOLVE_MAX_MS
  );
  if (!testEnv.paramRun)
    assert.equal(empty.verdict, 'unmatched', 'no words asks nothing');
  if (!testEnv.paramRun)
    assert.equal(
      empty.considered,
      0,
      'and no card was looked at — the ask never went out'
    );
  if (!testEnv.paramRun)
    assert.equal(
      english.calls.length,
      1,
      'the page that WAS asked is one search: the empty title asked none'
    );

  // The bound and the candidate ceiling are module constants, not a test's
  // guess.
  if (!testEnv.paramRun) {
    assert.ok(ROW_RESOLVE_MAX_MS > 0, 'a bound that never bounds is not a bound');
    assert.ok(
      ROW_RESOLVE_CANDIDATES_MAX >= 2,
      'the ceiling cannot be below the pair a name can have'
    );
  }

  finish();
});
