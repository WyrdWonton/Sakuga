import crypto from 'node:crypto';
/**
 * Remote access server (skeleton; auth in 1c, API in 1d,
 * cover/proxy routes in 1f). Node `http` only — no Electron imports, fully
 * testable in plain Node with an ephemeral port.
 *
 * Security: access-mode address ranges on every connection, DNS-rebinding
 * Host check on every request, security headers everywhere, path-traversal
 * protection in the static server, body/header/timeout/connection limits and
 * a per-IP rate limit. Remote clients may only reach routes wired up by
 * later steps; everything else is 404/501.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { hostAllowed, isAllowedRemoteAddress } from './ranges';
import type { RemoteAuth } from './auth';
import type { IpcHandler } from '../log/ipc-log';
import type { Logger } from '../log/logger';

export interface RemoteSettings {
  remoteEnabled: boolean;
  remoteMode: 'local' | 'tailscale' | 'lan';
  remotePort: number;
  remoteKeepAwake: boolean;
  remoteExtraHosts: string[];
}

export interface RemoteStatus {
  running: boolean;
  port: number;
  error: string | null;
}

export interface ApiHooks {
  /** Step 1d: POST /api/invoke (body = JSON { channel, args }). */
  invoke?(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: string,
    device: { id: string; label: string }
  ): void | Promise<void>;
  /** Step 1d: GET /api/events (SSE). */
  events?(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    device: { id: string; label: string }
  ): void;
  /** Step 1d: GET /api/capabilities. */
  capabilities?(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    device: { id: string; label: string }
  ): void;
  /** Step 1f: GET /cover/<hash>. */
  cover?(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    hash: string,
    device: { id: string; label: string }
  ): void | Promise<void>;
  /** GET /mcache/<hash> (manga covers and reader pages). */
  mangaImage?(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    hash: string,
    device: { id: string; label: string }
  ): void | Promise<void>;
  /** GET /local/<id> — a file the computer downloaded (byte ranges). */
  local?(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    id: string,
    device: { id: string; label: string }
  ): void | Promise<void>;
  /** Step 1f: GET /proxy/<id>/<signature>. */
  proxy?(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parts: string[],
    device: { id: string; label: string }
  ): void | Promise<void>;
}

export interface RemoteServerDeps {
  rendererDir: string;
  logger: Logger;
  /** Live settings getter (mode/extraHosts can change at runtime). */
  settings: () => RemoteSettings;
  appInfo: { name: string; version: string };
  handlers: () => ReadonlyMap<string, IpcHandler>;
  /** Step 1c. Absent = protected API routes answer 501. */
  auth?: RemoteAuth;
  /** Steps 1d/1f. Absent = those routes answer 501. */
  api?: ApiHooks;
  maxBodyBytes?: number; // default 2 MB (20 MB handled per-route in 1d)
  maxConnections?: number; // default 100
  /** Strict bucket per IP: pairing, /api/hello and failed-auth attempts.
   *  Default 30 / 10 s. */
  rateLimit?: { max: number; windowMs: number };
  /** Generous bucket per paired device (all authenticated routes: invoke,
   *  events, covers, proxy). Default 1200 / 10 s: a flood guard only. */
  authRateLimit?: { max: number; windowMs: number };
  /** Bucket per IP for static UI files. Default 300 / 10 s. */
  staticRateLimit?: { max: number; windowMs: number };
  /** Hostname used for the DNS-rebinding check; defaults to os.hostname(). */
  machineHost?: string;
  /**
 * HTTP timeout overrides, for tests only. The shipped defaults
   * are deliberate and measured (see the SSE-timeout finding recorded in
   * design): `requestTimeout` bounds how long a client may take to SEND a
   * request, it does not truncate a long-lived response, so the SSE stream is
   * not killed by it. Tests shrink these to prove exactly that.
   */
  httpTimeouts?: {
    requestMs?: number;
    headersMs?: number;
    keepAliveMs?: number;
  };
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  // the install manifest was served as application/octet-stream.
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

/**
 * iOS asks for these at the site root when it adds a page to
 * the home screen; both answer with the opaque 180 px touch icon.
 */
export const TOUCH_ICON_ALIASES: ReadonlySet<string> = new Set([
  '/apple-touch-icon.png',
  '/apple-touch-icon-precomposed.png'
]);
export const TOUCH_ICON_PATH = '/icons/apple-touch-icon.png';

/**
 * Cache policy for a static file (path relative to the renderer root, with a
 * leading slash). The page, its install manifest and the icons revalidate on
 * every use: a phone must never keep an old logo or an old page.
 */
export function staticCacheControl(rel: string): string {
  if (rel === '/index.html' || rel === '/manifest.webmanifest' || rel === '/sw.js' || rel.startsWith('/icons/')) return 'no-cache';
  return 'public, max-age=86400';
}

/**
 * every file of the app page (for the phone's offline copy) and a
 * version that changes when any of them does.
 */
export function offlineManifest(root: string): { version: string; files: string[] } {
  const files: string[] = [];
  const h = crypto.createHash('sha256');
  const walk = (dir: string): void => {
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && !e.name.endsWith('.map') && e.name !== 'sw.js') {
        const rel = '/' + path.relative(root, p).split(path.sep).join('/');
        const st = fs.statSync(p);
        files.push(rel);
        h.update(`${rel}:${st.size}:${st.mtimeMs}\n`);
      }
    }
  };
  walk(root);
  return { version: h.digest('hex').slice(0, 16), files };
}

