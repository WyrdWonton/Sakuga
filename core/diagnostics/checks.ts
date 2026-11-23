/**
 * Network checks. Run in parallel, each with its own timeout
 * (default 8 s): a light call per enabled extension (getLatest(1) when
 * implemented, else a short search), the AniList GraphQL endpoint (the app's
 * primary metadata provider — it needs no credentials, so it is always
 * checked), and the MAL API only when a Client ID is configured. The last run's results are
 * kept so the Diagnostics page and report generator can show them.
 */
import type { NetworkCheckResult } from '../../shared/diagnostics';
import type { ExtensionError, AnimeEntry } from '../../shared/extension-api';
import { isExtensionError } from '../../shared/extension-api';
import type { LoadedExtension } from '../extensions/loader';
import type { fetchText } from '../net/fetcher';
import { providerDownUntil, type MetadataProvider } from '../net/provider-health';

export type CheckFetch = typeof fetchText;

export interface CheckDeps {
  /** Loaded (i.e. enabled) extensions. */
  extensions: LoadedExtension[];
  /** null/'' = no MAL Client ID -> the MAL check is skipped entirely. */
  malClientId: string | null;
  fetch: CheckFetch;
  /** Per-check timeout, default 8000 ms. */
  timeoutMs?: number;
}

let last: NetworkCheckResult[] | null = null;

export function lastNetworkChecks(): NetworkCheckResult[] | null {
  return last;
}

export function resetNetworkChecks(): void {
  last = null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

async function extensionCheck(
  ext: LoadedExtension,
  timeoutMs: number
): Promise<NetworkCheckResult> {
  const id = ext.metadata.id;
  const t0 = Date.now();
  const call = ext.getLatest
    ? ext.getLatest(1)
    : ext.search('anime', 1);
  try {
    const res = await withTimeout(call, timeoutMs);
    const ms = Date.now() - t0;
    if (isExtensionError(res)) {
      const err = res as ExtensionError;
      return { name: id, kind: 'extension', ok: false, ms, error: err.message };
    }
    const arr = (res as AnimeEntry[]) ?? [];
    return { name: id, kind: 'extension', ok: true, ms, count: arr.length };
  } catch (e) {
    return {
      name: id,
      kind: 'extension',
      ok: false,
      ms: Date.now() - t0,
      error: e instanceof Error ? e.message : String(e)
    };
  }
}

/**
 * AniList is the primary provider for Discover, search and title lookups, so
 * it is always checked — no credentials involved. The body is a GraphQL POST:
 * a tiny `Media(id: 5114)` ping (Fullmetal Alchemist: Brotherhood), which is
 * also the smallest proof that the schema answers.
 */
async function anilistCheck(d: CheckDeps): Promise<NetworkCheckResult> {
  const url = 'https://graphql.anilist.co';
  const t0 = Date.now();
  const timeoutMs = d.timeoutMs ?? 8000;
  const ping = {
    query: 'query ($id: Int) { Media(id: $id, type: ANIME) { id } }',
    variables: { id: 5114 }
  };
  try {
    const res = await withTimeout(
      d.fetch(url, {
        timeoutMs,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ping)
      }),
      timeoutMs
    );
    const ms = Date.now() - t0;
    let id: number | null = null;
    try {
      const data = JSON.parse(res.body) as {
        data?: { Media?: { id?: number } | null };
        errors?: unknown;
      };
      id = data.data?.Media?.id ?? null;
      if (res.status === 200 && id === null && Array.isArray(data.errors))
        return {
          name: 'anilist',
          kind: 'anilist',
          ok: false,
          status: res.status,
          ms,
          error: 'GraphQL error (endpoint reachable, query rejected)'
        };
    } catch {
      /* unparseable body still counts as reachable at HTTP level */
    }
    if (res.status !== 200) {
      return {
        name: 'anilist',
        kind: 'anilist',
        ok: false,
        status: res.status,
        ms,
        error: `HTTP ${res.status}`
      };
    }
    return {
      name: 'anilist',
      kind: 'anilist',
      ok: true,
      status: res.status,
      ms,
      count: id === null ? 0 : 1
    };
  } catch (e) {
    return {
      name: 'anilist',
      kind: 'anilist',
      ok: false,
      ms: Date.now() - t0,
      error: e instanceof Error ? e.message : String(e)
    };
  }
}

async function malCheck(d: CheckDeps): Promise<NetworkCheckResult> {
  const url = 'https://api.myanimelist.net/v2/anime?q=test&limit=1';
  const t0 = Date.now();
  const timeoutMs = d.timeoutMs ?? 8000;
  try {
    const res = await withTimeout(
      d.fetch(url, {
        timeoutMs: timeoutMs,
        headers: { 'X-MAL-CLIENT-ID': d.malClientId ?? '' }
      }),
      timeoutMs
    );
    const ms = Date.now() - t0;
    if (res.status !== 200) {
      return { name: 'mal', kind: 'mal', ok: false, status: res.status, ms, error: `HTTP ${res.status}` };
    }
    let count = 0;
    try {
      const data = JSON.parse(res.body) as { data?: unknown };
      count = Array.isArray(data?.data) ? data.data.length : 0;
    } catch {
      /* unparseable body still counts as reachable */
    }
    return { name: 'mal', kind: 'mal', ok: true, status: res.status, ms, count };
  } catch (e) {
    return {
      name: 'mal',
      kind: 'mal',
      ok: false,
      ms: Date.now() - t0,
      error: e instanceof Error ? e.message : String(e)
    };
  }
}

/**
 * Provider rows get a label and the breaker state.
 *
 * Two separate facts: "the endpoint answered when we probed it" and "the app is
 * currently refusing to use this provider". A provider can fail once, trip the
 * breaker, and then the Discover page keeps working off stale rows while a
 * passing check would suggest everything is fine. Reading both lines together
 * is what makes the page useful.
 */
function withProviderState(
  p: MetadataProvider,
  res: NetworkCheckResult
): NetworkCheckResult {
  const until = providerDownUntil(p);
  const out: NetworkCheckResult = {
    ...res,
    label:
      p === 'anilist' ? 'AniList (default provider)' : 'MyAnimeList official API'
  };
  if (until > Date.now()) out.breakerDownUntil = until;
  return out;
}

/** Run all checks in parallel; always resolves (per-check errors are captured). */
export async function runNetworkChecks(d: CheckDeps): Promise<NetworkCheckResult[]> {
  const tasks: Array<Promise<NetworkCheckResult>> = d.extensions.map((e) =>
    extensionCheck(e, d.timeoutMs ?? 8000)
  );
  tasks.push(anilistCheck(d).then((r) => withProviderState('anilist', r)));
  if (d.malClientId)
    tasks.push(malCheck(d).then((r) => withProviderState('mal', r)));
  const results = await Promise.all(tasks);
  last = results;
  return results;
}
