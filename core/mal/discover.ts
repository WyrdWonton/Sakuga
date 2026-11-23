/**
 * Discover provider chain.
 *
 * Order for every section: **AniList GraphQL → official MyAnimeList API (only
 * when the user set a Client ID) → the copy saved on disk**. The public
 * mirror that used to be first here is gone: measured it timing out
 * on every route from this app, and the 404s it returned for titles AniList
 * answers instantly (427, 11839) prove the data was never there to lose.
 *
 * What stays honest:
 *
 * - Sections with NO official equivalent (genres, the weekly schedule's
 *   day/time grid, random, relations, recommendations, trailer) fall
 *   AniList → disk copy. No invented substitute exists, and none is claimed:
 *   `discoverErrorText()` says which providers were asked.
 * - `mal:*` IPC channel names are unchanged (renaming them would touch the
 *   preload bridge, the renderer and the remote policy for no user benefit);
 *   only what answers behind them changed.
 * - Official-API rows are labelled `via: 'mal'`, AniList rows `via:
 *   'anilist'`, and the UI chip tells the user which one they are looking at.
 */
import type {
  AnimeRecommendationEntry,
  AnimeRelationEntry,
  GenreEntry,
  ScheduleEntry,
  TopAnimeEntry,
  TopKind
} from '../../shared/ipc';
import type { AnimeMeta, MalAnime } from '../../shared/mal';
import { sanitizeMalClientId } from '../../shared/mal';
import {
  MAL_BASE,
  getJson,
  getMalAnimeOfficial,
  searchMalAnimeOfficial,
  shortenQuery,
  type FetchLike,
  type MalDeps
} from './index';
import type { RateLimiter } from './rate-limit';
import { coverOf, normalizeMal } from './normalize';
import type { AnilistFetch } from '../anilist/client';
import { malCacheGet, malCacheSet } from '../mal/cache';
import {
  isSourceList,
  withStaleFallback,
  normPage,
  type SourceList,
  type StaleListResult
} from '../net/discover-cache';
import type { AnilistDeps } from '../anilist/client';
import {
  getSeasonAnime,
  getSchedule,
  getTopAnime,
  getGenres,
  getAnimeByGenre,
  getRandomAnime,
  fetchDetail,
  fetchRelations,
  fetchRecommendations,
  getTrailer,
  clearAnilistDiscoverCache,
  seasonCacheKey,
  scheduleCacheKey,
  topCacheKey,
  genresCacheKey,
  genreAnimeCacheKey,
  type MediaRef
} from '../anilist/discover';
import { searchAnimeMeta } from '../anilist/search';
export { clearAnilistDiscoverCache } from '../anilist/discover';

export type { MediaRef };

/** One season the app can ask for (lowercase season name + year). */
export interface SeasonKey {
  season: string;
  year: number;
}

/** Status filter understood by the random pane. */
export type RandomStatus = 'airing' | 'finished' | 'upcoming';

/**
 * Deps for a whole chain: the AniList layer and the official-API layer each
 * take the subset they use (both accept a fetch stub and a rate limiter; only
 * the official layer takes a Client ID).
 */
export interface ChainDeps {
  /** Transport stub for the AniList GraphQL client (tests). */
  fetchImpl?: AnilistFetch;
  /** Transport stub for the official MyAnimeList client (tests). */
  fetch?: FetchLike;
  /** Shared throttle; injectable so a test chain never sleeps for real. */
  limiter?: Pick<RateLimiter, 'wait' | 'pause'>;
  /** AniList knobs that are not a transport (useBreaker, caps, timeouts). */
  anilist?: AnilistDeps;
  /** Official-API knobs (backoff, per-attempt timeout). */
  mal?: MalDeps;
  /** Deterministic draws for the random pane. */
  randomInt?: (maxInclusive: number) => number;
}

function toAnilistDeps(deps: ChainDeps): AnilistDeps {
  return {
    fetchImpl: deps.fetchImpl,
    limiter: deps.limiter,
    ...deps.anilist,
    ...(deps.randomInt ? { randomInt: deps.randomInt } : {})
  } as AnilistDeps;
}

