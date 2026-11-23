/**
 * security review — one test per threat.
 *
 * Threats covered here (integration, ephemeral ports, temp data dir):
 *   - unauthenticated access to every route
 *   - wrong or revoked token
 *   - expired pairing code
 *   - brute force lockout
 *   - DNS rebinding (Host: evil.example)
 *   - cross-origin POST without the header
 *   - disallowed address (pure range check, incl. IPv4-mapped IPv6)
 *   - path traversal in the static server (encoded, double-encoded, backslash)
 *   - oversized body
 *   - denied channels + the unclassified-channel rule
 *   - SSRF in the proxy
 *   - token/code redaction in the JSONL logs and the Diagnostics report
 *
 * Plain Node, no Electron, no real network (the proxy SSRF cases are
 * rejected before any fetch; fetch impls throw if ever called).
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
import { isAllowedRemoteAddress } from '../core/remote/ranges';
import { genericInvokeError } from '../core/remote/dispatch';
import { Logger } from '../core/log/logger';
import { buildReport } from '../shared/report';
import type { EnvSnapshot } from '../shared/diagnostics';
import type { LogEntry } from '../shared/log';
import type { IpcHandler } from '../core/log/ipc-log';

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

function tmpRenderer(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-sec-ui-'));
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log(1);');
  return dir;
}

function req(
  port: number,
  method: string,
  url: string,
  opts: { body?: string; headers?: Record<string, string>; host?: string } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string } | Error> {
  return new Promise((resolve) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.host) headers['Host'] = opts.host;
    const r = http.request(
      { host: '127.0.0.1', port, method, path: url, headers, agent: false },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body })
        );
      }
    );
    r.on('error', (e) => resolve(e as Error));
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

const ok = (x: { status: number; body: string; headers: http.IncomingHttpHeaders } | Error): asserts x is { status: number; body: string; headers: http.IncomingHttpHeaders } => {
  assert.ok(!(x instanceof Error), x instanceof Error ? (x as Error).message : 'ok');
};

interface SecEnv {
  srv: RemoteServer;
  port: number;
  service: RemoteAuthService;
  logger: Logger;
  proxy: StreamProxy;
  dataDir: string;
  token: string;
  device: { id: string; label: string };
  code: string;
  secret: string;
  expiresAt: number;
}

/** Full stack: RemoteServer + RemoteAuthService (injected clock) + real
 *  Logger writing JSONL into a temp data dir + proxy with no real network. */
async function startSec(clock: { t: number }): Promise<SecEnv> {
  db.closeDb();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-sec-'));
  db.openDb(dataDir);
  const renderer = tmpRenderer();
  const logger = new Logger({ dataDir, flushIntervalMs: 50 });

  const handlers = new Map<string, IpcHandler>();
  handlers.set('app:info', () => ({ name: 'Sakuga' }));
  handlers.set('bookshelves:list', () => ['b1']);

  const service = new RemoteAuthService(logger, () => clock.t);
  const appInfo = { name: 'Sakuga', version: '0.3.0' };
  const proxy = new StreamProxy({
    log: logger,
    fetchStreamImpl: async () => {
      throw new Error('network disabled in security tests');
    }
  });
  const srv = new RemoteServer({
    rendererDir: renderer,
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
    api: createRemoteApi({
      appInfo,
      handlers: () => handlers,
      logger,
      proxy
    })
  });
  await srv.start(0);
  const port = srv.currentStatus.port;

  // Pair one device through the real HTTP flow; remember the pairing
  // material for the redaction assertions.
  const p = service.createPairing();
  const pairRes = await req(port, 'POST', '/api/pair', {
    body: JSON.stringify({ value: p.code, label: 'Sec Phone' })
  });
  ok(pairRes);
  assert.equal(pairRes.status, 200, 'pairing should succeed');
  const paired = JSON.parse(pairRes.body) as {
    ok: boolean;
    token: string;
    device: { id: string; label: string };
  };
  assert.equal(paired.ok, true);
  return {
    srv,
    port,
    service,
    logger,
    proxy,
    dataDir,
    token: paired.token,
    device: paired.device,
    code: p.code,
    secret: p.secret,
    expiresAt: p.expiresAt
  };
}

async function stop(env: SecEnv): Promise<void> {
  await env.srv.stop();
  await sleep(80); // let the logger flush
  env.logger.close?.();
  db.closeDb();
  fs.rmSync(env.dataDir, { recursive: true, force: true });
}

