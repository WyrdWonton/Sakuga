/**
 * LIVE-network tests for the title→alias resolution behind a title page
 *. NOT part of `npm test`; run with `npm run test:live`.
 *
 * What is under test is a title page's own path, in a temporary data dir: the
 * app asks the real sources, writes what it accepted into the alias table, and
 * reads that table back. Nothing here is a fixture — the rows come from real
 * sources, so the assertions compare the app's answer against what the sources
 * actually returned in the same run (the live-suite rule: properties, never
 * counts; a provider's week is not a fixture).
 *
 * The cost is printed, not asserted as a number: what is asserted is the BOUND
 * the release states (`NAME_QUERIES_MAX` names over `SOURCES_MAX` sources), and
 * the log shows what a page actually costs, so a change in cost is visible.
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
  findTitleAliases
} from '../../core/title-aliases';
import type { AnimeExtension, AnimeEntry } from '../../shared/extension-api';
import type { AliasInfo } from '../../shared/ipc';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-identity-live-'));
db.openDb(TMP);

const EXT_ROOT = path.join(__dirname, '..', '..', 'extensions');

function realSources(): AnimeExtension[] {
  const report = loadExtensions(EXT_ROOT, 30000);
  const loaded = report.loaded.filter((e) => e.metadata.id !== 'mock');
  if (loaded.length < 2) {
    throw new Error(
      'fewer than two real extensions loaded: ' + JSON.stringify(report.failures)
    );
  }
  return loaded;
}

/** A real source row for a real title — the entry is built from what a source
 *  actually carries, not from a made-up id. */
async function firstRow(
  ext: AnimeExtension,
  name: string
): Promise<AnimeEntry> {
  const got = await ext.search(name, 1);
  if (!Array.isArray(got)) {
    throw new Error(`${ext.metadata.id} search failed: ${(got as unknown as { message?: string }).message}`);
  }
  if (got.length === 0) {
    throw new Error(`${ext.metadata.id} returned nothing for "${name}"`);
  }
  return got[0];
}

/** The card this release makes the identity — the one the repo's fixtures are
 *  built from. The season cards are not needed here. */
const STEINS = 9253;

function rowKey(a: AliasInfo): string {
  return `${a.sourceId}\u0000${a.animeId}`;
}

test(
  'a title page writes the alias table, and reading it back asks nothing',
  async () => {
    const sources = realSources();
    const one = await firstRow(sources[0], 'Steins;Gate');
    const entry = db.addLibraryForTitle(
      STEINS,
      sources[0].metadata.id,
      one.id,
      one.title,
      one.cover,
      'watching'
    );
    assert.ok(entry > 0, 'the entry exists');

    const answer = await findTitleAliases({
      look: { anilistId: STEINS, title: 'Steins;Gate' },
      libraryId: entry,
      sources
    });
    const written = answer.aliases;
    const recorded = db.listAliases(entry);
    console.log(
      `    cost: name searches ${answer.stats.nameSearches} over ` +
        `${answer.stats.sourcesTried} sources (bound ${NAME_QUERIES_MAX} x ${SOURCES_MAX}); ` +
        `candidates ${answer.stats.candidates}; accepted ${written.length}; ` +
        `recorded rows ${recorded.length}`
    );
    assert.ok(
      answer.stats.nameSearches <=
        NAME_QUERIES_MAX * Math.min(sources.length, SOURCES_MAX),
      `the bound the release states, measured: ${answer.stats.nameSearches}`
    );

    const byKey = new Set(recorded.map((r) => `${r.sourceId}\u0000${r.animeId}`));
    for (const alias of written) {
      assert.ok(
        byKey.has(rowKey(alias)),
        `every row the app accepted (${alias.sourceId}/${alias.animeId}) is in ` +
          'the table the title page reads back'
      );
    }
    assert.ok(
      db.titleResolvedAt(entry) !== null,
      'the page is marked as asked, so opening it again asks nothing of the sources'
    );

    // Reading the table back is a second open of the same page: no source is
    // asked, and the answer is what was written.
    const again = await findTitleAliases({
      look: { anilistId: STEINS, title: 'Steins;Gate' },
      libraryId: entry,
      sources
    });
    assert.equal(
      again.stats.nameSearches,
      0,
      'the second open asked nothing of any source'
    );
    assert.equal(again.stats.cached, true, 'and said so');
    assert.equal(
      again.aliases.length,
      recorded.length,
      'what it answers is the table, not a fresh guess'
    );
    assert.equal(
      again.needsChoice.length,
      recorded.filter((r) => r.verdict === 'ambiguous').length,
      'the rows it cannot separate are the ones it asks about'
    );

    // Every row carries the evidence the title page shows: verdict, confidence,
    // and how the row's own rows line up with the title's episodes.
    for (const r of recorded) {
      assert.ok(
        r.verdict === 'auto' || r.verdict === 'user' || r.verdict === 'ambiguous',
        `row "${r.sourceId}/${r.animeId}" states how it was chosen`
      );
      assert.ok(
        r.confidence >= 0 && r.confidence <= 1,
        'confidence is evidence, not a count'
      );
      assert.ok(
        r.mapping === 'number' || r.mapping === 'position',
        'the row states how its episodes map onto the title'
      );
    }
  }
);

test(
  'a second source joins the same entry, and the library still has one card',
  async () => {
    const sources = realSources();
    const second = sources[1];
    const row = await firstRow(second, 'Steins;Gate');
    // Self-contained: the entry is made here if the file is run on its own,
    // and joining an entry that is already there is what is under test.
    const made = db.addLibraryForTitle(
      STEINS,
      sources[0].metadata.id,
      (await firstRow(sources[0], 'Steins;Gate')).id,
      (await firstRow(sources[0], 'Steins;Gate')).title,
      '',
      'watching'
    );
    const existing = db.libraryRowByAnilist(STEINS);
    assert.ok(existing !== null && made === existing.id, 'the entry exists');
    const before = db.listLibrary(null).length;

    const entryId = db.addLibraryForTitle(
      STEINS,
      second.metadata.id,
      row.id,
      row.title,
      row.cover,
      'watching'
    );
    assert.equal(
      entryId,
      existing.id,
      'the second source joins the title that is already there — the reported bug'
    );
    assert.equal(db.listLibrary(null).length, before, 'and no second card appears');

    const aliases = db.listAliases(entryId);
    const keys = new Set(aliases.map((a) => `${a.sourceId}\u0000${a.animeId}`));
    assert.ok(
      keys.has(`${second.metadata.id}\u0000${row.id}`),
      'the second source became an alias of that entry'
    );
    console.log(
      `    aliases under the title: ${aliases.length} over ` +
        `${new Set(aliases.map((a) => a.sourceId)).size} sources`
    );
  }
);
