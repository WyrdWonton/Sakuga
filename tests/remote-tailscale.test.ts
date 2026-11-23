/**
 * running behind `tailscale serve` (HTTPS).
 *
 * tailscale serve proxies to the local port: the connection arrives from
 * loopback, carries `X-Forwarded-Proto: https`, and the `Host` header is
 * the MagicDNS name (`*.ts.net`). These tests replay that exact shape with
 * simulated requests against a live RemoteServer and assert:
 *   - loopback is allowed in every enabled mode
 *   - the pairing cookie is `Secure` only when the forwarded proto is
 *     https (trusted only from loopback)
 *   - Tailscale identity headers are never used for authentication —
 *     pairing and the device token stay the only credentials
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
import { StreamProxy } from '../core/remote/proxy';
import { RemoteAuthService, REMOTE_COOKIE } from '../core/remote/auth';
import { isAllowedRemoteAddress, type RemoteMode } from '../core/remote/ranges';
import { Logger } from '../core/log/logger';
import type { IpcHandler } from '../core/log/ipc-log';

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

function tmpRenderer(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-ts-ui-'));
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  return dir;
}

function req(
  port: number,
  method: string,
  url: string,
  opts: { body?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { host: '127.0.0.1', port, method, path: url, headers: opts.headers ?? {}, agent: false },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body })
        );
      }
    );
    r.on('error', (e) => reject(e));
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

function setCookie(res: { headers: http.IncomingHttpHeaders }): string {
  const h = res.headers['set-cookie'];
  if (Array.isArray(h)) return h.join('; ');
  return typeof h === 'string' ? h : '';
}

interface TsEnv {
  srv: RemoteServer;
  port: number;
  service: RemoteAuthService;
  logger: Logger;
}

/** Full stack on an ephemeral loopback port, given mode, no real network. */
async function start(mode: RemoteMode): Promise<TsEnv> {
  db.closeDb();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-ts-'));
  db.openDb(dataDir);
  const logger = new Logger({ dataDir, flushIntervalMs: 50 });
  const handlers = new Map<string, IpcHandler>();
  handlers.set('app:info', () => ({ name: 'Sakuga' }));
  const service = new RemoteAuthService(logger);
  const appInfo = { name: 'Sakuga', version: '0.3.0' };
  const proxy = new StreamProxy({
    log: logger,
    fetchStreamImpl: async () => {
      throw new Error('network disabled in tailscale tests');
    }
  });
  const srv = new RemoteServer({
    rendererDir: tmpRenderer(),
    logger,
    settings: () => ({
      remoteEnabled: true,
      remoteMode: mode,
      remotePort: 0,
      remoteKeepAwake: false,
      remoteExtraHosts: []
    }),
    appInfo,
    handlers: () => handlers,
    auth: service,
    api: createRemoteApi({ appInfo, handlers: () => handlers, logger, proxy })
  });
  await srv.start(0);
  return { srv, port: srv.currentStatus.port, service, logger };
}

async function stop(env: TsEnv): Promise<void> {
  await env.srv.stop();
  await sleep(80); // let the logger flush
  env.logger.close?.();
  db.closeDb();
}

test('loopback is allowed in every enabled mode (3b)', () => {
  for (const mode of ['local', 'tailscale', 'lan'] as const) {
    assert.equal(isAllowedRemoteAddress('127.0.0.1', mode), true, `v4 ${mode}`);
    assert.equal(isAllowedRemoteAddress('::1', mode), true, `v6 ${mode}`);
  }
});

test('simulated tailscale serve request pairs and gets a Secure cookie (3b)', async () => {
  const env = await start('local');
  try {
    const p = env.service.createPairing();
    const pairRes = await req(env.port, 'POST', '/api/pair', {
      body: JSON.stringify({ value: p.code, label: 'TS Phone' }),
      headers: {
        Host: 'sakuga-abc12.ts.net',
        'X-Forwarded-Proto': 'https',
        'User-Agent': 'iPhone, Safari'
      }
    });
    assert.equal(pairRes.status, 200, 'pairing should succeed');
    const cookie = setCookie(pairRes);
    assert.ok(cookie.startsWith(REMOTE_COOKIE + '='), 'cookie name: ' + cookie);
    assert.ok(cookie.includes('Secure'), 'Secure flag over forwarded https: ' + cookie);
    assert.ok(cookie.includes('HttpOnly'), 'HttpOnly flag: ' + cookie);
    const paired = JSON.parse(pairRes.body) as {
      ok: boolean;
      token: string;
      device: { id: string; label: string };
    };
    assert.equal(paired.ok, true);
    // The paired cookie must work on an authenticated route with the
    // tailscale-serve headers (Host *.ts.net) still in force.
    const cap = await req(env.port, 'GET', '/api/capabilities', {
      headers: {
        Host: 'sakuga-abc12.ts.net',
        'X-Forwarded-Proto': 'https',
        cookie: REMOTE_COOKIE + '=' + paired.token
      }
    });
    assert.equal(cap.status, 200, 'authenticated capabilities call');
  } finally {
    await stop(env);
  }
});

test('plain http loopback pairing gets no Secure flag (3b)', async () => {
  const env = await start('local');
  try {
    const p = env.service.createPairing();
    const pairRes = await req(env.port, 'POST', '/api/pair', {
      body: JSON.stringify({ value: p.code, label: 'HTTP Phone' }),
      headers: { 'User-Agent': 'Android, Chrome' }
    });
    assert.equal(pairRes.status, 200);
    const cookie = setCookie(pairRes);
    assert.ok(cookie.includes(REMOTE_COOKIE), 'cookie present');
    assert.ok(!/(\b|\s)Secure\b/.test(cookie), 'no Secure on plain http: ' + cookie);
  } finally {
    await stop(env);
  }
});

test('Tailscale identity headers never authenticate (3b)', async () => {
  const env = await start('local');
  try {
    // The headers tailscale serve adds on the real proxy — none of them
    // may grant access; only pairing + the device token do.
    const res = await req(env.port, 'GET', '/api/capabilities', {
      headers: {
        Host: 'sakuga-abc12.ts.net',
        'X-Forwarded-Proto': 'https',
        'Tailscale-User': 'alice@example.com',
        'Tailscale-Device': 'fake-device-id',
        'Tailscale-Hostname': 'sakuga-abc12'
      }
    });
    assert.equal(res.status, 401, 'identity headers must not pair: ' + res.status);
  } finally {
    await stop(env);
  }
});
