/**
 * App events. ONE emit path for the events the main process
 * pushes to the UI: every desktop BrowserWindow, plus the remote event stream
 * (SSE) registered via addRemoteEventSink.
 *
 * Replace the direct webContents.send calls with emitEvent so remote clients
 * receive the same events (tray-only events are desktopOnly).
 */
import { BrowserWindow } from 'electron';

export interface EventOptions {
  /** Tray-only events never cross the network. */
  desktopOnly?: boolean;
}

export type RemoteEventSink = (channel: string, payload: unknown) => void;

const remoteSinks: RemoteEventSink[] = [];

/** Register a sink for remote event delivery; returns an unsubscribe fn. */
export function addRemoteEventSink(sink: RemoteEventSink): () => void {
  remoteSinks.push(sink);
  return () => {
    const i = remoteSinks.indexOf(sink);
    if (i >= 0) remoteSinks.splice(i, 1);
  };
}

/**
 * Live desktop windows. Empty outside Electron (plain Node tests import this
 * module for emitEvent/addRemoteEventSink without the Electron runtime).
 */
function desktopWindows(): Array<{
  isDestroyed(): boolean;
  webContents: { send(channel: string, payload: unknown): void };
}> {
  try {
    if (typeof BrowserWindow?.getAllWindows === 'function') {
      return BrowserWindow.getAllWindows();
    }
  } catch {
    // fall through: no windows
  }
  return [];
}

/**
 * Send an event to every live desktop window and (unless desktopOnly) to
 * every remote event sink. Sinks are best-effort: their errors never break
 * desktop delivery.
 */
export function emitEvent(
  channel: string,
  payload: unknown,
  opts: EventOptions = {}
): void {
  for (const w of desktopWindows()) {
    try {
      if (!w.isDestroyed()) w.webContents.send(channel, payload);
    } catch {
      // a dead window never breaks event delivery
    }
  }
  if (!opts.desktopOnly) {
    for (const sink of remoteSinks) {
      try {
        sink(channel, payload);
      } catch {
        // remote sink errors never affect desktop events
      }
    }
  }
}
