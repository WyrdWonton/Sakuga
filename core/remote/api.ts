import fs from 'node:fs';
/**
 * Remote API: POST /api/invoke, GET /api/events (SSE),
 * GET /api/capabilities. All routes are authenticated by the server before
 * these hooks run.
 *
 * - invoke: JSON { channel, args } -> dispatch() with a synthetic
 *   { remote: true } event. Denied/unknown/unclassified channels all return
 *   the SAME generic error; errors never include stack traces.
 * - events: Server-Sent Events carrying emitEvent messages (best effort).
 *   Heartbeat comment every 15 s, Last-Event-ID ignored, per-device stream
 *   cap, sink unregistered on disconnect.
 * - capabilities: flags the remote UI uses to hide desktop-only features.
 */
import type http from 'node:http';
import { dispatch } from './dispatch';
import { addRemoteEventSink } from '../events';
import { StreamProxy, rewriteStreamForRemote } from './proxy';
import type { IpcHandler } from '../log/ipc-log';
import type { LogSink } from './auth';
import type { ApiHooks } from './server';

/** Structural cover-cache surface (core/covers.ts CoverCache satisfies it). */
export interface CoverServeLike {
  ok: boolean;
  status: number;
  body?: Uint8Array;
  contentType?: string;
}

export interface RemoteApiDeps {
  appInfo: { name: string; version: string };
  handlers: () => ReadonlyMap<string, IpcHandler>;
  logger: LogSink;
  /** Max concurrent SSE streams per device (default 4). */
  maxStreamsPerDevice?: number;
  /** The cover cache (GET /cover/<hash>). Absent = 501. */
  covers?: { serve(hash: string): Promise<CoverServeLike> };
  /** the manga image cache (phone reader pages and manga covers). */
  mangaCache?: { serve(hash: string): Promise<CoverServeLike> };
  /** Inject a StreamProxy (tests); one is created when omitted. */
  proxy?: StreamProxy;
  /**
 * SSE heartbeat interval, injectable for tests (default 15 s).
   * The heartbeat is the reason the stream survives an idle-happy intermediary
   * (tailscale serve, any reverse proxy): with measured Node behaviour, the
   * server's own request timeout does NOT truncate a response, so keeping the
   * bytes flowing is what actually holds the link open.
   */
  heartbeatMs?: number;
  /** the computer's downloads (GET /local/<id>); absent = 501 */
  local?: { answer(id: string, range: string | null): { status: number; headers: Record<string, string>; file: string | null; start: number; end: number } };
}

/**
 * a download's address on the computer (sakugalocal://media/<id>) is
 * /local/<id> for a phone, in any answer (streams, pages, covers, lists).
 */
/**
 * An invoke answer as a phone receives it. Downloads first: their /local/
 * address is served by this server, never by the stream proxy (which only
 * fetches web addresses); then web streams become signed proxy addresses.
 */
export function answerForRemote(channel: string, result: { ok: boolean; result?: unknown }, proxy: StreamProxy): { ok: boolean; result?: unknown } {
  return rewriteStreamForRemote(channel, rewriteLocalForRemote(result) as { ok: boolean; result?: unknown }, proxy);
}

