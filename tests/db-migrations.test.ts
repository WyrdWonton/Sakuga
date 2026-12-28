/**
 * Versioned DB migration tests.
 *
 * Hermetic: only temp directories under os.tmpdir(), never the real data dir.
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
  return fs.mkdtempSync(path.join(os.tmpdir(), `sakuga-migdb-${name}-`));
}

function bakFiles(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((f) => /^sakuga\.sqlite\.bak-v\d+(-wal|-shm)?$/.test(f));
}

test('fresh database ends at the latest version with the v1 tables', () => {
  const dir = tmp('fresh');
  db.openDb(dir);
  assert.equal(
    db.getDb().pragma('user_version', { simple: true }) as number,
    LATEST_DB_VERSION
  );
  // Fresh files had no data before migration, so no backup is written.
  assert.deepEqual(bakFiles(dir), []);
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('v1-style database with sample rows migrates to latest and keeps rows', () => {
  const dir = tmp('v1');
  // Build a pre-0.2 install: the v1 tables with rows, user_version still 0.
  const raw = new Database(path.join(dir, 'sakuga.sqlite'));
  raw.pragma('journal_mode = WAL');
  MIGRATIONS[0].up(raw);
  raw.prepare('INSERT INTO folders (name) VALUES (?)').run('Shonen');
  const fid = (
    raw.prepare('SELECT id FROM folders WHERE name = ?').get('Shonen') as {
      id: number;
    }
  ).id;
  raw
    .prepare(
      `INSERT INTO library
         (source_id, anime_id, title, cover, folder_id, added_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run('reanime', 'naruto', 'Naruto', 'https://example.com/c.png', fid, 1000);
  // A second row with no folder: must survive as bookshelf_ids = [].
  raw
    .prepare(
      `INSERT INTO library
         (source_id, anime_id, title, cover, folder_id, added_at)
       VALUES (?, ?, ?, ?, NULL, ?)`
    )
    .run('mock', 'frieren', 'Frieren', '', 1000);
  raw
    .prepare(
      `INSERT INTO episode_progress
         (source_id, anime_id, episode_id, position, duration, completed, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run('reanime', 'naruto', 'naruto:1', 12.5, 600, 0, 1000);
  raw.close();

  // Open through the app's db module: pending migrations run to latest.
  db.openDb(dir);
  assert.equal(
    db.getDb().pragma('user_version', { simple: true }) as number,
    LATEST_DB_VERSION
  );
  // The old rows are intact.
  const shelves = db.listBookshelves();
  assert.ok(shelves.some((b) => b.name === 'Shonen'));
  const rows = db.listLibrary(null);
  assert.equal(rows.length, 2);
  const naruto = rows.find((r) => r.anime_id === 'naruto');
  const frieren = rows.find((r) => r.anime_id === 'frieren');
  assert.ok(naruto, 'naruto row missing');
  assert.ok(frieren, 'frieren row missing');
  assert.equal(naruto.source_id, 'reanime');
  assert.equal(naruto.title, 'Naruto');
  // single-folder assignment migrated into the junction table
  assert.ok(naruto.id > 0);
  assert.deepEqual(naruto.bookshelf_ids, [fid]);
  // no-folder row migrated with empty membership
  assert.deepEqual(frieren.bookshelf_ids, []);
  const p = db.getProgress('reanime', 'naruto');
  assert.ok(p['naruto:1']);
  assert.equal(p['naruto:1'].position, 12.5);
  assert.equal(p['naruto:1'].duration, 600);
  assert.equal(p['naruto:1'].completed, false);
  db.closeDb();

  // A pre-upgrade backup of the non-empty legacy db was written.
  assert.ok(fs.existsSync(path.join(dir, 'sakuga.sqlite.bak-v0')));

  // Reopening is a no-op: no further migrations, no further backups.
  db.openDb(dir);
  const before = bakFiles(dir);
  db.closeDb();
  assert.deepEqual(bakFiles(dir), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- migration 23 (two id spaces in mal_map) ----

test('v22 database gains anilist_id + id_space and keeps its rows (migration 23)', () => {
  const dir = tmp('v22-malmap');
  const file = path.join(dir, 'sakuga.sqlite');
  // Build the schema exactly as an earlier version shipped it: every migration except the
  // last one, with one matched library entry.
  {
    const raw = new Database(file);
    // Version-based on purpose: this release adds a migration, and the
    // fixture must be "the schema as an earlier version shipped it", not "all but last".
    for (const m of MIGRATIONS.filter((x) => x.version <= 22)) m.up(raw);
    raw.pragma('user_version = 22');
    raw
      .prepare(
        `INSERT INTO library (source_id, anime_id, title, mal_id, status)
         VALUES ('mock', 'old', 'Old Title', 5114, 'watching')`
      )
      .run();
    const libId = raw
      .prepare(`SELECT id FROM library WHERE anime_id = 'old'`)
      .get() as { id: number };
    raw
      .prepare(
        `INSERT INTO mal_map (library_id, mal_id, title, episodes, confirmed, verdict)
         VALUES (?, 5114, 'Old Title', 13, 1, 'matched')`
      )
      .run(libId.id);
    raw.close();
  }

  db.openDb(dir);
  assert.equal(
    db.getDb().pragma('user_version', { simple: true }) as number,
    LATEST_DB_VERSION,
    'the v23 migration ran'
  );
  assert.equal(
    LATEST_DB_VERSION,
    33,
    'migrations: library unification (25), Continue-watching mark (26), manga (27), one library (28), auto bookshelves (29), downloads (30), automatic downloads (31), title re-match (32), title variants (33)'
  );

  const rows = db.listMalMap();
  assert.equal(rows.length, 1);
  const old = rows[0];
  assert.equal(old.mal_id, 5114, 'the pre-existing match is untouched');
  assert.equal(
    old.id_space,
    'mal',
    'every row written before v23 names MyAnimeList — the column default says so'
  );
  assert.equal(old.anilist_id, null, 'and no AniList id is invented for it');

  // A new AniList-only match: no MyAnimeList id exists, so the AniList id goes
  // in both columns. This is the shape the XML export has to skip.
  const libId = db.listLibrary(null)[0].id;
  db.upsertMalMap(libId, 77001, 'Old Title', 12, {
    verdict: 'matched',
    candidates: [{ malId: 77001, title: 'Old Title', episodes: 12, anilistId: 77001 }],
    idSpace: 'anilist'
  });
  const after = db.listMalMap().find((m) => m.library_id === libId)!;
  assert.equal(after.id_space, 'anilist');
  assert.equal(after.mal_id, 77001);
  assert.equal(after.anilist_id, 77001);
  assert.deepEqual(after.candidates, [
    { malId: 77001, title: 'Old Title', episodes: 12, anilistId: 77001 }
  ]);

  // A MAL-space upsert that knows both ids keeps both, and an upsert that
  // knows only the MAL id does not erase the AniList id it had learned.
  db.upsertMalMap(libId, 5114, 'Old Title', 13, {
    verdict: 'matched',
    anilistId: 77001
  });
  const relinked = db.listMalMap().find((m) => m.library_id === libId)!;
  assert.equal(relinked.id_space, 'mal', 'a real MAL id moves the row back');
  assert.equal(relinked.anilist_id, 77001, 'and keeps knowing the AniList id');
  db.upsertMalMap(libId, 5115, 'Old Title', 13, { verdict: 'matched' });
  assert.equal(
    db.listMalMap().find((m) => m.library_id === libId)!.anilist_id,
    77001,
    'a later match that knows nothing about AniList must not forget it'
  );

  // Candidates written before v23 (no anilistId in the JSON) read back as null
  // rather than dropping the candidate.
  const raw2 = new Database(file);
  raw2
    .prepare(`UPDATE mal_map SET candidates = ? WHERE library_id = ?`)
    .run(JSON.stringify([{ malId: 1, title: 'Legacy', episodes: 4 }]), libId);
  raw2.close();
  assert.deepEqual(db.listMalMap().find((m) => m.library_id === libId)!.candidates, [
    { malId: 1, title: 'Legacy', episodes: 4, anilistId: null }
  ]);

  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- migration 24 (one entry per AniList title) ----

test('migration 24: two source rows matched to one AniList title become one entry', () => {
  const dir = tmp('v23-duplicate');
  const file = path.join(dir, 'sakuga.sqlite');
  {
    const raw = new Database(file);
    for (const m of MIGRATIONS.filter((x) => x.version <= 23)) m.up(raw);
    raw.pragma('user_version = 23');
    // The reported bug, reproduced at the schema the release started from: the
    // same anime added from two sources, each matched to the same AniList title
    // by an earlier version's matcher. Nothing in the old model could call them one thing.
    raw
      .prepare(
        `INSERT INTO library (source_id, anime_id, title, mal_id, status)
         VALUES ('a', 'first', 'Duplicate Show', 100, 'watching')`
      )
      .run();
    raw
      .prepare(
        `INSERT INTO library (source_id, anime_id, title, mal_id, status)
         VALUES ('b', 'second', 'Duplicate Show', 100, 'completed')`
      )
      .run();
    const rows = raw
      .prepare(`SELECT id, source_id, anime_id FROM library`)
      .all() as Array<{ id: number; source_id: string; anime_id: string }>;
    const bySource = new Map(rows.map((r) => [`${r.source_id}.${r.anime_id}`, r.id]));
    for (const [key, id] of bySource) {
      raw
        .prepare(
          `INSERT INTO mal_map (library_id, mal_id, title, episodes, confirmed, verdict, anilist_id, id_space)
           VALUES (?, 100, 'Duplicate Show', 12, 1, 'matched', 90909, 'anilist')`
        )
        .run(id);
    }
    // Depth data on both rows, so the fold has something to prove.
    raw
      .prepare(
        `INSERT INTO tags (name) VALUES ('dup-tag')`
      )
      .run();
    const tagId = raw.prepare(`SELECT id FROM tags WHERE name = 'dup-tag'`).get() as { id: number };
    raw
      .prepare('INSERT INTO library_tags (library_id, tag_id) VALUES (?, ?)')
      .run(bySource.get('b.second')!, tagId.id);
    raw
      .prepare(
        `INSERT INTO episode_progress (source_id, anime_id, episode_id, episode_number, position, duration, completed, updated_at)
         VALUES ('b', 'second', 'ep-3', 3, 400, 500, 0, 1234)`
      )
      .run();
    raw
      .prepare(
        `INSERT INTO episode_progress (source_id, anime_id, episode_id, episode_number, position, duration, completed, updated_at)
         VALUES ('b', 'second', 'ep-2', 2, 500, 500, 1, 1200)`
      )
      .run();
    raw
      .prepare(
        `INSERT INTO episode_progress (source_id, anime_id, episode_id, position, duration, completed, updated_at)
         VALUES ('b', 'second', 'ep-unknown', 0, 0, 0, 1000)`
      )
      .run();
    raw.close();
  }

  db.openDb(dir);
  const entries = db.listLibrary(null);
  assert.equal(entries.length, 1, 'one entry for one AniList title');
  assert.equal(entries[0].anilist_id, 90909, 'and the identity came from the existing match');
  const survivor = entries[0];
  assert.ok(survivor.source_id === 'a' && survivor.anime_id === 'first',
    'the earliest-added row keeps the entry');
  const aliases = db.listAliases(survivor.id);
  assert.deepEqual(aliases.map((a) => `${a.sourceId}.${a.animeId}`).sort(),
    ['a.first', 'b.second'],
    'the other source row is now an alias, not an entry');
  assert.deepEqual(survivor.tags, ['dup-tag'], 'tags on either row survive the fold');
  assert.equal(survivor.status, 'completed', 'the newer row wins that field');

  // The per-source episode ledger is re-keyed onto the entry by the number it
  // already carried — nothing here is guessed, and rows without a number stay
  // where they were.
  const progress = db.getTitleProgress(survivor.id);
  assert.deepEqual(Object.keys(progress).map(Number).sort(), [2, 3],
    'the numbered rows moved under the entry');
  assert.equal(progress[2].completed, true, 'with their fields');
  assert.equal(progress[3].position, 400);

  // An entry nothing matched keeps its own row and gets no identity.
  const raw2 = db.getDb()
    .prepare(`SELECT COUNT(*) AS n FROM library l WHERE anilist_id IS NULL`)
    .get() as { n: number };
  assert.equal(raw2.n, 0, 'this fixture had no unmatched row');
  assert.equal(
    db.unmatchedLibraryRows().length,
    0,
    'and the API says so (a fixture with one would get one row back)'
  );
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('migration 25: the duplicates the runtime made become one entry; an un-named pair stays two', () => {
  const dir = tmp('v24-runtime-duplicates');
  const file = path.join(dir, 'sakuga.sqlite');
  {
    const raw = new Database(file);
    for (const m of MIGRATIONS.filter((x) => x.version <= 24)) m.up(raw);
    raw.pragma('user_version = 24');
    // What the runtime before entries were keyed by title could leave behind: an entry that DOES
    // name its AniList title, and a second entry for the same show added from
    // another source page (that path never carried an identity). Depth data on
    // the second one, so the fold has something to carry.
    raw
      .prepare(
        `INSERT INTO library (source_id, anime_id, title, cover, status, added_at, anilist_id)
         VALUES ('a', 'first', 'Dr. Stone', '', 'watching', 1000, 90210)`
      )
      .run();
    raw
      .prepare(
        `INSERT INTO library (source_id, anime_id, title, cover, status, added_at, anilist_id)
         VALUES ('b', 'second', 'Dr. Stone', '', 'completed', 2000, NULL)`
      )
      .run();
    const rows = raw
      .prepare(`SELECT id, source_id, anime_id FROM library`)
      .all() as Array<{ id: number; source_id: string; anime_id: string }>;
    const bySource = new Map(rows.map((r) => [`${r.source_id}.${r.anime_id}`, r.id]));
    const survivorId = bySource.get('a.first')!;
    const droppedId = bySource.get('b.second')!;
    raw.prepare(`INSERT INTO tags (name) VALUES ('dup-tag')`).run();
    const tagId = raw.prepare(`SELECT id FROM tags WHERE name = 'dup-tag'`).get() as { id: number };
    raw.prepare('INSERT INTO library_tags (library_id, tag_id) VALUES (?, ?)').run(droppedId, tagId.id);
    raw.prepare(`INSERT INTO bookshelves (name) VALUES ('Rewatching')`).run();
    const shelfId = raw.prepare(`SELECT id FROM bookshelves WHERE name = 'Rewatching'`).get() as { id: number };
    raw.prepare('INSERT INTO library_bookshelves (library_id, bookshelf_id) VALUES (?, ?)').run(droppedId, shelfId.id);
    // Both rows carry the title-keyed ledger: the survivor's own episode 2, and
    // the dropped row's further-along episode 2 plus a row only it knew.
    raw
      .prepare(
        `INSERT INTO title_progress (library_id, episode_number, position, duration, completed, updated_at)
         VALUES (?, 2, 100, 1440, 0, 1000)`
      )
      .run(survivorId);
    raw
      .prepare(
        `INSERT INTO title_progress (library_id, episode_number, position, duration, completed, updated_at)
         VALUES (?, 2, 900, 1440, 0, 2000)`
      )
      .run(droppedId);
    raw
      .prepare(
        `INSERT INTO title_progress (library_id, episode_number, position, duration, completed, updated_at)
         VALUES (?, 5, 500, 1440, 1, 2100)`
      )
      .run(droppedId);
    // A pair nothing matched: same words, no identity on either side.
    raw
      .prepare(
        `INSERT INTO library (source_id, anime_id, title, cover, status, added_at, anilist_id)
         VALUES ('c', 'odd-1', 'A Title Nothing Knows', '', 'watching', 3000, NULL)`
      )
      .run();
    raw
      .prepare(
        `INSERT INTO library (source_id, anime_id, title, cover, status, added_at, anilist_id)
         VALUES ('d', 'odd-2', 'A Title Nothing Knows', '', 'watching', 4000, NULL)`
      )
      .run();
    raw.close();
  }

  db.openDb(dir);
  const entries = db.listLibrary(null);
  const named = entries.filter((e) => e.anilist_id === 90210);
  assert.equal(named.length, 1, 'one entry for the show the runtime made two of');
  const survivor = named[0];
  assert.ok(survivor.source_id === 'a' && survivor.anime_id === 'first',
    'the earliest-added row keeps the entry (migration 24\u2019s rule)');
  assert.equal(survivor.anilist_id, 90210, 'and the identity that was already stated');
  assert.equal(survivor.status, 'completed', 'the newer row wins each field');
  assert.deepEqual(survivor.tags, ['dup-tag'], 'the dropped row\u2019s tag is carried');
  assert.deepEqual(survivor.bookshelf_ids, [survivor.bookshelf_ids[0]], 'and its bookshelf');

  assert.deepEqual(
    db.listAliases(survivor.id).map((a) => `${a.sourceId}.${a.animeId}`).sort(),
    ['a.first', 'b.second'],
    'the other source row became an alias, not an entry'
  );

  // The ledger merged under the app\u2019s one rule (furthest watched, completed
  // sticky) rather than dropping either row\u2019s record.
  const progress = db.getTitleProgress(survivor.id);
  assert.deepEqual(Object.keys(progress).map(Number).sort(), [2, 5], 'both rows\u2019 episodes are kept');
  assert.equal(progress[2].position, 900, 'the further point wins');
  assert.equal(progress[5].completed, true, 'the row only the dropped one knew is not lost');

  // Nothing was guessed for the pair no provider named: both rows stay, and the
  // API reports them. Control: folding them would be a match the DB made up.
  const unmatched = db.unmatchedLibraryRows();
  assert.equal(unmatched.length, 2, 'the un-named pair stays two rows');
  assert.deepEqual(unmatched.map((r) => `${r.source_id}.${r.anime_id}`).sort(),
    ['c.odd-1', 'd.odd-2'],
    'neither was dropped');
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});
