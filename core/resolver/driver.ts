/**
 * Embed resolver — Electron driver.
 *
 * resolveEmbed() opens the URL returned by an extension's getStream() as a
 * TOP-LEVEL page in a hidden, locked-down BrowserWindow: dedicated in-memory
 * partition (sandbox on, contextIsolation on, no preload, muted, 1280x720,
 * never shown). The driver watches every request the page makes through a
 * dedicated SessionHooks dispatcher (capture handler first, then the shared
 * adblock handler) and captures the HLS playlist (or progressive video) the
 * player itself requests. The page does all decoding/deobfuscation in its
 * own JS — we only observe what it asks for and never touch the content.
 *
 * Hard limits the design notes design notes): no decrypting/deobfuscating, no captcha or
 * bot-check bypass (challenge pages abort to the iframe fallback), no Node
 * integration in the window, only extension getStream URLs are opened.
 *
 * Privacy: logs carry host + path only — never a full URL with a query
 * string, never cookies, never header values. Full URLs live in the result
 * and stay in-process.
 *
 * Concurrency: one resolution at a time per embed URL (in-flight dedupe),
 * at most 2 windows, extra requests wait in a queue (cap 8, beyond that
 * fail fast). Successes are cached 10 min (memory). Failures are remembered
 * per server for 6 h (memory + resolver_failures table) so a failing server
 * falls back to the iframe quickly; "Try again" clears it.
 */
import { BrowserWindow, session } from 'electron';
import type { Session } from 'electron';
import {
  SessionHooks,
  type HookBeforeSendDetails,
  type HookHeadersReceivedDetails,
  type HookRequestDetails,
  type RequestHandler
} from '../session-hooks';
import type { Adblock } from '../adblock';
import type { Logger } from '../log/logger';
import {
  classifyCandidate,
  hostPath,
  isChallengeText,
  isMasterPlaylist,
  isVideoCandidate,
  pickSubtitles,
  selectForwardHeaders,
  summarizeSeen,
  failureResult,
  successResult,
  type ResolveFailureReason,
  type ResolveResult,
  type SeenRequest
} from './capture';
import {
  clearResolverFailure,
  getResolverFailure,
  listResolverFailures as dbListResolverFailures,
  recordResolverFailure
} from '../../db/db';

export const RESOLVER_PARTITION_PREFIX = 'sakuga-resolver';
export const MAX_WINDOWS = 2;
export const MAX_QUEUE = 8;
export const CACHE_TTL_MS = 10 * 60 * 1000;
export const FAILURE_TTL_MS = 6 * 60 * 60 * 1000;
export const IDLE_CLEAR_MS = 60 * 60 * 1000;
export const MIN_TIMEOUT_MS = 5_000;
export const MAX_TIMEOUT_MS = 60_000;
export const DEFAULT_TIMEOUT_MS = 20_000;
/** Extra time to collect subtitle candidates after the playlist is seen. */
export const SUBTITLE_GRACE_MS = 1_000;
/** First simulated click happens this long after the embed starts loading. */
export const CLICK_AFTER_MS = 4_000;
export const MAX_CLICKS = 3;
export const CLICK_GAP_MS = 1_500;
/** Budget for the post-capture verification fetches. */
export const VERIFY_TIMEOUT_MS = 10_000;

export function clampTimeoutMs(v: number | null | undefined): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, n));
}

export interface ResolveOptions {
  /** Identity of the server for the 6-hour failure memory. */
  serverKey?: string | null;
  /** Referer the source site sends when it embeds this page. */
  referer?: string;
  /** Override the configured timeout (ms); clamped to 5000..60000. */
  timeoutMs?: number;
  /** Bypass the success cache and the failure memory (UI "Try again"). */
  force?: boolean;
  /**
 * key for external cancellation (client navigated away).
   * driver.cancel(key) aborts this run and destroys its window. Best effort:
   * deduped in-flight resolves share one window, so a cancel may abort a
 * run another client is waiting on.
   */
  cancelKey?: string;
}

import type {
  ResolverAttemptInfo,
  ResolverFailureInfo
} from '../../shared/ipc';

interface Deps {
  adblock: Adblock;
  logger: Logger;
  /** From settings; clamped to [MIN, MAX], default DEFAULT_TIMEOUT_MS. */
  timeoutMs?: () => number | undefined;
  /** fired after partition storage is cleared (idle or
   *  quit) so main can tear down the desktop loopback proxy listener —
   *  no resolved stream can play once its partition is gone. */
  onPartitionsCleared?: () => void;
}

