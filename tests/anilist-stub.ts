/**
 * Shared offline stub for the AniList layer.
 *
 * Not a test file (it does not match tests/*.test.ts), so `npm test` never runs
 * it by itself. It answers the same way tests/anilist-client.test.ts does — a
 * fetch stub, a limiter that never sleeps and no shared breaker — and adds
 * routing by document, because the discovery layer sends several different
 * documents inside one call.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AnilistDeps, AnilistFetch } from '../core/anilist/client';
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
  SEARCH_DOCUMENT,
  SEARCH_FILTERED_DOCUMENT,
  SEASON_DOCUMENT,
  TAG_VALUES_DOCUMENT,
  TOP_DOCUMENTS,
  TRAILER_BY_MAL_DOCUMENT,
  TRAILER_DOCUMENT
} from '../core/anilist/documents';

export interface StubResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface Call {
  query: string;
  variables: Record<string, unknown>;
}

export type Responder = (call: Call, index: number) => StubResponse;

const DIR = path.join(__dirname, 'fixtures', 'anilist');

/** A real captured payload (tests/fixtures/anilist/*.json). */
export function fixture(name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
}

/**
 * A captured page body with `hasNextPage` forced false: the provider has no
 * more rows for the window. Tests that are not about paging use this so the
 * schedule walk stops after one call and their call-count assertions mean what
 * they say.
 */
export function singlePage(name: string): StubResponse {
  const body = fixture(name) as {
    data?: { Page?: { pageInfo?: { hasNextPage?: boolean } } };
  };
  const page = body?.data?.Page;
  if (page) page.pageInfo = { ...(page.pageInfo ?? {}), hasNextPage: false };
  return { status: 200, body };
}

export interface AnilistStub {
  calls: Call[];
  fetchImpl: AnilistFetch;
  deps: AnilistDeps;
  /** every sleep() the client asked for, in ms */
  waits: number[];
  /** limiter side effects, e.g. 'wait' / 'pause:3000' */
  limiterLog: string[];
}

/**
 * `route` is either one response reused for every call, a list consumed in
 * order (the last entry repeats), or a function of the call.
 */
export function anilistStub(
  route: StubResponse | StubResponse[] | Responder
): AnilistStub {
  const calls: Call[] = [];
  const waits: number[] = [];
  const limiterLog: string[] = [];
  let i = 0;
  const next = (call: Call): StubResponse => {
    if (typeof route === 'function') return route(call, calls.length);
    if (Array.isArray(route)) return route[Math.min(i++, route.length - 1)];
    return route;
  };
  const fetchImpl: AnilistFetch = (_url, init) => {
    const body = JSON.parse(init.body) as { query: string; variables: Record<string, unknown> };
    calls.push(body);
    const r = next(body);
    return Promise.resolve({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: {
        get: (n: string) => (r.headers?.[n.toLowerCase()] ?? r.headers?.[n] ?? null) as string | null
      },
      json: () => Promise.resolve(r.body ?? null)
    });
  };
  const deps: AnilistDeps = {
    fetchImpl,
    useBreaker: false,
    // offline — the partial-word lookup (Kitsu) finds nothing here
    prefixIds: async () => [],
    backoffMs: 1,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
    limiter: {
      wait: async () => {
        limiterLog.push('wait');
      },
      pause: (ms: number) => {
        limiterLog.push(`pause:${ms}`);
      }
    }
  };
  return { calls, fetchImpl, deps, waits, limiterLog };
}

