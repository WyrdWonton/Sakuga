/**
 * Main-process offline watcher. Wraps the pure FailureCounter
 * from shared/offline.ts and reports state changes to subscribers; the
 * app pushes the state to the renderer over the 'net:degraded' IPC event.
 */
import {
  FailureCounter,
  OFFLINE_FAILURE_THRESHOLD,
  OFFLINE_FAILURE_WINDOW_MS
} from '../../shared/offline';

export type NetDegradedListener = (show: boolean) => void;

export class OfflineWatcher {
  private counter = new FailureCounter();
  private show = false;
  private listeners = new Set<NetDegradedListener>();

  /** Feed one HTTP transport outcome (success = any HTTP response). */
  record(ok: boolean): void {
    if (ok) this.counter.recordSuccess();
    else this.counter.recordFailure();
    const failures = this.counter.failuresInWindow(OFFLINE_FAILURE_WINDOW_MS);
    const next = failures >= OFFLINE_FAILURE_THRESHOLD;
    if (next !== this.show) {
      this.show = next;
      for (const l of this.listeners) {
        try {
          l(next);
        } catch {
          // A listener error must never break the network path.
        }
      }
    }
  }

  subscribe(l: NetDegradedListener): () => void {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  }
}