interface CaptureStats {
  candidates: { hls: number; video: number; subtitle: number; other: number };
  chosenHost: string | null;
  chosenPath: string | null;
  via: 'session' | 'plain' | 'none';
  clicks: number;
  popupsBlocked: number;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    sleep(ms).then(() => {
      throw new Error(label + ' timed out after ' + ms + 'ms');
    })
  ]);
}

/** Error text safe for logs: net error codes kept, URLs stripped. */
function sanitizeError(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e);
  const m = s.match(/net::[A-Z_0-9]+/);
  if (m) return m[0];
  return s.replace(/https?:\/\/\S+/gi, '<url>').slice(0, 200);
}

const FAILURE_REASONS: ReadonlySet<string> = new Set([
  'timeout',
  'challenge',
  'no-stream',
  'error'
]);

/** Coerce a persisted failure reason (string in the DB) back into the closed type. */
function asFailureReason(v: string): ResolveFailureReason {
  return FAILURE_REASONS.has(v) ? (v as ResolveFailureReason) : 'error';
}

const CHALLENGE_JS =
  '(function(){ try { return (document.title || "") + "\\n" + (document.body ? document.body.innerText.slice(0, 400) : ""); } catch (e) { return ""; } })()';

export class ResolverDriver {
  private readonly inflight = new Map<string, Promise<ResolveResult>>();
  private readonly openWindows = new Set<BrowserWindow>();
  /** cancelKey -> abort fn (destroys the capture window). */
  private readonly cancels = new Map<string, () => void>();
  private readonly waiters: Array<(v: 'granted' | 'full') => void> = [];
  /** slots reserved by granted runs (window not yet created). */
  private reserved = 0;
  private readonly cache = new Map<string, { at: number; result: ResolveResult }>();
  private readonly failureMem = new Map<string, number>();
  private readonly attempts: ResolverAttemptInfo[] = [];
  private readonly partitions = new Set<string>();
  /** resolved media URL -> capture partition (proxy routing). */
  private readonly resolvedMedia = new Map<string, string>();
  private lastActivity = Date.now();
  private idleCleared = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private seq = 0;
  private stopping = false;

  constructor(private readonly deps: Deps) {
    this.idleTimer = setInterval(() => this.checkIdle(), 60_000);
    this.idleTimer.unref?.();
  }

  /**
   * Resolve an embed URL to a capturable stream. The embed URL must be one
   * returned by an extension's getStream() (the resolver never opens other
 * URLs). See ResolveOptions; the result is the ResolveResult.
   */
  async resolveEmbed(url: string, opts: ResolveOptions = {}): Promise<ResolveResult> {
    this.touchActivity();
    const hp = hostPath(url);
    if (!hp) return failureResult('error', 'invalid url');
    if (this.stopping) return failureResult('error', 'shutting down');
    const timeoutMs = clampTimeoutMs(opts.timeoutMs ?? this.deps.timeoutMs?.());
    const now = Date.now();

    if (!opts.force) {
      const hit = this.cache.get(url);
      if (hit && now - hit.at < CACHE_TTL_MS) {
        this.noteAttempt(hp, true, 'cached', 0);
        return hit.result;
      }
      const remembered = this.rememberedFailure(opts.serverKey ?? null);
      if (remembered) {
        const reason = asFailureReason(remembered.reason);
        this.noteAttempt(hp, false, reason, 0);
        return failureResult(reason, 'server failed recently (remembered)');
      }
    }
    const existing = this.inflight.get(url);
    if (existing) return existing;

    const promise = this.runResolve(url, opts, timeoutMs);
    this.inflight.set(url, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(url);
    }
  }

  /**
 * abort an in-flight resolve started with this cancelKey
   * (the client navigated away or pressed "use the player page"). The
   * capture window is destroyed and the run resolves with a failure; the
   * failure is NOT remembered against the server. No-op if not running.
   */
  /** a resolved stream failed to PLAY on the client (fatal
   * manifest/segment error twice). Remember the server as failing with the
   * same 6 h window as resolver failures so auto-resolve skips it. */
  markFailing(serverKey: string): void {
    this.rememberFailure(serverKey, 'error');
  }

