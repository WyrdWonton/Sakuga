/**
 * Discovery data over the AniList GraphQL API.
 *
 * The app-level return shapes are the same ones core/mal/discover.ts has
 * always produced (`TopAnimeEntry`, `ScheduleEntry`, `AnimeRelationEntry`,
 * …), so the provider chain in only has to change which function it
 * calls, not what the renderer receives.
 *
 * Measured rules:
 * - one request per section: the weekly schedule is a single
 *   `Page.airingSchedules(airingAt_*)` call, not a walk over pages/seasons;
 * - paging is decided by `pageInfo.hasNextPage` — `total`/`lastPage` are never
 *   read, so a provider-side change to totals cannot break our paging;
 * - cache keys are `v3:`-namespaced. The old unversioned keys held
 *   Jikan-shaped payloads; a row written by one provider must never be served
 *   as another provider's shape.
 */
import type {
  AnimeRelationEntry,
  GenreEntry,
  AnimeRecommendationEntry,
  ScheduleEntry,
  TopAnimeEntry,
  TopKind
} from '../../shared/ipc';
import type { AnimeMeta } from '../../shared/mal';
import { malCacheGet, malCacheSet } from '../mal/cache';
import {
  normPage,
  type SourceList,
  type StaleListResult
} from '../net/discover-cache';
import {
  DETAIL_BY_MAL_DOCUMENT,
  DETAIL_DOCUMENT,
  GENRE_DOCUMENT,
  GENRES_DOCUMENT,
  MEDIA_BY_ID_DOCUMENT,
  RECOMMENDATIONS_BY_MAL_DOCUMENT,
  RECOMMENDATIONS_DOCUMENT,
  RELATIONS_BY_MAL_DOCUMENT,
  RELATIONS_DOCUMENT,
  SCHEDULE_DOCUMENT,
  SEASON_DOCUMENT,
  TOP_DOCUMENTS,
  TRAILER_BY_MAL_DOCUMENT,
  TRAILER_DOCUMENT,
  MANGA_DETAIL_DOCUMENT,
  forMedia
} from './documents';
import {
  gql,
  type AnilistDeps,
  type GqlResult
} from './client';
import {
  airingToScheduleEntry,
  isAdultBlocked,
  mediaToAnimeMeta,
  mediaToTopEntry,
  relationsToEntries,
  recommendationsToEntries,
  titleLanguage,
  trailerToUrl
} from './normalize';
import {
  sanitizeTitleLanguage,
  type TitleLanguage
} from '../../shared/title-language';
import type { AnilistAiringSchedule, AnilistMedia, AnilistPage } from './types';

/** AniList accepts perPage up to 50; lists use 25 (one screen) like the MAL path. */
export const PAGE_SIZE = 25;
export const SEASON_PAGE_SIZE = 50;
export const SCHEDULE_PAGE_SIZE = 50;
/**
 * Schedule pages read per refresh. Four pages is 200 airing events — well past
 * one week — and it is a cap, not an expectation: fetchScheduleRows explains the
 * measurement that made paging mandatory. The measured week needed three pages
 * (50 + 50 + 16 rows), so one page of headroom is included.
 */
export const SCHEDULE_MAX_PAGES = 4;

/** One week of airing schedules; the pane shows seven days. */
export const SCHEDULE_WINDOW_S = 7 * 24 * 60 * 60;

const SCHEDULE_TTL_MS = 60 * 60 * 1000;
const GENRES_TTL_MS = 60 * 60 * 1000;

/**
 * Upper bound for random picks. The id space is sparse (five random picks in
 * 1..150 000 all 404'd) and the highest live id measured on 2026-11-01 was
 * 219 282, so picks are drawn from 1..220 000 and a miss is retried.
 */
export const RANDOM_ID_CEILING = 220_000;
export const RANDOM_MAX_ATTEMPTS = 5;

let scheduleCache: {
  at: number;
  /** the language these entries were normalised under */
  lang: TitleLanguage;
  entries: ScheduleEntry[];
} | null = null;
let genresCache: { at: number; entries: GenreEntry[] } | null = null;

/** Drop in-memory discovery caches (Settings "Clear cache" + tests). */
export function clearAnilistDiscoverCache(): void {
  scheduleCache = null;
  genresCache = null;
}

// ---------------------------------------------------------------------------
// cache keys (v3: = AniList-shaped payloads; see file header)
// ---------------------------------------------------------------------------

