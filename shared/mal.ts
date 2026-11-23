/**
 * MyAnimeList metadata types shared across IPC.
 */

/** One normalized anime from a MyAnimeList lookup. */
export interface MalAnime {
  malId: number;
  title: string;
  altTitles: string[];
  episodes: number | null;
  /** Normalized: 'airing' | 'finished' | 'upcoming' | '' (unknown). */
  status: string;
  /** Lowercase: 'tv' | 'movie' | 'ova' | 'special' | 'music' | 'unknown'. */
  mediaType: string;
  genres: string[];
  synopsis: string;
  score: number | null;
  studios: string[];
  coverUrl: string;
  /** 'winter' | 'spring' | 'summer' | 'fall' | '' (unknown). */
  season: string;
  year: number | null;
}

/**
 * One normalized anime from an AniList or MyAnimeList lookup.
 *
 * This is the provider-neutral metadata row: `anilistId` and `malId` are kept
 * apart because AniList carries titles that MyAnimeList does not (and the
 * reverse happens too), so neither id may stand in for the other. A `null`
 * `malId` is normal, not an error — it just means the title cannot be exported
 * to the MAL XML feed.
 */
export interface AnimeMeta {
  anilistId: number | null;
  malId: number | null;
  title: string;
  altTitles: string[];
  episodes: number | null;
  /** Normalized: 'airing' | 'finished' | 'upcoming' | '' (unknown). */
  status: string;
  /** Lowercase: 'tv' | 'movie' | 'ova' | 'special' | 'music' | 'unknown'. */
  mediaType: string;
  genres: string[];
  synopsis: string;
  /** 0-10 with one decimal, or null when unscored. */
  score: number | null;
  studios: string[];
  coverUrl: string;
  /** 'winter' | 'spring' | 'summer' | 'fall' | '' (unknown). */
  season: string;
  year: number | null;
  /** 'anime' or 'manga' (manga, manhwa, manhua, light novels). */
  media?: 'anime' | 'manga';
  /** manga facts (absent for anime). */
  chapters?: number | null;
  volumes?: number | null;
  /** 'JP' | 'KR' | 'CN' | 'TW' ... */
  country?: string | null;
  /** Story / art people, as AniList credits them. */
  authors?: string[];
}

/**
 * Public AniList page for an id (https only).
 */
export function anilistUrl(anilistId: number, media: 'anime' | 'manga' = 'anime'): string {
  return `https://anilist.co/${media}/${anilistId}`;
}

/**
 * Validate a user-supplied MAL Client ID: exactly 32 hex characters,
 * lowercase, or null. Client IDs are user-supplied only (settings.json) —
 * never hardcoded anywhere in the app.
 */
export function sanitizeMalClientId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return /^[0-9a-f]{32}$/.test(v) ? v : null;
}

/** Public MAL page for an id (https only). */
export function malUrl(malId: number, media: 'anime' | 'manga' = 'anime'): string {
  return `https://myanimelist.net/${media}/${malId}`;
}
