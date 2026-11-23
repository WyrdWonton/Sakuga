/**
 * Step 5: mal_cache helpers incl. stale-while-error access.
 * Offline: temp data dir per test.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import {
  malCacheSet,
  malCacheGet,
  malCacheGetStale
} from '../core/mal/cache';
import {
  genreAnimeCacheKey,
  genresCacheKey,
  scheduleCacheKey,
  seasonCacheKey,
  topCacheKey
} from '../core/anilist/discover';
import { searchCacheKey } from '../core/mal/discover';

const WEEK = 7 * 24 * 60 * 60 * 1000;

function fresh(): void {
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-cache-'));
  db.openDb(dir);
}

function age(key: string, ms: number): void {
  db
    .getDb()
    .prepare('UPDATE mal_cache SET fetched_at = ? WHERE key = ?')
    .run(Date.now() - ms, key);
}

test('malCacheGet returns a fresh row, expires + deletes an old one', () => {
  fresh();
  malCacheSet('fresh', { a: 1 });
  assert.deepEqual(malCacheGet('fresh'), { a: 1 });
  malCacheSet('old', { a: 2 });
  age('old', WEEK + 1000);
  assert.equal(malCacheGet('old'), null);
  db.closeDb();
});

test('malCacheGetStale returns an expired row without deleting it', () => {
  fresh();
  malCacheSet('k', { b: 2 });
  age('k', WEEK + 1000);
  const st = malCacheGetStale<{ b: number }>('k');
  assert.ok(st, 'stale row should be present');
  assert.deepEqual(st!.value, { b: 2 });
  assert.ok(st!.fetchedAt < Date.now());
  assert.ok(malCacheGetStale('k'), 'stale read must not delete the row');
  db.closeDb();
});

test('malCacheGetStale is null for an unknown key', () => {
  fresh();
  assert.equal(malCacheGetStale('nope'), null);
  db.closeDb();
});

test('keys are v3-namespaced, so an old provider row cannot be read as a new one', () => {
  fresh();
  const keys = [
    seasonCacheKey(),
    scheduleCacheKey(),
    topCacheKey('popular', 1),
    genresCacheKey(),
    genreAnimeCacheKey('Action', 1),
    searchCacheKey('  Sousou   no Frieren ')
  ];
  for (const k of keys) assert.ok(k.startsWith('v3:'), `${k} must live in the v3 namespace`);
  assert.equal(new Set(keys).size, keys.length, 'the keys must not collide');

  // A older row (whatever shape it was written in) sits under `v2:`; the
  // new code asks for `v3:`, so it sees nothing rather than a foreign payload.
  // tests/anilist-cache-keys.test.ts covers the same guard from the read side
  // (a legacy row is never served as an AniList row).
  malCacheSet('v2:season', { entries: [{ malId: 1, title: 'old' }], via: 'legacy' });
  malCacheSet('v2:top:popular:1', [
    { malId: 2, title: 'old', ranked: 1 },
    { malId: 3, title: 'older', ranked: 2 }
  ]);
  assert.equal(malCacheGet(seasonCacheKey()), null, 'season must not read the v2 row');
  assert.equal(malCacheGet(topCacheKey('popular', 1)), null, 'top must not read the v2 row');
  assert.equal(malCacheGetStale(seasonCacheKey()), null, 'not even as a stale copy');
  // ...while the old row itself is untouched: deleting it is a migration's job,
  // not something a read path may do on the way past it.
  assert.ok(malCacheGetStale('v2:season'), 'the legacy row survives an unrelated read');
  db.closeDb();
});
