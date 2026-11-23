/**
 * Session webRequest dispatcher.
 *
 * Electron keeps only ONE listener per webRequest event per session — a
 * second registration replaces the first. This module is therefore the ONLY
 * place that calls session.webRequest.onBeforeRequest / onBeforeSendHeaders /
 * onHeadersReceived. Feature modules register named handlers with a
 * SessionHooks instance; the dispatcher runs them in registration order:
 *
 * - beforeRequest: the first handler returning { cancel } or { redirectURL }
 *   wins; later handlers are not consulted for that request.
 * - beforeSendHeaders: every handler runs in order. `set`/`removeHeaders` are
 *   applied to a COPY of the request's headers (later handlers win per name);
 *   the legacy `requestHeaders` map still replaces the whole set when it is
 *   the only thing a handler returned - see BeforeSendMutation below.
 * - onHeadersReceived: every handler runs in order; their responseHeaders are
 *   merged (later handlers override earlier ones); a handler may clear the
 *   response headers by returning { responseHeaders: null }.
 *
 * A handler that throws is reported via onError and skipped — it must never
 * break the network pipeline.
 *
 * The run* functions are pure and unit tested in tests/session-hooks.test.ts;
 * only attach() touches electron.
 */
import type {
  OnBeforeRequestListenerDetails,
  OnBeforeSendHeadersListenerDetails,
  OnHeadersReceivedListenerDetails,
  Session
} from 'electron';

export interface HookRequestDetails {
  id: number;
  url: string;
  method: string;
  resourceType: string;
  referrer: string;
}

export interface HookBeforeSendDetails extends HookRequestDetails {
  requestHeaders: Record<string, string>;
}

export interface HookHeadersReceivedDetails extends HookRequestDetails {
  statusLine: string;
  statusCode: number;
  responseHeaders?: Record<string, string[]>;
}

export type BeforeRequestDecision = { cancel?: boolean; redirectURL?: string } | undefined;

/**
 * beforeSendHeaders mutations.
 *
 * Electron replaces the ENTIRE outgoing header set with whatever map the
 * listener returns, so a partial map silently deletes every header it does
 * not repeat. That is why deleting one header gets its own explicit keys:
 *
 * - `removeHeaders` / `set` work on a COPY of the incoming header set, so
 *   they cannot lose headers by accident. This is what new code should use.
 * - `requestHeaders` is the original full-map replacement (kept so existing
 *   behaviour and tests stay honest; no handler in this app uses it).
 *
 * Precedence, all in registration order:
 * - if no handler asks for `set`/`removeHeaders`, the legacy merged map is
 *   returned exactly as before (replacement semantics);
 * - as soon as one handler does, the base becomes a copy of the incoming
 *   headers and every mutation is applied onto it, with legacy maps acting
 *   as per-name overrides on top (safer: nothing disappears);
 * - within one handler, `removeHeaders` is applied after `set`, so removal
 *   wins for the same header name (same rule as core/media-headers.ts).
 */
export interface BeforeSendMutation {
  /** legacy: full-map replacement of the outgoing header set */
  requestHeaders?: Record<string, string>;
  /** override single headers on a copy of the incoming set */
  set?: Record<string, string>;
  /** delete headers, case-insensitive */
  removeHeaders?: string[];
}
export type BeforeSendDecision = BeforeSendMutation | undefined;
export type HeadersReceivedDecision = { responseHeaders?: Record<string, string[]> | null } | undefined;

export interface RequestHandler {
  name: string;
  beforeRequest?: (details: HookRequestDetails) => BeforeRequestDecision;
  beforeSendHeaders?: (details: HookBeforeSendDetails) => BeforeSendDecision;
  onHeadersReceived?: (details: HookHeadersReceivedDetails) => HeadersReceivedDecision;
}

export type HookOnError = (handlerName: string, err: unknown) => void;

/** First handler decision with cancel or redirectURL wins. */
export function runBeforeRequest(
  handlers: RequestHandler[],
  details: HookRequestDetails,
  onError?: HookOnError
): BeforeRequestDecision {
  for (const h of handlers) {
    if (!h.beforeRequest) continue;
    let d: BeforeRequestDecision;
    try {
      d = h.beforeRequest(details);
    } catch (e) {
      onError?.(h.name, e);
      continue;
    }
    if (d && (d.cancel || d.redirectURL)) return d;
  }
  return undefined;
}

/**
 * Delete header names from `target`, ignoring key casing. Non-string names are
 * ignored; deleting an absent header is a no-op.
 */
function dropHeadersCaseInsensitive(target: Record<string, string>, names: unknown): void {
  if (!Array.isArray(names)) return;
  for (const raw of names) {
    if (typeof raw !== 'string' || !raw) continue;
    const want = raw.toLowerCase();
    for (const key of Object.keys(target)) {
      if (key.toLowerCase() === want) delete target[key];
    }
  }
}