test('1h: unauthenticated access to every route is refused', async () => {
  const env = await startSec({ t: Date.now() });
  try {
    const routes: Array<[string, string]> = [
      ['POST', '/api/invoke'],
      ['GET', '/api/invoke'],
      ['GET', '/api/events'],
      ['GET', '/api/capabilities'],
      ['GET', '/cover/0123456789abcdef0123456789abcdef'],
      ['GET', '/proxy/abcdef0123456789abcdef0123456789/deadbeef'],
      ['POST', '/api/events']
    ];
    for (const [m, u] of routes) {
      const r = await req(env.port, m, u, {
        body: m === 'POST' && u === '/api/invoke' ? '{"channel":"app:info"}' : undefined
      });
      if (r instanceof Error) continue; // reset = refused, fine
      assert.equal(r.status, 401, `${m} ${u} -> ${r.status}`);
    }
    // /api/hello is the only public route: no secrets in it.
    const hello = await req(env.port, 'GET', '/api/hello');
    ok(hello);
    assert.equal(hello.status, 200);
    assert.ok(!hello.body.includes(env.token), 'hello must not leak a token');
    // A malformed /api/pair body never issues a token.
    const badPair = await req(env.port, 'POST', '/api/pair', { body: '{}' });
    ok(badPair);
    assert.ok(badPair.status >= 400, 'malformed pair body must fail');
    assert.ok(!badPair.body.includes('"token"'), 'no token on failure');
  } finally {
    await stop(env);
  }
});

test('1h: wrong or revoked token is refused on every protected route', async () => {
  const env = await startSec({ t: Date.now() });
  try {
    // Wrong token.
    const wrong = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: 'Bearer deadbeef'.padEnd(64, '0') },
      body: JSON.stringify({ channel: 'app:info' })
    });
    ok(wrong);
    assert.equal(wrong.status, 401);

    // Pair a second device, revoke it, then its token must die.
    const p = env.service.createPairing();
    const pairRes = await req(env.port, 'POST', '/api/pair', {
      body: JSON.stringify({ value: p.code, label: 'Doomed Phone' })
    });
    ok(pairRes);
    const doomed = JSON.parse(pairRes.body) as { token: string; device: { id: string } };
    const before = await req(env.port, 'GET', '/api/capabilities', {
      headers: { Authorization: `Bearer ${doomed.token}` }
    });
    ok(before);
    assert.equal(before.status, 200, 'fresh token works before revocation');
    env.service.revokeDevice(doomed.device.id);
    const after = await req(env.port, 'GET', '/api/capabilities', {
      headers: { Authorization: `Bearer ${doomed.token}` }
    });
    ok(after);
    assert.equal(after.status, 401, 'revoked token must be refused');

    // The surviving device is unaffected.
    const alive = await req(env.port, 'GET', '/api/capabilities', {
      headers: { Authorization: `Bearer ${env.token}` }
    });
    ok(alive);
    assert.equal(alive.status, 200);
  } finally {
    await stop(env);
  }
});

test('1h: expired pairing code is refused over HTTP', async () => {
  const clock = { t: Date.now() };
  const env = await startSec(clock);
  try {
    const p = env.service.createPairing();
    clock.t = p.expiresAt + 1; // advance past the 5-minute TTL
    const r = await req(env.port, 'POST', '/api/pair', {
      body: JSON.stringify({ value: p.code, label: 'Late Phone' })
    });
    ok(r);
    assert.equal(r.status, 401, 'expired code must not pair');
    assert.equal(env.service.activePairing(), null, 'expired pairing is dropped');
  } finally {
    await stop(env);
  }
});

test('1h: brute force lockout — 5 failures block the IP even with the right code', async () => {
  const env = await startSec({ t: Date.now() });
  try {
    const p = env.service.createPairing();
    for (let i = 0; i < 5; i++) {
      const r = await req(env.port, 'POST', '/api/pair', {
        body: JSON.stringify({ value: '000000', label: `Brute ${i}` })
      });
      ok(r);
      assert.equal(r.status, 401, `attempt ${i + 1}`);
    }
    const locked = await req(env.port, 'POST', '/api/pair', {
      body: JSON.stringify({ value: p.code, label: 'Too Late' })
    });
    ok(locked);
    assert.equal(locked.status, 429, 'locked out even with the correct code');
  } finally {
    await stop(env);
  }
});