export function rewriteLocalForRemote(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.startsWith('sakugalocal://media/') ? '/local/' + v.slice('sakugalocal://media/'.length) : v;
  if (depth > 12 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => rewriteLocalForRemote(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = rewriteLocalForRemote(x, depth + 1);
  return out;
}

const HEARTBEAT_MS = 15_000;
const DEFAULT_MAX_STREAMS = 4;

function json(res: http.ServerResponse, status: number, obj: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(obj));
}

export function createRemoteApi(deps: RemoteApiDeps): ApiHooks {
  const maxStreams = deps.maxStreamsPerDevice ?? DEFAULT_MAX_STREAMS;
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;
  const streamsByDevice = new Map<string, Set<http.ServerResponse>>();
  const proxy = deps.proxy ?? new StreamProxy({ log: deps.logger });
  const hooks: ApiHooks = {
    async invoke(req, res, body, device) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        deps.logger.warn('remote', 'invoke rejected: invalid JSON body', {
          device: device.id
        });
        json(res, 400, { error: 'Invalid request.' });
        return;
      }
      const obj = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as {
        channel?: unknown;
        args?: unknown;
      };
      const channel = typeof obj.channel === 'string' ? obj.channel : '';
      if (!channel) {
        json(res, 400, { error: 'Invalid request.' });
        return;
      }
      const args: unknown[] = Array.isArray(obj.args) ? obj.args : [];
      // dispatch() enforces the channel policy and the per-class argument
      // caps; it never throws and never leaks stack traces.
      const result = await dispatch(deps.handlers(), channel, args);
      // Remote clients get hls/mp4 stream + subtitle URLs
      // rewritten to signed proxy URLs (embed streams are never proxied).
      json(res, 200, answerForRemote(channel, result, proxy));
    },

    events(req, res, device) {
      let set = streamsByDevice.get(device.id);
      if (!set) {
        set = new Set();
        streamsByDevice.set(device.id, set);
      }
      if (set.size >= maxStreams) {
        json(res, 503, {
          error: `Too many event streams for this device (max ${maxStreams}).`
        });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write(': connected\n\n');
      set.add(res);

      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        set.delete(res);
        if (set.size === 0) streamsByDevice.delete(device.id);
        try {
          res.end();
        } catch {
          // socket already gone
        }
      };
      const unsubscribe = addRemoteEventSink((channel, payload) => {
        if (closed || res.writableEnded) return;
        let data: string;
        try {
          data = JSON.stringify({ channel, payload });
        } catch {
          return; // unserializable payload: best-effort stream, skip
        }
        try {
          res.write(`data: ${data}\n\n`);
        } catch {
          cleanup();
        }
      });
      // Heartbeat keeps proxies/connections alive; also proves liveness to
      // the client. Best-effort: a dead socket just closes the stream.
      const timer = setInterval(() => {
        if (res.writableEnded) return;
        try {
          res.write(`: hb ${Date.now()}\n\n`);
        } catch {
          cleanup();
        }
      }, heartbeatMs);
      timer.unref?.();
      const onCleanup = () => {
        clearInterval(timer);
        cleanup();
      };
      req.on('close', onCleanup);
      req.on('error', onCleanup);
      res.on('close', onCleanup);
    },

    capabilities(_req, res) {
      json(res, 200, {
        remote: true,
        canOpenFolders: false,
        hasTray: false,
        hasNotifications: false,
        protection: 'sandbox',
        app: { name: deps.appInfo.name, version: deps.appInfo.version }
      });
    },

    // Stream proxy route. parts = [<id>, <signature>].
    proxy(req, res, parts) {
      if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
        json(res, 400, { error: 'Invalid request.' });
        return;
      }
      void proxy.handle(parts[0], parts[1], req, res).catch(() => {
        try {
          if (!res.headersSent) json(res, 502, { error: 'Proxy failed.' });
          else res.destroy();
        } catch {
          /* socket already gone */
        }
      });
    }
  };

  // manga images, same route shape as covers, their own cache.
  if (deps.mangaCache) {
    const mc = deps.mangaCache;
    hooks.mangaImage = async (_req, res, hash) => {
      if (!/^[0-9a-f]{64}$/i.test(hash)) {
        json(res, 404, { error: 'Not found.' });
        return;
      }
      try {
        const r = await mc.serve(hash);
        if (!r.ok || r.body === undefined) {
          json(res, r.status === 503 ? 503 : 404, { error: r.status === 503 ? 'Image is not ready yet. Try again.' : 'Not found.' });
          return;
        }
        res.writeHead(200, { 'Content-Type': r.contentType ?? 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' });
        res.end(r.body);
      } catch {
        json(res, 503, { error: 'Image unavailable.' });
      }
    };
  }

  // the computer's downloads, for a paired phone (byte ranges)
  if (deps.local) {
    const local = deps.local;
    hooks.local = (req, res, id) => {
      const a = local.answer(id, typeof req.headers.range === 'string' ? req.headers.range : null);
      if (!a.file) {
        res.writeHead(a.status, a.headers);
        res.end();
        return;
      }
      res.writeHead(a.status, a.headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(a.file, { start: a.start, end: a.end });
      stream.on('error', () => res.destroy());
      req.on('close', () => stream.destroy());
      stream.pipe(res);
    };
  }

  // Cover route (only when a cover cache is wired in).
  if (deps.covers) {
    const covers = deps.covers;
    hooks.cover = async (_req, res, hash) => {
      if (!/^[0-9a-f]{64}$/i.test(hash)) {
        json(res, 404, { error: 'Not found.' });
        return;
      }
      try {
        const r = await covers.serve(hash);
        if (!r.ok || r.body === undefined) {
          json(res, r.status === 503 ? 503 : 404, {
            error:
              r.status === 503
                ? 'Cover is not ready yet. Try again.'
                : 'Not found.'
          });
          return;
        }
        res.writeHead(200, {
          'Content-Type': r.contentType ?? 'image/jpeg',
          // Same caching as the covercache:// protocol handler.
          'Cache-Control': 'private, max-age=31536000, immutable'
        });
        res.end(r.body);
      } catch {
        json(res, 503, { error: 'Cover unavailable.' });
      }
    };
  }

  return hooks;
}
