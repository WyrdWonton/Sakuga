/**
 * Stream proxy.
 *
 * Phones cannot send the Referer/User-Agent headers a stream needs, so
 * remote stream URLs are rewritten to signed proxy URLs:
 *
 *   /proxy/<id>/<signature>
 *
 * The server keeps the real URL + headers in memory (the client never sees
 * them). Signatures are HMAC-SHA256 over a per-run secret; URLs expire
 * after a few hours and are only ever served for URLs the proxy itself
 * issued — this is NOT an open proxy.
 *
 * HLS playlists are fetched server-side, every URI (segments, keys, maps,
 * variants, any URI="..." attribute) is resolved against the playlist URL
 * and re-issued as a new signed proxy URL. Media is piped through with
 * Range/206 support, upstream content types, a cap on concurrent proxied
 * requests, and an abort when the client disconnects.
 *
 * SSRF: every hop (including manual redirects, max 3, re-checked each hop)
 * must be a public http(s) URL — see ssrf.ts.
 *
 * Fetching uses the same network layer extensions use (core/net/fetcher).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  fetchStream,
  fetchText,
  type FetchStreamHandle
} from '../net/fetcher';
import { createSsrfCheck, type SsrfCheck } from './ssrf';
import type { LogSink } from './auth';

const DEFAULT_TTL_MS = 3 * 60 * 60 * 1000; // a few hours
const DEFAULT_MAX_ENTRIES = 4096;
export const DEFAULT_MAX_CONCURRENT = 16;
const DEFAULT_MAX_PLAYLIST_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

export interface StreamProxyOptions {
  /** Per-run HMAC secret (random when omitted — never persisted). */
  secret?: string;
  ttlMs?: number;
  maxEntries?: number;
  maxConcurrent?: number;
  maxPlaylistBytes?: number;
  timeoutMs?: number;
  /** Inject for tests; default is createSsrfCheck() (real DNS). */
  ssrfCheck?: SsrfCheck;
  /** TEST ONLY: skip the SSRF check (loopback fake upstreams).
   *  NEVER set this in production. */
  allowPrivateHosts?: boolean;
  /** Injectable for tests (defaults to the extension network layer). */
  fetchTextImpl?: typeof fetchText;
  fetchStreamImpl?: typeof fetchStream;
  /**
 * fetch an entry marked via:'resolver-session' through
   * the Electron capture session (partition cookie jar + the webRequest
   * headers the driver registered). Only Range is passed to the wire via
   * fetch init — raw Referer/Origin would be cancelled by Chromium's
   * network service; the session's webRequest handler injects the rest.
   * Defaults to a clear failure (the app wires the real implementation).
   */
  sessionFetchImpl?: (
    partition: string,
    url: string,
    opts: { headers: Record<string, string>; timeoutMs: number }
  ) => Promise<FetchStreamHandle>;
  /**
 * which resolver partition (if any) serves a resolved
   * stream url — the app wires this to the resolver driver.
   */
  resolverSessionFor?: (url: string) => string | null;
  log?: LogSink;
}

interface Entry {
  url: string;
  headers: Record<string, string>;
  expiresAt: number;
  /** fetch through the resolver capture session (cookies +
   *  captured Referer/Origin/UA) instead of the plain fetcher. */
  via?: 'resolver-session';
  /** Partition name of the capture session (with entry.via). */
  partition?: string;
}

/** Headers we ever forward upstream: the stream's own headers plus the
 *  client's Range (never host/cookie/authorization/content-length). */
function sanitizeHeaders(h: Record<string, string> | undefined): Record<
  string,
  string
> {
  const out: Record<string, string> = {};
  if (!h) return out;
  for (const [k, v] of Object.entries(h)) {
    if (typeof v !== 'string' || v === '') continue;
    const lk = k.toLowerCase();
    if (
      lk === 'host' ||
      lk === 'content-length' ||
      lk === 'authorization' ||
      lk === 'cookie' ||
      lk === 'connection'
    )
      continue;
    out[k] = v;
  }
  return out;
}