function toMalDeps(deps: ChainDeps): MalDeps {
  return { fetch: deps.fetch, ...deps.mal };
}

/**
 * MAL season calendar: spring Mar-May, summer Jun-Aug, fall Sep-Nov, winter
 * Dec-Feb. Winter is named after the year it ENDS, so the season running
 * Dec Y-1 through Feb Y is "Winter Y".
 */
export function currentSeasonKey(
  now: Date = new Date()
): { year: number; season: 'winter' | 'spring' | 'summer' | 'fall' } {
  const m = now.getMonth();
  const seasons = ['spring', 'summer', 'fall', 'winter'] as const;
  const season = seasons[Math.floor(((m + 10) % 12) / 3)];
  let year = now.getFullYear();
  if (season === 'winter' && m === 11) year += 1; // December belongs to next year's winter
  return { year, season };
}

// ---------------------------------------------------------------------------
// official MyAnimeList API (Client ID required) — second in every chain
// ---------------------------------------------------------------------------

const MAL_SEASON_FIELDS =
  'id,title,alternative_titles,num_episodes,status,media_type,start_season,genres,synopsis,mean,studios,broadcast';

/** Official-API URL builders (tests pin the exact query parameters). */
export function seasonListUrl(year: number, season: string, offset = 0): string {
  const base = `${MAL_BASE}/anime/season/${year}/${season}?fields=${MAL_SEASON_FIELDS}&limit=100`;
  return offset > 0 ? `${base}&offset=${offset}` : base;
}
export function rankingUrl(kind: TopKind): string {
  const type =
    kind === 'popular' ? 'bypopularity' : kind === 'airing' ? 'airing' : 'upcoming';
  return `${MAL_BASE}/anime/ranking?ranking_type=${type}&fields=${MAL_SEASON_FIELDS}&limit=100`;
}

function isRec(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object';
}

/**
 * Official list responses are `{ data: [ { node: {...} } ], paging }`. Return
 * the unwrapped node objects (items without a `node` pass through unchanged).
 */
function asNodeList(json: unknown): Record<string, unknown>[] {
  const raw = Array.isArray(json) ? json : (json as { data?: unknown })?.data;
  if (!Array.isArray(raw)) return [];
  const out: Record<string, unknown>[] = [];
  for (const x of raw) {
    if (!isRec(x)) continue;
    out.push(isRec(x.node) ? x.node : x);
  }
  return out;
}

async function fetchSeasonListOfficial(
  clientId: string,
  deps: ChainDeps,
  key: SeasonKey
): Promise<Record<string, unknown>[] | null> {
  // A season has more than 100 titles; page with offset (max 5 pages).
  const all: Record<string, unknown>[] = [];
  for (let page = 0; page < 5; page++) {
    const json = await getJson(
      seasonListUrl(key.year, key.season, page * 100),
      { 'X-MAL-CLIENT-ID': clientId },
      deps
    );
    const list = asNodeList(json);
    all.push(...list);
    if (list.length < 100) break;
  }
  return all.length > 0 ? all : null;
}