/** CSP for the remote app page: mirrors ui/index.html, but 'self' only for
 *  script and connect (the event stream is same-origin SSE). */
const APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "frame-src https: http:; img-src 'self' data: blob: https: http:; " +
  "media-src 'self' https: http: blob:; connect-src 'self'; " +
  "font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'";

/** /api/invoke body cap: upload channels carry file text up to the 20 MB
 *  dispatch cap; dispatch() then enforces the per-class argument cap. */
const INVOKE_BODY_MAX = 20 * 1024 * 1024;

interface RateState {
  hits: number[];
}

import { RejectionLog, maskRemoteAddress } from './diagnostics';

export class RemoteServer {
  private server: http.Server | null = null;
  private sockets = new Set<import('node:net').Socket>();
  private rate = new Map<string, RateState>();
  private status: RemoteStatus = { running: false, port: 0, error: null };
  /** Step 3c: bounded ring of rejected connections/requests. */
  readonly rejections = new RejectionLog();
  private machineHost: string;

  constructor(private readonly deps: RemoteServerDeps) {
    this.machineHost = deps.machineHost ?? os.hostname();
  }

  get currentStatus(): RemoteStatus {
    return this.status;
  }

  /** Step 3d: currently open TCP connections (Settings panel indicator). */
  connected(): number {
    return this.sockets.size;
  }

  /** Begin listening. Port 0 = ephemeral. Errors land in the status, never thrown. */
  start(port: number): Promise<void> {
    if (this.server) return Promise.resolve();
    return new Promise((resolve) => {
      const maxBody = this.deps.maxBodyBytes ?? 2 * 1024 * 1024;
      const to = this.deps.httpTimeouts ?? {};
      const requestTimeout = to.requestMs ?? 120_000;
      // Node rejects headersTimeout > requestTimeout, so a test that shortens
      // the request window must not be left with a longer header window.
      const headersTimeout = Math.min(to.headersMs ?? 30_000, requestTimeout || Number.MAX_SAFE_INTEGER);
      const srv = http.createServer({
        maxHeaderSize: 8 * 1024,
        requestTimeout,
        headersTimeout,
        keepAliveTimeout: to.keepAliveMs ?? 65_000
      }, (req, res) => {
        this.onRequest(req, res, maxBody);
      });
      srv.on('connection', (socket) => {
        this.sockets.add(socket);
        socket.on('close', () => this.sockets.delete(socket));
        const remote = socket.remoteAddress ?? '';
        const mode = this.deps.settings().remoteMode ?? 'tailscale';
        // a debug line for every ACCEPTED connection too (masked,
        // like the rejections log). Without it, a user report of "the phone
        // shows a white screen" cannot be separated from "the request never
        // reached this machine" - the log stays silent either way.
        this.deps.logger.debug('remote', `connection from ${maskRemoteAddress(remote)}`);
        if (!isAllowedRemoteAddress(remote, mode)) {
          // One line per rejected connection, never the token.
          this.deps.logger.warn(
            'remote',
            `rejected connection from ${remote} (mode ${mode})`
          );
          this.rejections.push('address not allowed', remote);
          socket.destroy();
          return;
        }
        const maxConn = this.deps.maxConnections ?? 100;
        if (this.sockets.size > maxConn) {
          this.rejections.push('connection cap', remote);
          this.deps.logger.warn('remote', `connection cap (${maxConn}) reached`);
          socket.destroy();
        }
      });
      srv.on('error', (e) => {
        const errno = e as NodeJS.ErrnoException;
        const msg =
          errno.code === 'EADDRINUSE'
            ? `port ${port} is already in use`
            : e instanceof Error
              ? e.message
              : String(e);
        this.status = { running: false, port, error: msg };
        this.deps.logger.error('remote', 'server error: ' + msg);
        resolve(); // do not hang: a busy port reports via the status
      });
      srv.listen(port, () => {
        const addr = srv.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        this.status = { running: true, port: actualPort, error: null };
        this.server = srv;
        this.deps.logger.info(
          'remote',
          `listening on port ${actualPort} (mode ${this.deps.settings().remoteMode})`
        );
        resolve();
      });
    });
  }

