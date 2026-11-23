/**
 * diagnostics "Remote access" section.
 *
 * Covers the redaction helpers (address masking + bounded rejection ring),
 * the StreamProxy counters, and that the live server records rejected
 * requests while the diagnostics output never carries a full client address.
 * Loopback HTTP only — no network.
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
import { RemoteAuthService } from '../core/remote/auth';
import {
  collectRemoteDiagnostics,
  maskRemoteAddress,
  RejectionLog,
  REJECTION_HISTORY
} from '../core/remote/diagnostics';
import { Logger } from '../core/log/logger';
import type { IpcHandler } from '../core/log/ipc-log';

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

function tmpRenderer(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-dx-ui-'));
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  return dir;
}

function req(
  port: number,
  method: string,
  url: string,
  opts: { body?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { host: '127.0.0.1', port, method, path: url, headers: opts.headers ?? {}, agent: false },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      }
    );
    r.on('error', (e) => reject(e));
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

interface DxEnv {
  srv: RemoteServer;
  port: number;
  logger: Logger;
}

/** Full stack on an ephemeral loopback port, no real network. */
async function start(): Promise<DxEnv> {
  db.closeDb();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-dx-'));
  db.openDb(dataDir);
  const logger = new Logger({ dataDir, flushIntervalMs: 50 });
  const handlers = new Map<string, IpcHandler>();
  handlers.set('app:info', () => ({ name: 'Sakuga' }));
  const service = new RemoteAuthService(logger);
  const appInfo = { name: 'Sakuga', version: '0.3.0' };
  const proxy = new StreamProxy({
    log: logger,
    fetchStreamImpl: async () => {
      throw new Error('network disabled in diagnostics tests');
    }
  });
  const srv = new RemoteServer({
    rendererDir: tmpRenderer(),
    logger,
    settings: () => ({
      remoteEnabled: true,
      remoteMode: 'local',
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
  return { srv, port: srv.currentStatus.port, logger };
}

async function stop(env: DxEnv): Promise<void> {
  await env.srv.stop();
  await sleep(80); // let the logger flush
  env.logger.close?.();
  db.closeDb();
}

test('maskRemoteAddress masks client addresses (3c)', () => {
  assert.equal(maskRemoteAddress('192.168.1.10'), '192.168.x.x');
  assert.equal(maskRemoteAddress('10.0.0.5'), '10.0.x.x');
  assert.equal(maskRemoteAddress('127.0.0.1'), '127.0.x.x');
  assert.equal(maskRemoteAddress('100.64.0.7'), '100.64.x.x');
  assert.equal(maskRemoteAddress('::1'), '::x');
  assert.equal(maskRemoteAddress('fd7a:115c:a1e0::48'), 'fd7a:115c:x');
  assert.equal(maskRemoteAddress('::ffff:192.168.1.10'), '::ffff:192.168.x.x');
  assert.equal(maskRemoteAddress(''), 'unknown');
  assert.equal(maskRemoteAddress('unknown'), 'unknown');
  assert.equal(maskRemoteAddress('localhost'), 'localhost');
});

test('RejectionLog keeps the last 20 entries, newest first (3c)', () => {
  const log = new RejectionLog();
  for (let i = 0; i < 25; i++) log.push('reason' + i, '10.0.' + i + '.1', 1000 + i);
  const rec = log.recent();
  assert.equal(rec.length, 20);
  assert.equal(rec[0].reason, 'reason24');
  assert.equal(rec[0].at, 1024);
  assert.equal(rec[19].reason, 'reason5');
  log.clear();
  assert.equal(log.recent().length, 0);
});

test('collectRemoteDiagnostics masks client addresses (3c)', () => {
  const out = collectRemoteDiagnostics({
    enabled: true,
    mode: 'tailscale',
    port: 14210,
    running: true,
    addresses: ['192.168.1.10'],
    devices: [{ label: 'iPhone 15', lastSeenAt: 123 }],
    rejections: [
      { reason: 'auth failed', ip: '203.0.113.9', at: 1 },
      { reason: 'bad host', ip: '198.51.100.4', at: 2 },
      { reason: 'address not allowed', ip: 'fd7a:115c:a1e0::48', at: 3 }
    ],
    proxy: { active: 0, issued: 4, served: 3, failed: 1 },
    lastError: null
  });
  assert.deepEqual(
    out.rejections.map((r) => r.address),
    ['203.0.113.x', '198.51.100.x', 'fd7a:115c:x']
  );
  const json = JSON.stringify(out);
  assert.ok(!json.includes('203.0.113.9'), 'full client v4 leaked');
  assert.ok(!json.includes('198.51.100.4'), 'full client v4 leaked');
  assert.ok(!json.includes('fd7a:115c:a1e0::48'), 'full client v6 leaked');
  assert.equal(out.deviceCount, 1);
  assert.equal(out.devices[0].label, 'iPhone 15');
  assert.equal(out.proxy.issued, 4);
  const many = Array.from({ length: 50 }, (_, i) => ({
    reason: 'r',
    ip: '203.0.113.' + (i % 250 + 1),
    at: i
  }));
  const out2 = collectRemoteDiagnostics({
    enabled: false,
    mode: 'local',
    port: 0,
    running: false,
    addresses: [],
    devices: [],
    rejections: many,
    proxy: { active: 0, issued: 0, served: 0, failed: 0 },
    lastError: 'port in use'
  });
  assert.equal(out2.rejections.length, REJECTION_HISTORY);
  assert.equal(out2.lastError, 'port in use');
});

test('StreamProxy counters track issued, served and failed (3c)', async () => {
  const upstream = http.createServer((_q, res) => {
    res.writeHead(200, { 'content-type': 'video/mp4' });
    res.end('media-bytes');
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
  const up = upstream.address();
  const upPort = typeof up === 'object' && up ? up.port : 0;
  const proxy = new StreamProxy({ allowPrivateHosts: true });
  const srv = http.createServer((rq, res) => {
    const m = /^\/proxy\/([^/]+)\/([^/]+)$/.exec(rq.url ?? '');
    if (m) void proxy.handle(m[1], m[2], rq, res);
    else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  try {
    assert.equal(proxy.stats.issued, 0);
    const issued = proxy.issue('http://127.0.0.1:' + upPort + '/x.mp4');
    assert.equal(proxy.stats.issued, 1);
    const ok = await req(port, 'GET', issued);
    assert.equal(ok.status, 200, 'proxied media: ' + ok.status);
    assert.equal(ok.body, 'media-bytes');
    assert.equal(proxy.stats.served, 1);
    assert.equal(proxy.stats.active, 0);
    const bad = await req(port, 'GET', '/proxy/nope/bad');
    assert.equal(bad.status, 403);
    assert.equal(proxy.stats.failed, 1);
  } finally {
    srv.close();
    upstream.close();
    await sleep(80);
  }
});

test('server records rejected requests and diagnostics masks them (3c)', async () => {
  const env = await start();
  try {
    const badHost = await req(env.port, 'GET', '/api/hello', {
      headers: { Host: 'evil.example' }
    });
    assert.equal(badHost.status, 400, 'bad host rejected');
    const unauth = await req(env.port, 'GET', '/api/capabilities');
    assert.equal(unauth.status, 401, 'unauthenticated rejected');
    const raw = env.srv.rejections.recent();
    const reasons = raw.map((r) => r.reason);
    assert.ok(reasons.includes('bad host'), 'bad host recorded: ' + JSON.stringify(reasons));
    assert.ok(reasons.includes('auth failed'), 'auth failure recorded: ' + JSON.stringify(reasons));
    const diag = collectRemoteDiagnostics({
      enabled: true,
      mode: 'local',
      port: env.port,
      running: true,
      addresses: [],
      devices: [],
      rejections: raw,
      proxy: { active: 0, issued: 0, served: 0, failed: 0 },
      lastError: null
    });
    const json = JSON.stringify(diag);
    for (const r of raw) {
      if (r.ip && r.ip !== 'unknown' && r.ip !== 'localhost') {
        assert.ok(!json.includes(r.ip), 'full client ip leaked: ' + r.ip);
      }
    }
    for (const x of diag.rejections) {
      assert.ok(x.address !== '' && !/\d\.\d\.\d\.$/.test(x.address), 'address masked: ' + x.address);
    }
  } finally {
    await stop(env);
  }
});

// ---------------------------------------------------------------------------
// the connection self-test rides along in the remote section, so a
// Diagnostics screenshot answers ("white screen on my phone") on its
// own. It must survive the collector intact, and it must not smuggle in an
// unmasked client address.
// ---------------------------------------------------------------------------

test('5a: the self-test summary passes through the collector, capped and masked', () => {
  const selftest = {
    at: 1700000000000,
    server: { running: true, port: 47800, mode: 'tailscale', error: null, connections: 1 },
    checks: Array.from({ length: 30 }, (_, i) => ({
      id: 'loopback',
      ok: true,
      detail: 'loopback 127.0.0.1:47800 answered HTTP 200 #' + i
    })),
    urls: Array.from({ length: 9 }, (_, i) => ({ label: 'L' + i, url: 'http://100.98.125.37:47800/' + i })),
    tailscale: {
      present: true,
      ip: '100.98.125.37',
      serveName: 'box.tail73b578.ts.net',
      serveBackendPort: 47800,
      servePortMismatch: false
    }
  };
  const out = collectRemoteDiagnostics({
    enabled: true,
    mode: 'tailscale',
    port: 47800,
    running: true,
    addresses: ['100.98.125.37'],
    devices: [],
    rejections: [{ reason: 'not-a-tailnet-address', ip: '203.0.113.9', at: 5 }],
    proxy: { active: 0, issued: 0, served: 0, failed: 0 },
    lastError: null,
    selftest
  });
  assert.ok(out.selftest, 'the summary is present');
  assert.equal(out.selftest.checks.length, 12, 'checks capped');
  assert.equal(out.selftest.urls.length, 4, 'urls capped');
  assert.equal(out.selftest.tailscale?.serveName, 'box.tail73b578.ts.net');
  assert.equal(out.selftest.server.port, 47800);
  // the machine's own address may appear; a client's must not
  assert.ok(!JSON.stringify(out).includes('203.0.113.9'), 'client address stays masked');
  assert.ok(JSON.stringify(out).includes('203.0.113.x'));

  // no self-test => no field (remote off: nothing was probed)
  const off = collectRemoteDiagnostics({
    enabled: false,
    mode: 'tailscale',
    port: 47800,
    running: false,
    addresses: [],
    devices: [],
    rejections: [],
    proxy: { active: 0, issued: 0, served: 0, failed: 0 },
    lastError: null
  });
  assert.equal(off.selftest, undefined, 'absent when there is no self-test');
});
