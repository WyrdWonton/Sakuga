/**
 * Provider-neutral discover plumbing.
 *
 * Extracted from core/mal/discover.ts unchanged so AniList and MyAnimeList
 * code can share it without importing each other. The stale-while-error
 * behaviour is 's: a failed live fetch still shows the last saved copy,
 * labelled with when it was fetched.
 */
import type { DiscoverVia } from '../../shared/ipc';
import { malCacheGetStale } from '../mal/cache';

/** Which provider served a discover list. */
export type ViaSource = DiscoverVia;

/** A discover list tagged with the provider that produced it. */
export interface SourceList<T> {
  entries: T[];
  via: ViaSource;
}

/** Stale-while-error result: `savedAt` null = fresh live data. */
export interface StaleListResult<T> {
  entries: T[];
  via: ViaSource;
  savedAt: number | null;
}

/**
 * Run the live fetch; when it fails (returns null), serve the last cached
 * copy for `key` if one exists — even an expired one — tagged with the
 * moment it was fetched. Null only when both the live fetch and the cache
 * come up empty. The cache TTL itself is not changed.
 *
 * Keys are provider-namespaced (`v3:` for AniList-era rows), so a row always
 * holds the shape its writer put there — there is no provider-less legacy row
 * to guess about.
 */
export async function withStaleFallback<T>(
  key: string,
  fetchFresh: () => Promise<SourceList<T> | null>
): Promise<StaleListResult<T> | null> {
  const freshList = await fetchFresh();
  if (freshList !== null) return { ...freshList, savedAt: null };
  const stale = malCacheGetStale<unknown>(key);
  if (stale !== null && isSourceList<T>(stale.value)) {
    return {
      entries: stale.value.entries,
      via: stale.value.via === 'mal' ? 'mal' : 'anilist',
      savedAt: stale.fetchedAt
    };
  }
  return null;
}

/**
 * A saved discover row must be `{ entries: [...], via }`. Anything else (a
 * bare array, an object from an older provider) is refused rather than
 * relabelled: the app never shows a list it cannot account for.
 */
export function isSourceList<T>(v: unknown): v is SourceList<T> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const rec = v as { entries?: unknown; via?: unknown };
  return Array.isArray(rec.entries) && (rec.via === 'mal' || rec.via === 'anilist');
}

/** Round a requested page to a sane 1-based integer. */
export function normPage(page: number): number {
  return Number.isInteger(page) && page > 0 ? page : 1;
}
