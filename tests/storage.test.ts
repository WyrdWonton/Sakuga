import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import {
  clearLogs,
  clearMigrationBackups,
  dirSize,
  fileSize,
  listMigrationBackups,
  storageSizes
} from '../core/storage';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sakuga-15f-'));
const dataDir = path.join(tmp, 'data');
const covers = path.join(tmp, 'covers');
const sess = path.join(tmp, 'session');

function seed(): void {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(covers, { recursive: true, force: true });
  fs.rmSync(sess, { recursive: true, force: true });
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
  fs.mkdirSync(covers, { recursive: true });
  fs.mkdirSync(path.join(sess, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'sakuga.sqlite'), 'x'.repeat(1024));
  fs.writeFileSync(path.join(dataDir, 'sakuga.sqlite.bak-v3'), 'b'.repeat(512));
  fs.writeFileSync(path.join(dataDir, 'sakuga.sqlite.bak-v3-wal'), 'w'.repeat(64));
  fs.writeFileSync(path.join(dataDir, 'sakuga.sqlite.bak-v14'), 'b'.repeat(256));
  fs.writeFileSync(path.join(dataDir, 'settings.json'), '{}');
  fs.writeFileSync(path.join(dataDir, 'logs', 'a.log'), 'y'.repeat(100));
  fs.writeFileSync(path.join(covers, 'c1'), 'c'.repeat(200));
  fs.writeFileSync(path.join(sess, 'sub', 'm'), 'm'.repeat(77));
}

test('storageSizes reports each part; missing pieces are safe', () => {
  seed();
  const s = storageSizes(dataDir, covers, sess);
  assert.equal(s.database, 1024);
  assert.equal(s.logs, 100);
  assert.equal(s.coverCache, 200);
  assert.equal(s.metadataCache, 77);
  assert.deepEqual(s.migrationBackups, { count: 3, bytes: 832 });
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty, { recursive: true });
  const s2 = storageSizes(
    empty,
    path.join(empty, 'covers'),
    path.join(empty, 'session')
  );
  assert.equal(s2.database, null);
  assert.equal(s2.logs, 0);
  assert.deepEqual(s2.migrationBackups, { count: 0, bytes: 0 });
});

test('listMigrationBackups only matches backup names', () => {
  seed();
  assert.deepEqual(listMigrationBackups(dataDir), [
    'sakuga.sqlite.bak-v14',
    'sakuga.sqlite.bak-v3',
    'sakuga.sqlite.bak-v3-wal'
  ]);
  fs.writeFileSync(path.join(dataDir, 'sakuga.sqlite.bak-vX'), 'nope');
  assert.equal(listMigrationBackups(dataDir).length, 3);
});

test('clearLogs empties the logs dir but keeps it', () => {
  seed();
  assert.equal(clearLogs(dataDir), 1);
  assert.ok(fs.existsSync(path.join(dataDir, 'logs')));
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'logs')), []);
  assert.equal(clearLogs(path.join(tmp, 'no-such-dir')), 0);
});

test('clearMigrationBackups removes only backup files', () => {
  seed();
  assert.equal(clearMigrationBackups(dataDir), 3);
  assert.deepEqual(fs.readdirSync(dataDir).sort(), [
    'logs',
    'sakuga.sqlite',
    'settings.json'
  ]);
  assert.equal(clearMigrationBackups(dataDir), 0);
});

test('dirSize/fileSize edge cases', () => {
  assert.equal(dirSize(path.join(tmp, 'missing')), 0);
  assert.equal(fileSize(path.join(tmp, 'missing-file')), null);
});

test('cleanup', () => {
  rmSync(tmp, { recursive: true, force: true });
});