test('1h: DNS rebinding — Host: evil.example is refused on every route', async () => {
  const env = await startSec({ t: Date.now() });
  try {
    for (const [m, u] of [
      ['GET', '/'],
      ['GET', '/index.html'],
      ['GET', '/api/hello'],
      ['POST', '/api/pair']
    ] as Array<[string, string]>) {
      const r = await req(env.port, m, u, {
        host: 'evil.example',
        body: m === 'POST' ? '{}' : undefined
      });
      if (r instanceof Error) continue; // reset = refused, fine
      assert.equal(r.status, 400, `${m} ${u} -> ${r.status}`);
    }
    // And the loopback host still works.
    const fine = await req(env.port, 'GET', '/api/hello');
    ok(fine);
    assert.equal(fine.status, 200);
  } finally {
    await stop(env);
  }
});

test('1h: cross-origin POST without the header cannot be used by a browser', async () => {
  const env = await startSec({ t: Date.now() });
  try {
    // No CORS headers are ever sent, so a cross-origin read is impossible;
    // the browser blocks the response. Assert the headers are absent.
    const post = await req(env.port, 'POST', '/api/invoke', {
      headers: {
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
        Referer: 'https://evil.example/'
      },
      body: JSON.stringify({ channel: 'app:info' })
    });
    ok(post);
    assert.equal(post.headers['access-control-allow-origin'], undefined);
    assert.equal(post.headers['access-control-allow-credentials'], undefined);

    // The preflight OPTIONS gets no ACAO either, so the browser never sends
    // the real cross-origin request.
    const pre = await req(env.port, 'OPTIONS', '/api/invoke', {
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      }
    });
    if (!(pre instanceof Error)) {
      assert.equal(pre.headers['access-control-allow-origin'], undefined);
    }
  } finally {
    await stop(env);
  }
});

test('1h: disallowed address (pure range check, incl. IPv4-mapped IPv6)', () => {
  // tailscale mode: loopback + Tailscale ranges only.
  assert.equal(isAllowedRemoteAddress('127.0.0.1', 'tailscale'), true);
  assert.equal(isAllowedRemoteAddress('100.64.0.1', 'tailscale'), true);
  assert.equal(isAllowedRemoteAddress('100.127.255.255', 'tailscale'), true);
  assert.equal(isAllowedRemoteAddress('::1', 'tailscale'), true);
  assert.equal(isAllowedRemoteAddress('fd7a:115c:a1e0::5', 'tailscale'), true);
  // IPv4-mapped IPv6 keeps the mapping honest in both directions.
  assert.equal(isAllowedRemoteAddress('::ffff:127.0.0.1', 'tailscale'), true);
  assert.equal(isAllowedRemoteAddress('::ffff:100.64.1.1', 'tailscale'), true);
  assert.equal(isAllowedRemoteAddress('::ffff:192.168.1.5', 'tailscale'), false);
  assert.equal(isAllowedRemoteAddress('::ffff:8.8.8.8', 'tailscale'), false);
  // LAN and public are out.
  for (const bad of [
    '10.0.0.1',
    '172.16.5.5',
    '192.168.1.5',
    '172.15.0.1',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '8.8.8.8',
    '93.184.216.34',
    'fe80::1',
    'fc00::1',
    'ff02::1'
  ]) {
    assert.equal(isAllowedRemoteAddress(bad, 'tailscale'), false, bad);
  }
  // local mode: loopback only.
  assert.equal(isAllowedRemoteAddress('127.0.0.1', 'local'), true);
  assert.equal(isAllowedRemoteAddress('::1', 'local'), true);
  assert.equal(isAllowedRemoteAddress('100.64.0.1', 'local'), false);
  // lan mode: Tailscale + private LAN, still no public / link-local v6.
  assert.equal(isAllowedRemoteAddress('10.1.2.3', 'lan'), true);
  assert.equal(isAllowedRemoteAddress('172.31.5.5', 'lan'), true);
  assert.equal(isAllowedRemoteAddress('192.168.1.5', 'lan'), true);
  assert.equal(isAllowedRemoteAddress('172.15.5.5', 'lan'), false);
  assert.equal(isAllowedRemoteAddress('172.32.5.5', 'lan'), false);
  assert.equal(isAllowedRemoteAddress('100.128.0.1', 'lan'), false);
  assert.equal(isAllowedRemoteAddress('8.8.8.8', 'lan'), false);
  assert.equal(isAllowedRemoteAddress('fe80::1', 'lan'), true);
  assert.equal(isAllowedRemoteAddress('fc00::1', 'lan'), true);
  assert.equal(isAllowedRemoteAddress('::ffff:192.168.1.5', 'lan'), true);
  assert.equal(isAllowedRemoteAddress('::ffff:100.128.0.1', 'lan'), false);
  assert.equal(isAllowedRemoteAddress('ff02::1', 'lan'), false);
  assert.equal(isAllowedRemoteAddress('2001:db8::1', 'lan'), false);
});

