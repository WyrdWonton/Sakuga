/**
 * Auto bookshelves, for anime and manga separately.
 *
 * On: every library title with an AniList id is placed on a bookshelf per
 * AniList GENRE (not tags: there are hundreds). Off: exactly what auto did is
 * undone. Non-destructive, and the user's own actions win — the rules live in
 * the database layer (`db/db.ts`: applyAutoShelves, undoAutoShelves,
 * setBookshelves) so every path obeys them:
 *
 *  - a placement remembers who made it ('user' / 'auto'); off removes only
 *    'auto' placements, so a shelf keeps every title the user put there,
 *    including a shelf auto created;
 *  - an existing shelf named like a genre (ignoring case) is used (merge);
 *  - an auto placement the user removed is never re-added; a shelf the user
 *    deleted is not made again; a renamed auto shelf is the user's;
 *  - an auto-created shelf is deleted on off only when it is then empty.
 *
 * Genres come from AniList in pages of 50 ids and are cached per title.
 */
import {
  applyAutoShelves,
  autoShelfCandidates,
  cacheGenres,
  cachedGenres,
  undoAutoShelves,
  type LibraryMedia
} from '../db/db';
import { gql, type GqlResult } from './anilist/client';

export const GENRE_PAGE = 50;

const GENRES_DOC = `query ($ids: [Int], $type: MediaType, $perPage: Int) {
  Page(page: 1, perPage: $perPage) {
    media(id_in: $ids, type: $type) { id genres }
  }
}`;

export type GenreFetch = (
  ids: number[],
  media: LibraryMedia
) => Promise<Map<number, string[]> | null>;

/** AniList genres for up to 50 ids, or null when AniList did not answer. */
export const fetchGenresFromAnilist: GenreFetch = async (ids, media) => {
  const res: GqlResult<{ Page?: { media?: Array<{ id: number; genres?: string[] | null }> } }> = await gql(
    GENRES_DOC,
    { ids, type: media === 'manga' ? 'MANGA' : 'ANIME', perPage: GENRE_PAGE }
  );
  if (!res.ok) return null;
  const out = new Map<number, string[]>();
  for (const m of res.data.Page?.media ?? []) {
    const id = Number(m.id);
    if (!Number.isInteger(id)) continue;
    out.set(id, Array.isArray(m.genres) ? m.genres.map((g) => String(g)).filter((g) => g !== '') : []);
  }
  // an id AniList did not return (removed, or adult hidden) has no genres to place
  for (const id of ids) if (!out.has(id)) out.set(id, []);
  return out;
};

export interface AutoShelfResult {
  titles: number;
  added: number;
  created: number;
  /** titles whose genres could not be read this time (AniList did not answer) */
  missing: number;
}

/** Place every eligible title of `media` on its genre shelves. */
export async function runAutoShelves(media: LibraryMedia, fetchGenres: GenreFetch = fetchGenresFromAnilist): Promise<AutoShelfResult> {
  const entries = autoShelfCandidates(media);
  const ids = [...new Set(entries.map((e) => e.anilistId))];
  const genres = cachedGenres(media, ids);
  const need = ids.filter((id) => !genres.has(id));
  let missing = 0;
  for (let i = 0; i < need.length; i += GENRE_PAGE) {
    const batch = need.slice(i, i + GENRE_PAGE);
    const got = await fetchGenres(batch, media);
    if (!got) {
      missing += batch.length;
      continue;
    }
    cacheGenres(media, got);
    for (const [id, g] of got) genres.set(id, g);
  }
  const placements = entries
    .filter((e) => genres.has(e.anilistId))
    .map((e) => ({ libraryId: e.libraryId, genres: genres.get(e.anilistId) ?? [] }));
  const r = applyAutoShelves(placements);
  return { titles: placements.length, added: r.added, created: r.created, missing };
}

/** Undo what auto bookshelves did for `media`. */
export function stopAutoShelves(media: LibraryMedia): { removed: number; deleted: number } {
  return undoAutoShelves(media);
}

/**
 * While auto is on, titles added later are placed too: library changes ask
 * for a pass, debounced so an import of 200 titles is one pass.
 */
export function createAutoShelfScheduler(
  isOn: (media: LibraryMedia) => boolean,
  log: (msg: string, data?: Record<string, unknown>) => void,
  delayMs = 4000
): { request: (media: LibraryMedia) => void } {
  const timers = new Map<LibraryMedia, ReturnType<typeof setTimeout>>();
  const running = new Set<LibraryMedia>();
  const again = new Set<LibraryMedia>();
  const run = async (media: LibraryMedia): Promise<void> => {
    if (running.has(media)) {
      again.add(media);
      return;
    }
    if (!isOn(media)) return;
    running.add(media);
    try {
      const r = await runAutoShelves(media);
      if (r.added > 0 || r.created > 0 || r.missing > 0) log('auto bookshelves pass', { media, ...r });
    } catch (e) {
      log('auto bookshelves pass failed', { media, error: e instanceof Error ? e.message : String(e) });
    } finally {
      running.delete(media);
      if (again.delete(media)) void run(media);
    }
  };
  return {
    request(media) {
      const t = timers.get(media);
      if (t) clearTimeout(t);
      timers.set(
        media,
        setTimeout(() => {
          timers.delete(media);
          void run(media);
        }, delayMs)
      );
    }
  };
}