/**
 * The title-language choice is part of every key that can hold a title:
 * a row normalised under one language must never be served under
 * another. The chains in core/anilist/normalize.ts all end in the same
 * fallback order, but a cached page is a finished answer — re-deriving it
 * under a new language means asking again.
 */
function langSeg(lang?: TitleLanguage): string {
  return sanitizeTitleLanguage(lang ?? titleLanguage());
}

export function seasonCacheKey(lang?: TitleLanguage): string {
  return `v3:season:${langSeg(lang)}`;
}
export function scheduleCacheKey(lang?: TitleLanguage): string {
  return `v3:schedule:${langSeg(lang)}`;
}
export function topCacheKey(
  kind: TopKind,
  page: number,
  lang?: TitleLanguage
): string {
  return `v3:top:${kind}:${langSeg(lang)}:${normPage(page)}`;
}
/** Genre NAMES carry no titles, so this key has no language segment. */
export function genresCacheKey(): string {
  return 'v3:genres';
}
/** Genre identity on AniList is the name (there is no numeric genre id). */
export function genreAnimeCacheKey(
  genre: string,
  page: number,
  lang?: TitleLanguage
): string {
  return `v3:genreAnime:${genre}:${langSeg(lang)}:${normPage(page)}`;
}

// ---------------------------------------------------------------------------
// response helpers
// ---------------------------------------------------------------------------

function pageOf(r: GqlResult<unknown>): AnilistPage | null {
  const page = (r.ok ? (r.data as { Page?: unknown }).Page : null) as
    | AnilistPage
    | null
    | undefined;
  return page ?? null;
}

function mediaList(page: AnilistPage | null): AnilistMedia[] {
  return Array.isArray(page?.media) ? (page?.media as AnilistMedia[]) : [];
}

/** `hasNextPage` is the ONLY paging signal the app reads. */
function hasNext(page: AnilistPage | null): boolean {
  return page?.pageInfo?.hasNextPage === true;
}

