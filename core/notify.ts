/**
 * New-episode notifications.
 *
 * A background checker that runs whenever the app is running (including
 * while hidden to the tray). It reuses the known-episode-count staleness
 * ledger of the background refresh (db.listNotifyCandidates +
 * db.setKnownEpisodeCount), checks at most MAX_AT_A_TIME entries at a
 * time, and waits a random jitter before each cycle.
 *
 * The first check for an entry (last_notified_episode IS NULL) only
 * records a baseline and notifies nothing. Later checks notify when the
 * known count grows. More than three new episodes in one cycle are
 * collapsed into a single summary notification. The notifier and the
 * support check are injected, so tests never show real OS notifications.
 */
import {
  listNotifyCandidates,
  setKnownEpisodeCount,
  setLastNotifiedEpisode
} from '../db/db';
import type { Logger } from './log/logger';

let log: Logger | null = null;

export function setNotifyLogger(l: Logger): void {
  log = l;
}

/** Max entries checked concurrently per cycle (mirrors core/refresh). */
const MAX_AT_A_TIME = 2;
/** How often the timer re-runs a cycle (staleness does the real gating). */
const TICK_MS = 60 * 1000;
/** Max random delay before a cycle starts (spreads out the checks). */
const DEFAULT_JITTER_MS = 30 * 1000;
/** More new episodes than this in one cycle collapse into a summary. */
const SUMMARY_THRESHOLD = 3;

export interface NotifyConfig {
  enabled: boolean;
  intervalMinutes: number;
  onlyWatching: boolean;
  onlyFavorites: boolean;
}

export interface NotifyTarget {
  sourceId: string;
  animeId: string;
}

export interface NotifyCandidate {
  sourceId: string;
  animeId: string;
  title: string;
  /** Latest known episode count (null when the fetch failed). */
  currentCount: number | null;
  /** library.last_notified_episode (null = never notified yet). */
  lastNotified: number | null;
}

export interface PlannedNotification {
  kind: 'single' | 'summary';
  title: string;
  body: string;
  /** Anime to open when the user clicks the notification. */
  target: NotifyTarget;
}

export interface NotifyDeps {
  fetchEpisodeCount: (
    sourceId: string,
    animeId: string
  ) => Promise<number | null>;
  /** Read fresh each iteration — settings can change while running. */
  config: () => NotifyConfig;
  /** Show an OS notification. Injected: tests never show real ones. */
  notifier: (n: PlannedNotification) => void;
  /** Mirror of Notification.isSupported(). Injected for tests. */
  isSupported: () => boolean;
  /** Upper bound of the random pre-cycle delay. Default 30000. */
  jitterMs?: number;
}

/**
 * Pure detection: split candidates into "first check, record a baseline"
 * and "new episode since the last notification".
 */
export function detectNewEpisodes(
  cands: NotifyCandidate[]
): { baseline: NotifyCandidate[]; newEpisodes: NotifyCandidate[] } {
  const baseline: NotifyCandidate[] = [];
  const newEpisodes: NotifyCandidate[] = [];
  for (const c of cands) {
    if (c.currentCount === null || !Number.isFinite(c.currentCount)) continue;
    if (c.lastNotified === null) {
      baseline.push(c);
    } else if (c.currentCount > c.lastNotified) {
      newEpisodes.push(c);
    }
  }
  return { baseline, newEpisodes };
}

/**
 * Pure batching: 1-3 new episodes become one notification each
 * ("<Title>: Episode N available"); more than 3 become a single summary
 * notification whose click opens the first title.
 */
export function planNotifications(
  newEpisodes: NotifyCandidate[]
): PlannedNotification[] {
  if (newEpisodes.length === 0) return [];
  if (newEpisodes.length <= SUMMARY_THRESHOLD) {
    return newEpisodes.map((c) => ({
      kind: 'single',
      title: `${c.title}: Episode ${c.currentCount} available`,
      body: 'Sakuga',
      target: { sourceId: c.sourceId, animeId: c.animeId }
    }));
  }
  const list = newEpisodes
    .map((c) => `${c.title}: Episode ${c.currentCount}`)
    .join(', ');
  return [
    {
      kind: 'summary',
      title: `${newEpisodes.length} new episodes available`,
      body: list.slice(0, 300),
      target: {
        sourceId: newEpisodes[0].sourceId,
        animeId: newEpisodes[0].animeId
      }
    }
  ];
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

let running = false;
let timer: ReturnType<typeof setInterval> | null = null;

/** Run one check cycle (no timer). Also used for on-demand kicks. */
export function kickEpisodeNotifications(deps: NotifyDeps): void {
  void runCycle(deps);
}

/**
 * Start the persistent background checker. Idempotent: later calls are
 * no-ops. Cycles re-read settings each iteration, so toggling the
 * setting takes effect on the next tick without a restart.
 */
export function startEpisodeNotifications(deps: NotifyDeps): void {
  if (timer !== null) return;
  kickEpisodeNotifications(deps);
  timer = setInterval(() => kickEpisodeNotifications(deps), TICK_MS);
}

export function stopEpisodeNotifications(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runCycle(deps: NotifyDeps): Promise<void> {
  if (running) return;
  if (!deps.config().enabled || !deps.isSupported()) return;
  const jitterMax = Math.max(0, deps.jitterMs ?? DEFAULT_JITTER_MS);
  await sleep(Math.floor(Math.random() * (jitterMax + 1)));
  running = true;
  const fresh: NotifyCandidate[] = [];
  try {
    for (;;) {
      const cfg = deps.config();
      if (!cfg.enabled || !deps.isSupported()) break;
      const rows = listNotifyCandidates(
        MAX_AT_A_TIME,
        Math.max(1, Math.round(cfg.intervalMinutes)) * 60 * 1000,
        cfg.onlyWatching,
        cfg.onlyFavorites
      );
      if (rows.length === 0) break;
      await Promise.all(
        rows.map(async (r) => {
          let count: number | null = null;
          try {
            count = await deps.fetchEpisodeCount(r.source_id, r.anime_id);
          } catch {
            count = null;
          }
          if (count !== null && !Number.isFinite(count)) count = null;
          // Share the refresh ledger: the entry counts as checked either way.
          setKnownEpisodeCount(r.source_id, r.anime_id, count, Date.now());
          const cand: NotifyCandidate = {
            sourceId: r.source_id,
            animeId: r.anime_id,
            title: r.title,
            currentCount: count,
            lastNotified: r.last_notified_episode
          };
          const det = detectNewEpisodes([cand]);
          if (det.baseline.length > 0 || det.newEpisodes.length > 0) {
            // Baseline (first check) records the count without notifying;
            // a new episode advances the baseline to the latest count.
            setLastNotifiedEpisode(r.source_id, r.anime_id, count);
            if (det.newEpisodes.length > 0) fresh.push(cand);
          }
        })
      );
    }
  } catch (e) {
    log?.warn('notify', 'episode check cycle failed', { error: errText(e) });
  } finally {
    running = false;
  }
  const planned = planNotifications(fresh);
  for (const p of planned) {
    try {
      deps.notifier(p);
    } catch (e) {
      log?.warn('notify', 'notifier failed', { error: errText(e) });
    }
  }
  if (fresh.length > 0) {
    log?.info('notify', `notified ${fresh.length} new episode(s)`, {
      count: fresh.length
    });
  }
}
