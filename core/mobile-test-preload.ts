/**
 * Test-only preload for the mobile harness hidden window.
 *
 * The hidden window runs with contextIsolation: false, so this preload runs
 * in the page's MAIN world BEFORE any page script. That matters: the remote
 * bridge (ui/remote/bridge.ts) captures `globalThis.fetch` at module scope,
 * so a wrapper injected after boot could never see its calls. Here we wrap
 * fetch first; the bridge then captures the wrapped function.
 *
 * Every /api/invoke call is recorded on window.__mobileTestCalls as
 * { url, status, denied, failed, error }. The driver scopes the log to a
 * page via window.__mobileTestMark (see the PROBE in mobile-test.ts).
 *
 *   `denied` — the dispatcher's generic policy error ("Channel is not
 *     available for remote use."). This is the ONLY thing the harness treats
 *     as a failure: the phone UI called a channel the remote policy denies.
 *   `failed` — any other non-ok answer (the dispatcher's "Handler failed."
 *     for a handler that ran but errored, or a transport-level fetch
 *     failure). These are environmental (e.g. the AniList/MAL feed is
 *     unreachable in this sandbox) and are recorded but NOT treated as a
 *     phone-UI defect.
 *
 * This file is loaded ONLY by the harness window — never by the app itself.
 */

interface MobileTestCall {
  url: string;
  /** Channel name parsed from the invoke body (test-only logging). */
  ch?: string;
  status: number;
  denied: boolean;
  failed: boolean;
  error?: string;
}

/** The dispatcher's single generic error for denied/unknown channels. */
const DENIED_MESSAGE = 'Channel is not available for remote use.';

interface ResponseLike {
  status: number;
  clone(): ResponseLike;
  json(): Promise<unknown>;
}

interface MobileWindow {
  fetch: (input: unknown, init?: unknown) => Promise<ResponseLike>;
  /** anime:stream invoke results (the issued stream URLs). */
  __mobileTestStreams?: Array<{
    url: string;
    type?: unknown;
    resolved?: unknown;
  }>;
  /** /proxy/ playback requests (hls.js uses XHR, not fetch). */
  __mobileTestProxy?: Array<{ u: string; s: number; b?: string }>;
  [key: string]: unknown;
}

declare const window: MobileWindow;

const calls: MobileTestCall[] = [];
window.__mobileTestCalls = calls;

// Chromium reports canPlayType('application/vnd.apple.mpegurl') as
// 'probably' but cannot actually play HLS on Linux, while a real phone
// (WebKit) can. The player view picks the native <video src> path on that
// report, so in this Chromium test window the resolved hls stream would
// never reach hls.js/MSE. Force the MSE path (the code a non-native
// phone browser takes) by answering '' for mpegurl; the original answer
// is kept on window.__mobileTestCanPlayHls for the diagnostics.
interface VideoLike {
  canPlayType(type: string): string;
}
const VideoCtor = (globalThis as unknown as {
  HTMLVideoElement: new () => VideoLike;
}).HTMLVideoElement;
const origCanPlayType = (VideoCtor.prototype as unknown as {
  canPlayType: (type: string) => string;
}).canPlayType;
(VideoCtor.prototype as unknown as { canPlayType: unknown }).canPlayType =
  function (this: VideoLike, type: string): string {
    if (typeof type === 'string' && type.toLowerCase().indexOf('mpegurl') !== -1) {
      try {
        (window as MobileWindow).__mobileTestCanPlayHls = origCanPlayType.call(
          this,
          type
        );
      } catch {
        /* not a real video element yet; the probe only wants the answer */
      }
      return '';
    }
    return origCanPlayType.call(this, type);
  };

