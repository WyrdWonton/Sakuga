/**
 * Adult titles on AniList. Off by default for both media: every list
 * document asks `isAdult: false` and the normalizer drops adult entries.
 * Settings > Anime data > Show adult titles (`anilistAdult`) lifts that for
 * anime; Settings > Manga > Show adult titles (`mangaAdult`) for manga.
 *
 * Applied in one place each: `gql()` drops the `isAdult: false` argument of a
 * query whose medium allows adult titles, `isAdultBlocked` keeps those
 * entries, and the cache keys carry the choice so switching it never serves
 * the other answer.
 */
export type AnilistMediaType = 'ANIME' | 'MANGA';

const allowed: Record<AnilistMediaType, boolean> = { ANIME: false, MANGA: false };

export function setAdultAllowed(a: { anime: boolean; manga: boolean }): void {
  allowed.ANIME = a.anime === true;
  allowed.MANGA = a.manga === true;
}

export function adultAllowed(media: AnilistMediaType): boolean {
  return allowed[media];
}

/** The medium a query asks about (`type: MANGA` anywhere means manga). */
export function mediaOfQuery(query: string): AnilistMediaType {
  return /type:\s*MANGA\b/.test(query) ? 'MANGA' : 'ANIME';
}

/** The query with `isAdult: false` removed when its medium allows adult titles. */
export function applyAdultChoice(query: string): string {
  if (!adultAllowed(mediaOfQuery(query))) return query;
  return query.replace(/isAdult:\s*false\s*,\s*/g, '').replace(/,\s*isAdult:\s*false/g, '').replace(/\(\s*isAdult:\s*false\s*\)/g, '');
}

/** Appended to cache keys: '' while nothing is allowed (old keys stay valid). */
export function adultCacheSuffix(): string {
  if (!allowed.ANIME && !allowed.MANGA) return '';
  return `|adult:${allowed.ANIME ? 'a' : ''}${allowed.MANGA ? 'm' : ''}`;
}
