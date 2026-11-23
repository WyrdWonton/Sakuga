/**
 * Automatic library-status rules. Pure functions so they can be
 * unit-tested without the DB; the player applies them.
 */
import type { LibraryStatus } from './ipc';

/**
 * Starting playback moves plan_to_watch -> watching.
 * Every other status is left untouched (dropped/on_hold were set on
 * purpose; completed is the user's).
 */
export function statusAfterPlaybackStart(
  current: LibraryStatus
): LibraryStatus {
  return current === 'plan_to_watch' ? 'watching' : current;
}

/**
 * Finishing the last episode of a show whose total episode count is known
 * moves the entry to completed. `totalEpisodes` is null when unknown.
 * dropped and on_hold are NEVER auto-changed.
 */
export function statusAfterEpisodeFinished(
  current: LibraryStatus,
  finishedNumber: number,
  totalEpisodes: number | null
): LibraryStatus {
  if (current === 'dropped' || current === 'on_hold') return current;
  if (
    totalEpisodes != null &&
    totalEpisodes > 0 &&
    finishedNumber >= totalEpisodes
  ) {
    return 'completed';
  }
  return current;
}
