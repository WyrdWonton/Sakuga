/**
 * Offline detection model. Pure: no DOM, no network.
 * The banner shows when the OS reports offline, or when repeated network
 * failures are observed inside a sliding window (the main process feeds
 * fetch outcomes into FailureCounter).
 */
export const OFFLINE_FAILURE_THRESHOLD = 3;
export const OFFLINE_FAILURE_WINDOW_MS = 60_000;

export interface OfflineState {
  /** navigator.onLine (renderer side). */
  online: boolean;
  /** Failed network operations inside the window. */
  failures: number;
}

/** Should the offline banner be visible? */
export function shouldShowOfflineBanner(
  state: OfflineState,
  threshold: number = OFFLINE_FAILURE_THRESHOLD
): boolean {
  if (!state.online) return true;
  return state.failures >= threshold;
}

/** Sliding-window failure counter. The clock is injectable for tests. */
export class FailureCounter {
  private times: number[] = [];
  constructor(private readonly now: () => number = Date.now) {}

  recordFailure(): void {
    this.times.push(this.now());
  }

  /** A successful request clears the window (repeatedness is gone). */
  recordSuccess(): void {
    this.times = [];
  }

  /** Failures inside the last `windowMs`; also prunes expired entries. */
  failuresInWindow(windowMs: number): number {
    const cutoff = this.now() - windowMs;
    this.times = this.times.filter((t) => t >= cutoff);
    return this.times.length;
  }

  reset(): void {
    this.times = [];
  }
}
