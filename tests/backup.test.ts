/**
 * Step 7c: backup export/import (hermetic temp dirs, offline).
 * Covers: round trip export -> import into a fresh DB, merge semantics,
 * malformed file rejection, secrets absent from the export, size limits.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { loadSettings, saveSettings } from '../core/settings';
import {
  applyBackup,
  buildBackup,
  readBackupFile,
  validateBackup,
  BACKUP_SCHEMA_VERSION,
  type BackupFile
} from '../core/backup';

const FAKE_ID = 'ab'.repeat(16);

function fresh(): string {
  db.closeDb(); // in case an earlier test failed before its close
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-backup-'));
  db.openDb(dir);
  return dir;
}

function finish(): void {
  db.closeDb();
}

function seed(dir: string): void {
  db.createBookshelf('Action');
  db.createBookshelf('Comedy');
  db.addLibrary('src-a', 'an-1', 'Fictional Blade', 'http://covers.test/c1.jpg', 'watching');
  db.addLibrary('src-a', 'an-2', 'Second Show', '', 'plan_to_watch');
  db.addLibrary('src-b', 'an-3', 'Third Series', '', 'completed');
  const shelves = db.listBookshelves();
  const l1 = db.getLibraryEntry('src-a', 'an-1');
  const l2 = db.getLibraryEntry('src-a', 'an-2');
  assert.ok(l1 && l2, 'seeded library rows exist');
  db.setBookshelves('src-a', 'an-1', [shelves[0].id, shelves[1].id]);
  db.setBookshelves('src-a', 'an-2', [shelves[0].id]);
  db.saveProgress('src-a', 'an-1', 'ep-1', 0, 2700, true, 1);
  db.saveProgress('src-a', 'an-1', 'ep-2', 1200, 2700, false, 2);
  db.upsertMalMap(l1.id, 100, 'Fictional Blade', 12, {
    confirmed: true,
    verdict: 'matched'
  });
  db.skipMalEntry(l2.id);
  db.updateLibraryFields('src-a', 'an-1', {
    score: 8,
    notes: 'A favorite.',
    startedAt: 1700000000,
    finishedAt: null,
    favorite: true
  });
  db.addLibraryTag('src-a', 'an-1', 'Adventure');
  db.addLibraryTag('src-a', 'an-1', 'Drama');
  db.recordRecentSearch('blade');
  db.recordRecentSearch('series');
  saveSettings(dir, {
    ...loadSettings(dir),
    malClientId: FAKE_ID,
    defaultServer: 'server-one',
    autoplayNext: false,
    themeMode: 'light'
  });
}

test('backup round trip: export, validate, file round trip, import into fresh DB (replace)', () => {
  const a = fresh();
  seed(a);
  const file = buildBackup('0.2.0-test', a);
  const v = validateBackup(file);
  assert.equal(v.ok, true, v.ok ? '' : v.errors.join('; '));
  if (!v.ok) return finish();

  const p = path.join(a, 'backup.json');
  fs.writeFileSync(p, JSON.stringify(v.file), 'utf8');
  const rd = readBackupFile(p);
  assert.equal(rd.ok, true);
  if (!rd.ok) return finish();
  const v2 = validateBackup(rd.value);
  assert.equal(v2.ok, true);
  if (!v2.ok) return finish();

  // import into a fresh, unrelated database (replace)
  db.closeDb();
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-backup-t-'));
  db.openDb(b);
  const counts = applyBackup(v2.file, 'replace', b);
  assert.equal(counts.library, 3);
  assert.equal(counts.bookshelves, 2);
  assert.equal(counts.memberships, 3);
  assert.equal(counts.episodeProgress, 2);
  assert.equal(counts.watchEvents, 1);
  assert.equal(counts.malMap, 1);
  assert.equal(counts.malSkip, 1);
  assert.equal(counts.recentSearches, 2);
  assert.equal(counts.tags, 2);
  assert.equal(counts.libraryTags, 2);

  const lib = db.listLibrary(null);
  assert.equal(lib.length, 3);
  const t1 = lib.find((r) => r.source_id === 'src-a' && r.anime_id === 'an-1');
  assert.ok(t1, 'an-1 restored');
  assert.equal(t1.title, 'Fictional Blade');
  assert.equal(t1.status, 'watching');
  assert.equal(t1.score, 8);
  assert.equal(t1.notes, 'A favorite.');
  assert.equal(t1.started_at, 1700000000);
  assert.equal(t1.favorite, true);
  assert.deepEqual([...t1.tags].sort(), ['Adventure', 'Drama']);
  const shelfIds = new Set(db.listBookshelves().map((x) => x.id));
  assert.deepEqual(
    [...t1.bookshelf_ids].sort((m, n) => m - n),
    [...shelfIds].sort((m, n) => m - n)
  );
  const prog = db.getProgress('src-a', 'an-1');
  assert.equal(prog['ep-1'].completed, true);
  assert.equal(prog['ep-1'].episode_number, 1);
  assert.equal(prog['ep-2'].completed, false);
  assert.equal(db.listMalMap().length, 1);
  assert.equal(db.listMalMap()[0].mal_id, 100);
  assert.equal(db.listMalSkip().length, 1);
  assert.equal(db.listRecentSearches().length, 2);
  const s = loadSettings(b);
  assert.equal(s.defaultServer, 'server-one');
  assert.equal(s.autoplayNext, false);
  assert.equal(s.malClientId, null);
  assert.equal(s.themeMode, 'light', 'theme mode travels with the backup');
  finish();
});

test('backup merge: keep existing rows, add new ones', () => {
  const a = fresh();
  seed(a);
  const file = buildBackup('0.2.0-test', a);
  const v = validateBackup(file);
  assert.equal(v.ok, true, v.ok ? '' : v.errors.join('; '));
  if (!v.ok) return finish();

  db.closeDb();
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-backup-m-'));
  db.openDb(b);
  // pre-existing target data
  db.createBookshelf('Action'); // same name as backup -> must be kept, not duplicated
  db.createBookshelf('Target Only');
  db.addLibrary('src-a', 'an-1', 'Local Title Wins', '', 'on_hold');
  db.addLibrary('src-t', 'an-t', 'Target Show', '', 'watching');
  saveSettings(b, { ...loadSettings(b), defaultServer: 'target-server' });

  const counts = applyBackup(v.file, 'merge', b);
  assert.equal(counts.library, 2, 'an-2 and an-3 added, an-1 kept');
  assert.equal(counts.bookshelves, 1, 'Comedy added, Action kept');
  const lib = db.listLibrary(null);
  assert.equal(lib.length, 4);
  const t1 = lib.find((r) => r.anime_id === 'an-1');
  assert.ok(t1, 'an-1 still present');
  assert.equal(t1.title, 'Local Title Wins', 'existing title kept');
  assert.equal(t1.status, 'on_hold', 'existing status kept');
  const shelves = db.listBookshelves();
  assert.equal(shelves.length, 3);
  assert.equal(shelves.filter((x) => x.name === 'Action').length, 1);
  const s = loadSettings(b);
  assert.equal(s.defaultServer, 'target-server', 'merge keeps existing settings');
  assert.equal(s.malClientId, null);
  finish();
});

test('malformed backups are rejected', () => {
  const a = fresh();
  seed(a);
  const file = buildBackup('0.2.0-test', a);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function bad(mutate: (f: any) => void): unknown {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const f = JSON.parse(JSON.stringify(file)) as any;
    mutate(f);
    return f;
  }
  const cases: Array<[string, unknown]> = [
    ['string root', 'hello'],
    ['array root', [1, 2]],
    ['null root', null],
    ['wrong app', bad((f) => (f.app = 'other'))],
    ['schema too new', bad((f) => (f.schemaVersion = 99))],
    ['schema zero', bad((f) => (f.schemaVersion = 0))],
    ['unknown top-level key', bad((f) => (f.extra = 1))],
    ['missing data', bad((f) => delete f.data)],
    ['unknown table', bad((f) => (f.data.nope = []))],
    ['table not array', bad((f) => (f.data.library = {}))],
    ['row not object', bad((f) => (f.data.bookshelves[0] = 'x'))],
    ['unknown row field', bad((f) => (f.data.bookshelves[0].extra = 1))],
    ['missing row field', bad((f) => delete f.data.bookshelves[0].name)],
    ['wrong row type', bad((f) => (f.data.bookshelves[0].id = 'x'))],
    [
      'bad status',
      bad((f) => (f.data.library[0].status = 'nope'))
    ],
    [
      'bad verdict',
      bad((f) => (f.data.mal_map[0].verdict = 'nope'))
    ],
    [
      'duplicate library natural key',
      bad((f) => {
        f.data.library[1].source_id = f.data.library[0].source_id;
        f.data.library[1].anime_id = f.data.library[0].anime_id;
      })
    ],
    [
      'duplicate bookshelf name',
      bad((f) => (f.data.bookshelves[1].name = f.data.bookshelves[0].name))
    ],
    [
      'dangling membership bookshelf id',
      bad((f) => (f.data.library_bookshelves[0].bookshelf_id = 9999))
    ],
    [
      'dangling mal_map library id',
      bad((f) => (f.data.mal_map[0].library_id = 9999))
    ],
    [
      'settings includes client id',
      bad((f) => (f.settings.malClientId = FAKE_ID))
    ],
    ['unknown settings key', bad((f) => (f.settings.nope = 1))],
    ['invalid themeMode value', bad((f) => (f.settings.themeMode = 'neon'))],
    ['settings wrong type', bad((f) => (f.settings.autoplayNext = 'yes'))]
  ];
  for (const [name, input] of cases) {
    const v = validateBackup(input);
    assert.equal(v.ok, false, `${name}: should be rejected`);
    if (!v.ok) assert.ok(v.errors.length > 0, `${name}: errors listed`);
  }
  finish();
});

test('export excludes the MAL Client ID; replace import keeps the local one', () => {
  const a = fresh();
  seed(a);
  const file = buildBackup('0.2.0-test', a);
  const raw = JSON.stringify(file);
  assert.ok(!raw.includes(FAKE_ID), 'client id must not appear in the export');
  assert.ok(!('malClientId' in file.settings), 'settings key absent');
  const v = validateBackup(file);
  assert.equal(v.ok, true);
  if (!v.ok) return finish();

  db.closeDb();
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-backup-s-'));
  db.openDb(b);
  saveSettings(b, { ...loadSettings(b), malClientId: FAKE_ID });
  applyBackup(v.file, 'replace', b);
  const s = loadSettings(b);
  assert.equal(s.malClientId, FAKE_ID, 'local client id survives a replace import');
  assert.equal(s.defaultServer, 'server-one', 'backup settings applied');
  finish();
});

test('export excludes the AniList registration and token; the local ones survive', () => {
  const a = fresh();
  seed(a);
  saveSettings(a, {
    ...loadSettings(a),
    anilistClientId: 'anilist-client-local',
    anilistRedirect: 'http://localhost:9/callback',
    anilistToken: 'anilist-tok-local',
    anilistRefresh: 'anilist-refresh-local',
    anilistExpiresAt: 1700000000000
  });
  const file = buildBackup('0.2.0-test', a);
  const raw = JSON.stringify(file);
  // A backup carries what the library knows, not the keys of the services it
  // talks to: the registration identifies the app, the token is a live write
  // access, and the redirect names a local port on the device it was made on.
  for (const secret of ['anilist-client-local', 'anilist-tok-local', 'anilist-refresh-local', 'localhost:9']) {
    assert.ok(!raw.includes(secret), secret + ' must not appear in the export');
  }
  for (const key of ['anilistClientId', 'anilistToken', 'anilistRefresh', 'anilistExpiresAt', 'anilistRedirect']) {
    assert.ok(!(key in file.settings), key + ' key absent from the exported settings');
  }
  const v = validateBackup(file);
  assert.equal(v.ok, true);
  if (!v.ok) return finish();

  db.closeDb();
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-backup-anilist-'));
  db.openDb(b);
  saveSettings(b, { ...loadSettings(b), anilistToken: 'anilist-tok-here' });
  applyBackup(v.file, 'replace', b);
  assert.equal(
    loadSettings(b).anilistToken,
    'anilist-tok-here',
    'the local token survives a replace import'
  );
  finish();
});

test('a backup that carries a credential is refused, not quietly stripped', () => {
  const file = buildBackup('0.2.0-test', fresh());
  const withToken = {
    ...file,
    settings: { ...(file.settings as Record<string, unknown>), anilistToken: 'anilist-tok-file' }
  };
  const refused = validateBackup(withToken);
  assert.equal(refused.ok, false);
  assert.ok(
    (refused.errors ?? []).join(' ').includes('AniList credentials'),
    'refused with a reason about the credentials, not an unknown-key error'
  );
});

test('oversized and non-JSON backup files are rejected', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-backup-x-'));
  try {
    const big = path.join(dir, 'big.json');
    fs.writeFileSync(big, '{' + 'a'.repeat(21 * 1024 * 1024 - 2) + '}', 'utf8');
    const rb = readBackupFile(big);
    assert.equal(rb.ok, false);
    if (!rb.ok) assert.match(rb.error, /too large/i);

    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, 'not json {', 'utf8');
    const rr = readBackupFile(bad);
    assert.equal(rr.ok, false);
    if (!rr.ok) assert.match(rr.error, /not valid JSON/i);

    const empty = path.join(dir, 'empty.json');
    fs.writeFileSync(empty, '', 'utf8');
    const re = readBackupFile(empty);
    assert.equal(re.ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1 backup files are accepted and normalized', () => {
  const b = fresh();
  const v1 = {
    app: 'sakuga',
    schemaVersion: 1,
    appVersion: '0.1.0-test',
    exportedAt: 1700000000000,
    data: {
      bookshelves: [],
      library: [
        {
          id: 1,
          source_id: 'mock',
          anime_id: 'v1',
          title: 'From V1',
          cover: '',
          status: 'watching',
          last_episode_id: null,
          last_episode_number: null,
          last_position: 0,
          last_duration: 0,
          last_watched_at: 0,
          added_at: 1700000000,
          known_episode_count: null,
          known_episode_checked_at: null,
          mal_id: null
        }
      ],
      library_bookshelves: [],
      episode_progress: [],
      mal_map: [],
      mal_skip: [],
      recent_searches: []
    },
    settings: {}
  };
  const v = validateBackup(v1);
  assert.ok(v.ok, JSON.stringify(v));
  const counts = applyBackup(v.file, 'replace', b);
  assert.equal(counts.library, 1);
  assert.equal(counts.tags, 0);
  assert.equal(counts.libraryTags, 0);
  const row = db.getLibraryEntry('mock', 'v1')!;
  assert.equal(row.title, 'From V1');
  assert.equal(row.score, null);
  assert.equal(row.notes, '');
  assert.equal(row.started_at, null);
  assert.equal(row.finished_at, null);
  assert.equal(row.favorite, false);
  assert.deepEqual(row.tags, []);
  finish();
});

test('backup: a v2 file without watch_events is still accepted (older files)', () => {
  const a = fresh();
  seed(a);
  const v = validateBackup(buildBackup('0.2.0-test', a));
  assert.equal(v.ok, true, v.ok ? '' : v.errors.join('; '));
  if (!v.ok) return finish();
  // Simulate a v2 file: downgrade the schema and drop the table.
  const old = JSON.parse(JSON.stringify(v.file)) as BackupFile;
  old.schemaVersion = 2;
  delete (old.data as Record<string, unknown>).watch_events;
  const v2 = validateBackup(old);
  assert.equal(v2.ok, true, v2.ok ? '' : v2.errors.join('; '));
  if (!v2.ok) return finish();
  db.closeDb();
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-backup-v2-'));
  db.openDb(b);
  const counts = applyBackup(v2.file, 'merge', b);
  assert.equal(counts.watchEvents, 0);
  assert.equal(db.listWatchEvents(10).length, 0);
  finish();
});

test('backup merge: watch events import once even when imported twice', () => {
  const a = fresh();
  seed(a);
  const v = validateBackup(buildBackup('0.2.0-test', a));
  assert.equal(v.ok, true, v.ok ? '' : v.errors.join('; '));
  if (!v.ok) return finish();
  db.closeDb();
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-backup-merge-'));
  db.openDb(b);
  const c1 = applyBackup(v.file, 'merge', b);
  assert.equal(c1.watchEvents, 1);
  const c2 = applyBackup(v.file, 'merge', b);
  assert.equal(c2.watchEvents, 0);
  assert.equal(db.listWatchEvents(10).length, 1);
  finish();
});

test('backup: both id spaces round-trip, and older files keep their MAL-only meaning', () => {
  // mal_map can name AniList instead of MyAnimeList. A backup
  // has to carry that distinction (an 'anilist' row's mal_id is NOT a MyAnimeList
  // id, and restoring it wrong would point the XML export at someone else's
  // entry), and a file written before the change must still import — every
  // match it contains was found through MyAnimeList.
  const a = fresh();
  seed(a);
  const l2 = db.getLibraryEntry('src-a', 'an-2')!;
  db.upsertMalMap(l2.id, 90400, 'Second Show', 24, {
    verdict: 'matched',
    idSpace: 'anilist'
  });
  const l3 = db.getLibraryEntry('src-b', 'an-3')!;
  db.upsertMalMap(l3.id, 700, 'Third Series', 24, {
    verdict: 'matched',
    anilistId: 90401
  });

  const file = buildBackup('0.5.3-test', a);
  assert.equal(
    file.schemaVersion,
    BACKUP_SCHEMA_VERSION,
    'the identity tables are carried too, and raise the schema; ' +
      'the Library-unification record raises it again'
  );
  const identity = file.data.library.find(
    (r) => r.source_id === 'src-a' && r.anime_id === 'an-2'
  );
  assert.ok(identity, 'the library rows are in the file');
  assert.equal(identity?.anilist_id, 90400, 'a match that names an AniList title carries the entry identity');
  const ownAlias = file.data.source_map.find(
    (m) => m.source_id === 'src-a' && m.anime_id === 'an-2'
  );
  assert.ok(ownAlias, 'the row an entry was added from is its own alias');
  // Item 7: a file carries which source row an entry's last episode
  // came from — an episode id belongs to the source that listed it, so a
  // merged library that loses that fact would "continue" on the wrong source.
  const watched = file.data.library.find(
    (r) => r.last_episode_id !== null && r.last_episode_id !== undefined
  );
  if (watched) {
    assert.equal(
      watched.last_source_id,
      watched.source_id,
      'a row that recorded an episode names the source row it recorded it on'
    );
    assert.equal(
      watched.last_anime_id,
      watched.anime_id,
      'and that row’s own id'
    );
  }
  assert.equal(
    file.data.library.length,
    new Set(
      file.data.library.map((r) => `${r.source_id} ${r.anime_id}`)
    ).size,
    'the file holds one row per source — the entry itself is never duplicated'
  );
  const v = validateBackup(JSON.parse(JSON.stringify(file)));
  assert.equal(v.ok, true, v.ok ? '' : v.errors.join('; '));
  if (!v.ok) return finish();

  // The canary: a value that is not one of the two id spaces must be rejected,
  // or the guard that protects the XML export is not a guard.
  const poisoned = JSON.parse(JSON.stringify(file)) as BackupFile;
  poisoned.data.mal_map[0].id_space = 'kitsu'; // not one of the two spaces we ship
  const bad = validateBackup(poisoned);
  assert.equal(bad.ok, false, 'an id_space outside the two known spaces is rejected');

  const b = fresh();
  applyBackup(v.file, 'replace', b);
  const byTitle = new Map(db.listMalMap().map((m) => [m.title, m]));
  const anilistRow = byTitle.get('Second Show')!;
  assert.equal(anilistRow.id_space, 'anilist', 'the AniList space survives');
  assert.equal(anilistRow.mal_id, 90400);
  assert.equal(anilistRow.anilist_id, 90400, 'and the id is in both columns as migration 23 defines it');
  const bothRow = byTitle.get('Third Series')!;
  assert.equal(bothRow.id_space, 'mal');
  assert.equal(bothRow.mal_id, 700);
  assert.equal(bothRow.anilist_id, 90401, 'the AniList id of a MAL-space match survives too');
  finish();

  // A v3-style file: the two fields are simply absent from every mal_map row.
  const older = JSON.parse(JSON.stringify(file)) as BackupFile;
  older.schemaVersion = 3;
  for (const row of older.data.mal_map) {
    delete row.anilist_id;
    delete row.id_space;
  }
  const v3 = validateBackup(older);
  assert.equal(v3.ok, true, v3.ok ? '' : v3.errors.join('; '));
  if (!v3.ok) return;
  const c = fresh();
  applyBackup(v3.file, 'replace', c);
  const restored = db.listMalMap();
  assert.ok(restored.length > 0, 'the older file still brought its matches over');
  for (const row of restored) {
    assert.equal(
      row.id_space,
      'mal',
      `${row.title}: a v3 match can only have named MyAnimeList`
    );
  }
  finish();
});

test('a v4 file (the previous release’s schema) arrives with the identity tables rebuilt', () => {
  //, backup v5: the file the PREVIOUS release wrote is what an
  // old user has. It has no alias table and no title ledger, so the reader
  // rebuilds both from what the file does have — the row each entry was added
  // from, and the positions the app recorded with the number it showed. The
  // match keeps its MyAnimeList-only meaning: nothing here invents an identity.
  const a = fresh();
  seed(a);
  const file = buildBackup('0.5.4-v4-test', a);
  const older = JSON.parse(JSON.stringify(file)) as BackupFile;
  older.schemaVersion = 4;
  delete older.data.source_map;
  delete older.data.title_progress;

  const v = validateBackup(older);
  assert.equal(v.ok, true, v.ok ? '' : v.errors.join('; '));
  const b = fresh();
  applyBackup(v.file, 'replace', b);

  const row = db.getLibraryEntry('src-a', 'an-1');
  assert.ok(row !== null, 'the row arrives');
  const aliases = db.listAliases(row.id);
  assert.ok(
    aliases.some((x) => x.sourceId === 'src-a' && x.animeId === 'an-1'),
    'the row the entry was added from is recorded as its own alias'
  );
  assert.ok(
    aliases.every((x) => x.verdict === 'user'),
    'a file from before the resolver carries no guess: a row it names was ' +
      "chosen by the user, which is what 'auto' and 'ambiguous' are not"
  );
  const held = db.getTitleProgress(row.id);
  assert.equal(
    Number(held[2]?.position ?? 0),
    1200,
    'the position arrives under the title, by the number the app showed'
  );
  assert.equal(
    held[1]?.completed,
    true,
    'and an episode finished in the old file is still finished'
  );
  assert.equal(
    db.nextUnfinishedEpisode(row.id),
    2,
    'the title-level resume continues where the old file left it'
  );
  const matches = db.listMalMap();
  assert.ok(matches.length > 0, 'the matches arrive');
  for (const m of matches) {
    assert.equal(
      m.id_space,
      'mal',
      'a match written before this release can only have named MyAnimeList'
    );
  }
  finish();
});
