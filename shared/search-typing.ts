/**
 * The Search section's live-typing policy.
 *
 * The rule the release asks for is a policy about time and cancellation, and a
 * policy that only exists inside a DOM listener is a policy nothing can test.
 * So this module owns it — the view hands it a keystroke, a parameter change,
 * or the moment it is about to send a request, and this module decides:
 *
 *  - **one request per window, for the text the user paused on.** Every
 *    keystroke replaces the queued request; nothing is asked for a prefix the
 *    user is still typing ("atta" is not a search the user wants while they
 *    are typing "attack"). The window is `SEARCH_TYPING_DEBOUNCE_MS`.
 *  - **cancel-in-flight.** A request already on its way becomes stale the
 *    moment the text changes or a control moves. The caller checks
 *    `isCurrent(token)` before it paints an answer, which is what keeps the
 *    grid the user was looking at on screen while the new answer is coming.
 *
 * The request *cost* is a property of this module: `counts.requests` says how
 * many the caller actually asked for, and the test asserts that against the
 * provider's budget (2a measured one document per Search interaction; the app
 * keeps `RateLimiter(2, 20)` of AniList's 30/min, so a typist is ≤ 2/s and
 * the limiter, not the design, is what keeps the provider's window safe).
 */

export const SEARCH_TYPING_DEBOUNCE_MS = 500;

/** A burst faster than the window must be one request; typing across two
 *  windows is two, and that is the honest bound: a typist is ≤ 2/s. */
export const SEARCH_TYPING_MAX_REQUESTS_PER_SECOND = 2;

/** The timer side of the sink. The renderer uses the real timers; a test
 *  injects a scheduler it can advance, so the window's behaviour is asserted
 *  at exact times instead of raced against. */
export interface SearchTypingScheduler {
  set: (fn: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
}

export interface SearchTypingAsk {
  /** what to ask the provider for, in reply to a settled query */
  ask: (query: string) => void;
}

export interface SearchTypingSink {
  /** a keystroke arrived: the queued request is replaced, nothing is asked */
  key: (text: string) => void;
  /** the user pressed Enter / Search: ask now, no window */
  flush: (text: string) => void;
  /** the text changed or a control moved: any request on its way is stale */
  invalidate: () => void;
  /** a token for a request the caller is about to make */
  beginRequest: () => number;
  /** is a request made with this token still the current one? */
  isCurrent: (token: number) => boolean;
  /** the queue as it is now: the text a window would ask for, or '' */
  pending: () => string;
  /** what this session asked for. This is the number the provider pays for. */
  counts: { requests: number };
}

const REAL_TIMER: SearchTypingScheduler = {
  set: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clear: (timer: unknown) => void clearTimeout(timer as unknown as number)
};

export function createSearchTyping(
  sink: SearchTypingAsk,
  timer: SearchTypingScheduler = REAL_TIMER
): SearchTypingSink {
  let generation = 0;
  let queued = '';
  let handle: unknown = null;
  let requests = 0;

  const dropTimer = (): void => {
    if (handle === null) return;
    timer.clear(handle);
    handle = null;
  };

  const askNow = (text: string): void => {
    dropTimer();
    if (text === '') return; // an empty query is not a request
    requests++;
    sink.ask(text);
  };

  const schedule = (): void => {
    handle = timer.set(
      () => {
        handle = null;
        const q = queued;
        queued = '';
        if (q === '') return;
        requests++;
        sink.ask(q);
      },
      SEARCH_TYPING_DEBOUNCE_MS
    );
  };

  return {
    key: (raw: string) => {
      const text = String(raw ?? '').trim();
      // The text the user has now put in the box is not the text an answer
      // already on its way was asked for, so that answer is stale.
      generation++;
      queued = text;
      dropTimer();
      schedule();
    },
    flush: (raw: string) => {
      const text = String(raw ?? '').trim();
      generation++;
      queued = '';
      askNow(text);
    },
    invalidate: () => {
      generation++;
    },
    beginRequest: () => {
      generation++;
      return generation;
    },
    isCurrent: (token: number) => token === generation,
    pending: () => queued,
    counts: {
      get requests(): number {
        return requests;
      }
    }
  };
}
