/**
 * Import from AniList: an AniList anime / manga list into the Library.
 *
 * With the AniList connection the user's own lists are read (`Viewer`);
 * without it, any public list by username. Each list entry is an AniList
 * title, which is what a library entry IS (the anilist_id), so:
 * - a title not in the library is added. It has no source row yet; its own row
 *   is the placeholder source `anilist` (IMPORT_SOURCE), which nothing ever
 *   asks for episodes - the title page finds the real sources the first time
 *   it opens, as for any title;
 * - a title already in the library keeps the app's data, except that progress
 *   moves forward when AniList is ahead, and (option) status and score are
 *   taken from AniList.
 */
import { getDb, addLibraryEntry, saveTitleProgress, updateLibraryFields, setLibraryStatus, type LibraryMedia, type LibraryStatus } from '../../db/db';
import { gql, type AnilistDeps } from './client';

/** The placeholder source of an entry that came from AniList only. */
export const IMPORT_SOURCE = 'anilist';

export const VIEWER_DOCUMENT = 'query { Viewer { id name } }';

export const LIST_DOCUMENT = `query ($userId: Int, $userName: String, $type: MediaType) {
  MediaListCollection(userId: $userId, userName: $userName, type: $type) {
    lists { entries {
      status progress score(format: POINT_10) notes
      startedAt { year month day } completedAt { year month day }
      media { id idMal type episodes chapters title { romaji english } coverImage { large } }
    } }
  }
}`;

const STATUS: Record<string, LibraryStatus> = {
  CURRENT: 'watching',
  REPEATING: 'watching',
  PLANNING: 'plan_to_watch',
  COMPLETED: 'completed',
  PAUSED: 'on_hold',
  DROPPED: 'dropped'
};

export interface ImportOptions {
  /** A public list by username; empty = the connected account's own lists. */
  userName?: string;
  anime: boolean;
  manga: boolean;
  /** Also take status and score from AniList for titles already in the library. */
  takeStatus: boolean;
}

export interface ImportResult {
  ok: boolean;
  user: string | null;
  added: number;
  updated: number;
  unchanged: number;
  error: string | null;
}

interface ListEntry {
  status?: string | null;
  progress?: number | null;
  score?: number | null;
  notes?: string | null;
  startedAt?: { year?: number | null; month?: number | null; day?: number | null } | null;
  completedAt?: { year?: number | null; month?: number | null; day?: number | null } | null;
  media?: {
    id?: number;
    idMal?: number | null;
    episodes?: number | null;
    chapters?: number | null;
    title?: { romaji?: string | null; english?: string | null };
    coverImage?: { large?: string | null };
  };
}