/**
 * Set a header, replacing an existing key of any casing so the same header can
 * never appear twice (Electron would otherwise send both).
 */
function setHeaderCaseInsensitive(target: Record<string, string>, name: string, value: string): void {
  const want = name.toLowerCase();
  for (const key of Object.keys(target)) {
    if (key.toLowerCase() === want && key !== name) delete target[key];
  }
  target[name] = value;
}

/**
 * All handlers run in order. `set`/`removeHeaders` apply to a copy of the
 * incoming headers (they cannot lose headers); the legacy `requestHeaders` map
 * keeps its replacement behaviour unless some handler asked for a copy.
 * See the BeforeSendMutation doc comment for the full precedence rules.
 */
export function runBeforeSendHeaders(
  handlers: RequestHandler[],
  details: HookBeforeSendDetails,
  onError?: HookOnError
): BeforeSendDecision {
  let legacy: Record<string, string> | undefined;
  let working: Record<string, string> | undefined;
  for (const h of handlers) {
    if (!h.beforeSendHeaders) continue;
    let d: BeforeSendDecision;
    try {
      d = h.beforeSendHeaders(details);
    } catch (e) {
      onError?.(h.name, e);
      continue;
    }
    if (!d) continue;
    if (d.requestHeaders && typeof d.requestHeaders === 'object') {
      legacy = { ...(legacy ?? {}), ...d.requestHeaders };
    }
    if (d.set || d.removeHeaders) {
      if (!working) working = { ...details.requestHeaders };
      if (d.set) {
        for (const [name, value] of Object.entries(d.set)) {
          if (typeof name !== 'string' || !name) continue;
          setHeaderCaseInsensitive(working, name, String(value));
        }
      }
      // removal after setting: remove wins for the same name
      dropHeadersCaseInsensitive(working, d.removeHeaders);
    }
  }
  if (working) {
    // A legacy full map still gets the last word per header name, but on top of
    // the incoming set - with a copy-based handler in play nothing is dropped.
    if (legacy) Object.assign(working, legacy);
    return { requestHeaders: working };
  }
  return legacy ? { requestHeaders: legacy } : undefined;
}

/**
 * All handlers run in order; responseHeaders merge, later handlers win.
 * { responseHeaders: null } clears the headers (a later handler may add
 * more; the final value is whatever the last merge produced).
 */
export function runOnHeadersReceived(
  handlers: RequestHandler[],
  details: HookHeadersReceivedDetails,
  onError?: HookOnError
): HeadersReceivedDecision {
  let merged: Record<string, string[]> | null | undefined; // undefined = untouched
  for (const h of handlers) {
    if (!h.onHeadersReceived) continue;
    let d: HeadersReceivedDecision;
    try {
      d = h.onHeadersReceived(details);
    } catch (e) {
      onError?.(h.name, e);
      continue;
    }
    if (!d) continue;
    if (d.responseHeaders === null) {
      merged = null;
    } else {
      merged = { ...(merged ?? {}), ...d.responseHeaders };
    }
  }
  return merged === undefined ? undefined : { responseHeaders: merged };
}

/**
 * Owns the single webRequest listeners for one or more sessions. Handlers
 * are registered once and shared; attach() is idempotent per session.
 */
export class SessionHooks {
  private handlers: RequestHandler[] = [];
  private attached: Set<object> = new Set();

  constructor(private onError?: HookOnError) {}

  /** Registration order is execution order. */
  register(handler: RequestHandler): void {
    this.handlers.push(handler);
  }

  registered(): string[] {
    return this.handlers.map((h) => h.name);
  }

  attach(session: Session): void {
    if (this.attached.has(session)) return;
    this.attached.add(session);
    const onError = this.onError;
    session.webRequest.onBeforeRequest((details: OnBeforeRequestListenerDetails, callback) => {
      const d = runBeforeRequest(this.handlers, details, onError);
      callback(d ?? {});
    });
    session.webRequest.onBeforeSendHeaders((details: OnBeforeSendHeadersListenerDetails, callback) => {
      const d = runBeforeSendHeaders(this.handlers, details, onError);
      callback(d ?? {});
    });
    session.webRequest.onHeadersReceived((details: OnHeadersReceivedListenerDetails, callback) => {
      const d = runOnHeadersReceived(this.handlers, details, onError);
      // Electron replaces the full response header set with the provided map:
      // an empty map therefore clears all headers (the dispatcher's null semantics).
      if (!d || d.responseHeaders === undefined) callback({});
      else if (d.responseHeaders === null) callback({ responseHeaders: {} });
      else callback({ responseHeaders: d.responseHeaders });
    });
  }
}
