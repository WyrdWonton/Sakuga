/**
 * remote server skeleton. Plain Node, ephemeral ports, temp
 * renderer dir. No Electron.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { RemoteServer, type RemoteServerDeps } from '../core/remote/server';
import {
  hostAllowed,
  isAllowedRemoteAddress,
  parseIpv4,
  parseIpv6
} from '../core/remote/ranges';
import {
  clampRemotePort,
  sanitizeRemoteExtraHosts,
  shouldHoldRemotePowerSave} from '../shared/remote';
import type { Logger } from '../core/log/logger';

function tmpRenderer(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-ui-'));
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log(1);');
  fs.writeFileSync(path.join(dir, 'assets', 'style.css'), 'body{}');
  return dir;
}

const quietLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
} as unknown as Logger;

function makeDeps(
  rendererDir: string,
  over: Partial<RemoteServerDeps> = {}
): RemoteServerDeps {
  return {
    rendererDir,
    logger: quietLogger,
    settings: () => ({
      remoteEnabled: true,
      remoteMode: 'local',
      remotePort: 0,
      remoteKeepAwake: false,
      remoteExtraHosts: ['extra.test']
    }),
    appInfo: { name: 'Sakuga', version: '0.3.0' },
    handlers: () => new Map(),
    ...over
  };
}

function req(
  port: number,
  method: string,
  url: string,
  opts: { host?: string; body?: string; agent?: boolean } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string } | Error> {
  return new Promise((resolve) => {
    const r = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: url,
        agent: opts.agent === false ? false : undefined,
        headers: opts.host ? { Host: opts.host } : undefined
      },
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

const ok = (x: { status: number; body: string } | Error): asserts x is { status: number; body: string } => {
  assert.ok(!(x instanceof Error), x instanceof Error ? (x as Error).message : 'ok');
};

test('1b: static UI with security headers and SPA fallback', async () => {
  const dir = tmpRenderer();
  const srv = new RemoteServer(makeDeps(dir));
  await srv.start(0);
  try {
    const port = srv.currentStatus.port;
    const index = await req(port, 'GET', '/');
    ok(index);
    assert.equal(index.status, 200);
    assert.ok(index.body.includes('<title>ui</title>'));
    assert.equal(index.headers['x-content-type-options'], 'nosniff');
    assert.equal(index.headers['referrer-policy'], 'no-referrer');
    assert.equal(index.headers['x-frame-options'], 'DENY');
    assert.ok((index.headers['content-security-policy'] ?? '').includes("script-src 'self'"));
    assert.equal(index.headers['cache-control'], 'no-cache');

    const js = await req(port, 'GET', '/assets/app.js');
    ok(js);
    assert.equal(js.status, 200);
    assert.ok(js.headers['content-type']!.includes('javascript'));
    assert.ok(js.headers['cache-control']!.includes('max-age=86400'));

    const spa = await req(port, 'GET', '/library/12');
    ok(spa);
    assert.equal(spa.status, 200);
    assert.ok(spa.body.includes('<title>ui</title>'));

    const hello = await req(port, 'GET', '/api/hello');
    ok(hello);
    assert.equal(hello.status, 200);
    const j = JSON.parse(hello.body);
    assert.equal(j.name, 'Sakuga');
    assert.equal(j.pairingRequired, true);
  } finally {
    await srv.stop();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('1b: path traversal is impossible', async () => {
  const dir = tmpRenderer();
  const secret = path.join(path.dirname(dir), 'secret-1b.txt');
  fs.writeFileSync(secret, 'TOP SECRET');
  const srv = new RemoteServer(makeDeps(dir));
  await srv.start(0);
  try {
    const port = srv.currentStatus.port;
    const attempts = [
      '/../secret-1b.txt',
      '/assets/../../secret-1b.txt',
      '/..%2f..%2fsecret-1b.txt',
      '/%2e%2e/%2e%2e/secret-1b.txt',
      '/assets/..%252f..%252fsecret-1b.txt',
      '/assets\\..\\secret-1b.txt'
    ];
    for (const u of attempts) {
      const r = await req(port, 'GET', u);
      if (r instanceof Error) continue; // reset = rejected, fine
      assert.ok(r.status === 404 || r.status === 400, u + ' -> ' + r.status);
      assert.ok(!r.body.includes('TOP SECRET'), u + ' leaked the secret');
    }
  } finally {
    await srv.stop();
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(secret, { force: true });
});

test('1b: DNS-rebinding Host check', async () => {
  const dir = tmpRenderer();
  const srv = new RemoteServer(makeDeps(dir, { machineHost: 'machine' }));
  await srv.start(0);
  try {
    const port = srv.currentStatus.port;
    const bad = await req(port, 'GET', '/', { host: 'evil.example' });
    ok(bad);
    assert.equal(bad.status, 400);
    const bad2 = await req(port, 'GET', '/api/hello', { host: 'attacker.ts.net.evil' });
    ok(bad2);
    assert.equal(bad2.status, 400);
    for (const host of ['127.0.0.1', 'localhost', 'machine', 'machine.local', 'node1.ts.net', 'extra.test']) {
      const r = await req(port, 'GET', '/api/hello', { host });
      ok(r);
      assert.equal(r.status, 200, host);
    }
  } finally {
    await srv.stop();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('1b: per-IP rate limit and oversized body', async () => {
  const dir = tmpRenderer();
  const srv = new RemoteServer(
    makeDeps(dir, { rateLimit: { max: 3, windowMs: 5000 } })
  );
  await srv.start(0);
  try {
    const port = srv.currentStatus.port;
    // oversized body (default cap 2 MB) — checked before the burst below
    const big = 'x'.repeat(2 * 1024 * 1024 + 10);
    const r = await req(port, 'POST', '/api/pair', { body: big });
    ok(r);
    assert.equal(r.status, 413);
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const rr = await req(port, 'GET', '/api/hello');
      if (!(rr instanceof Error)) codes.push(rr.status);
    }
    assert.ok(codes.includes(429), 'expected a 429, got ' + codes.join(','));
  } finally {
    await srv.stop();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('1b: busy port reports a clear error, stop closes connections', async () => {
  const dir = tmpRenderer();
  const a = new RemoteServer(makeDeps(dir));
  await a.start(0);
  const port = a.currentStatus.port;
  const b = new RemoteServer(makeDeps(dir));
  await b.start(port);
  assert.equal(b.currentStatus.running, false);
  assert.match(b.currentStatus.error ?? '', /already in use/);
  // a still works
  const r = await req(port, 'GET', '/api/hello');
  ok(r);
  assert.equal(r.status, 200);
  // stop closes sockets
  const agent = new http.Agent({ keepAlive: true });
  const res = await new Promise<http.IncomingMessage>((resolve) => {
    http
      .request({ host: '127.0.0.1', port, path: '/api/hello', agent }, resolve)
      .end();
  });
  res.resume();
  await a.stop();
  assert.equal(a.currentStatus.running, false);
  agent.destroy();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('1b: protected API routes are 501 until steps 1c/1d wire them', async () => {
  const dir = tmpRenderer();
  const srv = new RemoteServer(makeDeps(dir));
  await srv.start(0);
  try {
    const port = srv.currentStatus.port;
    for (const u of ['/api/invoke', '/api/events', '/api/capabilities']) {
      const r = await req(port, 'GET', u);
      ok(r);
      assert.equal(r.status, 501, u);
    }
  } finally {
    await srv.stop();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('1b: range checks (modes, IPv4-mapped IPv6, tailscale, lan)', () => {
  // local: loopback only
  assert.ok(isAllowedRemoteAddress('127.0.0.1', 'local'));
  assert.ok(isAllowedRemoteAddress('::1', 'local'));
  assert.ok(!isAllowedRemoteAddress('192.168.1.5', 'local'));
  assert.ok(!isAllowedRemoteAddress('::ffff:192.168.1.5', 'local'));
  // tailscale: + 100.64.0.0/10 and fd7a:115c:a1e0::/48
  assert.ok(isAllowedRemoteAddress('100.64.0.1', 'tailscale'));
  assert.ok(isAllowedRemoteAddress('100.127.255.254', 'tailscale'));
  assert.ok(!isAllowedRemoteAddress('100.128.0.1', 'tailscale'));
  assert.ok(isAllowedRemoteAddress('fd7a:115c:a1e0::1', 'tailscale'));
  // lan: tailscale + private ranges
  assert.ok(isAllowedRemoteAddress('10.1.2.3', 'lan'));
  assert.ok(isAllowedRemoteAddress('172.16.0.1', 'lan'));
  assert.ok(isAllowedRemoteAddress('172.31.255.255', 'lan'));
  assert.ok(!isAllowedRemoteAddress('172.32.0.1', 'lan'));
  assert.ok(isAllowedRemoteAddress('192.168.0.9', 'lan'));
  assert.ok(isAllowedRemoteAddress('fd7a:115c:a1e0::9', 'lan'));
  assert.ok(isAllowedRemoteAddress('fc00::1', 'lan'));
  // mapped IPv4 in lan mode is allowed via the v4 ranges
  assert.ok(isAllowedRemoteAddress('::ffff:192.168.1.5', 'lan'));
  // public addresses are never allowed
  assert.ok(!isAllowedRemoteAddress('8.8.8.8', 'lan'));
  assert.ok(!isAllowedRemoteAddress('2001:4860:4860::8888', 'tailscale'));

  assert.equal(parseIpv4('192.168.1.5')?.join('.'), '192.168.1.5');
  assert.equal(parseIpv4('300.1.1.1'), null);
  assert.equal(parseIpv6('::ffff:192.168.1.5')?.join(':'), '0000:0000:0000:0000:0000:ffff:c0a8:0105');
  assert.equal(parseIpv6('nope'), null);
});

test('1b: hostAllowed accepts exactly the documented names', () => {
  const extra = ['my.home.lan'];
  assert.ok(hostAllowed('192.168.1.10:47800', extra, 'myhost'));
  assert.ok(hostAllowed('[::1]:47800', extra, 'myhost'));
  assert.ok(hostAllowed('localhost', extra, 'myhost'));
  assert.ok(hostAllowed('MYHOST', extra, 'myhost'));
  assert.ok(hostAllowed('myhost.local:47800', extra, 'myhost'));
  assert.ok(hostAllowed('sakuga.ts.net', extra, 'myhost'));
  assert.ok(hostAllowed('my.home.lan', extra, 'myhost'));
  assert.ok(!hostAllowed('evil.example', extra, 'myhost'));
  assert.ok(!hostAllowed('myhost.local.evil.example', extra, 'myhost'));
  assert.ok(!hostAllowed('', extra, 'myhost'));
  assert.ok(!hostAllowed('myhost.local.evil', extra, 'myhost'));
});

test('1b: settings sanitizers', () => {
  assert.equal(clampRemotePort(undefined), 47800);
  assert.equal(clampRemotePort(0), 1);
  assert.equal(clampRemotePort(999999), 65535);
  assert.equal(clampRemotePort(47800), 47800);
  assert.deepEqual(sanitizeRemoteExtraHosts(['A.b', 'a.b', 5, 'x'.repeat(300)]), ['a.b']);
  assert.deepEqual(sanitizeRemoteExtraHosts('nope'), []);
});

test('shouldHoldRemotePowerSave requires both flags', () => {
  assert.equal(
    shouldHoldRemotePowerSave({ remoteEnabled: true, remoteKeepAwake: true }),
    true
  );
  assert.equal(
    shouldHoldRemotePowerSave({ remoteEnabled: true, remoteKeepAwake: false }),
    false
  );
  assert.equal(
    shouldHoldRemotePowerSave({ remoteEnabled: false, remoteKeepAwake: true }),
    false
  );
  assert.equal(shouldHoldRemotePowerSave({}), false);
});

test('rejected requests do not extend the lockout; static files use their own bucket', async () => {
  const dir = tmpRenderer();
  const srv = new RemoteServer(
    makeDeps(dir, {
      rateLimit: { max: 2, windowMs: 400 },
      staticRateLimit: { max: 50, windowMs: 10_000 }
    })
  );
  await srv.start(0);
  try {
    const port = srv.currentStatus.port;
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const rr = await req(port, 'GET', '/api/hello');
      if (!(rr instanceof Error)) codes.push(rr.status);
    }
    assert.ok(codes.includes(429), 'burst should be limited: ' + codes.join(','));
    // Hammering while blocked must not keep us blocked: after one window we recover.
    await new Promise((r) => setTimeout(r, 500));
    const after = await req(port, 'GET', '/api/hello');
    ok(after);
    assert.equal(after.status, 200);
    // Static files are not affected by the strict bucket.
    for (let i = 0; i < 20; i++) {
      const rr = await req(port, 'GET', '/');
      ok(rr);
      assert.notEqual(rr.status, 429);
    }
  } finally {
    await srv.stop();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