/** Every document the app can send, by name (assertions iterate these). */
export const ALL_DOCUMENTS: Array<{ name: string; query: string }> = [
  { name: 'search', query: SEARCH_DOCUMENT },
  { name: 'mediaById', query: MEDIA_BY_ID_DOCUMENT },
  { name: 'season', query: SEASON_DOCUMENT },
  { name: 'top:popular', query: TOP_DOCUMENTS.popular },
  { name: 'top:airing', query: TOP_DOCUMENTS.airing },
  { name: 'top:upcoming', query: TOP_DOCUMENTS.upcoming },
  { name: 'genreAnime', query: GENRE_DOCUMENT },
  { name: 'schedule', query: SCHEDULE_DOCUMENT },
  { name: 'genres', query: GENRES_DOCUMENT },
  { name: 'relations', query: RELATIONS_DOCUMENT },
  { name: 'relationsByIdMal', query: RELATIONS_BY_MAL_DOCUMENT },
  { name: 'recommendations', query: RECOMMENDATIONS_DOCUMENT },
  { name: 'recommendationsByIdMal', query: RECOMMENDATIONS_BY_MAL_DOCUMENT },
  { name: 'trailer', query: TRAILER_DOCUMENT },
  { name: 'trailerByIdMal', query: TRAILER_BY_MAL_DOCUMENT },
  { name: 'detail', query: DETAIL_DOCUMENT },
  { name: 'detailByIdMal', query: DETAIL_BY_MAL_DOCUMENT },
  // the Search section's document and its tag-values request.
  // A new document joins this list, which is the point: the document
  // invariants in tests/anilist-documents.test.ts run over every export
  // rather than over a hand-picked subset, so an undeclared Search argument
  // is caught here and not at the network.
  { name: 'searchFiltered', query: SEARCH_FILTERED_DOCUMENT },
  { name: 'tagValues', query: TAG_VALUES_DOCUMENT }
];

/**
 * The documents that return a LIST of media. Every one of them filters adult
 * titles in the query except `schedule`, which cannot (see documents.test).
 */
export const LIST_DOCUMENTS = ALL_DOCUMENTS.filter((d) => /Page\(|pageInfo/.test(d.query));

/**
 * The by-id document pairs. AniList 404s when `Media(id: $id, idMal: $idMal)`
 * is asked with one null variable, so every section that looks up one title
 * needs two documents: one keyed by the AniList id, one by the MAL id.
 */
export const DETAIL_DOCUMENTS: Array<{
  name: string;
  byId: string;
  byIdMal: string;
}> = [
  { name: 'detail', byId: DETAIL_DOCUMENT, byIdMal: DETAIL_BY_MAL_DOCUMENT },
  { name: 'relations', byId: RELATIONS_DOCUMENT, byIdMal: RELATIONS_BY_MAL_DOCUMENT },
  {
    name: 'recommendations',
    byId: RECOMMENDATIONS_DOCUMENT,
    byIdMal: RECOMMENDATIONS_BY_MAL_DOCUMENT
  },
  { name: 'trailer', byId: TRAILER_DOCUMENT, byIdMal: TRAILER_BY_MAL_DOCUMENT }
];

/** Which section a captured call belongs to (document identity, not text soup). */
export function sectionOf(query: string): string {
  if (/airingSchedules\(/.test(query)) return 'schedule';
  if (/GenreCollection/.test(query)) return 'genres';
  const single = query.match(/^\s*Media\((id|idMal): \$(?:id|idMal), type: ANIME\)/m);
  if (single) {
    // '-by-mal' marks the lookup the Details pane uses for a MAL-only id.
    const suffix = single[1] === 'idMal' ? '-by-mal' : '';
    if (/recommendations\(/.test(query)) return 'recommendations' + suffix;
    if (/relations\s*\{/.test(query)) return 'relations' + suffix;
    if (/trailer\s*\{/.test(query)) return 'trailer' + suffix;
    if (/studios\s*\{/.test(query)) return 'detail' + suffix;
    return 'mediaById';
  }
  if (/search: \$search/.test(query)) {
    // The Search section's document is the one that carries the filter
    // arguments; the plain one is the Discover box's.
    return /genre_in|tag_in|format_in/.test(query)
      ? 'search-filtered'
      : 'search';
  }
  if (/MediaTagCollection/.test(query)) return 'tag-values';
  if (/season: \$season/.test(query)) return 'season';
  if (/genre: \$genre/.test(query)) return 'genreAnime';
  if (/media\(type: ANIME/.test(query)) return 'top';
  return 'other';
}
