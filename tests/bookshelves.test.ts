/**
 * Step 3b: bookshelf counts, ordering and reorder (db level, hermetic).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';

function fresh(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-db-'));
  db.openDb(dir);
}

function finish(): void {
  db.closeDb();
}

test('listBookshelves reports membership counts', () => {
  fresh();
  db.addLibrary('mock', 'frieren', 'Frieren', '');
  db.addLibrary('mock', 'cyberpunk', 'Cyberpunk', '');
  const a = db.createBookshelf('A');
  const b = db.createBookshelf('B');
  db.setBookshelves('mock', 'frieren', [a.id, b.id]); // in both
  db.setBookshelves('mock', 'cyberpunk', [a.id]);
  const list = db.listBookshelves();
  const byId = Object.fromEntries(list.map((x) => [x.id, x.count]));
  assert.equal(byId[a.id], 2);
  assert.equal(byId[b.id], 1);
  finish();
});

test('bookshelves keep user order; create appends; reorder replaces', () => {
  fresh();
  const a = db.createBookshelf('A').id;
  const b = db.createBookshelf('B').id;
  const c = db.createBookshelf('C').id;
  // Creation order is A, B, C.
  assert.deepEqual(db.listBookshelves().map((x) => x.id), [a, b, c]);
  // Reorder puts B first.
  db.reorderBookshelves([b, a, c]);
  assert.deepEqual(db.listBookshelves().map((x) => x.id), [b, a, c]);
  // New shelves append after the custom order.
  const d = db.createBookshelf('D').id;
  assert.deepEqual(db.listBookshelves().map((x) => x.id), [b, a, c, d]);
  // Invalid orders are rejected without side effects.
  assert.throws(() => db.reorderBookshelves([b, a]));
  assert.throws(() => db.reorderBookshelves([a, a, c]));
  assert.throws(() => db.reorderBookshelves([a, b, 999]));
  assert.deepEqual(db.listBookshelves().map((x) => x.id), [b, a, c, d]);
  finish();
});

test('deleting a bookshelf keeps anime, only membership links go', () => {
  fresh();
  db.addLibrary('mock', 'frieren', 'Frieren', '');
  const a = db.createBookshelf('A').id;
  db.setBookshelves('mock', 'frieren', [a]);
  db.deleteBookshelf(a);
  assert.equal(db.listBookshelves().length, 0);
  const e = db.getLibraryEntry('mock', 'frieren');
  assert.ok(e);
  assert.deepEqual(e.bookshelf_ids, []);
  finish();
});
