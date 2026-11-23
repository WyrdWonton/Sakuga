/**
 * The Search section's surface: what the UI may offer, and the variables the
 * provider needs for it.
 *
 * The UI never builds GraphQL. This module is the only place that turns a
 * control into arguments, and it only ever produces what measured
 * against the live API — an option that has no verified argument is not in the list,
 * so it cannot be clicked, and an unverified enum value is reported instead of
 * sent (that is what keeps a typo from reaching the network).
 *
 * Two facts the probe forced and this module encodes literally:
 *  - `sort` is a LIST argument (`[MediaSort!]`), so every sort produces an
 *    array, never a bare enum;
 *  - an option that is off puts NOTHING in the variables map. A variable that
 *    is absent from the map means "no filter" for every argument here
 *    (measured); an explicit `null` or an empty list changes the answer (zero
 *    rows or HTTP 500), so writing a value for an off option would be a bug.
 */

export type SearchSortKey =
  | 'title'
  | 'popularity'
  | 'weighted-score'
  | 'trending'
  | 'favorites'
  | 'recently-updated'
  | 'release-date';

/** The sort labels the Search section shows, in the order it shows them. The
 *  enum is what AniList's `MediaSort` accepts (37 values, read out of the
 *  schema in 2a). There is no date-added sort on this API, so no control is
 *  named after one: `recently-updated` is what `UPDATED_AT_DESC` means, and
 *  that is the label used. */
export const SEARCH_SORTS: Array<{ key: SearchSortKey; label: string; enum: string[] }> = [
  { key: 'title', label: 'Title', enum: ['TITLE_ROMAJI'] },
  { key: 'popularity', label: 'Popularity', enum: ['POPULARITY_DESC'] },
  { key: 'weighted-score', label: 'Weighted score', enum: ['SCORE_DESC'] },
  { key: 'trending', label: 'Trending', enum: ['TRENDING_DESC'] },
  { key: 'favorites', label: 'Favorites', enum: ['FAVOURITES_DESC'] },
  { key: 'recently-updated', label: 'Recently updated', enum: ['UPDATED_AT_DESC'] },
  { key: 'release-date', label: 'Release date', enum: ['START_DATE_DESC'] }
];

/** The default sort of the section's grid: what the request asks for first
 * ("every top anime"), and what an earlier version's grid already used. */
export const SEARCH_DEFAULT_SORT: SearchSortKey = 'popularity';

/** AniList's `MediaSeason` (4 values, measured). */
export const SEARCH_SEASONS = [
  { value: 'WINTER', label: 'Winter' },
  { value: 'SPRING', label: 'Spring' },
  { value: 'SUMMER', label: 'Summer' },
  { value: 'FALL', label: 'Fall' }
];

/** AniList's `MediaFormat` (10 values, measured). `MANGA`/`NOVEL`/`ONE_SHOT`
 *  exist in the enum but this app only ever searches anime, so the chips are
 *  the six kinds that can be played — the enum stays listed here because a
 *  value the provider does not know is what the test reports, not a filter. */
export const SEARCH_FORMATS = [
  { value: 'TV', label: 'TV series' },
  { value: 'TV_SHORT', label: 'TV short' },
  { value: 'MOVIE', label: 'Movie' },
  { value: 'SPECIAL', label: 'Special' },
  { value: 'OVA', label: 'OVA' },
  { value: 'ONA', label: 'ONA' },
  { value: 'MUSIC', label: 'Music video' }
];

/** AniList's `MediaStatus` (5 values, measured). */
export const SEARCH_STATUSES = [
  { value: 'RELEASING', label: 'Airing' },
  { value: 'FINISHED', label: 'Finished' },
  { value: 'NOT_YET_RELEASED', label: 'Upcoming' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'HIATUS', label: 'Hiatus' }
];

/** What a caller asks for. Every field is optional; an absent or empty field
 *  means the control is off and contributes nothing to the request. */
/** the medium a search (or any AniList list) asks about. */
export type SearchMedia = 'ANIME' | 'MANGA';

