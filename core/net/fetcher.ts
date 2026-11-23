/**
 * Minimal HTTP(S) fetcher for the main process.
 * The main process performs all extension network I/O so it can set
 * Referer/User-Agent headers that browsers normally block for cross-origin
 * media playback.
 */
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import type { Readable } from 'node:stream';
import { logHttp } from './trace';

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Max bytes for the body (0 = no limit). Default 10MB. */
  maxBytes?: number;
  /** Request body (POST/PUT). Sets Content-Length; Content-Type defaults to JSON. */
  body?: string;
}

export interface FetchResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const DEFAULT_UA =
  'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

export function defaultHeaders(
  extra?: Record<string, string>
): Record<string, string> {
  return {
    'User-Agent': DEFAULT_UA,
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.5',
    ...extra
  };
}

/**
 * Outcome hook for offline detection. The app injects the
 * OfflineWatcher at startup; until then (and in unit tests) it is a no-op.
 * ok=true means any HTTP response was received (even 4xx/5xx — the site
 * is reachable); ok=false means a transport failure (timeout, DNS, TLS).
 */
type OutcomeHook = (ok: boolean) => void;
let outcomeHook: OutcomeHook | null = null;

export function setNetOutcomeHook(h: OutcomeHook | null): void {
  outcomeHook = h;
}

export function fetchText(
  url: string,
  opts: FetchOptions = {}
): Promise<FetchResult> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    let settled = false;
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? httpRequest : httpsRequest;
    const headers: Record<string, string> = {
      ...defaultHeaders(opts.headers),
      Referer: u.origin + '/'
    };
    // Never send a Referer from another site (and let callers override).
    if (opts.headers?.Referer !== undefined) {
      headers.Referer = opts.headers.Referer;
    }
    if (opts.body !== undefined) {
      if (!hasHeader(headers, 'content-type'))
        headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(opts.body, 'utf8'));
    }
    const req = lib(
      {
        method: opts.method ?? 'GET',
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        headers,
        timeout: opts.timeoutMs ?? 30000
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const maxBytes = opts.maxBytes ?? 10 * 1024 * 1024;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (maxBytes > 0 && size > maxBytes) {
            req.destroy(new Error('Response too large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          const status = res.statusCode ?? 0;
          logHttp({
            method: opts.method ?? 'GET',
            url,
            status,
            ms: Date.now() - t0,
            bytes: size,
            extra:
              status >= 300 && status < 400 ? { redirect: true } : undefined
          });
          outcomeHook?.(true);
          resolve({
            status,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
        res.on('error', (e) => {
          if (!settled) {
            settled = true;
            logHttp({
              method: opts.method ?? 'GET',
              url,
              ms: Date.now() - t0,
              failure: e instanceof Error ? e.message : String(e)
            });
            outcomeHook?.(false);
            reject(e);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', (e) => {
      if (!settled) {
        settled = true;
        logHttp({
          method: opts.method ?? 'GET',
          url,
          ms: Date.now() - t0,
          failure: e instanceof Error ? e.message : String(e)
        });
        outcomeHook?.(false);
        reject(e);
      }
    });
    req.end(opts.body ?? null);
  });
}

/** Case-insensitive header presence check (callers set headers in many cases). */
function hasHeader(headers: Record<string, string>, name: string): boolean {
  const want = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === want);
}

export interface FetchStreamHandle {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  /** The upstream body (binary-safe). */
  body: Readable;
  /** Abort the upstream request (the caller must do this when the
   *  downstream client disconnects). */
  destroy(): void;
}

/**
 * Like fetchText(), but resolves as soon as the response headers arrive and
 * exposes the body as a stream so callers can pipe it (binary-safe, no
 * 10 MB text cap). Used by the remote stream proxy. The caller
 * owns the handle: call destroy() when the downstream connection goes away.
 * Redirects are NOT followed (node http never does); callers implement the
 * hop loop and re-check security policy per hop.
 */
export function fetchStream(
  url: string,
  opts: FetchOptions = {}
): Promise<FetchStreamHandle> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    let settled = false;
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? httpRequest : httpsRequest;
    const headers: Record<string, string> = {
      ...defaultHeaders(opts.headers),
      Referer: u.origin + '/'
    };
    if (opts.headers?.Referer !== undefined) {
      headers.Referer = opts.headers.Referer;
    }
    const req = lib(
      {
        method: opts.method ?? 'GET',
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        headers,
        timeout: opts.timeoutMs ?? 30000
      },
      (res) => {
        if (settled) {
          res.resume();
          return;
        }
        settled = true;
        const status = res.statusCode ?? 0;
        logHttp({
          method: opts.method ?? 'GET',
          url,
          status,
          ms: Date.now() - t0,
          extra: status >= 300 && status < 400 ? { redirect: true } : undefined
        });
        outcomeHook?.(true);
        resolve({
          status,
          headers: res.headers,
          body: res,
          destroy: () => {
            try {
              req.destroy();
            } catch {
              /* already gone */
            }
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', (e) => {
      if (!settled) {
        settled = true;
        logHttp({
          method: opts.method ?? 'GET',
          url,
          ms: Date.now() - t0,
          failure: e instanceof Error ? e.message : String(e)
        });
        outcomeHook?.(false);
        reject(e);
      }
    });
    req.end();
  });
}
