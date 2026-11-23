/**
 * IPC logging wrapper. One helper wraps every ipcMain.handle:
 * logs channel, duration, ok/error, a redacted argument summary (truncated
 * to 200 chars) and warns when a call takes longer than slowMs (2 s).
 */
import type { Logger } from './logger';
import { trackHandler } from '../ipc-registry';

export interface IpcHandler {
  (event: unknown, ...args: unknown[]): unknown;
}

export interface IpcMainLike {
  handle(channel: string, fn: IpcHandler): void;
}

const SUMMARY_MAX = 200;

/** JSON-serialise, redact and truncate the argument list. */
export function summarizeArgs(
  args: unknown[],
  redact: (s: string) => string
): string {
  let s: string;
  try {
    s = JSON.stringify(args);
  } catch {
    s = String(args);
  }
  s = redact(s);
  return s.length > SUMMARY_MAX ? s.slice(0, SUMMARY_MAX) + '…' : s;
}

export function loggedHandler(
  log: Logger,
  channel: string,
  fn: IpcHandler,
  slowMs: number = 2000
): IpcHandler {
  return async (event: unknown, ...args: unknown[]): Promise<unknown> => {
    const summary = summarizeArgs(args, (s) => log.redactText(s));
    const t0 = Date.now();
    try {
      const result = await fn(event, ...args);
      const ms = Date.now() - t0;
      if (ms > slowMs) {
        log.warn('ipc', `slow ipc ${channel} took ${ms} ms`, {
          channel,
          ms,
          args: summary
        });
      } else {
        log.debug('ipc', `ipc ${channel} ok (${ms} ms)`, {
          channel,
          ms,
          args: summary
        });
      }
      return result;
    } catch (e) {
      const ms = Date.now() - t0;
      log.error(
        'ipc',
        `ipc ${channel} failed after ${ms} ms: ${
          e instanceof Error ? e.message : String(e)
        }`,
        {
          channel,
          ms,
          args: summary,
          stack: e instanceof Error ? e.stack : undefined
        }
      );
      throw e;
    }
  };
}

/**
 * Wrap ipcMain.handle once so every handler registered afterwards is
 * logged. Call before registerIpc().
 */
/** told after a handler succeeded (channel and its arguments). */
type IpcDoneListener = (channel: string, args: unknown[]) => void;
const doneListeners: IpcDoneListener[] = [];

export function addIpcDoneListener(fn: IpcDoneListener): void {
  doneListeners.push(fn);
}

export function patchIpcMain(
  log: Logger,
  ipcMain: IpcMainLike,
  slowMs: number = 2000
): void {
  const orig = ipcMain.handle;
  ipcMain.handle = (channel: string, fn: IpcHandler): void => {
    const logged = loggedHandler(log, channel, fn, slowMs);
    const wrapped: IpcHandler = async (...a: Parameters<IpcHandler>) => {
      const out = await logged(...a);
      if (doneListeners.length > 0) {
        const args = (a as unknown[]).slice(1);
        for (const l of doneListeners) {
          try {
            l(channel, args);
          } catch {
            /* a listener never breaks the call */
          }
        }
      }
      return out;
    };
    // record every handler for the remote dispatcher.
    trackHandler(channel, wrapped);
    orig.call(ipcMain, channel, wrapped);
  };
}