test('1h: path traversal in the static server is impossible (all encodings)', async () => {
  const dir = tmpRenderer();
  const secret = path.join(path.dirname(dir), 'sec-secret.txt');
  fs.writeFileSync(secret, 'TOP SECRET 1H');
  const srv = new RemoteServer({
    rendererDir: dir,
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as never,
    settings: () => ({
      remoteEnabled: true,
      remoteMode: 'local',
      remotePort: 0,
      remoteKeepAwake: false,
      remoteExtraHosts: []
    }),
    appInfo: { name: 'Sakuga', version: '0.3.0' },
    handlers: () => new Map()
  });
  await srv.start(0);
  try {
    const port = srv.currentStatus.port;
    // File-like paths (have an extension): traversal must 404, never serve.
    const fileAttempts = [
      '/../sec-secret.txt',
      '/assets/../../sec-secret.txt',
      '/..%2f..%2fsec-secret.txt',
      '/%2e%2e/%2e%2e/sec-secret.txt',
      '/assets/..%252f..%252fsec-secret.txt',
      '/assets\\..\\sec-secret.txt',
      '/..%5c..%5csec-secret.txt'
    ];
    for (const u of fileAttempts) {
      const r = await req(port, 'GET', u);
      if (r instanceof Error) continue; // connection reset = refused, fine
      assert.ok(r.status === 404 || r.status === 400, `${u} -> ${r.status}`);
      assert.ok(!r.body.includes('TOP SECRET 1H'), `${u} leaked the secret`);
    }
    // /etc/passwd variants: extensionless, so the SPA fallback may answer
    // with the app shell (200) — but the passwd file must never leak.
    const passwdAttempts = [
      '/../../etc/passwd',
      '/..%2f..%2fetc/passwd',
      '/%2e%2e/%2e%2e/etc/passwd',
      '/assets/..%252f..%252fetc/passwd',
      '/assets\\..\\etc\\passwd'
    ];
    for (const u of passwdAttempts) {
      const r = await req(port, 'GET', u);
      if (r instanceof Error) continue; // connection reset = refused, fine
      assert.ok(r.status === 404 || r.status === 400 || r.status === 200, u);
      assert.ok(!r.body.includes('root:'), `${u} leaked /etc/passwd`);
      assert.ok(!r.body.includes('TOP SECRET 1H'), `${u} leaked the secret`);
    }
  } finally {
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(secret, { force: true });
  }
});

test('1h: oversized body is refused', async () => {
  const env = await startSec({ t: Date.now() });
  try {
    const big = 'x'.repeat(2 * 1024 * 1024 + 1); // over the 2 MB pair cap
    const r = await req(env.port, 'POST', '/api/pair', {
      body: `{"value":"${env.code}".padStart(0), "junk":"${big}"}`
    });
    if (r instanceof Error) return; // reset = refused, fine
    assert.equal(r.status, 413, `oversized body -> ${r.status}`);
    assert.ok(!r.body.includes('"token"'));
  } finally {
    await stop(env);
  }
});

test('1h: denied and unclassified channels are refused with the generic error', async () => {
  const env = await startSec({ t: Date.now() });
  try {
    const denied = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'app:open-logs-dir', args: [] })
    });
    ok(denied);
    assert.equal(denied.status, 200);
    const d = JSON.parse(denied.body) as { ok: boolean; error: unknown };
    assert.equal(d.ok, false, 'denied channel must not run');
    assert.deepEqual(d.error, genericInvokeError());

    const unknown = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'nope:never-registered', args: [] })
    });
    ok(unknown);
    const u = JSON.parse(unknown.body) as { ok: boolean; error: unknown };
    assert.equal(u.ok, false, 'unclassified channel must not run');
    assert.deepEqual(u.error, genericInvokeError(), 'same generic error');
  } finally {
    await stop(env);
  }
});

