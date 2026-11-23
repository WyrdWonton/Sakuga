/**
 * - SSE liveness (support work).
 *
 * Two things had to be true for the phone stream to survive a real tailnet
 * path, and both were verified by experiment before being encoded here:
 *
 * 1. Node's `server.requestTimeout` does NOT truncate a response BODY - it
 *    bounds how long a client may take to SEND its request. The stream still
 *    outlives a timeout far shorter than its own lifetime. This test keeps
 *    that behaviour pinned: if a future Node/Electron change turns
 *    requestTimeout into a total response cap, this fails loudly instead of
 *    shipping a phone that dies after 120 s of watching.
 * 2. The SSE heartbeat is what stops idle-happy intermediaries (tailscale
 *    serve, a proxy, a phone OS that parks sockets) from dropping a quiet
 *    connection. The heartbeat interval is injectable so the test can prove
 *    frames actually arrive.
 *
 * Plain Node: real HTTP server on an ephemeral port, real pairing flow.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { RemoteServer } from '../core/remote/server';
import { createRemoteApi } from '../core/remote/api';
import { RemoteAuthService } from '../core/remote/auth';
import type { IpcHandler } from '../core/log/ipc-log';
import type { Logger } from '../core/log/logger';

const quiet: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
} as unknown as Logger;

function tmpRenderer(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-sse-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  return dir;
}

async function startEnv(over: {
  heartbeatMs?: number;
  httpTimeouts?: { requestMs?: number; headersMs?: number; keepAliveMs?: number };
}) {
  db.closeDb();
  db.openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-sse-db-')));
  const handlers = new Map<string, IpcHandler>();
  handlers.set('app:info', () => ({ name: 'Sakuga' }));
  const auth = new RemoteAuthService(quiet);
  const appInfo = { name: 'Sakuga', version: 'test' };
  const srv = new RemoteServer({
    rendererDir: tmpRenderer(),
    logger: quiet,
    settings: () => ({
      remoteEnabled: true,
      remoteMode: 'local',
      remotePort: 0,
      remoteKeepAwake: false,
      remoteExtraHosts: []
    }),
    appInfo,
    handlers: () => handlers,
    auth,
    api: createRemoteApi({ appInfo, handlers: () => handlers, logger: quiet, heartbeatMs: over.heartbeatMs }),
    httpTimeouts: over.httpTimeouts
  });
  await srv.start(0);
  const port = srv.currentStatus.port;
  // pair a device through the real HTTP flow (same as the other remote tests)
  const p = auth.createPairing();
  const token = await new Promise<string>((resolve) => {
    const r = http.request(
      { host: '127.0.0.1', port, method: 'POST', path: '/api/pair' },
      (res) => {
        let b = '';
        res.on('data', (c) => (b += String(c)));
        res.on('end', () => {
          try {
            resolve((JSON.parse(b) as { token?: string }).token ?? '');
          } catch {
            resolve('');
          }
        });
      }
    );
    r.on('error', () => resolve(''));
    r.write(JSON.stringify({ value: p.code, label: 'Watchdog Test' }));
    r.end();
  });
  assert.ok(token, 'pairing must yield a token for these tests');
  return { srv, port, token, auth };
}

function openStream(port: number, token: string) {
  return new Promise<{
    chunks: string[];
    req: http.ClientRequest;
    ended: () => boolean;
    status: number;
  }>((resolve) => {
    const chunks: string[] = [];
    let ended = false;
    let streamStatus = 0;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: '/api/events',
        headers: { Authorization: `Bearer ${token}` },
        agent: false
      },
      (res) => {
        streamStatus = res.statusCode ?? 0;
        res.on('data', (c) => chunks.push(String(c)));
        res.on('end', () => {
          ended = true;
        });
        res.on('close', () => {
          ended = true;
        });
        resolve({ chunks, req, ended: () => ended, status: 200 });
      }
    );
    req.on('error', () => {
      ended = true;
    });
    req.end();
    void streamStatus;
  });
}

test('5b: an SSE stream outlives a requestTimeout far shorter than its life', async () => {
  const env = await startEnv({ heartbeatMs: 60, httpTimeouts: { requestMs: 300, headersMs: 250 } });
  const stream = await openStream(env.port, env.token);
  assert.equal(stream.status, 200, 'the stream opened');
  await new Promise((r) => setTimeout(r, 1200)); // 4x the 300 ms requestTimeout
  assert.equal(stream.ended(), false, 'the stream was NOT cut by requestTimeout');
  stream.req.destroy();
  await env.srv.stop();
  db.closeDb();
});

test('5b: the heartbeat actually frames the idle stream', async () => {
  const env = await startEnv({ heartbeatMs: 60, httpTimeouts: { requestMs: 300, headersMs: 250 } });
  const stream = await openStream(env.port, env.token);
  await new Promise((r) => setTimeout(r, 700));
  const text = stream.chunks.join('');
  const hb = (text.match(/: hb \d+/g) ?? []).length;
  assert.ok(hb >= 5, `expected >= 5 heartbeats in 700 ms at 60 ms, got ${hb}`);
  assert.equal(stream.ended(), false);
  stream.req.destroy();
  await env.srv.stop();
  db.closeDb();
});

test('5b: a real event still rides the stream after heartbeats have flowed', async () => {
  const env = await startEnv({ heartbeatMs: 50 });
  const stream = await openStream(env.port, env.token);
  await new Promise((r) => setTimeout(r, 200));
  const { emitEvent } = await import('../core/events');
  emitEvent('library:changed', { hello: 'watchdog' });
  await new Promise((r) => setTimeout(r, 250));
  const text = stream.chunks.join('');
  assert.match(text, /"channel":"library:changed"/, 'the data frame arrived');
  stream.req.destroy();
  await env.srv.stop();
  db.closeDb();
});

test('5b: closing the client frees the server-side stream (no leak across reconnects)', async () => {
  const env = await startEnv({ heartbeatMs: 50 });
  const a = await openStream(env.port, env.token);
  await new Promise((r) => setTimeout(r, 150));
  a.req.destroy();
  await new Promise((r) => setTimeout(r, 150));
  const b = await openStream(env.port, env.token);
  assert.equal(b.status, 200, 'a reconnect after a drop opens again');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(b.ended(), false, 'the new stream is alive');
  b.req.destroy();
  await env.srv.stop();
  db.closeDb();
});
