/**
 * Persistent 7-day cache for normalized MyAnimeList responses,
 * stored in the `mal_cache` table (migration 7).
 */
import { getDb } from '../../db/db';
import { adultCacheSuffix } from '../anilist/adult';

/** the adult-titles choice is part of every key. */
const k = (key: string): string => key + adultCacheSuffix();

export const MAL_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function malCacheGet<T>(key: string): T | null {
  const row = getDb()
    .prepare('SELECT json, fetched_at FROM mal_cache WHERE key = ?')
    .get(k(key)) as { json: string; fetched_at: number } | undefined;
  if (!row) return null;
  if (Date.now() - row.fetched_at > MAL_CACHE_TTL_MS) {
    getDb().prepare('DELETE FROM mal_cache WHERE key = ?').run(k(key));
    return null;
  }
  return JSON.parse(row.json) as T;
}

export function malCacheSet(key: string, value: unknown): void {
  getDb()
    .prepare(
      `INSERT INTO mal_cache (key, json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at`
    )
    .run(k(key), JSON.stringify(value), Date.now());
}

export function clearMalCache(): void {
  getDb().prepare('DELETE FROM mal_cache').run();
}

/**
 * Return the raw cached row regardless of TTL (for stale-while-error: when a
 * live request fails we can still surface an expired copy with a "saved data"
 * label). Unlike malCacheGet this does NOT delete an expired row.
 */
export function malCacheGetStale<T>(
  key: string
): { value: T; fetchedAt: number } | null {
  const row = getDb()
    .prepare('SELECT json, fetched_at FROM mal_cache WHERE key = ?')
    .get(k(key)) as { json: string; fetched_at: number } | undefined;
  if (!row) return null;
  try {
    return { value: JSON.parse(row.json) as T, fetchedAt: row.fetched_at };
  } catch {
    return null;
  }
}
