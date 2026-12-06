/**
 * AniList GraphQL response shapes.
 *
 * Only fields the app actually parses are declared. `nullable` follows the
 * AniList schema: almost everything except `id`/`title.romaji` can be null, and
 * probes on this host showed real entries with `idMal: null`, `episodes: null`
 * and `averageScore: null` (see tests/fixtures/anilist/README.md).
 */

export interface AnilistTitle {
  romaji?: string | null;
  english?: string | null;
  native?: string | null;
}

export interface AnilistCover {
  extraLarge?: string | null;
  large?: string | null;
  medium?: string | null;
  /** '#rrggbb' dominant colour; unused by the app today. */
  color?: string | null;
}

export interface AnilistAiring {
  /** epoch-seconds of the NEXT unaired episode */
  airingAt: number;
  timeUntilAiring?: number | null;
  episode?: number | null;
}

export interface AnilistTrailer {
  id?: string | null;
  /** 'youtube' | 'dailymotion' (lowercase in real responses) */
  site?: string | null;
  thumbnail?: string | null;
}

export interface AnilistStudioNode {
  id: number;
  name: string;
}

/** StudioEdge carries isMain; Studio itself does not (measured). */
export interface AnilistStudioEdge {
  isMain?: boolean | null;
  /** A studio edge can carry a null node; studiosOf() skips it. */
  node: AnilistStudioNode | null;
}

/** MediaEdge — the fields this schema really has. There is NO
 *  relationTypeFormatted / preferredOrder / version / note (all rejected by the
 *  API), so relation labels are the plain enum name. */
export interface AnilistMediaEdge {
  relationType?: string | null;
  isMainStudio?: boolean | null;
  node: AnilistRelationNode;
}

/** A related / recommended media entry. Relations are not all anime: an anime's
 *  ADAPTATION edge points at its manga, so `type` decides whether the app can
 *  open the card at all. */
export interface AnilistRelationNode {
  id: number;
  idMal?: number | null;
  title?: AnilistTitle | null;
  /** asked for on relation edges only (the matcher reads them) */
  synonyms?: string[] | null;
  type?: string | null;
  format?: string | null;
  status?: string | null;
  episodes?: number | null;
  season?: string | null;
  seasonYear?: number | null;
  averageScore?: number | null;
  coverImage?: AnilistCover | null;
  isAdult?: boolean | null;
}

export interface AnilistRecommendationNode {
  rating?: number | null;
  mediaRecommendation?: AnilistRelationNode | null;
}

export interface AnilistFuzzyDate {
  year?: number | null;
  month?: number | null;
  day?: number | null;
}

export interface AnilistMedia {
  id: number;
  idMal?: number | null;
  title?: AnilistTitle | null;
  /** 'ANIME' | 'MANGA' */
  type?: string | null;
  /** 'TV' | 'TV_SHORT' | 'MOVIE' | 'SPECIAL' | 'OVA' | 'ONA' | 'MUSIC' */
  format?: string | null;
  /** 'FINISHED' | 'RELEASING' | 'NOT_YET_RELEASED' | 'CANCELLED' | 'HIATUS' */
  status?: string | null;
  episodes?: number | null;
  duration?: number | null;
  /** 'WINTER' | 'SPRING' | 'SUMMER' | 'FALL' */
  season?: string | null;
  seasonYear?: number | null;
  /** 0-100 integer, or null for unscored entries */
  averageScore?: number | null;
  meanScore?: number | null;
  popularity?: number | null;
  genres?: string[] | null;
  synonyms?: string[] | null;
  /** The Search section's sorts order a merged page locally,
   *  so the keys the sorts use are on the Search card. `startDate` is a
   *  FuzzyDate — asking for it bare is a live 400, so its parts are. */
  trending?: number | null;
  favourites?: number | null;
  updatedAt?: number | null;
  startDate?: AnilistFuzzyDate | null;
  /** HTML (allows <em>, <br>); stripped before display */
  description?: string | null;
  coverImage?: AnilistCover | null;
  bannerImage?: string | null;
  nextAiringEpisode?: AnilistAiring | null;
  trailer?: AnilistTrailer | null;
  studios?: {
    edges?: AnilistStudioEdge[] | null;
    nodes?: AnilistStudioNode[] | null;
  } | null;
  isAdult?: boolean | null;
  relations?: { edges?: AnilistMediaEdge[] | null } | null;
  recommendations?: { nodes?: AnilistRecommendationNode[] | null } | null;
  /** manga fields. */
  chapters?: number | null;
  volumes?: number | null;
  countryOfOrigin?: string | null;
  staff?: { edges?: Array<{ role?: string | null; node?: { name?: { full?: string | null } | null } | null } | null> | null } | null;
}

export interface AnilistPageInfo {
  hasNextPage?: boolean | null;
  /** Present but documented as unreliable by AniList; never used. */
  total?: number | null;
}

export interface AnilistAiringSchedule {
  airingAt: number;
  timeUntilAiring?: number | null;
  episode?: number | null;
  media: AnilistMedia;
}

export interface AnilistPage {
  pageInfo?: AnilistPageInfo | null;
  media?: AnilistMedia[] | null;
  airingSchedules?: AnilistAiringSchedule[] | null;
}

export interface AnilistGenreCollection {
  GenreCollection?: string[] | null;
}

/** One tag the provider knows. `rank` is part of `MediaTagCollection`'s shape
 *  but measured 2026-11-04: every one of the 430 tags answers `null` for it,
 * so nothing may be ordered by it. */
export interface AnilistTag {
  name?: string | null;
  rank?: number | null;
  category?: string | null;
  isAdult?: boolean | null;
}

export interface AnilistTagCollection {
  MediaTagCollection?: AnilistTag[] | null;
}

/** Envelope of every response, ok or not. */
export interface AnilistEnvelope<T> {
  data?: T | null;
  errors?: { message?: string; status?: number }[] | null;
}

export interface AnilistRoot {
  Page?: AnilistPage | null;
  Media?: AnilistMedia | null;
  GenreCollection?: string[] | null;
  MediaTagCollection?: AnilistTag[] | null;
}
