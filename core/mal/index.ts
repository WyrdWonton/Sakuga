/**
 * Official MyAnimeList API client (v2, Client ID required).
 *
 * this file used to run a Jikan mirror alongside it. Jikan is
 * deleted (measured every route timing out, and its 404s for titles
 * AniList answers instantly prove the data was never there), so everything
 * left here needs the user's Client ID — 32 hex characters from settings
 * only, never hardcoded.
 *
 * AniList is the app's first provider and lives in core/anilist/; the chain
 * that orders them is core/mal/discover.ts.
 *
 * - Every network call goes through the shared RateLimiter (3/s, 50/min) and
 *   a serial request queue, retrying twice with backoff on 429/5xx.
 * - Successful results persist to the mal_cache table (7-day TTL).
 * - Every function accepts an injectable fetch so tests run fully offline.
 */
import { sanitizeMalClientId, type MalAnime } from '../../shared/mal';
import { RateLimiter } from './rate-limit';
import { malCacheGet, malCacheSet } from './cache';
import { normalizeMal } from './normalize';
import { logHttp } from '../net/trace';
import type { Logger } from '../log/logger';

let malLog: Logger | null = null;

/** Inject the app logger for MAL cache-hit tracing. */
export function setMalLogger(l: Logger): void {
  malLog = l;
}

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  /** Optional response headers (MAL pagination uses X-* headers). */
  headers?: { get(name: string): string | null };
}>;

export interface MalDeps {
  fetch?: FetchLike;
  /** Retry backoff delays for 429/5xx and network errors; [first, second]. */
  backoffMs?: [number, number];
  /** Per-attempt total timeout in ms (default 20 s). Aborts a hung request. */
  timeoutMs?: number;
}

const MAL_BASE = 'https://api.myanimelist.net/v2';
export { MAL_BASE };
const MAL_FIELDS =
  'id,title,alternative_titles,num_episodes,status,media_type,start_season,genres,synopsis,mean,studios';

/** One limiter + one queue for ALL metadata traffic (spec 5b). */
const limiter = new RateLimiter(3, 50);
let chain: Promise<unknown> = Promise.resolve();

/** Serial queue: requests execute one at a time, in call order. */
export function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn);
  chain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function makeFetch(deps: MalDeps): FetchLike {
  return (
    deps.fetch ??
    ((u: string, i?: { headers?: Record<string, string>; signal?: AbortSignal }) =>
      fetch(u, i))
  );
}

/**
 * One GET. Retries up to 3 attempts total (2 retries) with backoff on 429/5xx
 * AND on network errors/timeouts. Each attempt has an explicit total timeout
 * (default 20 s) enforced with an AbortController, so a connection that never
 * completes (the failure mode measured in ) is aborted and retried instead of
 * hanging forever.
 */
export interface JsonWithHeaders {
  json: unknown;
  /** Lower-cased response headers we care about (MAL X-* pagination). */
  headers: Record<string, string>;
}

function collectHeaders(res: { headers?: { get(n: string): string | null } }): Record<string, string> {
  const out: Record<string, string> = {};
  const h = res.headers;
  if (!h) return out;
  for (const name of ['x-count', 'x-limit', 'x-pages']) {
    const v = h.get(name);
    if (v !== null && v !== undefined) out[name] = v;
  }
  return out;
}

export async function getJsonWithHeaders(
  url: string,
  headers: Record<string, string>,
  deps: MalDeps
): Promise<JsonWithHeaders> {
  const w0 = Date.now();
  await limiter.wait();
  const rateLimitWaitMs = Date.now() - w0;
  const f = makeFetch(deps);
  const backoff: [number, number] = deps.backoffMs ?? [500, 1500];
  const timeoutMs = deps.timeoutMs ?? 20_000;
  const maxAttempts = 3;
  let lastError: Error = new Error('network error');
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const a0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: {
      ok: boolean;
      status: number;
      json(): Promise<unknown>;
      headers?: { get(n: string): string | null };
    };
    try {
      res = await f(url, { headers, signal: ctrl.signal });
    } catch {
      clearTimeout(timer);
      lastError = new Error('network error');
      logHttp({
        method: 'GET',
        url,
        ms: Date.now() - a0,
        failure: 'network error',
        extra: { retry: attempt, rateLimitWaitMs, timeoutMs }
      });
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, backoff[Math.min(attempt, 1)]));
        continue;
      }
      throw lastError;
    }
    clearTimeout(timer);
    logHttp({
      method: 'GET',
      url,
      status: res.status,
      ms: Date.now() - a0,
      extra: { retry: attempt, rateLimitWaitMs, timeoutMs }
    });
    if (res.ok) {
      const body = await res.json();
      return { json: body, headers: collectHeaders(res) };
    }
    lastError = new Error(`HTTP ${res.status}`);
    if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts - 1) {
      await new Promise((r) => setTimeout(r, backoff[Math.min(attempt, 1)]));
      continue;
    }
    throw lastError;
  }
  throw lastError;
}

export async function getJson(
  url: string,
  headers: Record<string, string>,
  deps: MalDeps
): Promise<unknown> {
  const r = await getJsonWithHeaders(url, headers, deps);
  return r.json;
}

/**
 * Official-API list responses look like
 * `{ data: [ { node: { id, title, ... } } ], paging }`. Unwrap `data` and each
 * `node`; bare arrays and un-wrapped items are still accepted.
 */
