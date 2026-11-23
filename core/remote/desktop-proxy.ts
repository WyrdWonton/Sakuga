/**
 * Loopback-only stream proxy listener for DESKTOP playback.
 *
 * A resolved stream is only playable through its capture session (the
 * hidden window's cookie jar + the headers the driver injects on that
 * session), so the desktop renderer cannot play the raw media URL: its own
 * session has none of that, and Cookie headers are browser-forbidden in
 * XHR. Instead the renderer plays the same signed proxy URLs a phone plays,
 * served here on a loopback-only http listener:
 *
 *   - binds 127.0.0.1 on an ephemeral port, never anything else;
 *   - exists only while a resolved stream is playing: started lazily on
 *     the first desktop resolve, stopped when the resolver's partition
 *     storage is cleared (idle or quit);
 *   - serves ONLY signed /proxy/<id>/<signature> URLs from the shared
 *     StreamProxy (HMAC + TTL; never an open proxy; no secrets in the
 *     URL). Because this listener is loopback-only and answers issued
 *     signed URLs alone, StreamProxy.handle() is called with
 *     loopbackServe, which skips the per-hop SSRF re-check on THIS path
 * only — the network-reachable remote path keeps the full an earlier version SSRF
 *     gate.
 *
 * The renderer origin (file: or the dev server) differs from this
 * listener's, so hls.js's cross-origin XHRs get permissive CORS headers.
 * That is bounded by the signature gate: the port is reachable only by
 * local processes, and only issued, signed, expiring URLs answer.
 */
import http from 'node:http';
import type { StreamProxy } from './proxy';

export interface DesktopStreamProxyOptions {
  proxy: StreamProxy;
  log?: (msg: string) => void;
}

export class DesktopStreamProxy {
  private server: http.Server | null = null;
  private base: string | null = null;
  private starting: Promise<string> | null = null;

  constructor(private readonly opts: DesktopStreamProxyOptions) {}

  /** Base URL while running (e.g. http://127.0.0.1:51234), else null. */
  get baseUrl(): string | null {
    return this.base;
  }

  get running(): boolean {
    return this.server !== null;
  }

  /**
   * Lazily start the loopback-only listener and resolve with its base URL.
   * Concurrent calls share one listener; a failed listen resets so the next
   * call may retry.
   */
  ensureStarted(): Promise<string> {
    if (this.base !== null) return Promise.resolve(this.base);
    if (this.starting) return this.starting;
    const proxy = this.opts.proxy;
    const log = this.opts.log;
    const server = http.createServer((req, res) => {
      const url = req.url ?? '/';
      // Cross-origin for the renderer; see the module comment.
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', '*');
        res.writeHead(204);
        res.end();
        return;
      }
      const parts = url.startsWith('/proxy/')
        ? url.slice('/proxy/'.length).split('/').filter(Boolean)
        : [];
      if (parts.length !== 2) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      // loopbackServe: this listener is 127.0.0.1-only and answers issued
      // signed URLs alone — see StreamProxy.handle's opts doc.
      void proxy
        .handle(parts[0], parts[1], req, res, { loopbackServe: true })
        .catch(() => {
          try {
            if (!res.headersSent) {
              res.writeHead(502, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'proxy error' }));
            } else {
              res.end();
            }
          } catch {
            /* client already gone */
          }
        });
    });
    this.server = server;
    this.starting = new Promise<string>((resolve, reject) => {
      server.once('error', (e) => {
        this.server = null;
        this.starting = null;
        reject(e);
      });
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;
        this.base = `http://127.0.0.1:${port}`;
        log?.(`loopback stream proxy on ${this.base} (desktop playback)`);
        resolve(this.base);
      });
    });
    return this.starting;
  }

  /** Stop the listener and drop open connections (quit / idle clear). */
  stop(): void {
    const server = this.server;
    this.server = null;
    this.base = null;
    this.starting = null;
    if (!server) return;
    try {
      (
        server as unknown as {
          closeAllConnections?: () => void;
        }
      ).closeAllConnections?.();
    } catch {
      /* not supported on this Node */
    }
    server.close(() => {});
    this.opts.log?.('loopback stream proxy stopped');
  }
}