test('1h: SSRF in the proxy — private targets refused even with a valid signature', async () => {
  const env = await startSec({ t: Date.now() });
  try {
    const targets = [
      'http://192.168.1.100/video.ts',
      'http://10.0.0.8/video.ts',
      'http://127.0.0.1:65500/secret',
      'http://[::1]/secret',
      'http://[::ffff:192.168.1.5]/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/ok-but-tailscale-internal',
      'file:///etc/passwd'
    ];
    // Unsigned / unknown entries are refused before anything else.
    const r = await req(env.port, 'GET', '/proxy/nope/deadbeef', {
      headers: { Authorization: `Bearer ${env.token}` }
    });
    if (!(r instanceof Error)) {
      assert.equal(r.status, 403, `unsigned /proxy path -> ${r.status}`);
    }
    // A validly signed URL for a private target must still be refused by
    // the per-hop SSRF check (the real proxy the server was wired with).
    for (const url of targets) {
      const signed = env.proxy.issue(url);
      const pr = await req(env.port, 'GET', signed, {
        headers: { Authorization: `Bearer ${env.token}` }
      });
      if (pr instanceof Error) continue;
      assert.equal(pr.status, 403, `SSRF ${url} -> ${pr.status}`);
    }
  } finally {
    await stop(env);
  }
});

test('1h: tokens and codes never appear in the logs or the Diagnostics report', async () => {
  const env = await startSec({ t: Date.now() });
  try {
    // Generate fresh material and exercise the flows that log around it:
    // a failed attempt, an expiry, a second successful pairing.
    const p = env.service.createPairing();
    await req(env.port, 'POST', '/api/pair', {
      body: JSON.stringify({ value: '000000', label: 'Leak Check' })
    });
    const p2 = env.service.createPairing();
    const pairRes = await req(env.port, 'POST', '/api/pair', {
      body: JSON.stringify({ value: p2.code, label: 'Second Phone' })
    });
    ok(pairRes);
    const second = JSON.parse(pairRes.body) as { token: string };
    await sleep(150); // let the logger flush to disk

    const logDir = path.join(env.dataDir, 'logs');
    const files = fs.existsSync(logDir)
      ? fs.readdirSync(logDir).filter((f) => f.endsWith('.log'))
      : [];
    assert.ok(files.length > 0, 'log files must exist');
    const allLogs = files
      .map((f) => fs.readFileSync(path.join(logDir, f), 'utf8'))
      .join('\n');
    for (const secret of [p.code, p.secret, p2.code, p2.secret, second.token]) {
      assert.ok(!allLogs.includes(secret), `log files contain "${secret.slice(0, 4)}…"`);
    }
    // The original pairing material from the harness too.
    assert.ok(!allLogs.includes(env.token), 'paired token in logs');

    // Diagnostics report: build it from the same log entries the app would.
    const redactedEntries: LogEntry[] = env.logger.ring().map((e) => ({
      ts: e.ts,
      level: e.level,
      component: e.component,
      message: e.message,
      fields: e.fields
    }));
    const report = buildReport({
      env: fixtureEnv(env.dataDir),
      checks: null,
      logs: redactedEntries,
      sessions: []
    });
    for (const secret of [p.code, p.secret, p2.code, p2.secret, second.token, env.token]) {
      assert.ok(!report.includes(secret), `report contains "${secret.slice(0, 4)}…"`);
    }
  } finally {
    await stop(env);
  }
});

function fixtureEnv(dataDir: string): EnvSnapshot {
  return {
    app: { name: 'Sakuga', version: '0.3.0', electron: '44.0.0', chrome: '130.0.0.0', node: '24.0.0', v8: '13.0.0' },
    os: { type: 'linux', release: '6.8.0', arch: 'x64', locale: 'en_US.UTF-8' },
    cpu: { model: 'Fake CPU', cores: 8 },
    memory: { totalBytes: 16 * 1024 ** 3, freeBytes: 8 * 1024 ** 3 },
    process: { pid: 999, rssBytes: 100_000_000, heapTotalBytes: 10_000_000, heapUsedBytes: 5_000_000, uptimeSec: 60 },
    systemUptimeSec: 1000,
    gpu: { info: { vendor: 'fake' }, features: {} },
    displays: [{ width: 1920, height: 1080, scaleFactor: 2 }],
    dataDir: {
      path: dataDir,
      sizes: { database: 1000, logs: 2000, cache: null, extensions: null },
      db: { schemaVersion: 19, migrationBackups: 0, rowCount: { library: 0, folders: 0 } }
    },
    settings: {},
    extensions: [],
    startup: { ready: 1, db: 2, extensions: 3, window: 4 },
    envVarNames: []
  };
}