/** A FuzzyDate as epoch seconds (the library's date fields), or null. */
export function fuzzyToSeconds(d: ListEntry['startedAt']): number | null {
  if (!d || !d.year) return null;
  const t = Date.UTC(d.year, Math.max(0, (d.month ?? 1) - 1), d.day ?? 1);
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

/** Progress an entry already has: episodes / highest chapter read. */
function progressOf(libraryId: number): number {
  const r = getDb()
    .prepare(
      `SELECT media, source_id, anime_id FROM library WHERE id = ?`
    )
    .get(libraryId) as { media: string; source_id: string; anime_id: string } | undefined;
  if (!r) return 0;
  if (r.media === 'manga') {
    const m = getDb()
      .prepare(
        `SELECT MAX(p.chapter_number) AS n FROM manga_progress p WHERE p.completed = 1 AND ((p.source_id = ? AND p.manga_id = ?)
           OR EXISTS (SELECT 1 FROM source_map s WHERE s.library_id = ? AND s.source_id = p.source_id AND s.anime_id = p.manga_id))`
      )
      .get(r.source_id, r.anime_id, libraryId) as { n: number | null };
    return Number(m.n ?? 0);
  }
  const t = getDb()
    .prepare('SELECT MAX(episode_number) AS n FROM title_progress WHERE library_id = ? AND completed = 1')
    .get(libraryId) as { n: number | null };
  const e = getDb()
    .prepare('SELECT COUNT(*) AS n FROM episode_progress WHERE source_id = ? AND anime_id = ? AND completed = 1')
    .get(r.source_id, r.anime_id) as { n: number };
  return Math.max(Number(t.n ?? 0), Number(e.n ?? 0));
}

/**
 * Mark an entry read / watched up to `count`. Anime: the title's own episode
 * ledger (by number), plus the entry's own row so the library card counts it;
 * episode numbers already marked are not marked twice. Manga: the page ledger
 * of the entry's own row, as the highest chapter read.
 */
export function importProgress(libraryId: number, media: LibraryMedia, count: number): void {
  const n = Math.max(0, Math.min(5000, Math.floor(count)));
  if (n === 0) return;
  const db = getDb();
  const own = db.prepare('SELECT source_id, anime_id FROM library WHERE id = ?').get(libraryId) as
    | { source_id: string; anime_id: string }
    | undefined;
  if (!own) return;
  const now = Date.now();
  if (media === 'manga') {
    db.prepare(
      `INSERT INTO manga_progress (source_id, manga_id, chapter_id, chapter_number, page, page_count, completed, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, 1, ?)
       ON CONFLICT(source_id, manga_id, chapter_id) DO UPDATE SET completed = 1, chapter_number = excluded.chapter_number`
    ).run(own.source_id, own.anime_id, `anilist-import:${n}`, n, now);
    return;
  }
  const done = new Set(
    (
      db
        .prepare('SELECT episode_number FROM episode_progress WHERE source_id = ? AND anime_id = ? AND completed = 1')
        .all(own.source_id, own.anime_id) as Array<{ episode_number: number | null }>
    )
      .map((r) => Number(r.episode_number))
      .filter((x) => x > 0)
  );
  const ins = db.prepare(
    `INSERT OR IGNORE INTO episode_progress (source_id, anime_id, episode_id, position, duration, completed, updated_at, episode_number)
     VALUES (?, ?, ?, 0, 0, 1, ?, ?)`
  );
  const run = db.transaction(() => {
    for (let k = 1; k <= n; k++) {
      saveTitleProgress(libraryId, k, 0, 0, true);
      if (!done.has(k)) ins.run(own.source_id, own.anime_id, `anilist-import:${k}`, now, k);
    }
  });
  run();
}

async function viewer(token: string, deps: AnilistDeps): Promise<{ id: number; name: string } | null> {
  const r = await gql<{ Viewer?: { id?: number; name?: string } }>(VIEWER_DOCUMENT, {}, { ...deps, accessToken: token });
  if (!r.ok || !r.data.Viewer || !Number(r.data.Viewer.id)) return null;
  return { id: Number(r.data.Viewer.id), name: String(r.data.Viewer.name ?? '') };
}

/** Apply one AniList list entry to the library; says what happened. */
export function applyListEntry(e: ListEntry, media: LibraryMedia, takeStatus: boolean): 'added' | 'updated' | 'unchanged' | 'skipped' {
  const id = Number(e.media?.id ?? 0);
  if (!(id > 0)) return 'skipped';
  const status = STATUS[String(e.status ?? '')] ?? 'plan_to_watch';
  const progress = Math.max(0, Number(e.progress ?? 0));
  const score = Number(e.score ?? 0);
  const existing = getDb().prepare('SELECT id, source_id, anime_id FROM library WHERE anilist_id = ?').get(id) as
    | { id: number; source_id: string; anime_id: string }
    | undefined;
  if (!existing) {
    const title = String(e.media?.title?.english || e.media?.title?.romaji || `AniList ${id}`);
    const total = Number((media === 'manga' ? e.media?.chapters : e.media?.episodes) ?? 0) || null;
    const added = addLibraryEntry(
      IMPORT_SOURCE,
      String(id),
      title,
      String(e.media?.coverImage?.large ?? ''),
      status,
      Number(e.media?.idMal ?? 0) > 0 ? Number(e.media?.idMal) : null,
      id,
      total,
      total ? Date.now() : null,
      media
    );
    updateLibraryFields(IMPORT_SOURCE, String(id), {
      score: score >= 1 && score <= 10 ? Math.round(score) : null,
      notes: String(e.notes ?? '').slice(0, 4000),
      startedAt: fuzzyToSeconds(e.startedAt),
      finishedAt: fuzzyToSeconds(e.completedAt)
    });
    importProgress(added.libraryId, media, progress);
    return 'added';
  }
  let changed = false;
  if (progress > progressOf(existing.id)) {
    importProgress(existing.id, media, progress);
    changed = true;
  }
  if (takeStatus) {
    const cur = getDb().prepare('SELECT status, score FROM library WHERE id = ?').get(existing.id) as { status: string; score: number | null };
    if (cur.status !== status) {
      setLibraryStatus(existing.source_id, existing.anime_id, status);
      changed = true;
    }
    const s = score >= 1 && score <= 10 ? Math.round(score) : null;
    if (s !== null && cur.score !== s) {
      updateLibraryFields(existing.source_id, existing.anime_id, { score: s });
      changed = true;
    }
  }
  return changed ? 'updated' : 'unchanged';
}

export async function importFromAnilist(opts: ImportOptions, token: string, deps: AnilistDeps = {}): Promise<ImportResult> {
  const out: ImportResult = { ok: false, user: null, added: 0, updated: 0, unchanged: 0, error: null };
  const name = String(opts.userName ?? '').trim();
  let vars: Record<string, unknown>;
  let auth: AnilistDeps = deps;
  if (name !== '') {
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(name)) {
      out.error = 'That is not an AniList username.';
      return out;
    }
    vars = { userName: name };
    out.user = name;
  } else {
    if (token === '') {
      out.error = 'Connect AniList on this page, or type a username whose list is public.';
      return out;
    }
    const me = await viewer(token, deps);
    if (!me) {
      out.error = 'AniList did not accept the connection. Connect again on this page.';
      return out;
    }
    vars = { userId: me.id };
    out.user = me.name;
    auth = { ...deps, accessToken: token };
  }
  const kinds: Array<['ANIME' | 'MANGA', LibraryMedia]> = [];
  if (opts.anime) kinds.push(['ANIME', 'anime']);
  if (opts.manga) kinds.push(['MANGA', 'manga']);
  for (const [type, media] of kinds) {
    const r = await gql<{ MediaListCollection?: { lists?: Array<{ entries?: ListEntry[] }> } }>(LIST_DOCUMENT, { ...vars, type }, auth);
    if (!r.ok) {
      const msg = ((r as { messages?: string[] }).messages ?? [])[0] ?? '';
      out.error = /private/i.test(msg)
        ? 'That list is private. Connect AniList as its owner to import it.'
        : /not found/i.test(msg)
          ? 'AniList has no user by that name.'
          : `AniList did not send the ${media} list${msg ? `: ${msg}` : '.'}`;
      return out;
    }
    const seen = new Set<number>();
    for (const list of r.data.MediaListCollection?.lists ?? []) {
      for (const e of list.entries ?? []) {
        const id = Number(e.media?.id ?? 0);
        if (seen.has(id)) continue; // a title on two custom lists is one entry
        seen.add(id);
        const what = applyListEntry(e, media, opts.takeStatus);
        if (what === 'added') out.added++;
        else if (what === 'updated') out.updated++;
        else if (what === 'unchanged') out.unchanged++;
      }
    }
  }
  out.ok = true;
  return out;
}