/** headers that must never ride a session.fetch init —
 *  Chromium's network service cancels a fetch carrying a raw cross-origin
 *  Referer, and Origin is a forbidden fetch header. The capture partition's
 *  webRequest handler injects the captured values onto the wire instead. */
function sessionSafeHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    const lk = k.toLowerCase();
    if (lk === 'referer' || lk === 'origin' || lk === 'user-agent') continue;
    out[k] = v;
  }
  return out;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url.slice(0, 64);
  }
}

function collectBody(
  stream: Readable,
  maxBytes: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const onData = (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
        finish(() => reject(new Error('playlist too large')));
        stream.destroy();
        return;
      }
      chunks.push(c);
    };
    const onEnd = () => finish(() => resolve(Buffer.concat(chunks)));
    const onErr = (e: Error) => finish(() => reject(e));
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onErr);
      fn();
    };
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onErr);
  });
}

export class StreamProxy {
  private readonly entries = new Map<string, Entry>();
  private readonly secret: string;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxConcurrent: number;
  private readonly maxPlaylistBytes: number;
  private readonly timeoutMs: number;
  private readonly ssrf: SsrfCheck;
  private readonly allowPrivate: boolean;
  private readonly fetchTextImpl: typeof fetchText;
  private readonly fetchStreamImpl: typeof fetchStream;
  private readonly sessionFetchImpl: (
    partition: string,
    url: string,
    opts: { headers: Record<string, string>; timeoutMs: number }
  ) => Promise<FetchStreamHandle>;
  private readonly sessionForFn?: (url: string) => string | null;
  private readonly log?: LogSink;
  private activeCount = 0;
  private issued = 0;
  private served = 0;
  private failed = 0;

  constructor(opts: StreamProxyOptions = {}) {
    this.secret = opts.secret ?? crypto.randomBytes(32).toString('hex');
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxConcurrent = opts.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    this.maxPlaylistBytes =
      opts.maxPlaylistBytes ?? DEFAULT_MAX_PLAYLIST_BYTES;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.ssrf = opts.ssrfCheck ?? createSsrfCheck();
    this.allowPrivate = opts.allowPrivateHosts === true;
    this.fetchTextImpl = opts.fetchTextImpl ?? fetchText;
    this.fetchStreamImpl = opts.fetchStreamImpl ?? fetchStream;
    this.sessionFetchImpl =
      opts.sessionFetchImpl ??
      (async () => {
        throw new Error('resolver session fetch not wired');
      });
    this.sessionForFn = opts.resolverSessionFor;
    this.log = opts.log;
  }

  /** In-flight proxied upstream requests (for tests/diagnostics). */
  get active(): number {
    return this.activeCount;
  }

  /** Cumulative counters for the diagnostics section. */
  get stats(): { active: number; issued: number; served: number; failed: number } {
    return {
      active: this.activeCount,
      issued: this.issued,
      served: this.served,
      failed: this.failed
    };
  }

  /**
   * Issue a signed proxy path for an upstream URL. The returned path is
   * relative (`/proxy/<id>/<sig>`) — the phone requests it on the same
   * origin as the API.
   */
  issue(url: string, headers: Record<string, string> = {}): string {
    return this.issueEntry(url, headers);
  }

  /**
 * like issue(), but the entry is fetched through the
   * resolver capture session (partition cookie jar + the captured
   * Referer/Origin/UA the driver registered on that session).
   */
  issueSession(
    url: string,
    headers: Record<string, string>,
    partition: string
  ): string {
    return this.issueEntry(url, headers, partition);
  }

  /** Which resolver partition serves this url, if any. */
  sessionPartition(url: string): string | null {
    try {
      return this.sessionForFn?.(url) ?? null;
    } catch {
      return null;
    }
  }

