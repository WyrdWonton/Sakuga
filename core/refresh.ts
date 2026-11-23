/**
 * Background refresh of last-known episode counts.
 *
 * Only library entries with status "watching" are refreshed: at most 2 at a
 * time, at most once per hour per entry, failures silently ignored (the
 * check time is recorded either way so a failing entry is retried at most
 * once per hour). Kick it on app start and when the Library view opens.
 */
import * as db from '../db/db';

const MAX_AT_A_TIME = 2;
const MIN_INTERVAL_MS = 60 * 60 * 1000;

export interface RefreshDeps {
  /** Episode count for a show, or null when it cannot be determined. */
  fetchEpisodeCount: (sourceId: string, animeId: string) => Promise<number | null>;
}

let running = false;

export function kickEpisodeRefresh(deps: RefreshDeps): void {
  void runBatch(deps);
}

async function runBatch(deps: RefreshDeps): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const stale = db.listStaleWatching(MAX_AT_A_TIME, MIN_INTERVAL_MS);
      if (stale.length === 0) return;
      // At most MAX_AT_A_TIME in flight at once.
      await Promise.all(
        stale.map(async (e) => {
          let count: number | null = null;
          try {
            count = await deps.fetchEpisodeCount(e.source_id, e.anime_id);
          } catch {
            count = null;
          }
          db.setKnownEpisodeCount(e.source_id, e.anime_id, count, Date.now());
        })
      );
    }
  } finally {
    running = false;
  }
}
