/**
 * View lifecycle scope.
 *
 * The shell opens one scope per mounted view and disposes it before the next
 * route renders. Listeners registered through `scope.on(...)` are removed by
 * that dispose (they ride an AbortSignal), and async work can ask
 * `scope.alive()` before writing into DOM that may already be gone.
 *
 * Before this, views added window listeners that outlived them (Browse added a
 * `resize` listener per source row per visit and never removed one — ).
 */
export interface Scope {
  readonly signal: AbortSignal;
  alive(): boolean;
  on(
    target: EventTarget,
    type: string,
    fn: EventListenerOrEventListenerObject,
    opts?: AddEventListenerOptions
  ): void;
  /** Run `fn` when the scope is disposed (timers, observers…). */
  onDispose(fn: () => void): void;
  dispose(): void;
}

export function createScope(): Scope {
  const ctl = new AbortController();
  const cleanups: Array<() => void> = [];
  return {
    signal: ctl.signal,
    alive: () => !ctl.signal.aborted,
    on(target, type, fn, opts) {
      if (ctl.signal.aborted) return;
      target.addEventListener(type, fn, { ...opts, signal: ctl.signal });
    },
    onDispose(fn) {
      if (ctl.signal.aborted) fn();
      else cleanups.push(fn);
    },
    dispose() {
      if (ctl.signal.aborted) return;
      ctl.abort();
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch {
          /* a cleanup never blocks the next route */
        }
      }
    }
  };
}

let current: Scope = createScope();

/** The scope of the view that is mounted right now. */
export function viewScope(): Scope {
  return current;
}

/** Shell only: dispose the old view's scope and open a fresh one. */
export function nextViewScope(): Scope {
  current.dispose();
  current = createScope();
  return current;
}

/**
 * rAF-throttle a handler: at most one call per animation frame, with the
 * latest arguments. Used for resize/scroll work that measures layout.
 */
export function perFrame<A extends unknown[]>(fn: (...a: A) => void): (...a: A) => void {
  let queued = false;
  let last: A;
  const raf =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (cb: () => void) => setTimeout(cb, 16);
  return (...a: A) => {
    last = a;
    if (queued) return;
    queued = true;
    raf(() => {
      queued = false;
      fn(...last);
    });
  };
}
