/**
 * Manga source contract. Manga, manhwa and manhua all use it.
 *
 * A manga extension is a CommonJS module like an anime one, but declares
 * `metadata.type: 'manga'`. The loader keeps manga extensions in their own
 * list, so no anime code path ever calls one (and the reverse). See the
 * "Manga sources" section of docs/extension-api.md.
 */
import type { Result } from './extension-api';

/** What the app asks every manga call to respect (Settings > Manga). */
export interface MangaPrefs {
  /** Chapter translation languages, ISO codes as the source uses them ('en'). */
  languages: string[];
  /** Include erotica / pornographic titles. */
  adult: boolean;
}

export interface MangaEntry {
  id: string;
  title: string;
  url: string;
  cover: string;
  /** the AniList id, when the source states it (title matching). */
  anilistId?: number | null;
  malId?: number | null;
}

export interface MangaDetails {
  title: string;
  description: string;
  cover: string;
  genres: string[];
  status: string;
  authors?: string[];
  /** AniList id, when the source states it (used for export / sync). */
  anilistId?: number | null;
  /** MyAnimeList id, when the source states it. */
  malId?: number | null;
  /** Other titles the source lists (alt titles), for search matching. */
  altTitles?: string[];
}

export interface MangaChapter {
  id: string;
  /** Chapter number; may be fractional (10.5). NaN/absent = unnumbered (oneshot). */
  number: number | null;
  title: string;
  volume: string | null;
  language: string;
  group: string;
  /** ISO date the chapter was published on the source, when known. */
  publishedAt: string | null;
}

export interface MangaPage {
  url: string;
  /** Stable cache key for this image (links that expire are cached by key). */
  key?: string;
  headers?: Record<string, string>;
}

export interface MangaPages {
  pages: MangaPage[];
}

export interface MangaMetadata {
  id: string;
  name: string;
  version: string;
  baseUrl: string;
  type: 'manga';
  /**
   * Images this source serves from hosts OUTSIDE its baseUrl that require a
   * Referer header — typically a cover CDN on an unrelated domain (MangaK's
   * rx.resmk.org). The app fetches images on `hosts` with this `referer`.
   * Chapter page images instead carry the Referer per image via
   * MangaPage.headers, because their CDN hosts rotate and cannot be listed.
   */
  imageReferer?: { referer: string; hosts: string[] };
}

/** The raw module shape a manga extension exports. */
export interface MangaExtensionModule {
  metadata: MangaMetadata;
  search(query: string, page: number, prefs: MangaPrefs): Promise<Result<MangaEntry[]>>;
  getDetails(id: string, prefs: MangaPrefs): Promise<Result<MangaDetails>>;
  getChapters(id: string, prefs: MangaPrefs): Promise<Result<MangaChapter[]>>;
  getPages(chapterId: string, prefs: MangaPrefs): Promise<Result<MangaPages>>;
  getLatest?(page: number, prefs: MangaPrefs): Promise<Result<MangaEntry[]>>;
}

export const MANGA_REQUIRED_METHODS = ['search', 'getDetails', 'getChapters', 'getPages'] as const;

/** Library status labels in manga words (the stored values are shared with anime). */
export const MANGA_STATUS_LABELS: Record<string, string> = {
  watching: 'Reading',
  plan_to_watch: 'Plan to Read',
  completed: 'Completed',
  on_hold: 'On Hold',
  dropped: 'Dropped'
};

export const MANGA_PREFS_DEFAULT: MangaPrefs = { languages: ['en'], adult: false };

/** Clean a prefs object from settings or a client. */
export function sanitizeMangaPrefs(v: unknown): MangaPrefs {
  const o = (v && typeof v === 'object' ? v : {}) as { languages?: unknown; adult?: unknown };
  const langs = Array.isArray(o.languages)
    ? [...new Set(o.languages.map((x) => String(x).trim().toLowerCase()).filter((x) => /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(x)))].slice(0, 12)
    : [];
  return { languages: langs.length > 0 ? langs : ['en'], adult: o.adult === true };
}

/** manga shapes the bridge returns (core/manga-ipc.ts). */
export interface MangaListEntry {
  id: string;
  title: string;
  url: string;
  cover: string;
  /** The AniList id the source states, or null. */
  anilistId?: number | null;
}
export interface MangaSourceInfo {
  id: string;
  name: string;
  version: string;
  baseUrl: string;
  hasLatest: boolean;
  /** False when switched off on the Sources page (then it is not loaded). */
  enabled: boolean;
  loadError?: string;
  userInstalled?: boolean;
  /** installed from an extension repository */
  fromRepo?: boolean;
}
export interface MangaDetailsInfo {
  title: string;
  description: string;
  cover: string;
  coverRaw: string;
  genres: string[];
  status: string;
  authors?: string[];
  anilistId?: number | null;
  malId?: number | null;
  altTitles?: string[];
  library: import('./ipc').LibraryEntryInfo | null;
}
export interface MangaChapterInfo {
  id: string;
  number: number | null;
  title: string;
  volume: string | null;
  language: string;
  group: string;
  publishedAt: string | null;
}
export interface MangaChapterProgressInfo {
  page: number;
  pageCount: number;
  completed: boolean;
}

