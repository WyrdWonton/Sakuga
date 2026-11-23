/**
 * Data migration tests: WonWonAnime -> Sakuga rename.
 *
 * Hermetic — only ever touches temp directories under os.tmpdir(),
 * never the real ~/.config.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateLegacyDataDir } from '../core/migrate';
import * as db from '../db/db';

function tmp(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `sakuga-mig-${name}-`));
}

/** Build an old-style WonWonAnime data dir (sqlite + sidecars + misc). */
function makeOldDir(root: string): string {
  const dir = path.join(root, 'WonWonAnime');
  fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'wonwon.sqlite'), 'sqlite-content');
  fs.writeFileSync(path.join(dir, 'wonwon.sqlite-wal'), 'wal-content');
  fs.writeFileSync(path.join(dir, 'wonwon.sqlite-shm'), 'shm-content');
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"autoplayNext":true}');
  fs.writeFileSync(path.join(dir, 'cache', 'cover1.jpg'), 'img');
  return dir;
}

test('a) old dir exists, new does not: copied, sqlite renamed, old untouched', () => {
  const root = tmp('a');
  const oldDir = makeOldDir(root);
  const newDir = path.join(root, 'Sakuga');
  migrateLegacyDataDir({ oldDir, newDir });
  // new dir got the data, with the sqlite files renamed
  assert.ok(fs.existsSync(newDir));
  assert.equal(
    fs.readFileSync(path.join(newDir, 'sakuga.sqlite'), 'utf8'),
    'sqlite-content'
  );
  assert.equal(
    fs.readFileSync(path.join(newDir, 'sakuga.sqlite-wal'), 'utf8'),
    'wal-content'
  );
  assert.equal(
    fs.readFileSync(path.join(newDir, 'sakuga.sqlite-shm'), 'utf8'),
    'shm-content'
  );
  assert.ok(!fs.existsSync(path.join(newDir, 'wonwon.sqlite')));
  assert.equal(
    fs.readFileSync(path.join(newDir, 'settings.json'), 'utf8'),
    '{"autoplayNext":true}'
  );
  assert.equal(
    fs.readFileSync(path.join(newDir, 'cache', 'cover1.jpg'), 'utf8'),
    'img'
  );
  // old dir is untouched (it stays as a backup)
  assert.ok(fs.existsSync(path.join(oldDir, 'wonwon.sqlite')));
  assert.ok(fs.existsSync(path.join(oldDir, 'wonwon.sqlite-wal')));
  assert.ok(fs.existsSync(path.join(oldDir, 'wonwon.sqlite-shm')));
  assert.equal(
    fs.readFileSync(path.join(oldDir, 'settings.json'), 'utf8'),
    '{"autoplayNext":true}'
  );
  // re-running is a no-op (new dir exists)
  migrateLegacyDataDir({ oldDir, newDir });
  assert.equal(
    fs.readFileSync(path.join(newDir, 'sakuga.sqlite'), 'utf8'),
    'sqlite-content'
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test('b) new dir already has sakuga.sqlite: nothing is copied or changed', () => {
  const root = tmp('b');
  const oldDir = makeOldDir(root);
  const newDir = path.join(root, 'Sakuga');
  fs.mkdirSync(newDir, { recursive: true });
  fs.writeFileSync(path.join(newDir, 'sakuga.sqlite'), 'fresh-install-db');
  fs.writeFileSync(path.join(newDir, 'sentinel'), 'keep');
  migrateLegacyDataDir({ oldDir, newDir });
  // a real Sakuga install (its db exists) is never touched
  assert.equal(
    fs.readFileSync(path.join(newDir, 'sakuga.sqlite'), 'utf8'),
    'fresh-install-db'
  );
  assert.equal(fs.readFileSync(path.join(newDir, 'sentinel'), 'utf8'), 'keep');
  assert.ok(!fs.existsSync(path.join(newDir, 'wonwon.sqlite')));
  assert.ok(fs.existsSync(path.join(oldDir, 'wonwon.sqlite')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('b2) new dir exists but has no db (Electron pre-created it): migration still runs', () => {
  const root = tmp('b2');
  const oldDir = makeOldDir(root);
  const newDir = path.join(root, 'Sakuga');
  // Electron creates the userData dir (and a Preferences file) before the
  // app is ready; that must not block migrating real user data.
  fs.mkdirSync(newDir, { recursive: true });
  fs.writeFileSync(path.join(newDir, 'Preferences'), 'electron-file');
  migrateLegacyDataDir({ oldDir, newDir });
  assert.equal(
    fs.readFileSync(path.join(newDir, 'sakuga.sqlite'), 'utf8'),
    'sqlite-content'
  );
  assert.equal(
    fs.readFileSync(path.join(newDir, 'Preferences'), 'utf8'),
    'electron-file'
  );
  assert.ok(fs.existsSync(path.join(oldDir, 'wonwon.sqlite')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('c) neither dir exists: migration is a no-op', () => {
  const root = tmp('c');
  const oldDir = path.join(root, 'WonWonAnime');
  const newDir = path.join(root, 'Sakuga');
  migrateLegacyDataDir({ oldDir, newDir });
  assert.ok(!fs.existsSync(newDir));
  assert.ok(!fs.existsSync(oldDir));
  fs.rmSync(root, { recursive: true, force: true });
});

test('rule 8: both sqlite names in new dir -> keep sakuga.sqlite, leave other', () => {
  const root = tmp('d8');
  const oldDir = makeOldDir(root);
  // the old install somehow already had a sakuga.sqlite too
  fs.writeFileSync(path.join(oldDir, 'sakuga.sqlite'), 'old-sakuga');
  const newDir = path.join(root, 'Sakuga');
  migrateLegacyDataDir({ oldDir, newDir });
  assert.equal(
    fs.readFileSync(path.join(newDir, 'sakuga.sqlite'), 'utf8'),
    'old-sakuga'
  );
  // the copied wonwon.sqlite is left alone, not renamed over the other
  assert.ok(fs.existsSync(path.join(newDir, 'wonwon.sqlite')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('d) round trip: old-style DB with library entry + folder survives', () => {
  const root = tmp('rt');
  const oldDir = path.join(root, 'WonWonAnime');
  // Build the old install with the app's own db module (it now writes
  // sakuga.sqlite), then rename the file to the legacy name.
  db.openDb(oldDir);
  const f = db.createBookshelf('Shonen');
  db.addLibrary('reanime', 'naruto', 'Naruto', 'https://example.com/c.png');
  db.setBookshelves('reanime', 'naruto', [f.id]);
  db.saveProgress('reanime', 'naruto', 'naruto:1', 12.5, 600, false, 1);
  db.closeDb();
  fs.renameSync(
    path.join(oldDir, 'sakuga.sqlite'),
    path.join(oldDir, 'wonwon.sqlite')
  );

  const newDir = path.join(root, 'Sakuga');
  migrateLegacyDataDir({ oldDir, newDir });

  // Open the migrated DB through the app's db module and confirm the data.
  db.openDb(newDir);
  try {
    const shelves = db.listBookshelves().map((x) => x.name);
    assert.ok(shelves.includes('Shonen'));
    const rows = db.listLibrary(null);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source_id, 'reanime');
    assert.equal(rows[0].anime_id, 'naruto');
    assert.equal(rows[0].title, 'Naruto');
    assert.deepEqual(rows[0].bookshelf_ids, [f.id]);
    const p = db.getProgress('reanime', 'naruto');
    assert.ok(p['naruto:1']);
    assert.equal(p['naruto:1'].position, 12.5);
    assert.equal(p['naruto:1'].duration, 600);
    assert.equal(p['naruto:1'].completed, false);
  } finally {
    db.closeDb();
  }
  fs.rmSync(root, { recursive: true, force: true });
});
