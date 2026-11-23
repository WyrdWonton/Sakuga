/**
 * Remote browser bridge.
 *
 * Implements the same `window.sakuga` surface as the Electron preload, but
 * over HTTP: plain invoke methods go to POST /api/invoke, event
 * subscriptions ride the multiplexed SSE stream at /api/events. The method
 * NAMES come from shared/bridge-channels.ts so the desktop and remote
 * bridges can never drift (the test asserts both expose the same names).
 *
 * DOM-free on purpose: fetch and EventSource are injected so the bridge is
 * unit-testable in plain Node against a fake server. The boot script
 * (ui/remote/boot.ts) is the only piece that touches the page.
 */
import {
  BRIDGE_EVENTS,
  BRIDGE_INVOKE_SPECIAL,
  buildPlainInvokeMethods
} from '../../shared/bridge-channels';

export type RemoteBridgeState = 'connecting' | 'online' | 'offline';

export interface RemoteBridgeOptions {
  /** fetch implementation (defaults to globalThis.fetch). */
  fetchImpl?: typeof fetch;
  /** EventSource implementation (defaults to globalThis.EventSource). */
  EventSourceImpl?: typeof EventSource;
  /** Base URL for the API; '' (same origin) by default. */
  baseUrl?: string;
  /** Fired on every connection-state change (drives the offline banner). */
  onStateChange?: (state: RemoteBridgeState) => void;
  /** Fired once when a protected call answers 401 (show the pairing page). */
  onUnauthenticated?: () => void;
  /**
   * 2e: called for 'download' channel results; turns the {filename, mime,
   * content} payload into a real browser download.
   */
  download?: (filename: string, mime: string, content: string) => void;
  /** 2e: opens an https URL in a new tab (remote stand-in for openExternal). */
  openWindow?: (url: string) => void;
  minReconnectMs?: number;
  maxReconnectMs?: number;
  /**
 * a connection that goes quiet is treated as dead. A phone behind
   * `tailscale serve` (or any idle-happy proxy) can lose the SSE stream with no
   * error event at all - EventSource just stops firing messages - which is the
   * "page loads and then does nothing" report. The watchdog reconnects after
   * this much silence with no traffic (default 45 s; the server heartbeats every
   * 15 s, so three missed heartbeats).
   */
  silenceLimitMs?: number;
  /** Watchdog poll interval (default 10 s). */
  watchdogMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
  /** 3d: receives a function that force-reconnects the stream at once. */
  registerRetry?: (fn: () => void) => void;
}

interface InvokeBody {
  ok: boolean;
  result?: unknown;
  error?: { message: string } | string;
}

/**
 * 2e: channels whose remote results are {filename, mime, content} downloads.
 * Must mirror the 'download' rows in core/remote/policy.ts.
 */
const DOWNLOAD_CHANNELS = new Set([
  'mal:export',
  'backup:export',
  'diagnostics:save-report'
]);

interface DownloadPayload {
  filename: string;
  mime: string;
  content: string;
}

function asDownload(x: unknown): DownloadPayload | null {
  if (!x || typeof x !== 'object') return null;
  const d = x as Partial<DownloadPayload>;
  if (
    typeof d.filename === 'string' &&
    typeof d.mime === 'string' &&
    typeof d.content === 'string'
  ) {
    return d as DownloadPayload;
  }
  return null;
}

export function createRemoteBridge(opts: RemoteBridgeOptions = {}): Record<
  string,
  unknown
