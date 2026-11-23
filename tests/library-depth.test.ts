/**
 * Step 12a: library depth data (score, notes, dates, favorite, tags).
 *
 * Includes the design-required test with a migrated old-style database:
 * a v13 install opened through the app must arrive at the latest schema
 * with the new columns at their defaults.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import * as db from '../db/db';
import { MIGRATIONS, LATEST_DB_VERSION } from '../db/db';

function tmp(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `sakuga-depth-${name}-`));
}

/** Build a v13-style install: migrations 1..13 applied, rows, user_version 13. */
function buildV13Db(dir: string): void {
  const raw = new Database(path.join(dir, 'sakuga.sqlite'));
  raw.pragma('journal_mode = WAL');
  for (const m of MIGRATIONS.slice(0, 13)) m.up(raw);
  raw.pragma('user_version = 13');
  raw
    .prepare(
      `INSERT INTO library
         (source_id, anime_id, title, cover, status, added_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run('mock', 'frieren', 'Frieren', 'https://example.com/c.png', 'watching', 1000);
  raw.close();
}

test('a v13-style database migrates to latest with depth defaults and tag tables', () => {
  const dir = tmp('v13');
  buildV13Db(dir);

  db.openDb(dir);
  try {
    assert.equal(
      db.getDb().pragma('user_version', { simple: true }) as number,
      LATEST_DB_VERSION
    );
    const tables = (
      db
        .getDb()
        .prepare(
          `SELECT name FROM sqlite_master
            WHERE type = 'table' AND name IN ('tags', 'library_tags')`
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    assert.deepEqual(tables.sort(), ['library_tags', 'tags']);

    // The pre-existing row survives with the new fields at defaults.
    const row = db.getLibraryEntry('mock', 'frieren');
    assert.ok(row, 'frieren row missing');
    assert.equal(row.title, 'Frieren');
    assert.equal(row.score, null);
    assert.equal(row.notes, '');
    assert.equal(row.started_at, null);
    assert.equal(row.finished_at, null);
    assert.equal(row.favorite, false);
    assert.deepEqual(row.tags, []);
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('updateLibraryFields writes only provided keys and reads back', () => {
  const dir = tmp('fields');
  db.openDb(dir);
  try {
    db.addLibrary('mock', 'frieren', 'Frieren', '');
    db.updateLibraryFields('mock', 'frieren', {
      score: 7,
      notes: 'Great show.',
      startedAt: 1000,
      finishedAt: 2000,
      favorite: true
    });
    let row = db.getLibraryEntry('mock', 'frieren');
    assert.ok(row);
    assert.equal(row.score, 7);
    assert.equal(row.notes, 'Great show.');
    assert.equal(row.started_at, 1000);
    assert.equal(row.finished_at, 2000);
    assert.equal(row.favorite, true);

    // A partial patch leaves the other fields untouched.
    db.updateLibraryFields('mock', 'frieren', { score: null, notes: 'rewatched' });
    row = db.getLibraryEntry('mock', 'frieren');
    assert.ok(row);
    assert.equal(row.score, null);
    assert.equal(row.notes, 'rewatched');
    assert.equal(row.started_at, 1000);
    assert.equal(row.finished_at, 2000);
    assert.equal(row.favorite, true);

    // Dates are floored to whole seconds.
    db.updateLibraryFields('mock', 'frieren', { startedAt: 1234.7 });
    assert.equal(db.getLibraryEntry('mock', 'frieren')?.started_at, 1234);

    // An empty patch is a no-op, even for a known entry.
    db.updateLibraryFields('mock', 'frieren', {});
    assert.equal(db.getLibraryEntry('mock', 'frieren')?.notes, 'rewatched');

    // Unknown entries throw on real writes.
    assert.throws(
      () => db.updateLibraryFields('mock', 'missing', { score: 5 }),
      /not in the library/
    );
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('updateLibraryFields validates score, notes, dates and favorite', () => {
  const dir = tmp('validation');
  db.openDb(dir);
  try {
    db.addLibrary('mock', 'a', 'A', '');
    for (const bad of [0, 11, 2.5, Number.NaN]) {
      assert.throws(
        () => db.updateLibraryFields('mock', 'a', { score: bad }),
        /Score/
      );
    }
    assert.throws(
      () => db.updateLibraryFields('mock', 'a', { notes: 123 as unknown as string }),
      /Notes/
    );
    // Notes are truncated to 4000 characters.
    db.updateLibraryFields('mock', 'a', { notes: 'x'.repeat(5000) });
    assert.equal(db.getLibraryEntry('mock', 'a')?.notes.length, 4000);
    for (const bad of [0, -5, Number.NaN, Infinity]) {
      assert.throws(
        () => db.updateLibraryFields('mock', 'a', { startedAt: bad }),
        /Date/
      );
    }
    assert.throws(
      () => db.updateLibraryFields('mock', 'a', { finishedAt: -1 }),
      /Date/
    );
    assert.throws(
      () =>
        db.updateLibraryFields('mock', 'a', {
          favorite: 'yes' as unknown as boolean
        }),
      /Favorite/
    );
    // Null dates clear the value on purpose.
    db.updateLibraryFields('mock', 'a', { startedAt: 999, finishedAt: null });
    const row = db.getLibraryEntry('mock', 'a');
    assert.ok(row);
    assert.equal(row.started_at, 999);
    assert.equal(row.finished_at, null);
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tags: add, case-insensitive dedupe, list, remove, prune', () => {
  const dir = tmp('tags');
  db.openDb(dir);
  try {
    db.addLibrary('mock', 'a', 'A', '');
    db.addLibrary('mock', 'b', 'B', '');
    db.addLibrary('mock', 'c', 'C', '');

    // Names are trimmed and whitespace is collapsed.
    assert.equal(db.addLibraryTag('mock', 'a', '  Shonen   Action  '), 'Shonen Action');
    // Case-insensitive: "shonen action" attaches to the same tag, no duplicate.
    assert.equal(db.addLibraryTag('mock', 'a', 'shonen action'), 'Shonen Action');
    assert.deepEqual(db.getLibraryEntry('mock', 'a')?.tags, ['Shonen Action']);
    // The entry's tags appear in listLibrary rows too.
    const listed = db
      .listLibrary(null)
      .find((r) => r.anime_id === 'a');
    assert.deepEqual(listed?.tags, ['Shonen Action']);

    // A second entry shares the tag.
    db.addLibraryTag('mock', 'b', 'SHONEN ACTION');
    db.addLibraryTag('mock', 'c', 'Slice of Life');
    // Long names are capped at 40 characters.
    const long40 = 'anime'.repeat(8);
    assert.equal(db.addLibraryTag('mock', 'c', 'anime'.repeat(10)), long40);
    assert.ok((db.getLibraryEntry('mock', 'c')?.tags ?? []).includes(long40));
    // listTags is alphabetical (case-insensitive).
    assert.deepEqual(db.listTags(), [long40, 'Shonen Action', 'Slice of Life']);

    // Removing one entry's use of a shared tag keeps the tag alive.
    db.removeLibraryTag('mock', 'b', 'shonen action');
    assert.deepEqual(db.getLibraryEntry('mock', 'b')?.tags, []);
    assert.ok(db.listTags().includes('Shonen Action'));
    // Removing the last use prunes the tag entirely.
    db.removeLibraryTag('mock', 'a', 'Shonen Action');
    assert.ok(!db.listTags().includes('Shonen Action'));
    // Removing a tag the entry never had is a no-op.
    db.removeLibraryTag('mock', 'a', 'Ghost');
    assert.doesNotThrow(() => db.removeLibraryTag('mock', 'a', 'Ghost'));
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeTagName trims, collapses whitespace, caps at 40, rejects empty', () => {
  assert.equal(db.normalizeTagName('  hello   world '), 'hello world');
  assert.throws(() => db.normalizeTagName('\t\t\t'), /empty/);
  assert.equal(db.normalizeTagName('a'.repeat(50)).length, 40);
  assert.throws(() => db.normalizeTagName('   '), /empty/);
});

test('removeLibrary cleans library_tags and prunes orphan tags', () => {
  const dir = tmp('removetag');
  db.openDb(dir);
  try {
    db.addLibrary('mock', 'x', 'X', '');
    db.addLibrary('mock', 'y', 'Y', '');
    db.addLibraryTag('mock', 'x', 'Shared');
    db.addLibraryTag('mock', 'y', 'Shared');
    db.addLibraryTag('mock', 'x', 'OnlyX');

    db.removeLibrary('mock', 'x');
    assert.equal(db.getLibraryEntry('mock', 'x'), null);
    // y keeps the shared tag; OnlyX is pruned.
    assert.deepEqual(db.getLibraryEntry('mock', 'y')?.tags, ['Shared']);
    assert.deepEqual(db.listTags(), ['Shared']);
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
