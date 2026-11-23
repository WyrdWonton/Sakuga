/**
 * Step 12f: stale-title suggestions. Pure functions — the Library banner
 * "N titles not watched in X+ days" is only ever surfaced on user request
 * (Review panel); nothing is automatic.
 */
import type { LibraryEntryInfo } from './ipc';

export const STALE_DISMISS_DAYS = 30;
export const STALE_THRESHOLD_DEFAULT = 60;
export const STALE_THRESHOLD_MIN = 30;
export const STALE_THRESHOLD_MAX = 365;

/** Clamp an unknown threshold to [30, 365] days; garbage -> default 60. */
export function clampStaleThreshold(v: unknown): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return STALE_THRESHOLD_DEFAULT;
  return Math.min(STALE_THRESHOLD_MAX, Math.max(STALE_THRESHOLD_MIN, n));
}

/** Entry id (string) -> epoch seconds the dismissal expires. */
export type StaleDismissals = Record<string, number>;

/** Defensively parse a persisted dismissals map (settings.json is user-reachable). */
export function sanitizeStaleDismissals(
  v: unknown
): StaleDismissals | null {
  if (v == null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) return null;
  const out: StaleDismissals = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) out[k] = n;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function isStaleDismissed(
  dismissals: StaleDismissals | null | undefined,
  id: number,
  now: number
): boolean {
  const until = dismissals?.[String(id)];
  return typeof until === 'number' && until > now;
}

/**
 * Entries with status 'watching' whose last activity is at least
 * `thresholdDays` days old, minus still-dismissed ones. "Last activity" is
 * lastWatchedAt, or addedAt when the entry was never watched (so freshly
 * added entries do not immediately count as stale).
 */
export function staleCandidates(
  entries: LibraryEntryInfo[],
  thresholdDays: number,
  now: number,
  dismissals?: StaleDismissals | null
): LibraryEntryInfo[] {
  const cutoff = thresholdDays * 86400;
  return entries.filter((e) => {
    if (e.status !== 'watching') return false;
    const last = e.lastWatchedAt > 0 ? e.lastWatchedAt : e.addedAt;
    if (last <= 0) return false;
    if (now - last < cutoff) return false;
    if (isStaleDismissed(dismissals, e.id, now)) return false;
    return true;
  });
}