/** manga formats (AniList's own MediaFormat values for manga). */
export const SEARCH_MANGA_FORMATS = [
  { value: 'MANGA', label: 'Manga' },
  { value: 'NOVEL', label: 'Light novel' },
  { value: 'ONE_SHOT', label: 'One shot' }
];

/** publishing status - the same MediaStatus values, manga words. */
export const SEARCH_MANGA_STATUSES = [
  { value: 'RELEASING', label: 'Publishing' },
  { value: 'FINISHED', label: 'Finished' },
  { value: 'NOT_YET_RELEASED', label: 'Not yet published' },
  { value: 'HIATUS', label: 'Hiatus' },
  { value: 'CANCELLED', label: 'Cancelled' }
];

/** `countryOfOrigin` (CountryCode): where a manga / manhwa / manhua is from. */
export const SEARCH_COUNTRIES = [
  { value: 'JP', label: 'Japan' },
  { value: 'KR', label: 'South Korea' },
  { value: 'CN', label: 'China' },
  { value: 'TW', label: 'Taiwan' }
];

/** AniList's MediaSource ("Source material"), its own words. */
export const SEARCH_SOURCES = [
  { value: 'ORIGINAL', label: 'Original' },
  { value: 'MANGA', label: 'Manga' },
  { value: 'LIGHT_NOVEL', label: 'Light novel' },
  { value: 'WEB_NOVEL', label: 'Web novel' },
  { value: 'NOVEL', label: 'Novel' },
  { value: 'ANIME', label: 'Anime' },
  { value: 'VISUAL_NOVEL', label: 'Visual novel' },
  { value: 'VIDEO_GAME', label: 'Video game' },
  { value: 'DOUJINSHI', label: 'Doujinshi' },
  { value: 'COMIC', label: 'Comic' },
  { value: 'LIVE_ACTION', label: 'Live action' },
  { value: 'GAME', label: 'Game' },
  { value: 'MULTIMEDIA_PROJECT', label: 'Multimedia project' },
  { value: 'PICTURE_BOOK', label: 'Picture book' },
  { value: 'OTHER', label: 'Other' }
];

/** the advanced ranges (AniList's own ends). The top end means "and more". */
export const SEARCH_RANGES = {
  year: { min: 1940, max: new Date().getFullYear() + 1 },
  episodes: { min: 0, max: 150 },
  duration: { min: 0, max: 170 },
  chapters: { min: 0, max: 500 },
  volumes: { min: 0, max: 50 },
  tagRank: { min: 0, max: 100 }
} as const;

/** a range a control set; null ends are open. */
export interface SearchRange {
  min: number | null;
  max: number | null;
}

export interface SearchFilterInput {
  /** `countryOfOrigin` (manga in the row; anime in Advanced since an earlier version). */
  country?: string | null;
  /** (anime): English dub - 'dub' | 'nodub'; the ids come from core/dubs.ts. */
  dub?: 'dub' | 'nodub' | null;
  /** Filled in by the main process from the dub list, never by the page. */
  dubIds?: number[] | null;
  /** Advanced: streaming / reading site ids (ExternalLinkSourceCollection). */
  licensedBy?: number[] | null;
  /** MediaSource values. */
  source?: string[] | null;
  yearRange?: SearchRange | null;
  /** Episodes (anime) or chapters (manga). */
  countRange?: SearchRange | null;
  /** Duration in minutes (anime) or volumes (manga). */
  sizeRange?: SearchRange | null;
  /** Doujin only (`isLicensed: false`). */
  doujin?: boolean | null;
  /** Minimum tag percentage, 0-100 (with tags). */
  minTagRank?: number | null;
  /** exactly these AniList ids (the partial-word fallback; main process only). */
  ids?: number[] | null;
  genres?: string[] | null;
  genresNot?: string[] | null;
  tags?: string[] | null;
  year?: number | string | null;
  season?: string | null;
  formats?: string[] | null;
  status?: string[] | null;
}

/** What this module could not honour, so the UI can say it instead of the
 *  network answering with nothing. */
export interface RejectedOption {
  control: string;
  value: string;
  reason: 'unknown-control' | 'unknown-value';
}

export interface SearchVariables {
  variables: Record<string, unknown>;
  rejected: RejectedOption[];
}