function asList(json: unknown): Record<string, unknown>[] {
  const raw = Array.isArray(json)
    ? json
    : (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(raw)) return [];
  const out: Record<string, unknown>[] = [];
  for (const x of raw) {
    if (x === null || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const n = o.node;
    out.push(n !== null && typeof n === 'object' ? (n as Record<string, unknown>) : o);
  }
  return out;
}

/** Cut a long title at a word boundary (max 64 chars) for the official API. */
export function shortenQuery(q: string): string {
  if (q.length <= 64) return q;
  const cut = q.slice(0, 64);
  const at = cut.lastIndexOf(' ');
  return (at >= 3 ? cut.slice(0, at) : cut).trim();
}

/**
 * One official-API title search (Client ID). Throws on failure so the caller
 * in core/mal/discover.ts can decide what to try next; results are never
 * cached here because the chain owns the cache key and the provider label.
 */
async function malSearchRaw(
  query: string,
  clientId: string,
  deps: MalDeps
): Promise<MalAnime[]> {
  const q = encodeURIComponent(query);
  const url = `${MAL_BASE}/anime?q=${q}&limit=10&fields=${MAL_FIELDS}`;
  const headers: Record<string, string> = {};
  headers['X-MAL-CLIENT-ID'] = clientId;
  const json = await getJson(url, headers, deps);
  return asList(json).map(normalizeMal);
}

/**
 * Official-API search only. The AniList-first ordering lives in
 * core/mal/discover.ts (`searchMalAnimes`); this function is its second step
 * and returns null on any failure (including a query too short for MAL,
 * which the chain filters before calling).
 */
export async function searchMalAnimeOfficial(
  query: string,
  clientIdRaw: unknown,
  deps: MalDeps = {}
): Promise<MalAnime[] | null> {
  const q = query.trim();
  const clientId = sanitizeMalClientId(clientIdRaw);
  if (q.length < 3 || clientId === null) return null;
  try {
    return await enqueue(() => malSearchRaw(q, clientId, deps));
  } catch (e) {
    // The official API rejects some very long queries with HTTP 400; retry
    // once with a word-boundary-shortened query before giving up.
    const short = shortenQuery(q);
    if (e instanceof Error && e.message === 'HTTP 400' && short !== q && short.length >= 3) {
      try {
        return await enqueue(() => malSearchRaw(short, clientId, deps));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * One title by MAL id, official API only (Client ID required). Cached under a
 * provider-independent key. The AniList-first chain the app actually uses is
 * `getMalAnime` in core/mal/discover.ts.
 */
export async function getMalAnimeOfficial(
  malId: number,
  clientIdRaw: unknown,
  deps: MalDeps = {}
): Promise<MalAnime | null> {
  if (!Number.isInteger(malId) || malId <= 0) return null;
  const clientId = sanitizeMalClientId(clientIdRaw);
  if (clientId === null) return null;
  const key = `anime:v2:${malId}`;
  try {
    const cached = malCacheGet<MalAnime>(key);
    if (cached) {
      malLog?.debug('mal', `cache hit ${key}`);
      return cached;
    }
    const headers: Record<string, string> = {};
    headers['X-MAL-CLIENT-ID'] = clientId;
    const json = await enqueue(() =>
      getJson(`${MAL_BASE}/anime/${malId}?fields=${MAL_FIELDS}`, headers, deps)
    );
    const anime = normalizeMal(json as Record<string, unknown>);
    if (!Number.isFinite(anime.malId) || anime.malId <= 0) return null;
    malCacheSet(key, anime);
    return anime;
  } catch {
    return null;
  }
}

/** Settings "Test connection" probe: tiny 1-result search, no cache write. */
export interface MalTestResult {
  ok: boolean;
  /** Always 'mal': this probe checks the official API, which needs a Client ID.
   * AniList is tested by its own probe (`mal:testAnilist`). */
  source: 'mal';
  /** Wall-clock latency of the test round trip, in milliseconds. */
  ms?: number;
  /** Specific failure reason: invalid ID format, HTTP status, timeout, or offline. */
  error?: string;
}

export async function testMalConnection(
  clientIdRaw: unknown,
  deps: MalDeps = {}
): Promise<MalTestResult> {
  // Returns the reason a MyAnimeList Client ID is missing or wrong; the
  // AniList probe is separate because it needs no credentials.
  const raw = typeof clientIdRaw === 'string' ? clientIdRaw.trim() : '';
  const clientId = sanitizeMalClientId(raw);
  if (raw !== '' && clientId === null) {
    return {
      ok: false,
      source: 'mal',
      error: 'invalid Client ID format (32 hex characters required)'
    };
  }
  if (clientId === null)
    return {
      ok: false,
      source: 'mal',
      error: 'no Client ID set (AniList has its own connection test)'
    };
  const url = `${MAL_BASE}/anime?q=attack&limit=1&fields=id`;
  const headers: Record<string, string> = { 'X-MAL-CLIENT-ID': clientId };
  const timeoutMs = deps.timeoutMs ?? 20_000;
  const t0 = Date.now();
  try {
    await enqueue(() => getJson(url, headers, deps));
    return { ok: true, source: 'mal', ms: Date.now() - t0 };
  } catch (e) {
    const ms = Date.now() - t0;
    const msg = e instanceof Error ? e.message : String(e);
    // getJson collapses timeouts into 'network error'; the elapsed time
    // tells the two apart for the user-facing reason.
    const reason =
      msg === 'network error'
        ? ms >= timeoutMs - 50
          ? `timed out (no response after ${Math.max(1, Math.round(ms / 1000))} s)`
          : 'network error (service unreachable or offline)'
        : msg;
    return { ok: false, source: 'mal', ms, error: reason };
  }
}
