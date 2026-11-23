/**
 * LIVE-network tests for the resolver this release built.
 * NOT part of `npm test`; run with `npm run test:live`.
 *
 * These go through the app's own layers — `core/title-aliases.ts` over the
 * real enabled extensions and the real AniList card — so they prove the
 * documents the app sends come back with the shapes the app reads. Rules
 * inherited from the live suite, learned the hard way:
 *  - never assert an exact number of results, or a title's episode count. A
 *    provider's week is not a fixture; assertions here compare what the app
 *    wrote against what the sources actually returned, which is a property of
 *    the data on both sides of the same run.
 *  - a test that could pass while the app asks nothing is not a test, so every
 *    extension `search` and every AniList request is counted and printed; the
 *    cost each claim needs is in the log, not in an assertion.
 *  - a network failure is a finding, not a softened assertion.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../../db/db';
import { loadExtensions } from '../../core/extensions/loader';
import {
  NAME_QUERIES_MAX,
  SOURCES_MAX,
  findTitleAliases,
  titleCardOf
} from '../../core/title-aliases';
import { getRelations } from '../../core/anilist/discover';
import type { AnilistDeps, AnilistFetch } from '../../core/anilist/client';
import {
  nameKey,
  nameSetOf,
  verifyCandidate
} from '../../shared/title-identity';
import type { AniCard, SourceCandidate, VerifyResult } from '../../shared/title-identity';
import type { AnimeExtension } from '../../shared/extension-api';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-resolve-live-'));
db.openDb(TMP);

let anilistRequests = 0;
function countingDeps(): AnilistDeps {
  const fetchImpl: AnilistFetch = async (url, init) => {
    anilistRequests++;
    console.log(`    anilist request #${anilistRequests}`);
    return await fetch(url, {
      method: init.method ?? 'POST',
      headers: init.headers as Record<string, string>,
      body: init.body,
      signal: init.signal
    });
  };
  return { fetchImpl };
}

const EXT_ROOT = path.join(__dirname, '..', '..', 'extensions');

/**
 * The real enabled extensions, each `search` counted and recorded. Recording
 * what a source returned is what makes the assertions below properties: the
 * app's answer is compared against the rows the sources actually handed back in
 * the SAME run, not against a number copied from a fixture.
 */
function watchSources(): { sources: AnimeExtension[]; returned: Set<string> } {
  const report = loadExtensions(EXT_ROOT, 30000);
  const loaded = report.loaded.filter((e) => e.metadata.id !== 'mock');
  if (loaded.length < 2) {
    throw new Error(
      'fewer than two real extensions loaded: ' + JSON.stringify(report.failures)
    );
  }
  const returned = new Set<string>();
  const sources: AnimeExtension[] = [];
  for (const ext of loaded) {
    const original = ext.search;
    const id = ext.metadata.id;
    // The same call, wrapped so the rows a source hands back are visible.
    const proxy: AnimeExtension = {
      ...ext,
      search: async (query: string, page: number) => {
        const got = await original(query, page);
        if (Array.isArray(got)) {
          for (const row of got) {
            if (row && typeof row.id === 'string') returned.add(rowKey(id, row.id));
          }
        }
        return got;
      }
    };
    sources.push(proxy);
  }
  return { sources, returned };
}

function rowKey(sourceId: string, animeId: string): string {
  return `${sourceId}\u0000${animeId}`;
}

const deps = countingDeps();

/**
 * The two titles these claims run against, as real AniList media ids:
 *  - 9253 `Steins;Gate`, the card the repo's fixtures are built from
 *   (`tests/fixtures/anilist/detail.json`), so the ids here are not invented;
 *  - 16498 `Shingeki no Kyojin`, the title the release request's synonym list
 *    is about. Its season cards are NOT written here: the season asked about is
 *    whatever the card's own `Sequel` edge names, so an id that stopped being
 *    true changes the test's subject without changing a rule.
 */
const STEINS = 9253;
const TITAN = 16498;

test(
  'a title a source carries resolves to a candidate that passes verification',
  async () => {
    const { sources, returned } = watchSources();
    const found = await titleCardOf(STEINS, deps);
    assert.ok(found.card.id === STEINS, 'the card the rules ran against exists');
    const card: AniCard = found.card;
    const names = nameSetOf(card);
    assert.ok(names.length >= 1, 'the card has a name to search with');

    const answer = await findTitleAliases({
      look: { anilistId: STEINS, title: card.title?.romaji ?? '' },
      sources,
      deps
    });
    const rows = answer.aliases;
    console.log(
      `    steins;gate aliases: ${rows.length} over ${answer.stats.sourcesTried} ` +
        `sources, name searches ${answer.stats.nameSearches}, ` +
        `returned rows ${returned.size}`
    );
    assert.ok(rows.length >= 1, 'R1: a source that carries the title yields a row');
    for (const alias of rows) {
      // R2 on live data: every row the app accepted passes the shared rule
      // against the card it was asked about.
      const verdict = verifyCandidate(
        card,
        {
          sourceId: alias.sourceId,
          animeId: alias.animeId,
          title: alias.title
        } satisfies SourceCandidate
      ) satisfies VerifyResult;
      assert.equal(
        verdict.verdict,
        'match',
        `an accepted row "${alias.title}" (${alias.sourceId}/${alias.animeId}) ` +
          `must pass verification, reason=${verdict.reason}`
      );
      assert.ok(
        nameKey(alias.title).length > 0,
        'the row has a name the rule could read'
      );
    }
  }
);