  private issueEntry(
    url: string,
    headers: Record<string, string>,
    partition?: string
  ): string {
    this.issued++;
    this.sweep();
    let id = crypto.randomBytes(16).toString('hex');
    while (this.entries.has(id)) id = crypto.randomBytes(16).toString('hex');
    const expiresAt = Date.now() + this.ttlMs;
    const sig = crypto
      .createHmac('sha256', this.secret)
      .update(`${id}:${expiresAt}`)
      .digest('hex');
    this.entries.set(id, {
      url,
      headers: sanitizeHeaders(headers),
      expiresAt,
      via: partition ? 'resolver-session' : undefined,
      partition
    });
    if (this.entries.size > this.maxEntries) {
      let oldest: string | null = null;
      let oldestExp = Infinity;
      for (const [k, e] of this.entries) {
        if (e.expiresAt < oldestExp) {
          oldestExp = e.expiresAt;
          oldest = k;
        }
      }
      if (oldest !== null) this.entries.delete(oldest);
    }
    return `/proxy/${id}/${sig}`;
  }

  /**
   * Serve one proxied request. Always ends `res` itself (JSON error,
   * playlist, or piped media) — callers should only need a catch-all for
   * unexpected throws.
   *
 * `loopbackServe`: set ONLY by the desktop loopback
   * listener (DesktopStreamProxy). That listener is bound to 127.0.0.1,
   * answers signed expiring URLs only, and is reachable by local processes
   * alone — so per-hop SSRF re-checks are skipped for it (a resolved
   * stream's CDN may legitimately be a local origin in the test fixture,
   * and the network-reachable remote path below is unaffected and keeps
 * the full an earlier version SSRF gate on every hop).
   */
  async handle(
    id: string,
    sig: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    opts: { loopbackServe?: boolean } = {}
  ): Promise<void> {
    const entry = this.resolveEntry(id, sig);
    if (!entry) {
      this.failed++;
      this.sendJson(res, 403, { error: 'Invalid or expired proxy URL.' });
      return;
    }
    if (this.activeCount >= this.maxConcurrent) {
      this.failed++;
      this.sendJson(res, 503, {
        error: 'Too many proxied requests. Try again shortly.'
      });
      return;
    }
    this.activeCount++;
    let ok = false;
    try {
      let url = entry.url;
      for (let hop = 0; ; hop++) {
        if (!this.allowPrivate && !opts.loopbackServe) {
          try {
            await this.ssrf(url);
          } catch (e) {
            // Log the host only: the full URL is a per-run secret.
            this.log?.warn('remote-proxy', 'stream URL blocked', {
              host: hostOf(url),
              reason: e instanceof Error ? e.message : 'blocked'
            });
            this.sendJson(res, 403, { error: 'Stream URL is not allowed.' });
            return;
          }
        }
        let h: FetchStreamHandle;
        const fetcher = this.fetcherFor(entry);
        try {
          h = await fetcher(url, {
            headers: this.upstreamHeaders(entry, req),
            timeoutMs: this.timeoutMs
          });
        } catch (e) {
          this.log?.warn('remote-proxy', 'upstream fetch failed', {
            host: hostOf(url),
            error: e instanceof Error ? e.message : String(e)
          });
          this.sendJson(res, 502, { error: 'Upstream fetch failed.' });
          return;
        }
        const loc = h.headers['location'];
        if (
          h.status >= 300 &&
          h.status < 400 &&
          typeof loc === 'string' &&
          loc !== ''
        ) {
          h.destroy();
          if (hop >= MAX_REDIRECTS) {
            this.sendJson(res, 502, { error: 'Too many redirects.' });
            return;
          }
          try {
            url = new URL(loc, url).toString();
          } catch {
            this.sendJson(res, 502, { error: 'Bad redirect.' });
            return;
          }
          continue; // ssrf re-check happens at the top of the next hop
        }
        if (h.status !== 200 && h.status !== 206) {
          this.log?.warn('remote-proxy', 'upstream status', {
            host: hostOf(url),
            status: h.status
          });
          h.destroy();
          this.sendJson(res, 502, { error: 'Upstream fetch failed.' });
          return;
        }
        if (this.isPlaylist(url, h)) {
          await this.servePlaylist(url, entry, h, res);
        } else {
          this.pipeMedia(h, req, res);
          await this.waitForPiped(h, res);
        }
        ok = true;
        return;
      }
    } finally {
      this.activeCount--;
      if (ok) this.served++;
      else this.failed++;
    }
  }