  cancel(key: string): void {
    const fn = this.cancels.get(key);
    if (fn) fn();
  }

  /**
 * the capture partition that resolved this media URL
   * (null when unknown or the partition storage was already cleared). The
   * remote proxy routes the stream through that session (cookie jar + the
   * captured Referer/Origin/UA its webRequest handler injects).
   */
  partitionFor(url: string): string | null {
    return this.resolvedMedia.get(url) ?? null;
  }

  /** Clear the remembered failure for a server (UI "Try again"). */
  clearFailureMemory(serverKey: string): void {
    this.failureMem.delete(serverKey);
    try {
      clearResolverFailure(serverKey);
    } catch {
      /* db unavailable */
    }
  }

  /** All remembered failures still inside the 6-hour window (Settings list). */
  listFailureMemory(): ResolverFailureInfo[] {
    const now = Date.now();
    const rows: ResolverFailureInfo[] = [];
    try {
      const all = listResolverFailures();
      for (const r of all) if (now - r.failedAt < FAILURE_TTL_MS) rows.push(r);
    } catch {
      /* db unavailable */
    }
    for (const [serverKey, failedAt] of this.failureMem) {
      if (now - failedAt >= FAILURE_TTL_MS) continue;
      const hit = rows.find((r) => r.serverKey === serverKey);
      if (!hit) rows.push({ serverKey, failedAt, reason: 'unknown' });
    }
    return rows.sort((a, b) => b.failedAt - a.failedAt);
  }

  /** Last resolver attempts, newest first (Settings list; max 10 kept). */
  recentAttempts(): ResolverAttemptInfo[] {
    return [...this.attempts].reverse();
  }

  /** Destroy any open windows, clear partition storage, stop timers (quit). */
  async shutdown(): Promise<void> {
    this.stopping = true;
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    for (const w of this.waiters.splice(0)) w('full');
    for (const win of [...this.openWindows]) {
      try {
        win.destroy();
      } catch {
        /* already gone */
      }
      this.openWindows.delete(win);
    }
    await this.clearAllPartitions();
  }

  // ---------------------------------------------------------------- internals

  private async runResolve(
    url: string,
    opts: ResolveOptions,
    timeoutMs: number
  ): Promise<ResolveResult> {
    const hp = hostPath(url);
    const t0 = Date.now();
    const slot = await this.acquireSlot();
    if (slot !== 'granted') {
      this.noteAttempt(hp, false, 'queue full', 0);
      return failureResult('error', 'resolver queue full');
    }
    this.deps.logger.info('resolver', 'resolve start', {
      host: hp?.host ?? '?',
      path: hp?.path ?? '?',
      timeoutMs
    });
    let stats: CaptureStats = {
      candidates: { hls: 0, video: 0, subtitle: 0, other: 0 },
      chosenHost: null,
      chosenPath: null,
      via: 'none',
      clicks: 0,
      popupsBlocked: 0
    };
    let result: ResolveResult;
    let cancelled = false;
    let capturedPartition: string | null = null;
    try {
      const out = await this.capture(url, opts, timeoutMs);
      stats = out.stats;
      result = out.result;
      cancelled = out.cancelled;
      capturedPartition = out.partition;
    } catch (e) {
      result = failureResult('error', sanitizeError(e));
    } finally {
      this.releaseSlot();
    }
    const ms = Date.now() - t0;
    if ('failed' in result) {
      this.deps.logger.info('resolver', cancelled ? 'resolve cancelled' : 'resolve failed', {
        host: hp?.host ?? '?',
        path: hp?.path ?? '?',
        ms,
        hls: stats.candidates.hls,
        video: stats.candidates.video,
        subtitle: stats.candidates.subtitle,
        chosenHost: stats.chosenHost,
        chosenPath: stats.chosenPath,
        via: stats.via,
        clicks: stats.clicks,
        popupsBlocked: stats.popupsBlocked,
        result: result.failed
      });
      this.noteAttempt(hp, false, cancelled ? 'cancelled' : result.failed, ms);
      this.cache.delete(url);
      // A user cancel is not a server failure: do not remember it.
      if (opts.serverKey && !cancelled) this.rememberFailure(opts.serverKey, result.failed);
      return result;
    }
    this.deps.logger.info('resolver', 'resolve done', {
      host: hp?.host ?? '?',
      path: hp?.path ?? '?',
      ms,
      hls: stats.candidates.hls,
      video: stats.candidates.video,
      subtitle: stats.candidates.subtitle,
      chosenHost: stats.chosenHost,
      chosenPath: stats.chosenPath,
      via: stats.via,
      clicks: stats.clicks,
      popupsBlocked: stats.popupsBlocked,
      result: 'success'
    });
    this.noteAttempt(hp, true, 'success', ms);
    this.cache.set(url, { at: Date.now(), result });
    // Step 3b: remember which capture session serves this media URL so the
    // remote proxy can fetch it through that partition.
    if (capturedPartition) this.resolvedMedia.set(result.url, capturedPartition);
    if (opts.serverKey) this.clearFailureMemory(opts.serverKey);
    return result;
  }

