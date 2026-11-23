/**
 * AniList GraphQL client.
 *
 * Measured behaviour of https://graphql.anilist.co on 2026-11-01
 * :
 *  - POST only; a GET answers 404 "Use POST request to access graphql subdomain.";
 *  - anonymous rate limit here is 30 requests/min. `x-ratelimit-limit` and
 *    `x-ratelimit-remaining` are sent, `x-ratelimit-reset` never is — there is no
 *    server-side "retry at" to read, so the client keeps its own window and only
 *    ever obeys `Retry-After` on a 429;
 *  - a query with an unknown field/argument answers 200-or-400 with `errors[]`;
 *    a missing media answers 404 with `data.Media: null`. Both arrive as JSON, so
 *    callers get a typed failure instead of a thrown parse error;
 *  - hard outages look like connection errors (the same failure mode that made the
 * Jikan path unusable in ), hence the provider breaker.
 *
 * Every side effect is injectable (`fetchImpl`, `limiter`, `sleep`) so the whole
 * layer is testable offline, exactly like `MalDeps` works today.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { applyAdultChoice } from './adult';
import { RateLimiter } from '../mal/rate-limit';
import { isOpen, noteProviderDown, noteProviderUp } from '../net/provider-health';
import { logHttp } from '../net/trace';
import type { AnilistEnvelope } from './types';

export const ANILIST_ENDPOINT = 'https://graphql.anilist.co';

/**
 * calls made while answering a person (a title page opening) take the
 * limiter's next slot. Marked once at the IPC handler; every AniList call that
 * handler makes, however deep, carries it.
 */
const userCalls = new AsyncLocalStorage<true>();
export function asUserCall<T>(fn: () => Promise<T>): Promise<T> {
  return userCalls.run(true, fn);
}

export type AnilistFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  }
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  headers?: { get(name: string): string | null };
}>;

export interface AnilistDeps {
  /**
 * A bearer token, for the writes only. The token is NEVER
   * logged: `logHttp` writes the request line (method/host/path) and the
   * response line (host/path/status/ms) only, so no header value reaches the
   * log; `core/backup.ts` keeps it out of the backup file, and the page never
   * shows it (a token is data, not a control).
   */
  accessToken?: string;
  fetchImpl?: AnilistFetch;
  /** (tests): the partial-word id lookup (core/kitsu.ts). */
  prefixIds?: (text: string, media: 'ANIME' | 'MANGA') => Promise<number[]>;
  /** Total timeout per attempt (AbortController). Default 12 s. */
  timeoutMs?: number;
  /** Backoff before the single network/5xx retry. Default 400 ms. */
  backoffMs?: number;
  /** Ceiling on a 429 wait. Default 20 s. */
  retryAfterCapMs?: number;
  /** Fallback 429 wait when `Retry-After` is absent. Default 2 s. */
  retryAfterDefaultMs?: number;
  /** Shared throttle; injectable so tests never sleep for real. */
  limiter?: { wait(priority?: 'user' | 'background'): Promise<void>; pause(ms: number): void };
  sleep?: (ms: number) => Promise<void>;
  /** Set false in tests: never touch the shared provider breaker. */
  useBreaker?: boolean;
  /** 'user' for calls a person is waiting on (they take the next slot). */
  priority?: 'user' | 'background';
}

/**
 * Shared throttle: 20/min. The measured anonymous ceiling is 30/min
 * (`x-ratelimit-limit: 30`, no `x-ratelimit-reset`), and 25/min was the first
 * guess — but running this release's own live test file (≈25 requests) tripped
 * a 429 near the end of the window, and a 429 costs a retry slot plus a up-to-
 * 20 s freeze of every caller. The margin also has to cover the paired device,
 * which shares this IP and this limiter. So the budget keeps a fifth spare.
 */
const limiter = new RateLimiter(2, 20);

export type GqlFailure =
  | { ok: false; reason: 'unavailable'; messages: string[] }
  | { ok: false; reason: 'http'; status: number; messages: string[] }
  | { ok: false; reason: 'graph'; status: number; messages: string[] };

export type GqlResult<T> = { ok: true; status: number; data: T } | GqlFailure;

function fail(reason: GqlFailure['reason'], messages: string[], status?: number): GqlFailure {
  return reason === 'unavailable'
    ? { ok: false, reason, messages }
    : { ok: false, reason, status: status ?? 0, messages };
}

/** `AniRateLimitExceeded: …` plus our own joined text stay readable. */
function errorText(e: unknown): string {
  if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') {
    return (e as { message: string }).message;
  }
  return String(e);
}

/** `Retry-After` in seconds, else the ms value if it is already ms-like. */
function retryAfterMs(
  headers: { get(n: string): string | null } | undefined,
  deps: AnilistDeps
): number {
  const cap = deps.retryAfterCapMs ?? 20_000;
  const raw = headers?.get('retry-after');
  if (!raw) return Math.min(cap, deps.retryAfterDefaultMs ?? 2_000);
  const n = Number(raw.trim());
  const ms = Number.isFinite(n) && n > 0 ? (n < 1000 ? n * 1000 : n) : 0;
  return ms > 0 ? Math.min(cap, ms) : Math.min(cap, deps.retryAfterDefaultMs ?? 2_000);
}

