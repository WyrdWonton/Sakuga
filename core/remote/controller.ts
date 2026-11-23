/**
 * Remote access controller. Start when enabled, stop when
 * disabled, restart when the port or mode changes. Errors are surfaced via
 * the status callback, never thrown into the app.
 *
 * - lifecycle hardening. Two real races lived here:
 *
 * 1. `sync()` fired `stop()` and `start()` without awaiting either. Changing
 *    the port (or mode) twice in quick succession could reach `listen()` while
 *    the previous socket was still closing -> EADDRINUSE, and the Settings
 *    panel then said "not running" with no retry, for as long as the user left
 *    the app open.
 * 2. A failed `listen()` was never retried. Anything transient (a restarting
 *    tailscale serve, another process briefly holding the port, a resume from
 *    sleep) left remote access dead until the app was restarted.
 *
 * Fix: one serialized operation queue (every start/stop/sync is chained, so a
 * stop is always fully finished before the next start), plus bounded retries
 * for a busy port. Nothing here changes the security model: the same address,
 * Host and rate checks run in RemoteServer either way.
 */
import type { SettingsData } from '../../shared/ipc';
import type { RawRejection } from './diagnostics';
import { clampRemotePort, remoteModeOf } from '../../shared/remote';
import { RemoteServer, type RemoteServerDeps, type RemoteStatus } from './server';

/** How long to wait before retrying a port that was busy. */
const DEFAULT_RETRY_DELAYS = [1000, 2000, 4000];

/** Does this listen() error look worth retrying? */
export function isRetriableListenError(status: RemoteStatus): boolean {
  if (status.running || !status.error) return false;
  return /already in use|EADDRINUSE/i.test(status.error);
}

export interface RemoteAccessOptions {
  /** Injectable for tests: backoff schedule after a busy port. */
  retryDelaysMs?: number[];
  /** Injectable sleep for tests (defaults to a real timer). */
  sleep?: (ms: number) => Promise<void>;
}

export class RemoteAccess {
  private server: RemoteServer | null = null;
  private lastKey = 'off';
  private statusCb: (s: RemoteStatus) => void;
  /** 5b: every lifecycle change runs strictly after the previous one. */
  private queue: Promise<void> = Promise.resolve();
  private readonly retryDelays: number[];
  private readonly sleep: (ms: number) => Promise<void>;
  /** Bumped by every queued op so a superseded start can give up. */
  private opSeq = 0;

  constructor(
    private readonly deps: RemoteServerDeps,
    onStatus: (s: RemoteStatus) => void,
    opts: RemoteAccessOptions = {}
  ) {
    this.statusCb = onStatus;
    this.retryDelays = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS;
    this.sleep =
      opts.sleep ??
      ((ms: number) => new Promise<void>((r) => setTimeout(r, ms) as unknown as void));
  }

  /**
   * Settings changed: start / stop / restart. The decision is taken inside the
   * queue (not before it), because by the time an earlier stop has finished the
   * newest settings are what must be applied, not the ones that triggered this
   * call.
   */
  sync(settings: SettingsData): void {
    this.enqueue(() => this.apply(settings));
  }

  private enqueue(op: () => Promise<void>): void {
    this.opSeq++;
    const seq = this.opSeq;
    this.queue = this.queue.then(async () => {
      // A newer setting change superseded this one before it ever ran.
      if (seq !== this.opSeq) return;
      try {
        await op();
      } catch (e) {
        // The controller must never throw into the app's settings path.
        this.deps.logger.error(
          'remote',
          'lifecycle error: ' + (e instanceof Error ? e.message : String(e))
        );
      }
    });
  }

  private async apply(settings: SettingsData): Promise<void> {
    const enabled = settings.remoteEnabled === true;
    const port = clampRemotePort(settings.remotePort);
    const mode = remoteModeOf(settings.remoteMode);
    const key = enabled ? `${port}|${mode}` : 'off';
    if (this.server && key === 'off') {
      await this.server.stop();
      this.server = null;
      this.lastKey = key;
      this.statusCb({ running: false, port: 0, error: null });
      return;
    }
    if (this.server && key === this.lastKey) return;
    if (this.server) {
      // port or mode changed: fully closed before the next listen()
      await this.server.stop();
      this.server = null;
    }
    if (enabled) await this.startWithRetry(port);
    this.lastKey = key;
  }

  /** listen(), retried on a busy port, with the final state reported once. */
  private async startWithRetry(port: number): Promise<void> {
    const attempts = this.retryDelays.length + 1;
    for (let i = 0; i < attempts; i++) {
      const srv = new RemoteServer(this.deps);
      this.server = srv;
      await srv.start(port);
      const st = srv.currentStatus;
      if (st.running) {
        if (i > 0) {
          this.deps.logger.info('remote', `listening on port ${port} after ${i} retry(ies)`);
        }
        this.statusCb(st);
        return;
      }
      if (!isRetriableListenError(st) || i === attempts - 1) {
        this.deps.logger.error(
          'remote',
          `remote access not running: ${st.error ?? 'unknown error'}`
        );
        this.statusCb(st);
        return;
      }
      const wait = this.retryDelays[i];
      this.deps.logger.warn(
        'remote',
        `port ${port} busy (${st.error}); retry ${i + 1}/${this.retryDelays.length} in ${wait}ms`
      );
      await this.sleep(wait);
    }
  }

  status(): RemoteStatus {
    return this.server?.currentStatus ?? { running: false, port: 0, error: null };
  }

  /** Step 3d: open connections for the Settings panel indicator. */
  connected(): number {
    return this.server?.connected() ?? 0;
  }

  stop(): void {
    this.enqueue(async () => {
      if (this.server) {
        await this.server.stop();
        this.server = null;
        this.lastKey = 'off';
        this.statusCb({ running: false, port: 0, error: null });
      }
    });
  }

  /** Step 3c: recent rejections for diagnostics (masked at the boundary). */
  rejections(): RawRejection[] {
    return this.server?.rejections.recent() ?? [];
  }

  /** Test/debug helper: wait until every queued lifecycle op has settled. */
  async drained(): Promise<void> {
    await this.queue;
  }
}
