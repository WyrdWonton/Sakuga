/**
 * Step 5a: recent searches persistence (hermetic, temp dir).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';

function fresh(): void {
  db.closeDb(); // in case an earlier test failed before its close
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-db-'));
  db.openDb(dir);
}

function finish(): void {
  db.closeDb();
}

/** last_used_at is Date.now(); tick so orderings don't tie on a millisecond. */
const tick = () => new Promise((r) => setTimeout(r, 5));

test('recent searches: record upserts, list most-recent-first, remove, clear', async () => {
  fresh();
  db.recordRecentSearch('naruto');
  await tick();
  db.recordRecentSearch('one piece');
  await tick();
  db.recordRecentSearch('naruto'); // re-use bumps recency, not a duplicate
  const list = db.listRecentSearches();
  assert.deepEqual(
    list.map((r) => r.query),
    ['naruto', 'one piece']
  );
  assert.equal(list[0].useCount, 2);
  assert.ok(list[0].lastUsedAt > list[1].lastUsedAt);
  finish();
});

test('recent searches: limit and whitespace trimming', async () => {
  fresh();
  db.recordRecentSearch('a');
  await tick();
  db.recordRecentSearch('b');
  await tick();
  db.recordRecentSearch('c');
  const limited = db.listRecentSearches(2);
  assert.equal(limited.length, 2);
  assert.deepEqual(
    limited.map((r) => r.query),
    ['c', 'b']
  );
  db.recordRecentSearch('  padded  ');
  assert.ok(
    db.listRecentSearches().some((r) => r.query === 'padded'),
    'query is stored trimmed'
  );
  finish();
});

test('recent searches: remove one, clear all, empty query rejected', async () => {
  fresh();
  db.recordRecentSearch('x');
  await tick();
  db.recordRecentSearch('y');
  db.removeRecentSearch('x');
  assert.deepEqual(
    db.listRecentSearches().map((r) => r.query),
    ['y']
  );
  db.clearRecentSearches();
  assert.deepEqual(db.listRecentSearches(), []);
  assert.throws(() => db.recordRecentSearch('   '), /Empty/);
  finish();
});
