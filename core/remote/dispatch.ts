/**
 * Remote dispatcher (used by the HTTP server in ).
 *
 * Runs a registered handler with a synthetic event object, enforcing the
 * channel policy and argument-size caps. Denied, unknown and unclassified
 * channels all return the SAME generic error (no channel-name leaks).
 * Errors never include stack traces.
 */
import type { IpcHandler } from '../log/ipc-log';
import { classify } from './policy';

export interface RemoteInvokeEvent {
  remote: true;
}

export type InvokeResult =
  | { ok: true; result: unknown }
  | { ok: false; error: { message: string } };

export interface DispatchOptions {
  /** Max total argument size in bytes for allow/download (default 2 MB). */
  maxArgBytes?: number;
  /** Max total argument size in bytes for upload channels (default 20 MB). */
  maxUploadArgBytes?: number;
}

const GENERIC_ERROR = 'Channel is not available for remote use.';

export function genericInvokeError(): { message: string } {
  return { message: GENERIC_ERROR };
}

function argBytes(args: unknown[]): number {
  let s: string;
  try {
    s = JSON.stringify(args);
  } catch {
    s = String(args);
  }
  return Buffer.byteLength(s, 'utf8');
}

/**
 * Dispatch { channel, args } to the registered handler.
 * The handler is awaited; its result wraps into { ok: true, result }.
 */
export async function dispatch(
  handlers: ReadonlyMap<string, IpcHandler>,
  channel: string,
  args: unknown[],
  opts: DispatchOptions = {}
): Promise<InvokeResult> {
  const cls = classify(channel);
  if (cls === undefined || cls === 'deny') {
    return { ok: false, error: genericInvokeError() };
  }
  const cap =
    cls === 'upload'
      ? (opts.maxUploadArgBytes ?? 20 * 1024 * 1024)
      : (opts.maxArgBytes ?? 2 * 1024 * 1024);
  const handler = handlers.get(channel);
  if (!handler) {
    return { ok: false, error: genericInvokeError() };
  }
  if (argBytes(args) > cap) {
    return { ok: false, error: genericInvokeError() };
  }
  const event: RemoteInvokeEvent = { remote: true };
  try {
    const result = await handler(event, ...args);
    return { ok: true, result };
  } catch (e) {
    // Never leak stack traces or internal detail to remote clients.
    return { ok: false, error: { message: 'Handler failed.' } };
  }
}
