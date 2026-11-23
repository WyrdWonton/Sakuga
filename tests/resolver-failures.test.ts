/**
 * v21 migration (resolver_failures) + helper tests.
 *
 * Hermetic: only temp directories under os.tmpdir(), never the real data dir.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';

function fresh(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-resolver-fail-'));
  db.openDb(dir);
  return dir;
}

function finish(dir: string): void {
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
}

test('migration 21: resolver_failures exists on a fresh db and is empty', () => {
  const dir = fresh();
  const names = db
    .getDb()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'resolver_failures'")
    .all() as Array<{ name: string }>;
  assert.equal(names.length, 1, 'resolver_failures table missing');
  assert.equal(db.listResolverFailures().length, 0);
  assert.equal(db.getResolverFailure('nope'), null);
  finish(dir);
});

test('record/get/clear resolver failure (upsert, one row per server)', () => {
  const dir = fresh();
  db.recordResolverFailure('anikoto', 1000, 'timeout');
  assert.deepEqual(db.getResolverFailure('anikoto'), {
    serverKey: 'anikoto',
    failedAt: 1000,
    reason: 'timeout'
  });
  // Re-record: upserts the same row instead of duplicating.
  db.recordResolverFailure('anikoto', 2000, 'no-stream');
  assert.deepEqual(db.getResolverFailure('anikoto'), {
    serverKey: 'anikoto',
    failedAt: 2000,
    reason: 'no-stream'
  });
  db.clearResolverFailure('anikoto');
  assert.equal(db.getResolverFailure('anikoto'), null);
  finish(dir);
});

test('migration 22: resolver_overrides exists on a fresh db (4b)', () => {
  const dir = fresh();
  const names = db
    .getDb()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'resolver_overrides'")
    .all() as Array<{ name: string }>;
  assert.equal(names.length, 1, 'resolver_overrides table missing');
  assert.equal(db.getResolverOverride('nope'), null);
  finish(dir);
});

test('per-server override set/get/clear (4b)', () => {
  const dir = fresh();
  assert.equal(db.getResolverOverride('anikoto::s1'), null);
  db.setResolverOverride('anikoto::s1', true);
  assert.equal(db.getResolverOverride('anikoto::s1'), true);
  // Re-set: upserts the same row instead of duplicating.
  db.setResolverOverride('anikoto::s1', false);
  assert.equal(db.getResolverOverride('anikoto::s1'), false);
  db.clearResolverOverride('anikoto::s1');
  assert.equal(db.getResolverOverride('anikoto::s1'), null);
  finish(dir);
});

test('listResolverFailures returns all servers newest first', () => {
  const dir = fresh();
  db.recordResolverFailure('anikoto', 1000, 'timeout');
  db.recordResolverFailure('reanime', 3000, 'challenge');
  db.recordResolverFailure('other', 2000, 'no-stream');
  const rows = db.listResolverFailures();
  assert.deepEqual(
    rows.map((r) => r.serverKey),
    ['reanime', 'other', 'anikoto']
  );
  assert.equal(rows[0].reason, 'challenge');
  finish(dir);
});