// hls.js loads playlists/keys/segments via XMLHttpRequest, which the fetch
// wrapper above never sees. Record those too (path + status only) so the
// resolver phase can read what the signed proxy answered.
const proxyHits: Array<{ u: string; s: number; b?: string }> = [];
window.__mobileTestProxy = proxyHits;
interface XhrLike {
  addEventListener(type: string, fn: () => void): void;
  status: number;
  responseText?: string;
  getResponseHeader(name: string): string | null;
}
const XhrCtor = (globalThis as unknown as { XMLHttpRequest: new () => XhrLike }).XMLHttpRequest;
const origXhrOpen = (XhrCtor.prototype as unknown as {
  open: (method: string, url: string | URL, ...rest: unknown[]) => void;
}).open;
(XhrCtor.prototype as unknown as { open: unknown }).open = function (
  this: XhrLike,
  method: string,
  url: string | URL,
  ...rest: unknown[]
): void {
  const u = String(url);
  this.addEventListener('loadend', () => {
    let b = '';
    try {
      // Playlist bodies only (never media): keeps the rewrite verifiable.
      const ct = this.getResponseHeader('Content-Type') || '';
      if (ct.indexOf('mpegurl') !== -1 || ct.indexOf('x-mpegurl') !== -1) {
        b = String(this.responseText || '').slice(0, 300);
      }
    } catch {
      b = '';
    }
    proxyHits.push({ u: u.slice(0, 120), s: this.status, b });
    if (proxyHits.length > 60) proxyHits.shift();
  });
  return (origXhrOpen as unknown as (
    ...args: unknown[]
  ) => void).apply(this, [method, url, ...rest]);
};

const origFetch = window.fetch.bind(window);

// Invokes that have not answered yet (channel and start time), so a case
// that waits on a slow answer can name what the page's connections are
// busy with.
const inflight = new Map<number, { ch: string; t0: number }>();
let inflightSeq = 0;
window.__mobileTestInflight = (): string =>
  [...inflight.values()].map((c) => `${c.ch || '?'}:${Date.now() - c.t0}ms`).join(' ');

window.fetch = async function (
  input: unknown,
  init?: unknown
): Promise<ResponseLike> {
  let url = '';
  try {
    if (typeof input === 'string') url = input;
    else if (input && typeof (input as { url?: unknown }).url === 'string') {
      url = (input as { url: string }).url;
    }
  } catch {
    url = String(input);
  }
  // The channel name (from the invoke body) makes denied entries in the
  // result JSON actionable: they name the exact channel to stop calling.
  let ch = '';
  try {
    const body = (init as { body?: unknown } | undefined)?.body;
    if (typeof body === 'string') {
      const parsed = JSON.parse(body) as { channel?: unknown };
      if (parsed && typeof parsed.channel === 'string') ch = parsed.channel;
    }
  } catch {
    /* non-JSON body; channel stays '' */
  }
  let res: ResponseLike;
  const seq = ++inflightSeq;
  inflight.set(seq, { ch: ch || url.split('?')[0].slice(-40), t0: Date.now() });
  try {
    res = await origFetch(input, init);
    inflight.delete(seq);
  } catch (e) {
    inflight.delete(seq);
    // The request itself never got an answer (network down / socket reset):
    // a failed invoke, not a denial.
    calls.push({
      url,
      ch,
      status: 0,
      denied: false,
      failed: true,
      error: e instanceof Error ? e.message : String(e)
    });
    throw e;
  }
  let denied = false;
  let failed = false;
  let err: string | undefined;
  if (url.indexOf('/api/invoke') !== -1) {
    try {
      const body = (await res.clone().json()) as {
        ok?: boolean;
        result?: unknown;
        error?: { message?: unknown } | string;
      };
      if (body && body.ok === false) {
        failed = true;
        const msg =
          typeof body.error === 'string'
            ? body.error
            : body.error && typeof body.error.message === 'string'
              ? body.error.message
              : 'invoke failed';
        err = msg;
        // Only the policy denial is a harness failure. A handler that ran
        // but threw (dispatcher's "Handler failed.") is a failed invoke on
        // an ALLOWED channel — recorded for the log, not a policy breach.
        denied = msg === DENIED_MESSAGE;
      } else if (body && body.ok === true && ch === 'anime:stream') {
        // record the issued stream (the resolved hls stream's
        // URL is a /proxy/ path the resolver session serves).
        const r = body.result as { url?: unknown; type?: unknown; resolved?: unknown };
        if (r && typeof r.url === 'string') {
          const arr = (window.__mobileTestStreams ??= []);
          arr.push({ url: r.url, type: r.type, resolved: r.resolved });
        }
      }
    } catch {
      /* non-JSON body (e.g. 401 HTML); the status is recorded anyway */
    }
  }
  calls.push({ url, ch, status: res.status, denied, failed, error: err });
  return res;
};