/**
 * Run one GraphQL document. Never throws: failures come back as a tagged
 * union so the provider chain can decide whether to try the next provider.
 */
export async function gql<T = Record<string, unknown>>(
  query: string,
  variables: Record<string, unknown> = {},
  deps: AnilistDeps = {}
): Promise<GqlResult<T>> {
  // the adult-titles choice (core/anilist/adult.ts), in one place.
  query = applyAdultChoice(query);
  const breaker = deps.useBreaker !== false;
  if (breaker && isOpen('anilist')) {
    return fail('unavailable', ['AniList was unreachable recently, skipped']);
  }
  const throttle = deps.limiter ?? limiter;
  const nap = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const doFetch = deps.fetchImpl ?? (fetch as unknown as AnilistFetch);
  const timeoutMs = deps.timeoutMs ?? 12_000;
  const backoffMs = deps.backoffMs ?? 400;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
  if (deps.accessToken) {
    headers.Authorization = 'Bearer ' + deps.accessToken;
  }
  const body = JSON.stringify({ query, variables });

  // One retry maximum: a provider that is down does not need three timeouts.
  for (let attempt = 0; attempt < 2; attempt++) {
    await throttle.wait(deps.priority ?? (userCalls.getStore() ? 'user' : 'background'));
    const t0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Awaited<ReturnType<AnilistFetch>>;
    try {
      res = await doFetch(ANILIST_ENDPOINT, {
        method: 'POST',
        headers,
        body,
        signal: ctrl.signal
      });
    } catch (e) {
      clearTimeout(timer);
      logHttp({
        method: 'POST',
        url: ANILIST_ENDPOINT,
        ms: Date.now() - t0,
        failure: 'network error',
        extra: { retry: attempt, timeoutMs }
      });
      if (attempt === 0) {
        await nap(backoffMs);
        continue;
      }
      // Two hard failures in a row: the host is not answering from here.
      if (breaker) noteProviderDown('anilist');
      return fail('unavailable', ['network error (AniList unreachable)']);
    }
    clearTimeout(timer);
    let json: AnilistEnvelope<T> | null = null;
    try {
      json = (await res.json()) as AnilistEnvelope<T>;
    } catch {
      json = null;
    }
    logHttp({
      method: 'POST',
      url: ANILIST_ENDPOINT,
      status: res.status,
      ms: Date.now() - t0,
      extra: { retry: attempt, timeoutMs }
    });

    if (res.status === 429) {
      const waitMs = retryAfterMs(res.headers, deps);
      logHttp({
        method: 'POST',
        url: ANILIST_ENDPOINT,
        status: 429,
        ms: Date.now() - t0,
        failure: 'rate limited',
        extra: { retry: attempt, waitMs }
      });
      if (attempt === 0) {
        // Pause the SHARED window, not just this call: every other caller would
        // otherwise walk straight into the same 429.
        throttle.pause(waitMs);
        await nap(waitMs);
        continue;
      }
      return fail('http', ['rate limited (429)'], 429);
    }

    if (res.status >= 500) {
      if (attempt === 0) {
        await nap(backoffMs);
        continue;
      }
      if (breaker) noteProviderDown('anilist');
      return fail('http', [`HTTP ${res.status}`], res.status);
    }

    const messages = (json?.errors ?? []).map(errorText);

    if (!res.ok) {
      // 400 = our document is wrong (never retried, so a typo fails loudly in
      // the logs); 404 = the id does not exist, a normal answer for random
      // picks. Neither says anything about service health.
      if (res.status === 400 && messages.length === 0) messages.push('HTTP 400');
      return fail('http', messages.length ? messages : [`HTTP ${res.status}`], res.status);
    }

    if (messages.length > 0) {
      // 200 with errors[]: AniList's documented way of reporting partial
      // failures. Treat as a failure — serving half a response is worse than
      // falling back to the other provider.
      return fail('graph', messages, res.status);
    }
    if (!json || json.data == null) {
      return fail('graph', ['empty response'], res.status);
    }
    if (breaker) noteProviderUp('anilist');
    return { ok: true, status: res.status, data: json.data };
  }
  return fail('unavailable', ['unreachable']);
}

/** A tiny document used by the Settings "Test connection" row and Diagnostics. */
export const PING_QUERY =
  'query($id:Int){ Media(id:$id,type:ANIME){ id idMal title{romaji} isAdult } }';

export interface AnilistTestResult {
  ok: boolean;
  ms: number;
  error?: string;
  /** The id the probe answered with, so the UI can show what it reached. */
  id?: number;
}

/** Probe one known id (1 = the oldest media). No cache, no writes. */
export async function testAnilistConnection(
  deps: AnilistDeps = {}
): Promise<AnilistTestResult> {
  const t0 = Date.now();
  const r = await gql<{ Media?: { id?: number; idMal?: number | null } | null }>(
    PING_QUERY,
    { id: 5114 },
    { ...deps, useBreaker: deps.useBreaker ?? false }
  );
  const ms = Date.now() - t0;
  if (!r.ok) return { ok: false, ms, error: r.messages.join('; ') };
  return { ok: true, ms, id: r.data.Media?.id };
}
