/**
 * Handler registry. Every ipcMain.handle registration is
 * recorded in a Map<channel, handler> so the remote server dispatches to the
 * SAME handlers the desktop uses — one set of handlers, two transports.
 */
import type { IpcHandler } from './log/ipc-log';

const handlers = new Map<string, IpcHandler>();

/** Record a handler at registration time (called by patchIpcMain). */
export function trackHandler(channel: string, fn: IpcHandler): void {
  handlers.set(channel, fn);
}

/** All registered invoke handlers (channel -> handler). */
export function getHandlerMap(): ReadonlyMap<string, IpcHandler> {
  return handlers;
}

/** Test helper: drop all recorded handlers. */
export function clearHandlerMap(): void {
  handlers.clear();
}