  private async capture(
    url: string,
    opts: ResolveOptions,
    timeoutMs: number
  ): Promise<{
    result: ResolveResult;
    stats: CaptureStats;
    cancelled: boolean;
    partition: string;
  }> {
    const stats: CaptureStats = {
      candidates: { hls: 0, video: 0, subtitle: 0, other: 0 },
      chosenHost: null,
      chosenPath: null,
      via: 'none',
      clicks: 0,
      popupsBlocked: 0
    };
    const t0 = Date.now();
    const seen: SeenRequest[] = [];
    const seenAtMs = new Map<string, number>();
    const byUrl = new Map<string, SeenRequest>();

    // A per-capture in-memory partition: Electron keeps ONE webRequest
    // listener per event per session, so two concurrent captures on one
    // session would overwrite each other's capture handler (and would share
    // cookies). Each capture therefore gets its own sakuga-resolver-N
    // partition.
    const partition = `${RESOLVER_PARTITION_PREFIX}-${++this.seq}`;
    this.partitions.add(partition);
    const ses = session.fromPartition(partition);

    // external cancel (client navigated away). Cancelling
    // destroys the capture window; the wait loop sees `cancelled` and the
    // in-flight loadURL rejects, ending the run with a failure that is NOT
    // remembered against the server (see runResolve).
    let cancelled = false;
    let winRef: BrowserWindow | null = null;
    // register the cancel hook BEFORE the warmup sleep —
    // a cancel that lands during the sleep (or before the window exists)
    // must abort the run instead of being dropped as a no-op.
    if (opts.cancelKey) {
      this.cancels.set(opts.cancelKey, () => {
        cancelled = true;
        const w = winRef;
        if (w && !w.isDestroyed()) {
          try {
            w.destroy();
          } catch {
            /* already gone */
          }
        }
      });
    }

    // Known-good window sequence for AMD GPUs on Linux (Mesa radv) (
    // mirrored from core/embed-probe.ts): warmup sleep, showInactive before
    // load, about:blank first, every loadURL bounded.
    await sleep(2500);
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 720,
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    });
    this.openWindows.add(win);
    winRef = win;
    const wc = win.webContents;
    wc.setAudioMuted(true);

    let renderGone = false;
    wc.on('render-process-gone', () => {
      renderGone = true;
    });

    const upsert = (d: { url: string; method: string; resourceType: string }): SeenRequest => {
      let r = byUrl.get(d.url);
      if (!r) {
        r = { url: d.url, method: d.method, resourceType: d.resourceType, requestHeaders: {} };
        byUrl.set(d.url, r);
        seen.push(r);
        seenAtMs.set(d.url, Date.now());
      } else {
        r.method = d.method;
        r.resourceType = d.resourceType;
      }
      return r;
    };

    // Dedicated dispatcher for this capture's session: the capture handler
    // is registered FIRST so it sees every request before the adblock
    // handler can cancel it (ad-blocked requests are ad hosts anyway — the
    // stream the player requests is never an ad).
    const hooks = new SessionHooks((name, err) => {
      this.deps.logger.warn('resolver', `hook ${name} failed`, {
        error: err instanceof Error ? err.message : String(err)
      });
    });
    const captureHandler: RequestHandler = {
      name: `resolver-capture-${this.seq}`,
      beforeRequest: (d: HookRequestDetails) => {
        upsert(d);
        return undefined;
      },
      beforeSendHeaders: (d: HookBeforeSendDetails) => {
        const r = byUrl.get(d.url);
        if (r) r.requestHeaders = selectForwardHeaders(d.requestHeaders);
        return undefined;
      },
      onHeadersReceived: (d: HookHeadersReceivedDetails) => {
        const r = byUrl.get(d.url);
        if (r) {
          const rh = d.responseHeaders ?? {};
          const ct = rh['content-type']?.[0] ?? null;
          const cl = rh['content-length']?.[0];
          r.contentType = ct;
          r.contentLength = cl !== undefined ? Number(cl) || null : null;
        }
        return undefined;
      }
    };
    hooks.register(captureHandler);
    // The verify session arm (see verify()) must get the captured
    // Referer/Origin/UA onto the wire, but no raw fetch mechanism works:
    // Chromium's network service CANCELS a fetch that carries a raw Referer
    // whose origin mismatches (net::ERR_BLOCKED_BY_CLIENT), and session.fetch
    // silently drops the `referrer`/`referrerPolicy` init (probe
    // S1 referer null, S3 cancelled, S2 succeeded). The
    // webRequest onBeforeSendHeaders hook is the one path that fires for
    // session.fetch AND survives the network service, so this handler
    // injects the captured headers for the exact URLs verify() checks.
    // verifyHeaders stays empty while the page loads, so the window's own
    // requests pass through untouched.
    const verifyHeaders = new Map<string, Record<string, string>>();
    const verifyHandler: RequestHandler = {
      name: `resolver-verify-${this.seq}`,
      beforeSendHeaders: (d: HookBeforeSendDetails) => {
        const h = verifyHeaders.get(d.url);
        if (!h || Object.keys(h).length === 0) return undefined;
        // Full original set + forced headers: the decision is then correct
        // whether Electron merges or replaces (probe S2 shape).
        return { requestHeaders: { ...d.requestHeaders, ...h } };
      }
    };
    hooks.register(verifyHandler);
    // playback fetches (the proxy's session.fetch) must
    // carry the same Referer/Origin/UA the player used, for every host the
    // player itself requested (segments/keys on the media host, subtitles
    // possibly elsewhere). A raw Referer in a fetch init is cancelled by
    // Chromium's network service, so the values ride the wire via this
    // handler. Both stay empty until verify() succeeds, so the window's
    // own requests and the verify arm pass through untouched.
    const playbackHosts = new Set<string>();
    const playbackHeaders: Record<string, string> = {};
    const playbackHandler: RequestHandler = {
      name: `resolver-playback-${this.seq}`,
      beforeSendHeaders: (d: HookBeforeSendDetails) => {
        if (playbackHosts.size === 0) return undefined;
        let host = '';
        try {
          host = new URL(d.url).hostname.toLowerCase();
        } catch {
          return undefined;
        }
        if (!playbackHosts.has(host)) return undefined;
        return { requestHeaders: { ...d.requestHeaders, ...playbackHeaders } };
      }
    };
    hooks.register(playbackHandler);
    this.deps.adblock.registerIn(hooks);
    hooks.attach(ses);

    // Guards: popups, downloads, non-http(s) navigations, permissions.
    wc.setWindowOpenHandler(() => {
      stats.popupsBlocked += 1;
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, u) => {
      if (!/^https?:/i.test(u)) e.preventDefault();
    });
    // In Electron 44 typings `will-download` is a session event; cancel every
    // download the player page might trigger.
    ses.on('will-download', (e) => {
      e.preventDefault();
    });
    ses.setPermissionRequestHandler((_c, permission, cb) => cb(permission === 'fullscreen'));

    const doClick = () => {
      wc.sendInputEvent({ type: 'mouseDown', x: 640, y: 360, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: 640, y: 360, button: 'left', clickCount: 1 });
      stats.clicks += 1;
    };

    const firstStream = (): SeenRequest | null => {
      for (const r of seen) {
        if (classifyCandidate(r.url, r.contentType ?? undefined) === 'hls') return r;
      }
      for (const r of seen) {
        if (isVideoCandidate(r)) return r;
      }
      return null;
    };

    let outcome: 'captured' | 'challenge' | 'timeout' | 'error' | null = null;
    let errorMsg = '';
    let streamUrl: string | null = null;
    let result: ResolveResult | null = null;

    try {
      // a cancel that landed during the warmup sleep must
      // not load the embed page at all — bail out before the first loadURL
      // (the wait loop below is skipped because outcome is already set).
      let t1 = Date.now();
      if (cancelled) {
        outcome = 'error';
        errorMsg = 'cancelled';
      } else {
        await withTimeout(wc.loadURL('about:blank'), 15_000, 'loadURL about:blank');
        t1 = Date.now();
        // The embed page is normally loaded inside an iframe on the source
        // site, so the document request carries that site's Referer. Some
        // hosts (megaplay.buzz) serve an error page instead of the player when
        // the document request has no Referer — pass it at the navigation
        // level (Electron 44: the loadURL option is named `httpReferrer`).
        await withTimeout(
          wc.loadURL(url, opts.referer ? { httpReferrer: opts.referer } : undefined),
          30_000,
          'loadURL embed'
        );
      }
      const deadline = t1 + timeoutMs;
      let streamSeenAt: number | null = null;
      let lastClickAt = 0;
      let lastChallengeCheck = 0;
      while (Date.now() < deadline && !outcome) {
        await sleep(250);
        if (cancelled) {
          outcome = 'error';
          errorMsg = 'cancelled';
          break;
        }
        if (renderGone) {
          outcome = 'error';
          errorMsg = 'render process gone';
          break;
        }
        if (Date.now() - lastChallengeCheck > 1000) {
          lastChallengeCheck = Date.now();
          let text = '';
          try {
            const v = await withTimeout(wc.executeJavaScript(CHALLENGE_JS), 5000, 'challenge check');
            if (typeof v === 'string') text = v;
          } catch {
            /* navigating */
          }
          if (isChallengeText(text)) {
            outcome = 'challenge';
            break;
          }
        }
        const stream = firstStream();
        if (stream) {
          if (streamUrl === null) streamUrl = stream.url;
          if (streamSeenAt === null) streamSeenAt = Date.now();
          else if (Date.now() - streamSeenAt >= SUBTITLE_GRACE_MS) {
            outcome = 'captured';
            break;
          }
        } else {
          const elapsed = Date.now() - t1;
          if (
            elapsed >= CLICK_AFTER_MS &&
            stats.clicks < MAX_CLICKS &&
            Date.now() - lastClickAt >= CLICK_GAP_MS
          ) {
            doClick();
            lastClickAt = Date.now();
          }
        }
      }
      if (outcome === null) outcome = streamUrl ? 'captured' : 'timeout';

      if (outcome === 'captured' && streamUrl) {
        stats.candidates = summarizeSeen(seen);
        const verified = await this.verify(seen, stats, ses, verifyHeaders);
        if (verified) {
          const vhp = hostPath(verified.url);
          if (vhp) {
            stats.chosenHost = vhp.host;
            stats.chosenPath = vhp.path;
          }
          // Step 3b: let the proxy's session fetches replay the player's
          // headers on every host the player itself requested.
          for (const r of seen) {
            const s = hostPath(r.url);
            if (s) playbackHosts.add(s.host);
          }
          for (const [k, v] of Object.entries(verified.headers)) playbackHeaders[k] = v;
          const subtitles = pickSubtitles(seen);
          const capturedMs = Math.max(
            0,
            Math.round((seenAtMs.get(streamUrl) ?? Date.now()) - t1)
          );
          result = successResult({
            kind: verified.kind,
            url: verified.url,
            headers: verified.headers,
            subtitles,
            capturedMs,
            // verify() only returns after one of the two arms succeeded,
            // so 'none' is impossible here.
            via: stats.via === 'none' ? undefined : stats.via
          });
        } else {
          const firstHls = seen.find(
            (r) => classifyCandidate(r.url, r.contentType ?? undefined) === 'hls'
          );
          const fhp = firstHls ? hostPath(firstHls.url) : null;
          result = failureResult(
            'no-stream',
            fhp
              ? `captured ${fhp.host}${fhp.path} but it is not fetchable outside the window`
              : 'captured stream is not fetchable outside the window'
          );
        }
      } else {
        stats.candidates = summarizeSeen(seen);
        if (outcome === 'challenge') result = failureResult('challenge', 'challenge page detected');
        else if (outcome === 'timeout') result = failureResult('timeout', `no stream within ${timeoutMs}ms`);
        else result = failureResult('error', errorMsg || 'capture failed');
      }
    } catch (e) {
      result = failureResult('error', sanitizeError(e));
    } finally {
      // ALWAYS stop the media and destroy the window (spec 2b): load
      // about:blank first so audio/video/network stop, then destroy.
      try {
        await withTimeout(wc.loadURL('about:blank'), 5000, 'unload');
      } catch {
        /* already gone */
      }
      try {
        win.destroy();
      } catch {
        /* already gone */
      }
      this.openWindows.delete(win);
      if (opts.cancelKey) this.cancels.delete(opts.cancelKey);
    }
    return { result: result as ResolveResult, stats, cancelled, partition };
  }

  /**
   * Confirm the captured playlist (or video) is actually fetchable outside
   * the window — session fetch first (the session carries any cookies the
   * page set; the captured Referer/Origin/UA are injected for the exact
   * candidate URLs by the capture session's webRequest handler, because raw
   * Referer headers are cancelled by Chromium's network service), plain
   * fetch as fallback (measured: anikoto/megaplay need only
   * Referer/Origin/UA, no cookies; and session.fetch is unreliable for some
   * https hosts on this platform). Prefers a master playlist.
   */
  private async verify(
    seen: SeenRequest[],
    stats: CaptureStats,
    ses: Session,
    verifyHeaders: Map<string, Record<string, string>>
  ): Promise<{ url: string; headers: Record<string, string>; kind: 'hls' | 'mp4' } | null> {
    const budget = Date.now() + VERIFY_TIMEOUT_MS;
    const hls = seen
      .filter((r) => classifyCandidate(r.url, r.contentType ?? undefined) === 'hls')
      .slice(0, 3);
    let firstMedia: { url: string; headers: Record<string, string>; via: 'session' | 'plain' } | null =
      null;
    for (const c of hls) {
      if (Date.now() >= budget) break;
      const headers = selectForwardHeaders(c.requestHeaders);
      // The session arm gets these via the capture session's webRequest
      // handler (fetchBody's raw headers are cancelled for that arm).
      verifyHeaders.set(c.url, headers);
      for (const via of ['session', 'plain'] as const) {
        if (Date.now() >= budget) break;
        const r = await this.fetchBody(c.url, headers, via, 'hls', budget, ses);
        if (r.ok && r.body) {
          stats.via = via;
          if (isMasterPlaylist(r.body)) return { url: c.url, headers, kind: 'hls' };
          if (!firstMedia) firstMedia = { url: c.url, headers, via };
        }
      }
    }
    if (firstMedia) return { url: firstMedia.url, headers: firstMedia.headers, kind: 'hls' };
    const video = seen.find((r) => isVideoCandidate(r));
    if (video) {
      const headers = selectForwardHeaders(video.requestHeaders);
      verifyHeaders.set(video.url, headers);
      for (const via of ['session', 'plain'] as const) {
        if (Date.now() >= budget) break;
        const r = await this.fetchBody(video.url, headers, via, 'mp4', budget, ses);
        if (r.ok) {
          stats.via = via;
          return { url: video.url, headers, kind: 'mp4' };
        }
      }
    }
    return null;
  }

  private async fetchBody(
    url: string,
    headers: Record<string, string>,
    via: 'session' | 'plain',
    kind: 'hls' | 'mp4',
    budgetEnd: number,
    ses: Session
  ): Promise<{ ok: boolean; body?: string }> {
    // The session arm may need two attempts: the first response can be a
    // cookie handshake (the host answers 403 and carries Set-Cookie), so a
    // single retry after 401/403 is allowed. The plain arm (no cookie jar)
    // is tried once.
    const maxAttempts = via === 'session' ? 2 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const ms = Math.min(VERIFY_TIMEOUT_MS, budgetEnd - Date.now());
      if (ms <= 500) return { ok: false };
      // Session arm: NO raw Referer/Origin — the network service cancels
      // such fetches (probe S3); the captured headers reach the wire via
      // the capture session's verifyHeaders webRequest handler instead
      // (probe S2). Only the mp4 Range probe goes raw. Plain arm: Node's
      // fetch accepts raw Referer/Origin/UA (the cookie-less megaplay path).
      const rawHeaders: Record<string, string> =
        via === 'plain'
          ? kind === 'mp4'
            ? { ...headers, Range: 'bytes=0-0' }
            : { ...headers }
          : kind === 'mp4'
            ? { Range: 'bytes=0-0' }
            : {};
      const init: RequestInit = {
        headers: rawHeaders,
        redirect: 'follow',
        signal: AbortSignal.timeout(ms)
      };
      let res: Response;
      try {
        if (via === 'session') {
          res = await ses.fetch(url, { ...init, credentials: 'include' });
        } else {
          res = await fetch(url, init);
        }
      } catch {
        return { ok: false };
      }
      try {
        if ((res.status === 401 || res.status === 403) && via === 'session' && attempt === 0) {
          await res.text().catch(() => {});
          continue;
        }
        if (!res.ok) return { ok: false };
        if (kind === 'hls') {
          const body = await res.text();
          return { ok: body.includes('#EXTM3U'), body };
        }
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }
    return { ok: false };
  }

  // --- slot / queue

  private async acquireSlot(): Promise<'granted' | 'full'> {
    if (this.stopping) return 'full';
    // reserve the slot synchronously before yielding. The
    // old check read openWindows.size, which is 0 for ALL concurrent
    // callers until a window has been created — three rapid episodes
    // granted three slots and opened three windows (cap is MAX_WINDOWS).
    if (this.reserved < MAX_WINDOWS) {
      this.reserved += 1;
      return 'granted';
    }
    if (this.waiters.length >= MAX_QUEUE) return 'full';
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  private releaseSlot(): void {
    this.reserved = Math.max(0, this.reserved - 1);
    const next = this.waiters.shift();
    if (next) {
      if (this.stopping) next('full');
      else {
        this.reserved += 1;
        next('granted');
      }
    }
  }

  // --- failure memory / attempts / idle

  private rememberFailure(serverKey: string, reason: ResolveFailureReason): void {
    const at = Date.now();
    this.failureMem.set(serverKey, at);
    try {
      recordResolverFailure(serverKey, at, reason);
    } catch {
      /* db unavailable */
    }
  }

  private rememberedFailure(
    serverKey: string | null
  ): { failedAt: number; reason: string } | null {
    if (!serverKey) return null;
    const now = Date.now();
    const mem = this.failureMem.get(serverKey);
    if (mem !== undefined) {
      if (now - mem < FAILURE_TTL_MS) {
        let reason = 'unknown';
        try {
          reason = getResolverFailure(serverKey)?.reason ?? reason;
        } catch {
          /* db unavailable */
        }
        return { failedAt: mem, reason };
      }
      this.failureMem.delete(serverKey);
    }
    let row: { failedAt: number; reason: string } | null = null;
    try {
      row = getResolverFailure(serverKey);
    } catch {
      /* db unavailable */
    }
    if (row && now - row.failedAt < FAILURE_TTL_MS) {
      this.failureMem.set(serverKey, row.failedAt);
      return row;
    }
    return null;
  }

  private noteAttempt(
    hp: { host: string; path: string } | null,
    ok: boolean,
    reason: string,
    ms: number
  ): void {
    this.attempts.push({
      host: hp?.host ?? '?',
      path: hp?.path ?? '?',
      at: Date.now(),
      ok,
      reason,
      ms
    });
    if (this.attempts.length > 10) this.attempts.shift();
  }

  private touchActivity(): void {
    this.lastActivity = Date.now();
    this.idleCleared = false;
  }

  private checkIdle(): void {
    if (this.stopping) return;
    if (Date.now() - this.lastActivity > IDLE_CLEAR_MS) {
      if (!this.idleCleared) {
        this.idleCleared = true;
        this.deps.logger.info('resolver', 'idle: clearing partition storage', {
          idleMs: Date.now() - this.lastActivity
        });
        void this.clearAllPartitions();
      }
    }
  }

  private async clearAllPartitions(): Promise<void> {
    const sessions: Session[] = [];
    for (const p of this.partitions) {
      try {
        sessions.push(session.fromPartition(p));
      } catch {
        /* ignore */
      }
    }
    for (const s of sessions) {
      try {
        await s.clearStorageData();
      } catch {
        /* already gone */
      }
    }
    // Cookie jars are gone: any in-flight via-session proxy entry will fail
    // cleanly upstream (403 -> 502), and new issues fall back to the plain
    // fetcher because partitionFor() now returns null.
    this.resolvedMedia.clear();
    try {
      this.deps.onPartitionsCleared?.();
    } catch {
      /* hook must never break the clear */
    }
  }
}

/** All remembered failures inside the 6-hour window (Settings list). */
export function listResolverFailures(): Array<{
  serverKey: string;
  failedAt: number;
  reason: string;
}> {
  try {
    return dbListResolverFailures();
  } catch {
    return [];
  }
}