  // ---- internals ----

  private sweep(): void {
    const now = Date.now();
    for (const [k, e] of this.entries) {
      if (e.expiresAt <= now) this.entries.delete(k);
    }
  }

  private sigFor(id: string, expiresAt: number): string {
    return crypto
      .createHmac('sha256', this.secret)
      .update(`${id}:${expiresAt}`)
      .digest('hex');
  }

  private resolveEntry(id: string, sig: string): Entry | null {
    const e = this.entries.get(id);
    if (!e || e.expiresAt <= Date.now()) return null;
    const expect = this.sigFor(id, e.expiresAt);
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return e;
  }

  private upstreamHeaders(
    entry: Entry,
    req: http.IncomingMessage
  ): Record<string, string> {
    const headers: Record<string, string> = { ...entry.headers };
    const range = req.headers['range'];
    if (typeof range === 'string') headers['Range'] = range;
    return headers;
  }

  /**
 * the fetch implementation for an entry. Entries marked
   * via:'resolver-session' go through the capture partition's session
   * (cookie jar + the driver's webRequest header injection); everything
   * else uses the plain extension fetcher. The session arm never carries
   * raw Referer/Origin/User-Agent — see sessionSafeHeaders().
   */
  private fetcherFor(
    entry: Entry
  ): (
    url: string,
    opts: { headers: Record<string, string>; timeoutMs: number }
  ) => Promise<FetchStreamHandle> {
    if (entry.via === 'resolver-session' && entry.partition) {
      const partition = entry.partition;
      return (url, opts) =>
        this.sessionFetchImpl(partition, url, {
          headers: sessionSafeHeaders(opts.headers),
          timeoutMs: opts.timeoutMs
        });
    }
    return (url, opts) => this.fetchStreamImpl(url, opts);
  }

  private isPlaylist(url: string, h: FetchStreamHandle): boolean {
    const ct = h.headers['content-type'];
    if (typeof ct === 'string' && ct.toLowerCase().includes('mpegurl'))
      return true;
    try {
      return new URL(url).pathname.toLowerCase().endsWith('.m3u8');
    } catch {
      return false;
    }
  }

  private async servePlaylist(
    url: string,
    entry: Entry,
    h: FetchStreamHandle,
    res: http.ServerResponse
  ): Promise<void> {
    let buf: Buffer;
    try {
      buf = await collectBody(h.body, this.maxPlaylistBytes);
    } catch (e) {
      h.destroy();
      this.log?.warn('remote-proxy', 'playlist fetch failed', {
        host: hostOf(url),
        error: e instanceof Error ? e.message : String(e)
      });
      this.sendJson(res, 502, { error: 'Upstream fetch failed.' });
      return;
    }
    if (!buf.subarray(0, 8).toString('utf8').startsWith('#EXTM3U')) {
      // A .m3u8 URL that is not actually a playlist: stream the raw bytes.
      res.writeHead(h.status, this.mediaHeaders(h));
      res.end(buf);
      return;
    }
    const text = buf.toString('utf8');
    const rewritten = this.rewritePlaylist(text, url, entry);
    const ct =
      typeof h.headers['content-type'] === 'string'
        ? h.headers['content-type']
        : 'application/vnd.apple.mpegurl';
    res.writeHead(200, {
      'Content-Type': ct.includes('charset') ? ct : `${ct}; charset=utf-8`,
      'Cache-Control': 'no-store'
    });
    res.end(rewritten);
  }