  /** Stop and close every connection. */
  stop(): Promise<void> {
    return new Promise((resolve) => {
      for (const s of this.sockets) s.destroy();
      this.sockets.clear();
      if (!this.server) {
        this.status = { running: false, port: 0, error: null };
        resolve();
        return;
      }
      const srv = this.server;
      this.server = null;
      srv.close(() => {
        this.status = { running: false, port: 0, error: null };
        resolve();
      });
      srv.closeAllConnections();
    });
  }

  // ------------------------------------------------------------------ //

  private sendJson(
    res: http.ServerResponse,
    status: number,
    obj: unknown,
    extra?: Record<string, string>
  ): void {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      ...this.securityHeaders(false),
      ...extra
    });
    res.end(body);
  }

  private securityHeaders(isHtml: boolean): Record<string, string> {
    const h: Record<string, string> = {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY'
    };
    if (isHtml) h['Content-Security-Policy'] = APP_CSP;
    return h;
  }

  private clientIp(req: http.IncomingMessage): string {
    return req.socket?.remoteAddress ?? '';
  }

  /**
   * Sliding-window limiter. Returns true when `key` is over `rl`. Rejected
   * hits are NOT recorded, so a client that backs off recovers after one
   * window instead of being locked out while it keeps retrying.
   */
  private overLimit(
    key: string,
    rl: { max: number; windowMs: number }
  ): boolean {
    const now = Date.now();
    const st = this.rate.get(key) ?? { hits: [] };
    st.hits = st.hits.filter((t) => now - t < rl.windowMs);
    if (st.hits.length >= rl.max) {
      this.rate.set(key, st);
      return true;
    }
    st.hits.push(now);
    this.rate.set(key, st);
    if (this.rate.size > 2000) {
      for (const [k, v] of this.rate) {
        if (!v.hits.length || now - v.hits[v.hits.length - 1] > 60_000) {
          this.rate.delete(k);
        }
      }
    }
    return false;
  }

  private strictLimited(ip: string): boolean {
    return this.overLimit(
      'ip:' + ip,
      this.deps.rateLimit ?? { max: 30, windowMs: 10_000 }
    );
  }

  private reject429(res: http.ServerResponse, ip: string): void {
    this.rejections.push('rate limited', ip);
    this.sendJson(res, 429, { error: 'too many requests' }, { 'Retry-After': '10' });
  }

  /**
   * Read the request body up to `max` bytes. On overflow the 413 is written
   * itself and the socket destroyed, then the promise rejects.
   */
  private readBody(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    max: number
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let aborted = false;
      req.on('data', (c: Buffer) => {
        if (aborted) return;
        size += c.length;
        if (size > max) {
          aborted = true;
          this.sendJson(res, 413, { error: 'body too large' });
          req.destroy();
          reject(new Error('body too large'));
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!aborted) resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', (e) => {
        if (!aborted) reject(e);
      });
    });
  }

  /** Resolve a static file inside rendererDir, or null if not servable. */
  private resolveStatic(reqPath: string): string | null {
    let p: string;
    try {
      p = decodeURIComponent(reqPath);
    } catch {
      return null; // bad percent-encoding
    }
    if (p.includes('\\')) return null; // backslash traversal
    // Re-check after decoding (catches %2e%2e and double encoding)
    let decoded = p;
    for (let i = 0; i < 3; i++) {
      let d: string;
      try {
        d = decodeURIComponent(decoded);
      } catch {
        return null;
      }
      if (d === decoded) break;
      decoded = d;
    }
    if (decoded.split('/').some((seg) => seg === '..')) return null;
    const file = path.resolve(this.deps.rendererDir, '.' + path.posix.sep + decoded.replace(/^\//, ''));
    const root = path.resolve(this.deps.rendererDir);
    if (file !== root && !file.startsWith(root + path.sep)) return null;
    return file;
  }

  private serveStatic(
    res: http.ServerResponse,
    reqPath: string,
    isAppRoute: boolean
  ): void {
    const root = path.resolve(this.deps.rendererDir);
    if (TOUCH_ICON_ALIASES.has(reqPath)) reqPath = TOUCH_ICON_PATH;
    const file = this.resolveStatic(reqPath);
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
      const ext = path.extname(file).toLowerCase();
      const mime = MIME[ext] ?? 'application/octet-stream';
      const rel = '/' + path.relative(root, file).split(path.sep).join('/');
      const head: Record<string, string> = {
        'Content-Type': mime,
        ...this.securityHeaders(mime.startsWith('text/html'))
      };
      head['Cache-Control'] = staticCacheControl(rel);
      fs.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(500, this.securityHeaders(false));
          res.end('Internal error');
          return;
        }
        res.writeHead(200, { ...head, 'Content-Length': data.length });
        res.end(data);
      });
      return;
    }
    // SPA fallback: extension-less app routes get index.html
    if (isAppRoute) {
      const index = path.join(root, 'index.html');
      if (fs.existsSync(index)) {
        fs.readFile(index, (err, data) => {
          if (err) {
            res.writeHead(500, this.securityHeaders(true));
            res.end('Internal error');
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache',
            ...this.securityHeaders(true)
          });
          res.end(data);
        });
        return;
      }
    }
    res.writeHead(404, this.securityHeaders(false));
    res.end('Not found');
  }

  private async onRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    maxBody: number
  ): Promise<void> {
    const ip = this.clientIp(req);
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      res.writeHead(400, this.securityHeaders(false));
      res.end('Bad request');
      return;
    }
    const pathname = decodeURIComponent(url.pathname);
    const method = req.method ?? 'GET';

    // DNS-rebinding protection: check the Host header on every request.
    const s = this.deps.settings();
    const host = req.headers['host'] ?? '';
    if (!hostAllowed(host, s.remoteExtraHosts ?? [], this.machineHost)) {
      this.deps.logger.warn('remote', `rejected request, bad Host: ${host}`);
      this.rejections.push('bad host', ip);
      this.sendJson(res, 400, { error: 'bad host' });
      return;
    }

    // ---- API routes ----
    if (url.pathname === '/api/hello') {
      if (this.strictLimited(ip)) return this.reject429(res, ip);
      if (method !== 'GET') {
        this.sendJson(res, 405, { error: 'method not allowed' });
        return;
      }
      this.sendJson(res, 200, {
        name: this.deps.appInfo.name,
        version: this.deps.appInfo.version,
        pairingRequired: true
      });
      return;
    }
    if (url.pathname === '/api/pair') {
      if (this.strictLimited(ip)) return this.reject429(res, ip);
      if (method !== 'POST') {
        this.sendJson(res, 405, { error: 'method not allowed' });
        return;
      }
      let body: string;
      try {
        body = await this.readBody(req, res, maxBody);
      } catch {
        return; // 413 already sent (or the client went away)
      }
      if (!this.deps.auth?.handlePair) {
        this.sendJson(res, 501, { error: 'not implemented' });
        return;
      }
      await this.deps.auth.handlePair(req, res, body);
      return;
    }
    const protectedRoutes =
      url.pathname === '/api/invoke' ||
      url.pathname === '/api/events' ||
      url.pathname === '/api/capabilities' ||
      pathname.startsWith('/cover/') ||
      pathname.startsWith('/mcache/') ||
      pathname.startsWith('/local/') ||
      pathname.startsWith('/proxy/');
    if (protectedRoutes) {
      if (!this.deps.auth) {
        this.sendJson(res, 501, { error: 'not implemented' });
        return;
      }
      const auth = await this.deps.auth.verify(req);
      if (!auth.ok) {
        // Failed auth is the only protected-route traffic counted against
        // the strict per-IP bucket (brute-force guard).
        if (this.strictLimited(ip)) return this.reject429(res, ip);
        this.rejections.push('auth failed', ip);
        this.sendJson(res, auth.status, { error: auth.body });
        return;
      }
      if (
        this.overLimit(
          'dev:' + auth.device.id,
          this.deps.authRateLimit ?? { max: 1200, windowMs: 10_000 }
        )
      ) {
        return this.reject429(res, ip);
      }
      if (url.pathname === '/api/invoke') {
        if (method !== 'POST') {
          this.sendJson(res, 405, { error: 'method not allowed' });
          return;
        }
        if (!this.deps.api?.invoke) {
          this.sendJson(res, 501, { error: 'not implemented' });
          return;
        }
        let body: string;
        try {
          // Upload channels may carry file text up to the 20 MB dispatch
          // cap; the per-class argument cap is enforced in
          // dispatch(), the body cap here only bounds what we buffer.
          body = await this.readBody(req, res, INVOKE_BODY_MAX);
        } catch {
          return; // 413 already sent (or the client went away)
        }
        await this.deps.api.invoke(req, res, body, auth.device);
        return;
      }
      if (url.pathname === '/api/events') {
        if (!this.deps.api?.events) {
          this.sendJson(res, 501, { error: 'not implemented' });
          return;
        }
        this.deps.api.events(req, res, auth.device);
        return;
      }
      if (url.pathname === '/api/capabilities') {
        if (!this.deps.api?.capabilities) {
          this.sendJson(res, 501, { error: 'not implemented' });
          return;
        }
        this.deps.api.capabilities(req, res, auth.device);
        return;
      }
      if (pathname.startsWith('/cover/')) {
        if (!this.deps.api?.cover) {
          this.sendJson(res, 501, { error: 'not implemented' });
          return;
        }
        const hash = pathname.slice('/cover/'.length);
        await this.deps.api.cover(req, res, hash, auth.device);
        return;
      }
      if (pathname.startsWith('/mcache/')) {
        if (!this.deps.api?.mangaImage) {
          this.sendJson(res, 501, { error: 'not implemented' });
          return;
        }
        await this.deps.api.mangaImage(req, res, pathname.slice('/mcache/'.length), auth.device);
        return;
      }
      if (pathname.startsWith('/local/')) {
        if (!this.deps.api?.local) {
          this.sendJson(res, 501, { error: 'not implemented' });
          return;
        }
        await this.deps.api.local(req, res, pathname.slice('/local/'.length), auth.device);
        return;
      }
      if (pathname.startsWith('/proxy/')) {
        if (!this.deps.api?.proxy) {
          this.sendJson(res, 501, { error: 'not implemented' });
          return;
        }
        const parts = pathname.slice('/proxy/'.length).split('/').filter(Boolean);
        await this.deps.api.proxy(req, res, parts, auth.device);
        return;
      }
      this.sendJson(res, 404, { error: 'not found' });
      return;
    }

    // ---- Static UI ----
    if (
      this.overLimit(
        'static:' + ip,
        this.deps.staticRateLimit ?? { max: 300, windowMs: 10_000 }
      )
    ) {
      return this.reject429(res, ip);
    }
    // the installed phone app's file list (the service worker keeps
    // these so the app opens with the computer off). Public like the files.
    if (pathname === '/offline-manifest.json' && method === 'GET') {
      const body = JSON.stringify(offlineManifest(path.resolve(this.deps.rendererDir)));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', ...this.securityHeaders(false) });
      res.end(body);
      return;
    }
    const isAppRoute = !path.extname(pathname) && method === 'GET';
    this.serveStatic(res, pathname, isAppRoute);
  }
}
