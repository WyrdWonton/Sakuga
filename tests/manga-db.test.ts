/**
 * manga entries in the one library (media 'manga'), the reading
 * ledger, migration 28 and backups — on temporary databases.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import * as db from '../db/db';
import * as manga from '../db/manga';

function withDb(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-manga-'));
  db.closeDb();
  db.openDb(dir);
  try {
    fn(dir);
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('manga entries live in the library, apart from anime lists', () => {
  withDb(() => {
    db.addLibrary('anime-src', 'a-1', 'An Anime', '', 'watching', null, 77);
    const r = manga.addManga({ sourceId: 'mangadex', mangaId: 'm-1', title: 'A Manga', cover: '', anilistId: 5 });
    assert.equal(r.alreadyInLibrary, false);
    assert.deepEqual(db.listLibrary(null).map((e) => e.title), ['An Anime'], 'anime lists hold anime only');
    assert.deepEqual(db.listLibrary(null, 'manga').map((e) => e.title), ['A Manga']);
    assert.equal(manga.listMangaLibrary()[0].media, 'manga');
    assert.equal(manga.getMangaEntry('anime-src', 'a-1'), null, 'an anime entry is not a manga entry');
    // The same AniList title from a second source is the same entry.
    const again = manga.addManga({ sourceId: 'other', mangaId: 'x-9', title: 'A Manga (other)', cover: '', anilistId: 5 });
    assert.equal(again.alreadyInLibrary, true);
    assert.equal(again.libraryId, r.libraryId);
    assert.equal(db.listLibrary(null, 'manga').length, 1, 'one entry per AniList title');
    assert.equal(manga.getMangaEntry('other', 'x-9')!.id, r.libraryId, 'the second row is an alias');
    // Shelves count per media.
    const shelf = db.createBookshelf('Shelf');
    db.setBookshelves('mangadex', 'm-1', [shelf.id]);
    assert.equal(db.listBookshelves('manga')[0].count, 1);
    assert.equal(db.listBookshelves('anime')[0].count, 0);
  });
});

test('progress is per chapter by page; read is sticky; the pointer is the library one', () => {
  withDb(() => {
    manga.addManga({ sourceId: 's', mangaId: 'm', title: 'T', cover: '', anilistId: 9 });
    manga.saveMangaProgress({ sourceId: 's', mangaId: 'm', chapterId: 'c1', chapterNumber: 1, chapterLabel: 'Chapter 1', page: 16, pageCount: 17, completed: true });
    manga.saveMangaProgress({ sourceId: 's', mangaId: 'm', chapterId: 'c2', chapterNumber: 2, chapterLabel: 'Chapter 2', page: 4, pageCount: 20, completed: false });
    manga.saveMangaProgress({ sourceId: 's', mangaId: 'm', chapterId: 'c1', chapterNumber: 1, chapterLabel: 'Chapter 1', page: 2, pageCount: 17, completed: false });
    const prog = new Map(manga.getMangaProgress('s', 'm').map((p) => [p.chapter_id, p]));
    assert.equal(prog.get('c1')!.completed, true, 'read stays read');
    assert.equal(prog.get('c2')!.page, 4);
    const e = manga.getMangaEntry('s', 'm')!;
    assert.equal(e.last_episode_id, 'c1');
    assert.equal(e.last_episode_number, 1);
    assert.equal(e.last_position, 2, 'page');
    assert.equal(e.last_duration, 17, 'page count');
    assert.equal(e.last_source_id, 's');
    assert.equal(e.completed_episodes, 1, 'chapters read = highest read chapter');
    manga.setMangaChapterRead('s', 'm', 'c2', 2, true);
    assert.equal(manga.getMangaEntry('s', 'm')!.completed_episodes, 2);
    // Read on another row of the same entry counts too.
    manga.addManga({ sourceId: 't', mangaId: 'n', title: 'T', cover: '', anilistId: 9 });
    manga.setMangaChapterRead('t', 'n', 'z5', 5, true);
    assert.equal(manga.getMangaEntry('s', 'm')!.completed_episodes, 5);
    const byNumber = manga.getMangaProgressForEntry(e.id);
    assert.equal(byNumber['5'].completed, true);
    assert.equal(byNumber['1'].completed, true);
  });
});

test('status, hide from Continue reading, remove (the library calls)', () => {
  withDb(() => {
    manga.addManga({ sourceId: 's', mangaId: 'm', title: 'T', cover: '' });
    manga.saveMangaProgress({ sourceId: 's', mangaId: 'm', chapterId: 'c1', chapterNumber: 1, chapterLabel: '', page: 1, pageCount: 3, completed: false });
    db.setLibraryStatus('s', 'm', 'completed');
    assert.equal(manga.getMangaEntry('s', 'm')!.status, 'completed');
    db.setContinueHidden('s', 'm', true);
    assert.ok((manga.getMangaEntry('s', 'm')!.cw_hidden_at ?? 0) > 0);
    db.removeLibrary('s', 'm');
    assert.equal(manga.getMangaEntry('s', 'm'), null);
    assert.equal(manga.getMangaProgress('s', 'm').length, 0, 'the page ledger goes with the entry');
  });
});

test('migration 28 moves the 0.6.0 manga library into the library', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-m28-'));
  try {
    db.closeDb();
    db.openDb(dir);
    db.closeDb();
    // Rewind the database to version 27 with a 0.6.0 manga table.
    const raw = new Database(path.join(dir, 'sakuga.sqlite'));
    raw.exec(`
      CREATE TABLE manga_library (
        id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, manga_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '', cover TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'watching',
        anilist_id INTEGER, mal_id INTEGER, last_chapter_id TEXT, last_chapter_number REAL,
        last_chapter_label TEXT, last_page INTEGER NOT NULL DEFAULT 0, last_page_count INTEGER NOT NULL DEFAULT 0,
        last_read_at INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL DEFAULT 0, score INTEGER,
        notes TEXT NOT NULL DEFAULT '', total_chapters INTEGER, cw_hidden_at INTEGER NOT NULL DEFAULT 0,
        UNIQUE(source_id, manga_id));
      INSERT INTO manga_library (source_id, manga_id, title, status, anilist_id, last_chapter_id, last_chapter_number, last_page, last_page_count, last_read_at, score, notes)
        VALUES ('mangadex', 'm1', 'Old Manga', 'on_hold', 42, 'ch-3', 3.5, 6, 18, 1000, 8, 'n');
      INSERT INTO manga_library (source_id, manga_id, title, anilist_id) VALUES ('other', 'o1', 'Old Manga again', 42);
    `);
    // Back to version 27's shape: no media column, searches keyed by query.
    raw.exec('DROP INDEX IF EXISTS idx_library_media;');
    raw.exec('ALTER TABLE library DROP COLUMN media;');
    raw.exec(`CREATE TABLE recent_searches_old AS SELECT query, last_used_at, use_count FROM recent_searches;
      DROP TABLE recent_searches; ALTER TABLE recent_searches_old RENAME TO recent_searches;
      INSERT INTO recent_searches (query, last_used_at, use_count) VALUES ('frieren', 5, 2);`);
    const m28 = db.MIGRATIONS.find((x) => x.version === 28)!;
    const raw2 = raw;
    m28.up(raw2);
    const rows = raw2.prepare("SELECT * FROM library WHERE media = 'manga'").all() as Array<Record<string, unknown>>;
    assert.equal(rows.length, 1, 'two rows of one AniList title are one entry');
    assert.equal(rows[0].title, 'Old Manga');
    assert.equal(rows[0].status, 'on_hold');
    assert.equal(rows[0].last_episode_id, 'ch-3');
    assert.equal(rows[0].last_episode_number, 3.5);
    assert.equal(rows[0].last_position, 6);
    assert.equal(rows[0].last_duration, 18);
    assert.equal(rows[0].score, 8);
    const aliases = raw2.prepare('SELECT source_id FROM source_map WHERE library_id = ? ORDER BY source_id').all(rows[0].id) as Array<{ source_id: string }>;
    assert.deepEqual(aliases.map((a) => a.source_id), ['mangadex', 'other']);
    const gone = raw2.prepare("SELECT name FROM sqlite_master WHERE name = 'manga_library'").get();
    assert.equal(gone, undefined, 'the 0.6.0 table is retired');
    const rs = raw2.prepare('SELECT media, query FROM recent_searches').all();
    assert.deepEqual(rs, [{ media: 'anime', query: 'frieren' }], 'old searches are anime searches');
    raw2.close();
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('backups carry manga entries, and a 0.6.0 file is read into the library', async () => {
  const backup = await import('../core/backup');
  withDb((dir) => {
    manga.addManga({ sourceId: 'mangadex', mangaId: 'm1', title: 'Kept', cover: '', anilistId: 3 });
    manga.saveMangaProgress({ sourceId: 'mangadex', mangaId: 'm1', chapterId: 'c1', chapterNumber: 1.5, chapterLabel: 'Chapter 1.5', page: 3, pageCount: 9, completed: false });
    db.recordRecentSearch('one piece', 'manga');
    const file = backup.buildBackup('0.6.1', dir);
    assert.equal(file.data.library.filter((r) => r.media === 'manga').length, 1);
    const text = JSON.stringify(file);
    manga.removeManga('mangadex', 'm1');
    const v = backup.validateBackup(JSON.parse(text));
    if (!v.ok) assert.fail(v.errors.join('; '));
    backup.applyBackup(v.file, 'replace', dir);
    assert.equal(manga.getMangaEntry('mangadex', 'm1')!.title, 'Kept');
    assert.equal(manga.getMangaProgress('mangadex', 'm1')[0].chapter_number, 1.5);
    assert.deepEqual(db.listRecentSearches(10, 'manga').map((r) => r.query), ['one piece']);
    assert.equal(db.listRecentSearches(10, 'anime').length, 0);

    // A schema 8 (0.6.0) file kept manga in `manga_library`.
    const old = JSON.parse(text);
    old.schemaVersion = 8;
    old.data.library = old.data.library.filter((r: { media: string }) => r.media !== 'manga');
    old.data.source_map = [];
    for (const r of old.data.library) delete r.media;
    for (const r of old.data.recent_searches) delete r.media;
    old.data.manga_library = [
      { id: 1, source_id: 'mangadex', manga_id: 'old-1', title: 'From 0.6.0', cover: '', status: 'watching', anilist_id: 11, mal_id: null,
        last_chapter_id: 'c7', last_chapter_number: 7, last_chapter_label: 'Chapter 7', last_page: 2, last_page_count: 30,
        last_read_at: 5, added_at: 4, score: null, notes: '', total_chapters: 50, cw_hidden_at: 0 }
    ];
    const v8 = backup.validateBackup(old);
    if (!v8.ok) assert.fail(v8.errors.join('; '));
    backup.applyBackup(v8.file, 'replace', dir);
    const e = manga.getMangaEntry('mangadex', 'old-1')!;
    assert.equal(e.title, 'From 0.6.0');
    assert.equal(e.last_episode_number, 7);
    assert.equal(e.last_duration, 30);
    assert.equal(e.known_episode_count, 50);
    assert.equal(e.anilist_id, 11);
  });
});
