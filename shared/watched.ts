/**
 * Pure helpers for watched-episode tracking.
 */
import type { LibraryEntryInfo } from './ipc';


export const WATCHED_THRESHOLD_MIN = 50;
export const WATCHED_THRESHOLD_MAX = 100;
export const WATCHED_THRESHOLD_DEFAULT = 70;

/** Clamp a user-supplied watched threshold into [50, 100]. */
export function clampWatchedThreshold(
  v: number | null | undefined
): number {
  if (v == null || !isFinite(v)) return WATCHED_THRESHOLD_DEFAULT;
  const n = Math.round(v);
  if (n < WATCHED_THRESHOLD_MIN) return WATCHED_THRESHOLD_MIN;
  if (n > WATCHED_THRESHOLD_MAX) return WATCHED_THRESHOLD_MAX;
  return n;
}

/**
 * True for the progress row an embed stream leaves behind: the episode was
 * opened but no measurable position/duration exists, so it can never be
 * auto-completed. Only the embed path in the player writes (0, 0, false).
 */
export function isOpenedOnly(p: {
  position: number;
  duration: number;
  completed: boolean;
}): boolean {
  return !p.completed && p.position === 0 && p.duration === 0;
}

/**
 * Number of unwatched episodes when the total is known.
 * Returns null when the total is unknown (badge hidden). Clamped at 0 so a
 * stale count that is lower than the completed count never goes negative.
 */
export function unwatchedCount(
  knownEpisodeCount: number | null,
  completedEpisodes: number
): number | null {
  if (knownEpisodeCount == null) return null;
  return Math.max(0, knownEpisodeCount - completedEpisodes);
}

/**
 * Cover-card badge: "N new" for watching entries with a known
 * total (hidden at 0), total for plan_to_watch entries with a known total,
 * nothing otherwise.
 */
export function badgeForEntry(e: LibraryEntryInfo): {
  text: string;
  cls: string;
} | null {
  if (e.status === 'watching') {
    const un = unwatchedCount(e.knownEpisodeCount, e.completedEpisodes);
    if (un != null && un > 0) return { text: `${un} new`, cls: '' };
    return null;
  }
  if (
    e.status === 'plan_to_watch' &&
    e.knownEpisodeCount != null &&
    e.knownEpisodeCount > 0
  ) {
    return { text: `${e.knownEpisodeCount} eps`, cls: 'ep-badge-total' };
  }
  return null;
}