function cleanList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const v = String(raw ?? '').trim();
    if (v === '') continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

function knownValues(list: Array<{ value: string }>): Set<string> {
  return new Set(list.map((o) => o.value.toLowerCase()));
}

function pickEnum(list: Array<{ value: string }>, wanted: string[]): string[] {
  const allow = knownValues(list);
  return wanted.filter((v) => allow.has(v.toLowerCase()));
}

/** The page size the Search grid asks for per request. 24 measured as the
 *  card's cost (14.3 KB, +3.5 KB with `synonyms`), so a page stays a page. */
export const SEARCH_PAGE_SIZE = 24;

/** The alt-title pass' cap: one interaction is
 *  one request, and this pass adds at most this many. 2a measured that the
 *  three primary names (romaji/english/native) already reach every copy every
 *  installed source carries, so the cap is a cost decision — the widening
 *  foreign-script synonyms are the ones that return unrelated rows — and not
 *  a loss of coverage. */
export const SEARCH_ALT_NAME_LIMIT = 2;

export function searchVariables(
  filters: SearchFilterInput,
  sortKey: SearchSortKey | string | null,
  page: number,
  perPage: number,
  media: SearchMedia = 'ANIME'
): SearchVariables {
  const manga = media === 'MANGA';
  const variables: Record<string, unknown> = {};
  const rejected: RejectedOption[] = [];

  const p = Number.isInteger(page) && Number(page) > 0 ? Number(page) : 1;
  const size =
    Number.isInteger(perPage) && Number(perPage) > 0
      ? Math.min(Number(perPage), 30)
      : SEARCH_PAGE_SIZE;
  variables.page = p;
  variables.perPage = size;

  if (sortKey !== null && String(sortKey) !== '') {
    const found = SEARCH_SORTS.filter((s) => s.key === sortKey)[0];
    if (!found) {
      rejected.push({
        control: 'sort',
        value: String(sortKey),
        reason: 'unknown-control'
      });
    } else {
      variables.sort = found.enum;
    }
  }

  const genres = cleanList(filters?.genres);
  if (genres.length > 0) variables.genre_in = genres;
  const genresNot = cleanList(filters?.genresNot);
  if (genresNot.length > 0) variables.genre_not_in = genresNot;
  const tags = cleanList(filters?.tags);
  if (tags.length > 0) variables.tag_in = tags;

  if (filters?.year !== null && filters?.year !== undefined && filters?.year !== '') {
    const y = Number(filters?.year);
    if (Number.isInteger(y) && y >= 1000 && y <= 9999) {
      // Manga have no airing season: their year is the start date
      // (FuzzyDateInt YYYYMMDD), asked as the year's range.
      if (manga) {
        variables.startDate_greater = y * 10000;
        variables.startDate_lesser = (y + 1) * 10000;
      } else {
        variables.seasonYear = y;
      }
    } else {
      rejected.push({
        control: 'year',
        value: String(filters?.year),
        reason: 'unknown-value'
      });
    }
  }

  if (manga && filters?.season !== null && String(filters?.season ?? '') !== '') {
    rejected.push({ control: 'season', value: String(filters?.season), reason: 'unknown-control' });
  } else if (filters?.season !== null && String(filters?.season ?? '') !== '') {
    const season = pickEnum(SEARCH_SEASONS, [String(filters?.season)]);
    if (season.length === 1) {
      variables.season = season[0];
    } else {
      rejected.push({
        control: 'season',
        value: String(filters?.season),
        reason: 'unknown-value'
      });
    }
  }

  const formatList = manga ? SEARCH_MANGA_FORMATS : SEARCH_FORMATS;
  const formats = pickEnum(formatList, cleanList(filters?.formats));
  const formatWant = cleanList(filters?.formats);
  for (const f of formatWant) {
    if (!formats.includes(f)) {
      rejected.push({ control: 'format', value: f, reason: 'unknown-value' });
    }
  }
  if (formats.length > 0) variables.format_in = formats;

  const status = pickEnum(manga ? SEARCH_MANGA_STATUSES : SEARCH_STATUSES, cleanList(filters?.status));
  for (const s of cleanList(filters?.status)) {
    if (!status.includes(s)) {
      rejected.push({ control: 'status', value: s, reason: 'unknown-value' });
    }
  }
  if (status.length > 0) variables.status_in = status;

  if (filters?.country !== null && filters?.country !== undefined && String(filters.country) !== '') {
    const c = pickEnum(SEARCH_COUNTRIES, [String(filters.country)]);
    if (c.length === 1) variables.countryOfOrigin = c[0];
    else rejected.push({ control: 'country', value: String(filters.country), reason: 'unknown-value' });
  }

  // ---- the dub filter and AniList's advanced filters ----
  if (filters?.dub === 'dub' || filters?.dub === 'nodub') {
    if (manga) {
      rejected.push({ control: 'dub', value: filters.dub, reason: 'unknown-control' });
    } else {
      const ids = Array.isArray(filters.dubIds) ? filters.dubIds.filter((n) => Number.isInteger(n) && n > 0) : [];
      if (ids.length === 0) rejected.push({ control: 'dub', value: filters.dub, reason: 'unknown-value' });
      else if (filters.dub === 'dub') variables.idMal_in = ids;
      else variables.idMal_not_in = ids;
    }
  }
  const sites = Array.isArray(filters?.licensedBy)
    ? filters.licensedBy.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (sites.length > 0) variables.licensedById_in = sites;
  const source = pickEnum(SEARCH_SOURCES, cleanList(filters?.source));
  for (const v of cleanList(filters?.source)) {
    if (!source.includes(v)) rejected.push({ control: 'source', value: v, reason: 'unknown-value' });
  }
  if (source.length > 0) variables.source_in = source;

  const bound = (r: SearchRange | null | undefined, ends: { min: number; max: number }): { lo: number | null; hi: number | null } => {
    const lo = r && Number.isFinite(Number(r.min)) && r.min !== null && Number(r.min) > ends.min ? Math.floor(Number(r.min)) : null;
    const hi = r && Number.isFinite(Number(r.max)) && r.max !== null && Number(r.max) < ends.max ? Math.floor(Number(r.max)) : null;
    return { lo, hi };
  };
  const yr = bound(filters?.yearRange, SEARCH_RANGES.year);
  if (yr.lo !== null) {
    const v = yr.lo * 10000;
    variables.startDate_greater = Math.max(Number(variables.startDate_greater ?? 0), v);
  }
  if (yr.hi !== null) {
    const v = (yr.hi + 1) * 10000;
    const cur = variables.startDate_lesser;
    variables.startDate_lesser = typeof cur === 'number' ? Math.min(cur, v) : v;
  }
  const count = bound(filters?.countRange, manga ? SEARCH_RANGES.chapters : SEARCH_RANGES.episodes);
  // AniList's bounds are strict (greater / lesser), so the ends are widened by one.
  if (count.lo !== null) variables[manga ? 'chapters_greater' : 'episodes_greater'] = count.lo - 1;
  if (count.hi !== null) variables[manga ? 'chapters_lesser' : 'episodes_lesser'] = count.hi + 1;
  const sz = bound(filters?.sizeRange, manga ? SEARCH_RANGES.volumes : SEARCH_RANGES.duration);
  if (sz.lo !== null) variables[manga ? 'volumes_greater' : 'duration_greater'] = sz.lo - 1;
  if (sz.hi !== null) variables[manga ? 'volumes_lesser' : 'duration_lesser'] = sz.hi + 1;
  if (filters?.doujin === true) variables.isLicensed = false;
  const only = Array.isArray(filters?.ids) ? filters.ids.filter((n) => Number.isInteger(n) && n > 0) : [];
  if (only.length > 0) variables.id_in = only;
  const rank = Number(filters?.minTagRank);
  if (filters?.minTagRank !== null && filters?.minTagRank !== undefined && Number.isFinite(rank) && rank > 0 && rank <= 100) {
    variables.minimumTagRank = Math.floor(rank);
  }

  return { variables, rejected };
}

/** The sort the UI shows for a key ('' when the key is not one this app has). */
export function searchSortLabel(key: string): string {
  return SEARCH_SORTS.filter((s) => s.key === key)[0]?.label ?? '';
}