> {
  const fetchImpl =
    opts.fetchImpl ?? (globalThis.fetch.bind(globalThis) as typeof fetch);
  const EventSourceImpl =
    opts.EventSourceImpl ??
    (globalThis.EventSource as unknown as typeof EventSource);
  const base = (opts.baseUrl ?? '').replace(/\/+$/, '');
  const minReconnect = opts.minReconnectMs ?? 500;
  const maxReconnect = opts.maxReconnectMs ?? 15_000;
  const silenceLimit = opts.silenceLimitMs ?? 45_000;
  const watchdogMs = opts.watchdogMs ?? 10_000;
  const now = opts.now ?? (() => Date.now());

  let state: RemoteBridgeState = 'connecting';
  let unauthFired = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectDelay = minReconnect;
  let stream: { close(): void } | null = null;
  /** 5b: timestamp of the last open/message on the current stream. */
  let lastTrafficAt = now();
  let watchdog: ReturnType<typeof setInterval> | null = null;

  const listeners = new Map<string, Set<(payload: unknown) => void>>();

  function setState(next: RemoteBridgeState): void {
    if (next === state) return;
    state = next;
    try {
      opts.onStateChange?.(next);
    } catch {
      /* listener errors must not kill the stream */
    }
  }

  function fireUnauthenticated(): void {
    if (unauthFired) return;
    unauthFired = true;
    try {
      opts.onUnauthenticated?.();
    } catch {
      /* ignore */
    }
  }

  /** One bridge call: POST /api/invoke {channel, args} -> handler result. */
  async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    // a 429 is transient. Wait for Retry-After (1 s default, 3 s
    // cap) and retry up to twice before surfacing an error.
    let res: Response | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetchImpl(base + '/api/invoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, args })
      });
      if (res.status !== 429 || attempt === 2) break;
      const ra = Number(res.headers?.get?.('Retry-After'));
      const waitMs = Math.min(3000, Math.max(250, (Number.isFinite(ra) ? ra : 1) * 1000));
      await new Promise((r) => setTimeout(r, waitMs));
    }
    if (!res) throw new Error('No response from server.');
    if (res.status === 401) {
      fireUnauthenticated();
      throw new Error('unauthenticated');
    }
    let body: InvokeBody;
    try {
      body = (await res.json()) as InvokeBody;
    } catch {
      throw new Error('Bad response from server.');
    }
    if (!res.ok || !body.ok) {
      const message =
        typeof body.error === 'string' ? body.error : body.error?.message;
      throw new Error(message ?? 'Remote call failed.');
    }
    // 2e: download channels — hand the content to the browser and return
    // the result without the (potentially large) content field.
    const dl = DOWNLOAD_CHANNELS.has(channel) ? asDownload(body.result) : null;
    if (dl) {
      try {
        opts.download?.(dl.filename, dl.mime, dl.content);
      } catch {
        /* best effort; the caller still gets a result */
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(
        body.result as Record<string, unknown>
      )) {
        if (k !== 'content') out[k] = v;
      }
      out.ok = true;
      out.filename = dl.filename;
      return out;
    }
    return body.result;
  }

  function subscribe(
    channel: string,
    cb: (payload: unknown) => void
  ): () => void {
    let set = listeners.get(channel);
    if (!set) {
      set = new Set();
      listeners.set(channel, set);
    }
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  }

  function dispatch(channel: string, payload: unknown): void {
    const set = listeners.get(channel);
    if (!set) return;
    for (const cb of [...set]) {
      try {
        cb(payload);
      } catch {
        /* one bad listener must not break the others */
      }
    }
  }

  function openStream(): void {
    try {
      stream?.close();
    } catch {
      /* ignore */
    }
    setState('connecting');
    let es: {
      close(): void;
      onopen: (() => void) | null;
      onmessage: ((e: { data: string }) => void) | null;
      onerror: (() => void) | null;
    };
    try {
      es = new EventSourceImpl(base + '/api/events') as typeof es;
    } catch {
      setState('offline');
      scheduleReconnect();
      return;
    }
    stream = es;
    es.onopen = () => {
      reconnectDelay = minReconnect;
      lastTrafficAt = now();
      startWatchdog();
      setState('online');
    };
    es.onmessage = (e) => {
      lastTrafficAt = now();
      try {
        const data = JSON.parse(e.data) as {
          channel: string;
          payload: unknown;
        };
        dispatch(data.channel, data.payload);
      } catch {
        /* malformed frame: skip */
      }
    };
    es.onerror = () => {
      try {
        es.close();
      } catch {
        /* ignore */
      }
      if (stream === es) stream = null;
      setState('offline');
      scheduleReconnect();
    };
  }

  /**
   * 5b: silence watchdog. Checks at most once per interval, reconnects once,
   * and never fires while a reconnect is already pending.
   */
  function startWatchdog(): void {
    if (watchdog) return;
    watchdog = setInterval(() => {
      if (state !== 'online') return;
      if (reconnectTimer) return;
      if (now() - lastTrafficAt < silenceLimit) return;
      try {
        stream?.close();
      } catch {
        /* ignore */
      }
      stream = null;
      scheduleReconnect();
    }, watchdogMs);
    (watchdog as unknown as { unref?: () => void }).unref?.();
  }

  function scheduleReconnect(): void {
    if (reconnectTimer) return;
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, maxReconnect);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openStream();
    }, delay);
  }

  /** 3d: cancel any pending backoff and open a fresh stream right now. */
  function forceReconnect(): void {
    lastTrafficAt = now();
    startWatchdog();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectDelay = minReconnect;
    openStream();
  }

  const api: Record<string, unknown> = {
    // Plain invoke methods, built from the single source of truth.
    ...buildPlainInvokeMethods((channel, ...args) => invoke(channel, ...args)),
    // Special invokes: per-bridge arg wrapping / return remap.
    coverUrl: (url: string) =>
      invoke(BRIDGE_INVOKE_SPECIAL.coverUrl, url).then((u) =>
        typeof u === 'string'
          ? u.replace(/^covercache:\/\//, '/cover/').replace(/^mangacache:\/\//, '/mcache/').replace(/^sakugalocal:\/\/media\//, '/local/')
          : u
      ),
    malConfirm: (libraryId: number, malId: number) =>
      invoke(BRIDGE_INVOKE_SPECIAL.malConfirm, { libraryId, malId }),
    malExport: (
      includeStatuses: string[],
      updateExisting: boolean,
      includeExtras: boolean,
      media?: 'anime' | 'manga'
    ) =>
      invoke(BRIDGE_INVOKE_SPECIAL.malExport, {
        includeStatuses,
        updateExisting,
        includeExtras,
        media
      }),
    backupImportApply: (mode: string, path: string, content?: string) =>
      invoke(BRIDGE_INVOKE_SPECIAL.backupImportApply, { mode, path, content }),
    // 2e: remote stand-in for the denied openExternal channel — the browser
    // opens https links itself; everything else is refused (mirrors the
    // desktop https-only rule).
    openExternal: (url: string) => {
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        return;
      }
      if (u.protocol !== 'https:') return;
      opts.openWindow?.(u.toString());
    },
    // Logging: renderer logs are not forwarded to the main log remotely.
    log: () => {
      /* no-op on the remote bridge */
    },
    // Synchronous boot-theme property; the remote has no main-process theme.
    bootTheme: null
  };

  // Event-subscription methods over the multiplexed SSE stream.
  for (const [name, channel] of Object.entries(BRIDGE_EVENTS)) {
    api[name] = (cb: (payload: unknown) => void) => subscribe(channel, cb);
  }

  // Start the event stream (connects async; state drives the offline banner).
  openStream();

  // 3d: hand the caller a function that force-reconnects the stream at once
  // (offline banner Retry button). Deliberately NOT part of the bridge API
  // surface, so the name-parity contract is unaffected.
  try {
    opts.registerRetry?.(forceReconnect);
  } catch {
    /* a bad listener must not break boot */
  }

  return api;
}