async function fetchRankingOfficial(
  kind: TopKind,
  clientId: string,
  deps: ChainDeps
): Promise<TopAnimeEntry[] | null> {
  const json = await getJson(rankingUrl(kind), { 'X-MAL-CLIENT-ID': clientId }, deps);
  const out: TopAnimeEntry[] = [];
  for (const item of asNodeList(json)) {
    const e = topEntryFromMal(item);
    if (e) out.push(e);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Chains: AniList → official API (Client ID) → stale row
// ---------------------------------------------------------------------------

/**
 * One season's titles: AniList's `MediaSeason` query first, the official season
 * endpoint second (they answer different title sets, so the source is
 * reported rather than averaged).
 */
export async function seasonVia(
  season: string,
  year: number,
  clientIdRaw: unknown,
  deps: ChainDeps = {}
): Promise<StaleListResult<AnimeMeta> | null> {
  return withStaleFallback(seasonCacheKey(), async () => {
    const anilist = await getSeasonAnime(season, year, toAnilistDeps(deps) ?? {});
    if (anilist !== null) return { entries: anilist, via: 'anilist' as const };
    const clientId = sanitizeMalClientId(clientIdRaw);
    if (!clientId) return null;
    try {
      const list = await fetchSeasonListOfficial(clientId, deps, { season, year });
      if (list === null) return null;
      const entries = officialMetas(list);
      if (entries.length === 0) return null;
      malCacheSet(seasonCacheKey(), { entries, via: 'mal' });
      return { entries, via: 'mal' as const };
    } catch {
      return null;
    }
  });
}

export async function scheduleVia(
  clientIdRaw: unknown,
  deps: ChainDeps = {}
): Promise<StaleListResult<ScheduleEntry> | null> {
  return withStaleFallback(scheduleCacheKey(), async () => {
    const anilist = await getSchedule(toAnilistDeps(deps) ?? {});
    if (anilist !== null && anilist.length > 0)
      return { entries: anilist, via: 'anilist' as const };
    const clientId = sanitizeMalClientId(clientIdRaw);
    if (!clientId) return null;
    try {
      const key = currentSeasonKey();
      const list = await fetchSeasonListOfficial(clientId, deps, key);
      if (list === null) return null;
      const entries = scheduleFromSeasonList(list);
      if (entries.length === 0) return null;
      malCacheSet(scheduleCacheKey(), { entries, via: 'mal' });
      return { entries, via: 'mal' as const };
    } catch {
      return null;
    }
  });
}

export async function topVia(
  kind: TopKind,
  page: number,
  clientIdRaw: unknown,
  deps: ChainDeps = {},
  media: 'ANIME' | 'MANGA' = 'ANIME'
): Promise<StaleListResult<TopAnimeEntry> | null> {
  const p = normPage(page);
  const key = media === 'MANGA' ? topCacheKey(kind, p) + ':manga' : topCacheKey(kind, p);
  return withStaleFallback(key, async () => {
    const anilist = await getTopAnime(kind, p, toAnilistDeps(deps) ?? {}, media);
    if (anilist !== null) return { entries: anilist, via: 'anilist' as const };
    // The official MAL ranking is anime only; manga has no second provider.
    if (media === 'MANGA' || kind === 'trending') return null;
    const clientId = sanitizeMalClientId(clientIdRaw);
    if (!clientId) return null;
    // The official ranking endpoint has no paging; only page 1 is backed up.
    if (p !== 1) return null;
    try {
      const entries = await fetchRankingOfficial(kind, clientId, deps);
      if (entries === null) return null;
      malCacheSet(topCacheKey(kind, 1), { entries, via: 'mal' });
      return { entries, via: 'mal' as const };
    } catch {
      return null;
    }
  });
}

export async function genresVia(
  clientIdRaw: unknown,
  deps: ChainDeps = {}
): Promise<StaleListResult<GenreEntry> | null> {
  // AniList only. The official API has no genre list we can name: unauthenticated
  // probes of `GET /v2/anime/genres` and `GET /v2/anime/genres/master` both
  // answer `404 {"error":"not_found"}` (as does a made-up path), so the route
  // cannot be confirmed from a machine without a Client ID, and shipping a
  // guessed URL is worse than having one source. The genre chips therefore fall
  // back to the copy saved on disk, and `clientIdRaw` is unused here.
  void clientIdRaw;
  return withStaleFallback(genresCacheKey(), async () => {
    const anilist = await getGenres(toAnilistDeps(deps) ?? {});
    if (anilist === null || anilist.length === 0) return null;
    return { entries: anilist, via: 'anilist' as const };
  });
}

export async function genreAnimeVia(
  genre: string,
  page: number,
  clientIdRaw: unknown,
  deps: ChainDeps = {},
  media: 'ANIME' | 'MANGA' = 'ANIME'
): Promise<StaleListResult<TopAnimeEntry> | null> {
  const p = normPage(page);
  const key = media === 'MANGA' ? genreAnimeCacheKey(genre, p) + ':manga' : genreAnimeCacheKey(genre, p);
  return withStaleFallback(key, async () => {
    const anilist = await getAnimeByGenre(genre, p, toAnilistDeps(deps) ?? {}, media);
    if (anilist === null) return null;
    return { entries: anilist, via: 'anilist' as const };
  });
}

/** Random title: AniList draw (its own list fallback), then the disk copy. */
export async function randomVia(
  genre: string | null,
  status: RandomStatus | null,
  clientIdRaw: unknown,
  deps: ChainDeps = {},
  media: 'ANIME' | 'MANGA' = 'ANIME'
): Promise<StaleListResult<TopAnimeEntry> | null> {
  return withStaleFallback(`v3:random:${genre ?? ''}:${status ?? ''}${media === 'MANGA' ? ':manga' : ''}`, async () => {
    const got = await getRandomAnime(
      { genre, status },
      toAnilistDeps(deps) ?? {},
      media
    );
    return got;
  });
}

// ---------------------------------------------------------------------------
// Detail: one title, either id
// ---------------------------------------------------------------------------

/** Full metadata for one title (AniList first, official API second). */
export async function detailVia(
  ref: MediaRef,
  clientIdRaw: unknown,
  deps: ChainDeps = {}
): Promise<AnimeMeta | null> {
  const anilist = await fetchDetail(ref, toAnilistDeps(deps));
  if (anilist) return anilist.entries[0] ?? null;
  if (ref.media === 'MANGA') return null; // the official MAL fallback is anime only
  const clientId = sanitizeMalClientId(clientIdRaw);
  if (!clientId || typeof ref.malId !== 'number' || ref.malId <= 0) return null;
  try {
    const official = await getMalAnimeOfficial(ref.malId, clientId, toMalDeps(deps));
    return official ? malToMeta(official) : null;
  } catch {
    return null;
  }
}

/** An MAL-keyed Details lookup (library rows keep a MAL id until migration 23). */
export async function getMalAnime(
  malId: number,
  clientIdRaw: unknown,
  deps: ChainDeps = {}
): Promise<MalAnime | null> {
  if (!Number.isInteger(malId) || malId <= 0) return null;
  const meta = await detailVia({ malId }, clientIdRaw, deps);
  // A lookup BY mal id can only return that mal id; if AniList answers with a
  // null idMal something is wrong and the row is not usable as a MAL row.
  if (!meta || meta.malId === null) return null;
  return metaToMal(meta);
}

/** Relations: AniList (either id) or the disk copy — nothing else exists. */
export async function relationsVia(
  ref: MediaRef,
  deps: ChainDeps = {}
): Promise<SourceList<AnimeRelationEntry> | null> {
  return fetchRelations(ref, toAnilistDeps(deps));
}

export async function recommendationsVia(
  ref: MediaRef,
  deps: ChainDeps = {}
): Promise<SourceList<AnimeRecommendationEntry> | null> {
  return fetchRecommendations(ref, toAnilistDeps(deps));
}

/** Trailer URL ('' = the title has none, null = we could not ask). */
export async function trailerVia(
  ref: MediaRef,
  deps: ChainDeps = {}
): Promise<string | null> {
  // '' is a real answer ("this title has no trailer"); null means we could
  // not ask, and the caller decides what to show for that.
  return getTrailer(ref, toAnilistDeps(deps) ?? {});
}

// ---------------------------------------------------------------------------
// Official-API normalizers (shape asserted by tests/mal-official-shape.test.ts)
// ---------------------------------------------------------------------------

const DOW_KEY: Record<string, string> = {
  monday: 'monday',
  tuesday: 'tuesday',
  wednesday: 'wednesday',
  thursday: 'thursday',
  friday: 'friday',
  saturday: 'saturday',
  sunday: 'sunday'
};

/** Official `broadcast` "HH:MM" (with a timezone, JST by default) -> UTC hh:mm. */
export function parseAirTime(
  raw: unknown,
  timezoneRaw: unknown = 'JST'
): { hour: number; minute: number } | null {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 24 || minute < 0 || minute > 59) return null;
  let offset = 0;
  const tz = typeof timezoneRaw === 'string' ? timezoneRaw.trim().toUpperCase() : '';
  const named: Record<string, number> = { JST: 9 * 60, KST: 9 * 60, CST: 8 * 60, EST: -5 * 60 };
  if (named[tz] !== undefined) offset = named[tz];
  else if (tz.startsWith('GMT') || tz.startsWith('UTC')) {
    const signed = tz.match(/([+-])(\d{1,2}):?(\d{2})?/);
    if (signed)
      offset =
        (signed[1] === '-' ? -1 : 1) *
        (Number(signed[2]) * 60 + (signed[3] ? Number(signed[3]) : 0));
  }
  let utcHour = hour - Math.floor(offset / 60);
  let utcMinute = minute - (offset % 60);
  if (utcMinute < 0) {
    utcMinute += 60;
    utcHour -= 1;
  }
  utcHour = ((utcHour % 24) + 24) % 24;
  return { hour: utcHour, minute: utcMinute };
}

/**
 * Build schedule rows from an official season list using the `broadcast`
 * field (day_of_the_week + start_time, JST). Titles without broadcast info
 * are dropped — the grid is built from the data that actually carries a day,
 * never from a guess.
 */
export function scheduleFromSeasonList(
  list: Record<string, unknown>[]
): ScheduleEntry[] {
  const out: ScheduleEntry[] = [];
  for (const rec of list) {
    const malId = Number(rec.id);
    if (!Number.isInteger(malId) || malId <= 0) continue;
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    if (!title) continue;
    const b = rec.broadcast;
    if (!isRec(b)) continue;
    const dow =
      typeof b.day_of_the_week === 'string'
        ? DOW_KEY[b.day_of_the_week.toLowerCase()]
        : undefined;
    if (!dow) continue;
    const t = parseAirTime(b.start_time, b.timezone ?? 'JST');
    if (!t) continue;
    const numEp = rec.num_episodes;
    out.push({
      malId,
      anilistId: null,
      title,
      cover: coverOf(rec),
      day: dow,
      utcHour: t.hour,
      utcMinute: t.minute,
      status: typeof rec.status === 'string' ? rec.status : '',
      episodesAired: null,
      episodesExpected:
        typeof numEp === 'number' && Number.isInteger(numEp) && numEp > 0 ? numEp : null
    });
  }
  return out;
}

/** One official ranking node -> TopAnimeEntry (defensive field mapping). */
export function topEntryFromMal(rec: Record<string, unknown>): TopAnimeEntry | null {
  const malId = Number(rec.id);
  if (!Number.isInteger(malId) || malId <= 0) return null;
  const title = typeof rec.title === 'string' ? rec.title.trim() : '';
  if (!title) return null;
  const score =
    typeof rec.mean === 'number' && Number.isFinite(rec.mean)
      ? rec.mean
      : typeof rec.score === 'number' && Number.isFinite(rec.score)
        ? rec.score
        : null;
  // The ranking endpoint reports a node's position as `ranking: { rank }`; a
  // flat `ranked` number is what the website lists use. Accept both.
  const ranking = isRec(rec.ranking) ? rec.ranking : null;
  const rankedRaw = typeof rec.ranked === 'number' ? rec.ranked : ranking?.rank;
  const episodes = rec.num_episodes ?? rec.episodes;
  return {
    malId,
    anilistId: null,
    title,
    cover: coverOf(rec),
    score,
    ranked:
      typeof rankedRaw === 'number' && Number.isInteger(rankedRaw) && rankedRaw > 0
        ? rankedRaw
        : null,
    episodes:
      typeof episodes === 'number' && Number.isInteger(episodes) && episodes > 0
        ? episodes
        : null,
    status: typeof rec.status === 'string' ? rec.status : ''
  };
}

/**
 * Official season/ranking nodes -> AnimeMeta. `normalizeMal` is the single
 * official normalizer (the detail path uses the same function, and
 * tests/mal-official-shape.test.ts asserts its shape). Nodes without a usable
 * id or title are dropped rather than half-normalized.
 */
export function officialMetas(list: Record<string, unknown>[]): AnimeMeta[] {
  const out: AnimeMeta[] = [];
  for (const rec of list) {
    const m = normalizeMal(rec);
    if (!Number.isInteger(m.malId) || m.malId <= 0) continue;
    if (!m.title) continue;
    out.push(malToMeta(m));
  }
  return out;
}

/**
 * MalAnime -> AnimeMeta. A MAL answer never carries an AniList id, so
 * `anilistId` is null rather than a guessed stand-in.
 */
export function malToMeta(m: MalAnime): AnimeMeta {
  return { ...m, anilistId: null };
}

/**
 * AnimeMeta -> MalAnime, for the code that still keys on a MAL id (the
 * library table until migration 23). Only used where a MAL id is proven to
 * exist; callers that pass a nullable id must handle null themselves.
 */
export function metaToMal(m: AnimeMeta): MalAnime {
  const { anilistId: _drop, ...rest } = m;
  return rest as MalAnime;
}

// ---------------------------------------------------------------------------
// Search: AniList first, official API (Client ID) second.
// ---------------------------------------------------------------------------

export interface MalSearchResult {
  animes: AnimeMeta[];
  /** Which provider answered, so the UI can label the list honestly. */
  source: 'anilist' | 'mal' | null;
}

/** Search results are cached per provider-namespaced query key (7-day TTL). */
export function searchCacheKey(query: string): string {
  return `v3:search:${query.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

export async function searchMalAnimes(
  query: string,
  clientIdRaw: unknown,
  deps: ChainDeps = {}
): Promise<MalSearchResult> {
  const q = typeof query === 'string' ? query.trim() : '';
  if (q === '') return { animes: [], source: null };
  // A previous successful search for the same words answers instantly; empty
  // and failed searches are never cached, so the next attempt asks again.
  const key = searchCacheKey(q);
  const cached = malCacheGet<SourceList<AnimeMeta>>(key);
  // Only a row this code wrote is usable: older rows under a similar key
  // were bare provider arrays, and half-parsing one would show garbage cards.
  if (cached !== null && isSourceList<AnimeMeta>(cached) && cached.entries.length > 0)
    return { animes: cached.entries, source: cached.via };
  const anilist = await searchAnimeMeta(q, toAnilistDeps(deps));
  if (anilist !== null && anilist.length > 0) {
    malCacheSet(key, { entries: anilist, via: 'anilist' });
    return { animes: anilist, source: 'anilist' };
  }
  const clientId = sanitizeMalClientId(clientIdRaw);
  if (clientId === null) return { animes: [], source: null };
  // The official API rejects queries shorter than 3 characters and sometimes
  // long ones with HTTP 400 (shortenQuery cuts at a word boundary).
  const short = shortenQuery(q);
  if (short.length < 3) return { animes: [], source: null };
  const official = await searchMalAnimeOfficial(short, clientId, toMalDeps(deps));
  if (official === null || official.length === 0)
    return { animes: [], source: null };
  const entries = official.map(malToMeta);
  malCacheSet(key, { entries, via: 'mal' });
  return { animes: entries, source: 'mal' };
}

// ---------------------------------------------------------------------------
// Error text
// ---------------------------------------------------------------------------

/**
 * Honest, provider-specific error text for Discover sections. The app asks
 * AniList first, then the official MyAnimeList API when the user has a Client
 * ID; sections with no official equivalent say so and mention the saved copy.
 */
export function discoverErrorText(hasClientId: boolean, officialBacked: boolean): string {
  if (!officialBacked)
    return (
      'AniList did not respond, and this section has no MyAnimeList API equivalent. ' +
      'Any copy saved on disk is shown instead.'
    );
  if (hasClientId)
    return 'Neither AniList nor the official MyAnimeList API responded.';
  return (
    'AniList did not respond. ' +
    'A MyAnimeList Client ID in Settings enables an official backup for this section.'
  );
}
