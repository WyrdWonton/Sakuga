/**
 * Sliding-window rate limiter shared by all MyAnimeList API calls:
 * max `perSecond` per second and `perMinute` per minute the API's published limits.
 */

/**
 * Pure: ms until the limiter is allowed to fire again after a forced pause.
 * `blockedUntil` is an absolute epoch-ms (0 = never paused). Used by the AniList
 * client when the API answers 429: the window is shared, so hammering during a
 * cooldown just burns the remaining budget (measured: this host sends no
 * x-ratelimit-reset, so the only pause signal available is Retry-After).
 */
export function pauseDelayMs(blockedUntil: number, now: number): number {
  return Math.max(0, blockedUntil - now);
}

/** Pure: ms to wait until a request slot is free (0 = free now). */
export function nextDelayMs(
  stamps: number[],
  now: number,
  perSecond: number,
  perMinute: number
): number {
  const inWindow = stamps.filter((t) => t > now - 60_000);
  const secStamps = inWindow.filter((t) => t > now - 1000);
  let delay = 0;
  if (secStamps.length >= perSecond) {
    delay = Math.max(delay, Math.min(...secStamps) + 1000 - now);
  }
  if (inWindow.length >= perMinute) {
    delay = Math.max(delay, Math.min(...inWindow) + 60_000 - now);
  }
  return Math.max(0, delay);
}

export type WaitPriority = 'user' | 'background';

export class RateLimiter {
  private stamps: number[] = [];
  private blockedUntil = 0;
  /**
 * callers a person is waiting on (a search, a title page). Waiters
   * used to poll once a second and whoever woke first took the free slot, so
   * a search could wait behind background lookups for a long time (the user's
   * "search just loads"). While a user call waits, background calls do not
   * take a slot, and the user call checks more often.
   */
  private userWaiting = 0;
  constructor(
    private perSecond = 3,
    private perMinute = 50
  ) {}

  /**
   * Freeze every caller until `ms` from now (429 / Retry-After cooldowns).
   * Idempotent-ish: a shorter pause never shortens an existing one.
   */
  pause(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.blockedUntil = Math.max(this.blockedUntil, Date.now() + ms);
  }

  /** Await until a slot is available, then consume it. */
  async wait(priority: WaitPriority = 'background'): Promise<void> {
    const user = priority === 'user';
    if (user) this.userWaiting++;
    try {
      await this.take(user);
    } finally {
      if (user) this.userWaiting--;
    }
  }

  private async take(user: boolean): Promise<void> {
    for (;;) {
      const now = Date.now();
      if (!user && this.userWaiting > 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      this.stamps = this.stamps.filter((t) => t > now - 60_000);
      const delay = Math.max(
        pauseDelayMs(this.blockedUntil, now),
        nextDelayMs(this.stamps, now, this.perSecond, this.perMinute)
      );
      if (delay === 0) {
        this.stamps.push(Date.now());
        return;
      }
      await new Promise((r) => setTimeout(r, Math.min(delay, user ? 200 : 1000)));
    }
  }
}
