/**
 * remote API (invoke, SSE events, capabilities). Plain Node,
 * ephemeral ports, temp renderer dir + temp DB, fake handlers. No Electron.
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
import { emitEvent } from '../core/events';
import type { IpcHandler } from '../core/log/ipc-log';
import type { Logger } from '../core/log/logger';

const quietLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
} as unknown as Logger;

function tmpRenderer(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-api-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  return dir;
}

function req(
  port: number,
  method: string,
  url: string,
  opts: { body?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string } | Error> {
  return new Promise((resolve) => {
    const r = http.request(
      { host: '127.0.0.1', port, method, path: url, headers: opts.headers, agent: false },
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

const ok = (x: { status: number } | Error): asserts x is { status: number } => {
  assert.ok(!(x instanceof Error), x instanceof Error ? (x as Error).message : 'ok');
};

async function waitFor(fn: () => boolean, ms: number, step = 20): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return fn();
}

function openSSE(
  port: number,
  token: string,
  headers: Record<string, string> = {}
): Promise<{
  status: number;
  data: { current: string };
  close: () => void;
} | { status: number; body: string }> {
  return new Promise((resolve) => {
    const r = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: '/api/events',
        headers: { Authorization: `Bearer ${token}`, ...headers }
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const data = { current: '' };
        res.on('data', (c) => (data.current += c.toString()));
        if (status !== 200) {
          // non-stream response (e.g. 503): collect and resolve as JSON
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve({ status, body }));
          return;
        }
        resolve({ status, data, close: () => r.destroy() });
      }
    );
    r.on('error', () => resolve({ status: 0, body: '' } as never));
    r.end();
  });
}

interface ApiEnv {
  srv: RemoteServer;
  port: number;
  token: string;
  device: { id: string; label: string };
  handlers: Map<string, IpcHandler>;
  eventsSeen: Array<{ channel: string; payload: unknown }>;
}

async function startApi(
  over: { maxStreamsPerDevice?: number } = {}
): Promise<ApiEnv> {
  db.closeDb();
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-api-db-'));
  db.openDb(dbDir);
  const renderer = tmpRenderer();

  const eventsSeen: Array<{ channel: string; payload: unknown }> = [];
  const handlers = new Map<string, IpcHandler>();
  handlers.set('app:info', (event, ...args) => ({ name: 'Sakuga', args, event }));
  handlers.set('bookshelves:list', () => ['b1', 'b2']);
  handlers.set(
    'diagnostics:save-report',
    () => ({ filename: 'report.txt', mime: 'text/plain', content: 'hello report' })
  );
  handlers.set('backup:import:apply', (_e, ...args) => ({
    imported: args[0] === undefined ? 0 : String(args[0]).length
  }));

  const service = new RemoteAuthService(quietLogger);
  const appInfo = { name: 'Sakuga', version: '0.3.0' };
  const srv = new RemoteServer({
    rendererDir: renderer,
    logger: quietLogger,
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
      logger: quietLogger,
      maxStreamsPerDevice: over.maxStreamsPerDevice
    })
  });
  await srv.start(0);
  const port = srv.currentStatus.port;

  // pair a device through the real HTTP flow
  const p = service.createPairing();
  const pairRes = await req(port, 'POST', '/api/pair', {
    body: JSON.stringify({ value: p.code, label: 'Test Phone' })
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
    token: paired.token,
    device: paired.device,
    handlers,
    eventsSeen
  };
}

async function stop(env: ApiEnv): Promise<void> {
  await env.srv.stop();
  db.closeDb();
}

test('1d: protected routes require auth; /api/hello is public', async () => {
  const env = await startApi();
  try {
    const invokeNoAuth = await req(env.port, 'POST', '/api/invoke', {
      body: JSON.stringify({ channel: 'app:info', args: [] })
    });
    ok(invokeNoAuth);
    assert.equal(invokeNoAuth.status, 401);

    const eventsNoAuth = await req(env.port, 'GET', '/api/events');
    ok(eventsNoAuth);
    assert.equal(eventsNoAuth.status, 401);

    const capsNoAuth = await req(env.port, 'GET', '/api/capabilities');
    ok(capsNoAuth);
    assert.equal(capsNoAuth.status, 401);

    const hello = await req(env.port, 'GET', '/api/hello');
    ok(hello);
    assert.equal(hello.status, 200);
    const h = JSON.parse(hello.body) as { name: string; version: string; pairingRequired: boolean };
    assert.equal(h.name, 'Sakuga');
    assert.equal(h.pairingRequired, true);
  } finally {
    await stop(env);
  }
});

test('1d: invoke runs allowed handlers with a synthetic remote event', async () => {
  const env = await startApi();
  try {
    const res = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'app:info', args: ['x'] })
    });
    ok(res);
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body) as { ok: boolean; result: { name: string; args: unknown[]; event: unknown } };
    assert.equal(body.ok, true);
    assert.equal(body.result.name, 'Sakuga');
    assert.deepEqual(body.result.args, ['x']);
    assert.deepEqual(body.result.event, { remote: true });

    const list = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'bookshelves:list' })
    });
    ok(list);
    const lb = JSON.parse(list.body) as { ok: boolean; result: unknown[] };
    assert.equal(lb.ok, true);
    assert.deepEqual(lb.result, ['b1', 'b2']);
  } finally {
    await stop(env);
  }
});

test('1d: denied, unknown, prefix-denied and unregistered channels share the generic error', async () => {
  const env = await startApi();
  try {
    const denied = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'app:open-logs-dir', args: [] })
    });
    ok(denied);
    const db_ = JSON.parse(denied.body) as { ok: boolean; error: { message: string } };
    assert.equal(db_.ok, false);
    assert.equal(db_.error.message, 'Channel is not available for remote use.');

    const unknown = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'nope:never-classified', args: [] })
    });
    ok(unknown);
    const ub = JSON.parse(unknown.body);
    assert.deepEqual(ub, { ok: false, error: { message: 'Channel is not available for remote use.' } });

    const prefixDenied = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'extensions:install:from-url', args: [] })
    });
    ok(prefixDenied);
    assert.deepEqual(JSON.parse(prefixDenied.body), {
      ok: false,
      error: { message: 'Channel is not available for remote use.' }
    });

    // policy says allow, but no handler registered -> same generic error
    const unregistered = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'anime:details', args: [] })
    });
    ok(unregistered);
    assert.deepEqual(JSON.parse(unregistered.body), {
      ok: false,
      error: { message: 'Channel is not available for remote use.' }
    });
  } finally {
    await stop(env);
  }
});

test('1d: handler failures and malformed bodies produce generic errors, never stacks', async () => {
  const env = await startApi();
  try {
    env.handlers.set('bookshelves:list', () => {
      throw new Error('boom internal secret /home/user/secret.js:12');
    });
    const res = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'bookshelves:list', args: [] })
    });
    ok(res);
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), {
      ok: false,
      error: { message: 'Handler failed.' }
    });
    assert.ok(!res.body.includes('boom'));
    assert.ok(!res.body.includes('secret.js'));

    const badJson = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: 'not json'
    });
    ok(badJson);
    assert.equal(badJson.status, 400);

    const noChannel = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ args: [] })
    });
    ok(noChannel);
    assert.equal(noChannel.status, 400);
  } finally {
    await stop(env);
  }
});

test('1d: oversized invoke body refused; upload channel passes the 2 MB allow cap', async () => {
  const env = await startApi();
  try {
    const big = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'backup:import:apply', args: ['a'.repeat(20 * 1024 * 1024)] })
    });
    // The server rejects the oversized body: either the 413 arrives or the
    // client's in-flight write gets EPIPE/ECONNRESET when the server drops
    // the connection. Either proves the body was refused, not processed.
    if (big instanceof Error) {
      assert.match(
        (big as NodeJS.ErrnoException).code ?? '',
        /EPIPE|ECONNRESET/,
        'expected EPIPE/ECONNRESET, got ' + (big as NodeJS.ErrnoException).code
      );
    } else {
      assert.equal(big.status, 413, 'body over the 20 MB invoke cap is refused');
    }

    // 3 MB of file text on the upload channel: allowed (20 MB upload cap)
    const text = 'b'.repeat(3 * 1024 * 1024);
    const up = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'backup:import:apply', args: [text] })
    });
    ok(up);
    const ub = JSON.parse(up.body) as { ok: boolean; result: { imported: number } };
    assert.equal(ub.ok, true);
    assert.equal(ub.result.imported, text.length);

    // the same size on an allow channel exceeds the 2 MB allow cap
    const allow = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'app:info', args: [text] })
    });
    ok(allow);
    assert.deepEqual(JSON.parse(allow.body), {
      ok: false,
      error: { message: 'Channel is not available for remote use.' }
    });
  } finally {
    await stop(env);
  }
});

test('1d: download channels pass { filename, mime, content } through invoke', async () => {
  const env = await startApi();
  try {
    const res = await req(env.port, 'POST', '/api/invoke', {
      headers: { Authorization: `Bearer ${env.token}` },
      body: JSON.stringify({ channel: 'diagnostics:save-report', args: [] })
    });
    ok(res);
    const body = JSON.parse(res.body) as { ok: boolean; result: { filename: string; mime: string; content: string } };
    assert.equal(body.ok, true);
    assert.equal(body.result.filename, 'report.txt');
    assert.equal(body.result.mime, 'text/plain');
    assert.equal(body.result.content, 'hello report');
  } finally {
    await stop(env);
  }
});

test('1d: SSE delivers emitEvent, skips desktopOnly, ignores Last-Event-ID, cleans up', async () => {
  const env = await startApi();
  try {
    const sse = await openSSE(env.port, env.token);
    assert.equal(sse.status, 200);
    if ('body' in sse) throw new Error('expected SSE stream');
    assert.ok(await waitFor(() => sse.data.current.includes(': connected'), 2000), 'hello comment');

    emitEvent('remote:test', { n: 1 });
    assert.ok(
      await waitFor(() => sse.data.current.includes('"channel":"remote:test"'), 2000),
      'event delivered: ' + sse.data.current
    );
    const line = sse.data.current.split('\n').find((l) => l.includes('remote:test'));
    assert.ok(line?.startsWith('data: '), 'SSE data line format');
    const parsed = JSON.parse(line!.slice(6)) as { channel: string; payload: { n: number } };
    assert.deepEqual(parsed, { channel: 'remote:test', payload: { n: 1 } });

    emitEvent('remote:tray-only', { n: 2 }, { desktopOnly: true });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!sse.data.current.includes('remote:tray-only'), 'desktopOnly not delivered');

    // close; the sink must be cleaned up (later emits must not throw or write)
    sse.close();
    await new Promise((r) => setTimeout(r, 200));
    emitEvent('remote:after-close', { n: 3 });
    await new Promise((r) => setTimeout(r, 100));

    // Last-Event-ID is ignored: reconnecting with it just starts fresh
    const sse2 = await openSSE(env.port, env.token, { 'Last-Event-ID': '42' });
    assert.equal(sse2.status, 200);
    if ('body' in sse2) throw new Error('expected SSE stream');
    assert.ok(await waitFor(() => sse2.data.current.includes(': connected'), 2000));
    sse2.close();
    await new Promise((r) => setTimeout(r, 100));
  } finally {
    await stop(env);
  }
});

test('1d: per-device SSE stream cap', async () => {
  const env = await startApi({ maxStreamsPerDevice: 2 });
  try {
    const a = await openSSE(env.port, env.token);
    const b = await openSSE(env.port, env.token);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const c = await openSSE(env.port, env.token);
    assert.equal(c.status, 503, 'third stream from the same device is refused');
    if ('body' in a) throw new Error('a not a stream');
    if ('body' in b) throw new Error('b not a stream');
    a.close();
    b.close();
  } finally {
    await stop(env);
  }
});

test('1d: capabilities shape for the remote UI', async () => {
  const env = await startApi();
  try {
    const res = await req(env.port, 'GET', '/api/capabilities', {
      headers: { Authorization: `Bearer ${env.token}` }
    });
    ok(res);
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body) as Record<string, unknown>;
    assert.equal(body.remote, true);
    assert.equal(body.canOpenFolders, false);
    assert.equal(body.hasTray, false);
    assert.equal(body.hasNotifications, false);
    assert.equal(body.protection, 'sandbox');
  } finally {
    await stop(env);
  }
});
