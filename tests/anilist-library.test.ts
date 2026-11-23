/**
 * One library entry per AniList title.
 *
 * Adding a title that already exists adds an ALIAS, not a row. Progress
 * belongs to the title (keyed by the episode number the app showed), so it
 * survives an alias being removed — the position a user reached watching
 * through one source is still where they are when they open another.
 *
 * The control that must fail on the tree is a real call, not a comment:
 * the last test runs the SAME steps through the old `library:add` path
 * (`db.addLibrary`) and asserts the one-entry property does NOT hold there —
 * that is the pair of rows the same show used to become, on disk.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { libraryTitleOf, sourcesCountWords } from '../shared/library-identity';
import type {
  AliasRow,
  LibraryEntryInfo,
  LibraryRow
} from '../db/db';

function fresh(): void {
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-anilist-library-'));
  db.openDb(dir);
}

const SHOW = {
  anilistId: 9253,
  title: 'Steins;Gate'
};

const AS_A = { sourceId: 'anikoto', animeId: '88', cover: 'cover-a.png' };
const AS_B = { sourceId: 'animeheaven', animeId: '777', cover: 'cover-b.png' };

test('the same show from two sources is one entry and two aliases', () => {
  fresh();
  const a = db.addLibraryForTitle(
    SHOW.anilistId,
    AS_A.sourceId,
    AS_A.animeId,
    SHOW.title,
    AS_A.cover,
    'watching'
  );
  const b = db.addLibraryForTitle(
    SHOW.anilistId,
    AS_B.sourceId,
    AS_B.animeId,
    SHOW.title,
    AS_B.cover,
    'watching'
  );
  assert.equal(Number(b), Number(a), 'the second add created a second entry');

  const rows = db.listLibrary(null);
  assert.equal(rows.length, 1, 'one title must be one row');

  const aliases = db.listAliases(a);
  assert.equal(aliases.length, 2, 'the second add is an alias on that row');
  const pairs = new Set(
    aliases.map((x: AliasRow) => `${x.sourceId}/${x.animeId}`)
  );
  assert.deepEqual(
    [...pairs].sort(),
    ['anikoto/88', 'animeheaven/777'],
    'the aliases are the two source rows, not two copies of one'
  );
  // The words a row is shown under stay the row's own, even with two sources
  // calling the same show slightly differently.
  assert.equal(libraryTitleOf(rows[0] as LibraryRow as LibraryEntryInfo), SHOW.title);
});

test('progress follows the title, not the alias', () => {
  fresh();
  const a = db.addLibraryForTitle(
    SHOW.anilistId,
    AS_A.sourceId,
    AS_A.animeId,
    SHOW.title,
    AS_A.cover,
    'watching'
  );
  db.addLibraryForTitle(
    SHOW.anilistId,
    AS_B.sourceId,
    AS_B.animeId,
    SHOW.title,
    AS_B.cover,
    'watching'
  );
  // Reached episode 4 partway through, watching through alias A.
  db.saveTitleProgress(a, 4, 420, 1490, false);

  assert.ok(db.detachAlias(a, AS_A.sourceId, AS_A.animeId));

  const left = db.listAliases(a);
  assert.equal(left.length, 1, 'the other alias is still there');
  assert.equal(
    `${left[0].sourceId}/${left[0].animeId}`,
    `${AS_B.sourceId}/${AS_B.animeId}`,
    'the alias that survives is the one the user did not remove'
  );
  const held = db.getTitleProgress(a)[4];
  assert.ok(held !== undefined, 'the position survives the removal');
  assert.equal(Number(held.position), 420);
  assert.equal(Number(held.duration), 1490);
  assert.equal(held.completed, false);
  // Episodes 1-3 were never marked watched, so the next unfinished one is 1;
  // what matters is that episode 4 is still recorded as unfinished progress
  // under the title after its other alias was removed.
  assert.equal(
    db.nextUnfinishedEpisode(a),
    1,
    'the next unfinished episode is computed from the title, not from a row'
  );
  for (const n of [1, 2, 3]) db.saveTitleProgress(a, n, 0, 0, true);
  assert.equal(
    db.nextUnfinishedEpisode(a),
    4,
    'with the earlier episodes watched, the saved episode is next'
  );
});

test('a title nothing matched keeps its row and says it is unmatched', () => {
  fresh();
  const id = db.addLibraryForTitle(
    null,
    'anikoto',
    '9999',
    'A Title Nothing Matched',
    '',
    'watching'
  );
  assert.ok(Number(id) > 0, 'the row still exists: the app must still work');
  const rows = db.listLibrary(null);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.anilist_id, null, 'nothing was matched — stated, not invented');
  assert.equal(
    sourcesCountWords({
      id: Number(row.id),
      title: row.title,
      anilistId: row.anilist_id,
      aliases: []
    } as LibraryEntryInfo),
    'no provider matched this title',
    'the sentence the UI shows, from the one place that writes it'
  );
});

test(
  'control: the old library:add path is the two rows this release replaced',
  () => {
    fresh();
    db.addLibrary(
      AS_A.sourceId,
      AS_A.animeId,
      SHOW.title,
      AS_A.cover,
      'watching'
    );
    db.addLibrary(
      AS_B.sourceId,
      AS_B.animeId,
      SHOW.title,
      AS_B.cover,
      'watching'
    );
    const rows = db.listLibrary(null);
    assert.notEqual(
      rows.length,
      1,
      'the old path cannot be the one-entry rule: this is the pair of rows ' +
        'the same show used to become, and the test would pass without it'
    );
    const byTitle = rows.filter((r) => r.title === SHOW.title);
    assert.equal(
      byTitle.length,
      2,
      'both rows are named the same show — the duplication the fold removes'
    );
    assert.ok(
      db.addLibraryForTitle(
        SHOW.anilistId,
        AS_A.sourceId,
        AS_A.animeId,
        SHOW.title,
        AS_A.cover,
        'watching'
      ) > 0,
      'naming the title still works from the old rows (the fold is a user ' +
        'choice, the resolver never moves rows on its own)'
    );
  }
);