  /**
   * Rewrite every URI in a playlist: `URI="..."` attributes (keys, maps,
   * session data — also inside comment lines) and every non-comment line
   * (segments in media playlists, child playlists in variant playlists),
   * each resolved against the playlist's own URL and re-issued as a new
   * signed proxy URL.
   */
  private rewritePlaylist(
    text: string,
    baseUrl: string,
    entry: Entry
  ): string {
    const issueOne = (raw: string): string => {
      const t = raw.trim();
      if (t === '') return t;
      let abs: string;
      try {
        abs = new URL(t, baseUrl).toString();
      } catch {
        return raw;
      }
      // every URI of a via-session playlist (segments,
      // variant children, EXT-X-MEDIA/KEY/MAP URIs) keeps riding the
      // capture session.
      if (entry.via === 'resolver-session' && entry.partition) {
        return this.issueEntry(abs, entry.headers, entry.partition);
      }
      return this.issueEntry(abs, entry.headers);
    };
    const out: string[] = [];
    for (const rawLine of text.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('#')) {
        out.push(
          line.replace(
            /URI="([^"]+)"/g,
            (_m, uri: string) => `URI="${issueOne(uri)}"`
          )
        );
      } else {
        out.push(issueOne(line));
      }
    }
    return out.join('\n');
  }

  private pipeMedia(
    h: FetchStreamHandle,
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): void {
    res.writeHead(h.status, this.mediaHeaders(h));
    res.flushHeaders();
    // Abort the upstream fetch when the phone goes away.
    req.on('close', () => h.destroy());
    h.body.on('error', () => {
      h.destroy();
      if (!res.writableEnded) res.destroy();
    });
    h.body.pipe(res);
  }

  private waitForPiped(
    h: FetchStreamHandle,
    res: http.ServerResponse
  ): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        h.body.off('end', done);
        h.body.off('error', done);
        res.off('close', done);
        resolve();
      };
      h.body.on('end', done);
      h.body.on('error', done);
      res.on('close', done);
    });
  }

  private mediaHeaders(h: FetchStreamHandle): Record<string, string> {
    const out: Record<string, string> = { 'Cache-Control': 'no-store' };
    const ct = h.headers['content-type'];
    if (typeof ct === 'string') out['Content-Type'] = ct;
    const cr = h.headers['content-range'];
    if (typeof cr === 'string') out['Content-Range'] = cr;
    const cl = h.headers['content-length'];
    if (typeof cl === 'string') out['Content-Length'] = cl;
    return out;
  }

  private sendJson(
    res: http.ServerResponse,
    status: number,
    obj: unknown
  ): void {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* socket already gone */
      }
      return;
    }
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(obj));
  }
}

/**
 * Rewrite an `anime:stream` invoke result for a remote client: hls/mp4
 * stream + subtitle URLs become signed proxy URLs; embed streams are NOT
 * proxied (the phone loads the embed host directly). Non-stream channels
 * and failure results pass through untouched.
 */
export function rewriteStreamForRemote(
  channel: string,
  result: { ok: boolean; result?: unknown },
  proxy: StreamProxy
): { ok: boolean; result?: unknown } {
  if (channel !== 'anime:stream' || !result.ok || !result.result) {
    return result;
  }
  const r = result.result as Record<string, unknown>;
  if (typeof r.url !== 'string' || r.url === '') return result;
  const type = r.type;
  if (type !== 'hls' && type !== 'mp4') return result; // embed: not proxied
  const headers =
    typeof r.headers === 'object' && r.headers !== null
      ? (r.headers as Record<string, string>)
      : {};
  // a resolved stream is served from its capture session
  // (cookie jar + captured Referer/Origin/UA) while that partition is still
  // alive; otherwise the plain fetcher with the captured headers.
  const partition = r.resolved === true ? proxy.sessionPartition(r.url) : null;
  // a download on the computer is already a /local/ address on this server
  const isLocal = (u: string): boolean => u.startsWith('/local/') || u.startsWith('sakugalocal:');
  const doIssue = (u: string): string =>
    isLocal(u)
      ? u
      : partition !== null
        ? proxy.issueSession(u, headers, partition)
        : proxy.issue(u, headers);
  const out: Record<string, unknown> = { ...r, url: doIssue(r.url) };
  if (Array.isArray(r.subtitles)) {
    out.subtitles = (r.subtitles as Array<Record<string, unknown>>).map(
      (t) =>
        t && typeof t.url === 'string' && t.url !== ''
          ? { ...t, url: doIssue(t.url as string) }
          : t
    );
  }
  return { ...result, result: out };
}