function toTopEntries(list: AnilistMedia[], firstRank: number): TopAnimeEntry[] {
  const out: TopAnimeEntry[] = [];
  let rank = firstRank;
  for (const m of list) {
    const e = mediaToTopEntry(m, rank);
    if (e) {
      out.push(e);
      rank++;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// season
// ---------------------------------------------------------------------------

/**
 * One season (e.g. season='fall', year=2026) ordered by popularity. The
 * season key is the app's lowercase name; AniList wants it uppercase.
 */
export async function fetchSeasonPage(
  season: string,
  year: number,
  page: number,
  deps: AnilistDeps = {}
): Promise<{ entries: AnimeMeta[]; hasNextPage: boolean } | null> {
  const seasonUpper = String(season ?? '').toUpperCase();
  if (!['WINTER', 'SPRING', 'SUMMER', 'FALL'].includes(seasonUpper)) return null;
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return null;
  const r = await gql(
    SEASON_DOCUMENT,
    {
      page: normPage(page),
      perPage: SEASON_PAGE_SIZE,
      season: seasonUpper,
      seasonYear: year
    },
    deps
  );
  if (!r.ok) return null;
  const p = pageOf(r);
  return { entries: mediaList(p).map(mediaToAnimeMeta), hasNextPage: hasNext(p) };
}

/** The current season as one cached list (Discover "Season" pane). */
export async function getSeasonAnime(
  season: string,
  year: number,
  deps: AnilistDeps = {}
): Promise<AnimeMeta[] | null> {
  const one = await fetchSeasonPage(season, year, 1, deps);
  if (one === null) return null;
  malCacheSet(seasonCacheKey(), { entries: one.entries, via: 'anilist' });
  return one.entries;
}

// ---------------------------------------------------------------------------
// weekly schedule
// ---------------------------------------------------------------------------

/**
 * The next seven days of airing episodes. `airingAt` is an absolute timestamp,
 * so unlike the old provider's day-table this needs no request per weekday and
 * no local time-zone guessing.
 *
 * It DOES need paging, which the first implementation got wrong: page 1 is not
 * a week. Measured live on 2026-11-01 with the app's own document and window,
 * one page (perPage 50, the provider maximum) carried 50 rows spanning 4.2 days
 * and still said `hasNextPage: true`; page 2 reached 6.2 days out. Reading page
 * 1 alone therefore filled the first days of the pane and left the later rows
 * unserved — with no error anywhere, because the request succeeded. So this
 * walks pages until the provider stops promising more, capped at
 * SCHEDULE_MAX_PAGES so one refresh cannot fan out across a provider that
 * misreports `hasNextPage`.
 *
 * Rows are keyed by AniList id, one card per title. In the measured week one
 * title had two airing events inside the window (ep 10 on page 1, ep 11 on page
 * 3), and because the provider sorts by TIME while the walk reads forward, the
 * first-seen row is the earlier event: the pane shows what is due next, not the
 * episode after it. Pages did not overlap on a title, so the dedup is not a
 * paging artefact — it is what the pane needs regardless of how many pages the
 * week happens to span.
 */
export async function fetchScheduleRows(
  deps: AnilistDeps = {},
  nowS: number = Math.floor(Date.now() / 1000)
): Promise<{ entries: ScheduleEntry[]; hasNextPage: boolean } | null> {
  const seen = new Map<number, ScheduleEntry>();
  // `hasNext` is the file's paging helper, so the running signal is named `more`
  // — shadowing it here turned the loop into a call on a boolean.
  let more = false;
  for (let pageNo = 1; pageNo <= SCHEDULE_MAX_PAGES; pageNo++) {
    const r = await gql(
      SCHEDULE_DOCUMENT,
      { page: pageNo, perPage: SCHEDULE_PAGE_SIZE, from: nowS, to: nowS + SCHEDULE_WINDOW_S },
      deps
    );
    if (!r.ok) {
      // Page 1 failing is an outage (null: the caller falls back to the cached
      // copy). A later page failing leaves the shorter week we already have;
      // showing four days of a seven-day pane is honest, showing nothing isn't.
      if (pageNo === 1) return null;
      more = false;
      break;
    }
    const p = pageOf(r);
    const rows = Array.isArray(p?.airingSchedules)
      ? (p?.airingSchedules as AnilistAiringSchedule[])
      : [];
    for (const row of rows) {
      const e = airingToScheduleEntry(row);
      if (e && typeof e.anilistId === 'number' && !seen.has(e.anilistId))
        seen.set(e.anilistId, e);
    }
    more = hasNext(p);
    if (rows.length === 0 || !more) break;
  }
  return { entries: [...seen.values()], hasNextPage: more };
}

/** Weekly schedule, cached in memory for one hour (it changes slowly). The
 *  cache remembers the language it was filled under: switching the setting
 *  must not serve the other language's words from memory. */
export async function getSchedule(
  deps: AnilistDeps = {}
): Promise<ScheduleEntry[] | null> {
  const lang = titleLanguage();
  if (
    scheduleCache &&
    scheduleCache.lang === lang &&
    Date.now() - scheduleCache.at < SCHEDULE_TTL_MS
  )
    return scheduleCache.entries;
  const one = await fetchScheduleRows(deps);
  if (one === null) return null;
  scheduleCache = { at: Date.now(), lang, entries: one.entries };
  malCacheSet(scheduleCacheKey(lang), { entries: one.entries, via: 'anilist' });
  return one.entries;
}

// ---------------------------------------------------------------------------
// top / popular
// ---------------------------------------------------------------------------

export async function fetchTopPage(
  kind: TopKind,
  page: number,
  deps: AnilistDeps = {},
  media: 'ANIME' | 'MANGA' = 'ANIME'
): Promise<{ entries: TopAnimeEntry[]; hasNextPage: boolean } | null> {
  const doc = TOP_DOCUMENTS[kind] ? forMedia(TOP_DOCUMENTS[kind], media) : '';
  if (!doc) return null;
  const p = normPage(page);
  const r = await gql(doc, { page: p, perPage: PAGE_SIZE }, deps);
  if (!r.ok) return null;
  const pg = pageOf(r);
  return {
    entries: toTopEntries(mediaList(pg), (p - 1) * PAGE_SIZE + 1),
    hasNextPage: hasNext(pg)
  };
}

/** One page of a "top" list, or null when AniList did not answer. */
export async function getTopAnime(
  kind: TopKind,
  page: number,
  deps: AnilistDeps = {},
  media: 'ANIME' | 'MANGA' = 'ANIME'
): Promise<TopAnimeEntry[] | null> {
  const p = normPage(page);
  const one = await fetchTopPage(kind, p, deps, media);
  if (one === null) return null;
  malCacheSet(mk(topCacheKey(kind, p), media), { entries: one.entries, via: 'anilist' });
  return one.entries;
}

// ---------------------------------------------------------------------------
// genres
// ---------------------------------------------------------------------------

/**
 * Genre names, cached in memory for one hour. AniList exposes bare names
 * (`GenreCollection`) with no numeric ids and no per-genre totals, so nothing
 * here invents either: the caller decides how to show them, and the UI must
 * not print a count for AniList-served rows.
 */
export async function getGenres(deps: AnilistDeps = {}): Promise<GenreEntry[] | null> {
  if (genresCache && Date.now() - genresCache.at < GENRES_TTL_MS)
    return genresCache.entries;
  const r = await gql<{ GenreCollection?: unknown }>(GENRES_DOCUMENT, {}, deps);
  if (!r.ok) return null;
  const raw = r.data.GenreCollection;
  const entries: GenreEntry[] = (Array.isArray(raw) ? raw : [])
    .filter((n): n is string => typeof n === 'string' && n.trim() !== '')
    .map((n) => n.trim())
    .map((name) => ({ name, malId: null, count: null }));
  genresCache = { at: Date.now(), entries };
  malCacheSet(genresCacheKey(), { entries, via: 'anilist' });
  return entries;
}

/** One page of a genre list (genre identity = the name). */
export async function getAnimeByGenre(
  genre: string,
  page: number,
  deps: AnilistDeps = {},
  media: 'ANIME' | 'MANGA' = 'ANIME'
): Promise<TopAnimeEntry[] | null> {
  const name = typeof genre === 'string' ? genre.trim() : '';
  if (!name) return null;
  const p = normPage(page);
  const r = await gql(forMedia(GENRE_DOCUMENT, media), { page: p, perPage: PAGE_SIZE, genre: name }, deps);
  if (!r.ok) return null;
  const pg = pageOf(r);
  const out = toTopEntries(mediaList(pg), (p - 1) * PAGE_SIZE + 1);
  malCacheSet(mk(genreAnimeCacheKey(name, p), media), { entries: out, via: 'anilist' });
  return out;
}

// ---------------------------------------------------------------------------
// random
// ---------------------------------------------------------------------------

export interface RandomFilters {
  /** App-level status key ('airing' | 'finished' | 'upcoming') or null. */
  status: string | null;
  /** Genre name as it appears in GenreCollection, or null. */
  genre: string | null;
}

/** Injected for tests; everything else is a real draw. */
export interface RandomDeps extends AnilistDeps {
  randomInt?: (maxInclusive: number) => number;
}

function matchesFilters(e: TopAnimeEntry, f: RandomFilters): boolean {
  // TopAnimeEntry.status is already the app-level key (mediaToTopEntry mapped
  // it), so the comparison is direct — no provider enum at this point.
  if (f.status !== null && e.status !== f.status) return false;
  return true;
}

/**
 * A random anime: up to five id draws from 1..RANDOM_ID_CEILING, then a pick
 * out of the cached popular list (measured: random ids miss often enough that
 * the list fallback is part of the design, not an error path).
 */
export async function getRandomAnime(
  filters: RandomFilters,
  deps: RandomDeps = {},
  media: 'ANIME' | 'MANGA' = 'ANIME'
): Promise<SourceList<TopAnimeEntry> | null> {
  const draw = deps.randomInt ?? ((maxInclusive: number) => 1 + Math.floor(Math.random() * maxInclusive));
  const tried = new Set<number>();
  for (let attempt = 0; attempt < RANDOM_MAX_ATTEMPTS; attempt++) {
    const id = Math.floor(draw(RANDOM_ID_CEILING));
    if (!Number.isInteger(id) || id <= 0 || tried.has(id)) continue;
    tried.add(id);
    const r = await gql(forMedia(MEDIA_BY_ID_DOCUMENT, media), { id }, deps);
    if (!r.ok) continue;
    const m = (r.data as { Media?: AnilistMedia | null }).Media;
    if (!m || isAdultBlocked(m)) continue;
    const e = mediaToTopEntry(m, null);
    if (!e) continue;
    if (filters.genre !== null && !entryHasGenre(m, filters.genre)) continue;
    if (!matchesFilters(e, filters)) continue;
    return { entries: [e], via: 'anilist' };
  }
  // Fallback: a pick out of a provider LIST. Random ids miss often enough
  // (5/5 measured) that this is part of the design, not an error path.
  //
  // The list has to be chosen from the CALLER'S FILTERS, which the first
  // version got wrong: it always drew from the popular page, so pressing
  // "random" while the status filter said 'airing' answered with a finished
  // show. Where the provider has a list for the filter we use it, and the
  // filters are re-checked client-side regardless, so a list that drifts
  // cannot leak a wrong pick. If nothing in the pool qualifies the answer is
  // "nothing this time" — never a guess.
  const pool =
    (filters.genre !== null
      ? await getAnimeByGenre(filters.genre, 1, deps, media)
      : await getTopAnime(topKindForStatus(filters.status), 1, deps, media)) ?? [];
  const eligible = pool.filter((e) => matchesFilters(e, filters));
  if (eligible.length === 0) return null;
  const pick = eligible[Math.floor(draw(eligible.length)) % eligible.length];
  return { entries: [pick], via: 'anilist' };
}

/**
 * Which cached list can serve a status filter. AniList has lists for 'airing'
 * and 'upcoming'; 'finished' has no list, so the popular page is the pool and
 * the client-side check above is what makes the filter true.
 */
function topKindForStatus(status: string | null): TopKind {
  if (status === 'airing') return 'airing';
  if (status === 'upcoming') return 'upcoming';
  return 'popular';
}

/**
 * The genre filter can only be honoured when the payload carries genres; when
 * it cannot, the pick is refused rather than guessed — a wrong genre is worse
 * than "nothing this time".
 */
function entryHasGenre(m: AnilistMedia, genre: string): boolean {
  const list = Array.isArray(m.genres) ? m.genres : [];
  if (list.length === 0) return false;
  const want = genre.trim().toLowerCase();
  return list.some((g) => String(g).toLowerCase() === want);
}

// ---------------------------------------------------------------------------
// stale-while-error re-export (the chain in core/mal/discover.ts uses it)
// ---------------------------------------------------------------------------

export type { SourceList, StaleListResult };


// ---------------------------------------------------------------------------
// one title: relations / recommendations / trailer / full detail
// ---------------------------------------------------------------------------

/**
 * Which title a Details-pane section is about. Both ids are optional; at least
 * one must be given, and AniList is asked with whichever one we have.
 *
 * Measured: `Media(id: $id, idMal: $idMal)` with a null variable 404s for BOTH
 * ids — a null argument filters instead of being ignored — so the app sends
 * exactly one id and uses the matching document.
 */
export interface MediaRef {
  anilistId?: number;
  malId?: number;
  /** 'MANGA' asks the manga twin of every document (default anime). */
  media?: 'ANIME' | 'MANGA';
}

/** manga cache keys get a suffix (anime keys stay exactly as they were). */
function mk(key: string, media: 'ANIME' | 'MANGA' | undefined): string {
  return media === 'MANGA' ? key + ':manga' : key;
}

function idSpace(ref: MediaRef): string | null {
  if (Number.isInteger(ref.anilistId) && (ref.anilistId as number) > 0)
    return `anilist:${ref.anilistId}`;
  if (Number.isInteger(ref.malId) && (ref.malId as number) > 0) return `mal:${ref.malId}`;
  return null;
}

/** The Details pane shows eight recommendations, in AniList rating order. */
export const MAX_RECOMMENDATIONS = 8;

export function relationsCacheKey(ref: MediaRef, lang?: TitleLanguage): string {
  return `v4:relations:${langSeg(lang)}:${idSpace(ref) ?? 'none'}`;
}
export function recommendationsCacheKey(
  ref: MediaRef,
  lang?: TitleLanguage
): string {
  return `v3:recommendations:${langSeg(lang)}:${idSpace(ref) ?? 'none'}`;
}
/** A trailer is a url, not a title: no language segment. */
export function trailerCacheKey(ref: MediaRef): string {
  return `v3:trailer:${idSpace(ref) ?? 'none'}`;
}
export function detailCacheKey(ref: MediaRef, lang?: TitleLanguage): string {
  return `v3:detail:${langSeg(lang)}:${idSpace(ref) ?? 'none'}`;
}

/** Detail sections share the one discover TTL (core/mal/cache.ts) — a row is
 * re-asked when it expires, and `malCacheGetStale` still serves it after that,
 * which is what the Details pane needs during an outage. */

/** Ask for one media with the id we have; null when we have neither. */
async function mediaQuery(
  ref: MediaRef,
  byId: string,
  byIdMal: string,
  deps: AnilistDeps
): Promise<AnilistMedia | null> {
  const space = idSpace(ref);
  if (space === null) return null;
  const useAnilist = space.startsWith('anilist:');
  const r = await gql<AnilistMedia>(
    forMedia(useAnilist ? byId : byIdMal, ref.media),
    useAnilist ? { id: ref.anilistId } : { idMal: ref.malId },
    deps
  );
  if (!r.ok) return null;
  const m = (r.data as { Media?: AnilistMedia | null }).Media ?? null;
  return m && isAdultBlocked(m) ? null : m;
}

/** Relations of one title. Null = we could not ask / AniList did not answer. */
export async function fetchRelations(
  ref: MediaRef,
  deps: AnilistDeps = {}
): Promise<SourceList<AnimeRelationEntry> | null> {
  const key = relationsCacheKey(ref);
  const hit = malCacheGet<SourceList<AnimeRelationEntry>>(key);
  if (hit) return hit;
  const m = await mediaQuery(ref, RELATIONS_DOCUMENT, RELATIONS_BY_MAL_DOCUMENT, deps);
  if (!m) return null;
  const entries = relationsToEntries(m, ref.media);
  const value: SourceList<AnimeRelationEntry> = { entries, via: 'anilist' };
  malCacheSet(key, value);
  return value;
}

export async function getRelations(
  ref: MediaRef,
  deps: AnilistDeps = {}
): Promise<AnimeRelationEntry[]> {
  const got = await fetchRelations(ref, deps);
  return got ? got.entries : [];
}

/** Recommendations of one title (already rating-ordered by the document). */
export async function fetchRecommendations(
  ref: MediaRef,
  deps: AnilistDeps = {}
): Promise<SourceList<AnimeRecommendationEntry> | null> {
  const key = recommendationsCacheKey(ref);
  const hit = malCacheGet<SourceList<AnimeRecommendationEntry>>(key);
  if (hit) return hit;
  const m = await mediaQuery(
    ref,
    RECOMMENDATIONS_DOCUMENT,
    RECOMMENDATIONS_BY_MAL_DOCUMENT,
    deps
  );
  if (!m) return null;
  // The document already asks for eight (`perPage: 8`, rating order); slicing
  // here keeps that promise even if the provider answers with more.
  const entries = recommendationsToEntries(m, ref.media).slice(0, MAX_RECOMMENDATIONS);
  const value: SourceList<AnimeRecommendationEntry> = { entries, via: 'anilist' };
  malCacheSet(key, value);
  return value;
}

export async function getRecommendations(
  ref: MediaRef,
  deps: AnilistDeps = {}
): Promise<AnimeRecommendationEntry[]> {
  const got = await fetchRecommendations(ref, deps);
  return got ? got.entries : [];
}

/**
 * Trailer URL for one title. '' = the title has no trailer (a legitimate
 * answer, cached); null = the lookup failed.
 */
export async function getTrailer(
  ref: MediaRef,
  deps: AnilistDeps = {}
): Promise<string | null> {
  const key = trailerCacheKey(ref);
  const hit = malCacheGet<SourceList<{ url: string }>>(key);
  if (hit) return hit.entries[0]?.url ?? '';
  const m = await mediaQuery(ref, TRAILER_DOCUMENT, TRAILER_BY_MAL_DOCUMENT, deps);
  if (!m) return null;
  const url = trailerToUrl(m) ?? '';
  malCacheSet(key, { entries: [{ url }], via: 'anilist' });
  return url;
}

/** Full metadata for one title (the Details pane header). */
export async function fetchDetail(
  ref: MediaRef,
  deps: AnilistDeps = {}
): Promise<SourceList<AnimeMeta> | null> {
  const key = mk(detailCacheKey(ref), ref.media);
  const hit = malCacheGet<SourceList<AnimeMeta>>(key);
  if (hit) return hit;
  const m = await mediaQuery(
    ref,
    ref.media === 'MANGA' ? MANGA_DETAIL_DOCUMENT : DETAIL_DOCUMENT,
    DETAIL_BY_MAL_DOCUMENT,
    deps
  );
  if (!m) return null;
  const meta = mediaToAnimeMeta(m);
  if (!meta) return null;
  const value: SourceList<AnimeMeta> = { entries: [meta], via: 'anilist' };
  malCacheSet(key, value);
  return value;
}

export async function getDetail(
  ref: MediaRef,
  deps: AnilistDeps = {}
): Promise<AnimeMeta | null> {
  const got = await fetchDetail(ref, deps);
  return got?.entries[0] ?? null;
}
