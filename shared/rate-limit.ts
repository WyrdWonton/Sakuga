/**
 * Fixed-window rate limiter. Used by the renderer log bridge
 * to cap console/error forwarding at 50 messages per second.
 *
 * `now` is injectable so tests can drive the clock.
 */
export class FixedWindowRateLimiter {
  private windowStart = 0;
  private count = 0;

  constructor(
    private readonly maxPerWindow: number,
    private readonly windowMs: number = 1000
  ) {}

  /** Returns true when the call is allowed within the limit. */
  take(now: number = Date.now()): boolean {
    if (now - this.windowStart >= this.windowMs) {
      this.windowStart = now;
      this.count = 1;
      return true;
    }
    if (this.count < this.maxPerWindow) {
      this.count++;
      return true;
    }
    return false;
  }
}