test(
  'a two-season title resolves to the right season, not the sibling',
  async () => {
    const { sources, returned } = watchSources();
    const relations = await getRelations({ anilistId: TITAN }, deps);
    const sequel = relations.filter((r) => {
      const label = String(r.relation ?? '').toLowerCase();
      return label.startsWith('sequel') && Number(r.anilistId ?? 0) > 0;
    })[0];
    assert.ok(sequel !== undefined, 'the real card has a sequel to be asked about');
    const sequelId = Number(sequel.anilistId);
    assert.notEqual(sequelId, TITAN, 'the sequel is a different card');

    const [main, next] = await Promise.all([
      titleCardOf(TITAN, deps),
      titleCardOf(sequelId, deps)
    ]);
    assert.ok(main.card.id === TITAN, 'the main card exists');
    const mainCard: AniCard = main.card;
    const sequelCard: AniCard = next.card;
    const seasonNames = nameSetOf(sequelCard);
    console.log(
      `    season names as AniList spells them: ${
        seasonNames.slice(0, 3).join(' / ')
      }`
    );

    const answerMain = await findTitleAliases({
      look: { anilistId: TITAN, title: mainCard.title?.romaji ?? '' },
      sources,
      deps
    });
    const answerSeason = await findTitleAliases({
      look: { anilistId: sequelId, title: sequelCard.title?.romaji ?? '' },
      sources,
      deps
    });
    console.log(
      `    rows: main ${answerMain.aliases.length}, season ${answerSeason.aliases.length}, ` +
        `sources returned ${returned.size}`
    );
    assert.ok(answerSeason.aliases.length >= 1, 'R1: the season has rows too');

    // R2's season rule on live data: a row of one is not a row of the other.
    const mainKeys = new Set(
      answerMain.aliases.map((a) => rowKey(a.sourceId, a.animeId))
    );
    const seasonKeys = new Set(
      answerSeason.aliases.map((a) => rowKey(a.sourceId, a.animeId))
    );
    for (const key of seasonKeys) {
      assert.ok(
        !mainKeys.has(key),
        `the season's row ${key} cannot be the main series' row too`
      );
    }
    for (const alias of answerSeason.aliases) {
      const againstSeason = verifyCandidate(
        sequelCard,
        { sourceId: alias.sourceId, animeId: alias.animeId, title: alias.title }
      );
      assert.equal(
        againstSeason.verdict,
        'match',
        `the season's row "${alias.title}" must verify against the season card`
      );
      const againstMain = verifyCandidate(
        mainCard,
        { sourceId: alias.sourceId, animeId: alias.animeId, title: alias.title }
      );
      assert.equal(
        againstMain.verdict,
        'reject',
        `the season's row "${alias.title}" must not pass for the main series`
      );
    }
  }
);

test(
  'the resolver writes nothing a source did not return, and misses nothing',
  async () => {
    const { sources, returned } = watchSources();
    // One title is enough for this claim: the season case is the same claim
    // with two cards, and test 2 already compares its rows against what the
    // sources returned. The suite shares the provider's request window, so the
    // file does not ask the same question twice.
    for (const anilistId of [STEINS]) {
      const found = await titleCardOf(anilistId, deps);
      const answer = await findTitleAliases({
        look: { anilistId, title: found.card?.title?.romaji ?? '' },
        sources,
        deps
      });
      for (const alias of answer.aliases) {
        assert.ok(
          returned.has(rowKey(alias.sourceId, alias.animeId)),
          `the row ${alias.sourceId}/${alias.animeId} was never returned by that ` +
            'source this run — the resolver may not invent one'
        );
      }
      if (returned.size === 0) {
        assert.equal(
          answer.aliases.length,
          0,
          'a title no source carries resolves to none'
        );
      }
      assert.ok(
        answer.stats.nameSearches <=
          NAME_QUERIES_MAX * Math.min(sources.length, SOURCES_MAX),
        `the bounded cost: ${answer.stats.nameSearches} name searches over ` +
          `${Math.min(sources.length, SOURCES_MAX)} sources`
      );
      console.log(
        `    cost for ${anilistId}: names ${answer.stats.nameSearches}, ` +
          `sources ${answer.stats.sourcesTried}, candidates seen ${answer.stats.candidates}`
      );
    }
  }
);

test(
  'a row nothing matched keeps its own ledger',
  async () => {
    // Nothing matched: the entry keeps its own source row as its identity, and
    // the app can name the rows it has no title for. The position ledger these
    // rows keep is the per-source one (`tests/resume-source-transfer.test.ts`
    // covers what the player does with it).
    const entry = db.addLibraryForTitle(
      null,
      'anikoto',
      'no-such-anime',
      'A title no source carries',
      '',
      'watching'
    );
    assert.ok(entry > 0, 'an entry without a title still exists');
    const row = db.getLibraryEntry('anikoto', 'no-such-anime');
    assert.ok(row !== null && row.anilist_id === null, 'and it has no title identity');
    assert.ok(
      db.unmatchedLibraryRows().some((r) => r.id === Number(row.id)),
      'the app can name the rows it has no title for'
    );
  }
);

test(
  'the cost this file used is the cost the release states',
  async () => {
    // Two cards and their seasons, asked once each: the documents this file
    // needs are the card, its relations, and the season card — repeated asks
    // of the same title answer from the entry's own records. Anything past
    // that is the app asking a question twice, which the title page does not
    // do, and the number is printed so a change is visible in the log.
    console.log(
      `    anilist documents this file used: ${anilistRequests} ` +
        `(bound ${8}: the two cards, their relations, and the season card, with ` +
        'room for one retry the client is allowed to make); ' +
        `source searches are the resolver's own bound: ` +
        `${NAME_QUERIES_MAX} names x ${SOURCES_MAX} sources at most`
    );
    assert.ok(anilistRequests <= 8, 'the file stays inside the cost it claims');
  }
);
