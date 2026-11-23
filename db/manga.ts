/**
 * Manga storage. Manga entries live in the one `library` table with
 * `media = 'manga'` (migration 28), so everything the anime library does works
 * for them unchanged. A manga entry's pointer uses the anime fields:
 * last_episode_id / last_episode_number = the chapter, last_position /
 * last_duration = page / page count, last_source_id / last_anime_id = the
 * source row read on. `manga_progress` is the per-chapter page ledger.
 */
import {
  addLibraryEntry,
  getDb,
  getLibraryEntry,
  listLibrary,
  recordReadEvent,
  removeLibrary,
  setLastEpisode,
  type LibraryAddResult,
  type LibraryRow,
  type LibraryStatus
} from './db';

export function listMangaLibrary(): LibraryRow[] {
  return listLibrary(null, 'manga');
}

/** The manga entry a source row belongs to (its own row or an alias), or null. */
export function getMangaEntry(sourceId: string, mangaId: string): LibraryRow | null {
  const r = getLibraryEntry(sourceId, mangaId);
  return r && r.media === 'manga' ? r : null;
}

export interface MangaChapterProgress {
  source_id: string;
  manga_id: string;
  chapter_id: string;
  chapter_number: number | null;
  page: number;
  page_count: number;
  completed: boolean;
  updated_at: number;
}

export interface MangaAdd {
  sourceId: string;
  mangaId: string;
  title: string;
  cover: string;
  status?: LibraryStatus;
  anilistId?: number | null;
  malId?: number | null;
  totalChapters?: number | null;
}

/**
 * Add a manga (one entry per AniList title: a second source's row joins the
 * entry as an alias, exactly as the anime add does).
 */
export function addManga(a: MangaAdd): LibraryAddResult {
  return addLibraryEntry(
    a.sourceId,
    a.mangaId,
    a.title,
    a.cover,
    a.status,
    a.malId ?? null,
    a.anilistId ?? null,
    a.totalChapters ?? null,
    a.totalChapters ? Date.now() : null,
    'manga'
  );
}

/** Remove the entry (removeLibrary clears its page ledger too). */
export function removeManga(sourceId: string, mangaId: string): void {
  removeLibrary(sourceId, mangaId);
}

function isChapterRead(sourceId: string, mangaId: string, chapterId: string): boolean {
  const r = getDb()
    .prepare('SELECT completed FROM manga_progress WHERE source_id = ? AND manga_id = ? AND chapter_id = ?')
    .get(sourceId, mangaId, chapterId) as { completed: number } | undefined;
  return r?.completed === 1;
}

/** The page ledger of one source row. */
export function getMangaProgress(sourceId: string, mangaId: string): MangaChapterProgress[] {
  return (
    getDb()
      .prepare(
        'SELECT source_id, manga_id, chapter_id, chapter_number, page, page_count, completed, updated_at FROM manga_progress WHERE source_id = ? AND manga_id = ?'
      )
      .all(sourceId, mangaId) as Array<Omit<MangaChapterProgress, 'completed'> & { completed: number }>
  ).map((r) => ({ ...r, completed: r.completed === 1 }));
}

/**
 * The ledger of every source row an entry carries, by chapter number (the
 * title page's Chapters sheet: a chapter read on MangaDex is read, whichever
 * source the next one is opened on). The newest row per number wins.
 */
export function getMangaProgressForEntry(libraryId: number): Record<string, { page: number; pageCount: number; completed: boolean; updatedAt: number }> {
  const db = getDb();
  const own = db.prepare('SELECT source_id, anime_id FROM library WHERE id = ?').get(libraryId) as
    | { source_id: string; anime_id: string }
    | undefined;
  if (!own) return {};
  const rows = db
    .prepare(
      `SELECT chapter_number, page, page_count, completed, updated_at FROM manga_progress p
       WHERE p.chapter_number IS NOT NULL AND ((p.source_id = ? AND p.manga_id = ?)
         OR EXISTS (SELECT 1 FROM source_map s WHERE s.library_id = ? AND s.source_id = p.source_id AND s.anime_id = p.manga_id))
       ORDER BY updated_at`
    )
    .all(own.source_id, own.anime_id, libraryId) as Array<{
    chapter_number: number;
    page: number;
    page_count: number;
    completed: number;
    updated_at: number;
  }>;
  const out: Record<string, { page: number; pageCount: number; completed: boolean; updatedAt: number }> = {};
  for (const r of rows) {
    const k = String(r.chapter_number);
    const prev = out[k];
    out[k] = {
      page: r.page,
      pageCount: r.page_count,
      // read on any row stays read
      completed: r.completed === 1 || (prev?.completed ?? false),
      updatedAt: r.updated_at
    };
  }
  return out;
}

export interface MangaProgressSave {
  sourceId: string;
  mangaId: string;
  chapterId: string;
  chapterNumber: number | null;
  chapterLabel: string;
  /** 0-based page in view. */
  page: number;
  pageCount: number;
  /** The last page was reached (sticky: a later save never un-reads it). */
  completed: boolean;
}

/** Record where reading is; moves the entry's pointer too (when it is in the library). */
export function saveMangaProgress(p: MangaProgressSave): void {
  const db = getDb();
  const now = Date.now();
  const wasRead = isChapterRead(p.sourceId, p.mangaId, p.chapterId);
  const page = Math.max(0, Math.floor(p.page));
  const count = Math.max(0, Math.floor(p.pageCount));
  db.prepare(
    `INSERT INTO manga_progress (source_id, manga_id, chapter_id, chapter_number, page, page_count, completed, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id, manga_id, chapter_id) DO UPDATE SET
       chapter_number = excluded.chapter_number,
       page = excluded.page,
       page_count = excluded.page_count,
       completed = MAX(manga_progress.completed, excluded.completed),
       updated_at = excluded.updated_at`
  ).run(p.sourceId, p.mangaId, p.chapterId, p.chapterNumber, page, count, p.completed ? 1 : 0, now);
  const entry = getMangaEntry(p.sourceId, p.mangaId);
  if (entry) {
    setLastEpisode(p.sourceId, p.mangaId, p.chapterId, p.chapterNumber, page, count);
    // reading history - the first time a chapter is read to its end
    if (p.completed && !wasRead) recordReadEvent(entry.id, p.chapterNumber, 'playback');
  }
}

/** Mark chapters read or unread by hand (chapter list). */
export function setMangaChapterRead(
  sourceId: string,
  mangaId: string,
  chapterId: string,
  chapterNumber: number | null,
  read: boolean
): void {
  const wasRead = isChapterRead(sourceId, mangaId, chapterId);
  if (read && !wasRead) {
    const entry = getMangaEntry(sourceId, mangaId);
    if (entry) recordReadEvent(entry.id, chapterNumber, 'manual');
  }
  getDb()
    .prepare(
      `INSERT INTO manga_progress (source_id, manga_id, chapter_id, chapter_number, completed, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id, manga_id, chapter_id) DO UPDATE SET completed = excluded.completed, updated_at = excluded.updated_at`
    )
    .run(sourceId, mangaId, chapterId, chapterNumber, read ? 1 : 0, Date.now());
}
