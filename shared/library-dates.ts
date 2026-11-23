/**
 * Automatic library dates. Pure function so it can be
 * unit-tested without the DB; the db layer applies the returned patch.
 */
import type { LibraryStatus } from './ipc';

export interface DateEntryState {
  startedAt: number | null;
  finishedAt: number | null;
}

export type DateEvent =
  | { type: 'playback'; now: number }
  | { type: 'status'; status: LibraryStatus; now: number };

export interface DatePatch {
  startedAt?: number | null;
  finishedAt?: number | null;
}

/**
 * Compute the automatic date patch for `event` given the entry's current
 * dates, or null when nothing should be written:
 *  - started_at is set on first playback, if empty.
 *  - finished_at is set when the status becomes completed (automatically
 *    or manually), if empty.
 *  - never auto-clears: an existing date is never touched.
 * Dates are stored as whole epoch seconds.
 */
export function autoDatePatch(
  entry: DateEntryState,
  event: DateEvent
): DatePatch | null {
  const nowOk = Number.isFinite(event.now) && event.now > 0;
  if (event.type === 'playback') {
    if (entry.startedAt === null && nowOk) {
      return { startedAt: Math.floor(event.now) };
    }
    return null;
  }
  if (
    event.status === 'completed' &&
    entry.finishedAt === null &&
    nowOk
  ) {
    return { finishedAt: Math.floor(event.now) };
  }
  return null;
}
