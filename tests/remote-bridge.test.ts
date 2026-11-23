/**
 * remote browser bridge (ui/remote/bridge.ts) + name parity
 * with the Electron preload. Plain Node, no Electron, no network: fetch and
 * EventSource are injected fakes standing in for the fake server.
 *
 * Name-parity contract: the preload and the remote bridge must expose
 * EXACTLY the same method names; ui/global.d.ts (SakugaApi) is the type
 * contract. Both bridges build their plain methods from
 * shared/bridge-channels.ts, and this test pins that surface against the
 * dts (parsed for method signatures) and against the live bridge object.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BRIDGE_EVENTS,
  BRIDGE_INVOKE,
  BRIDGE_INVOKE_SPECIAL,
  BRIDGE_LOG_CHANNEL,
  BRIDGE_METHOD_NAMES
} from '../shared/bridge-channels';
import {
  createRemoteBridge,
  type RemoteBridgeState
} from '../ui/remote/bridge';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Fakes: a "fake server" behind fetch, and a fake EventSource for /api/events.
// ---------------------------------------------------------------------------

interface RecordedCall {
  url: string;
  init: { method?: string; headers?: Record<string, string>; body?: string };
}

function makeFakeFetch() {
  const calls: RecordedCall[] = [];
  let responder: (
    channel: string,
    args: unknown[]
  ) => { status?: number; body: unknown } = () => ({ body: { ok: true, result: null } });
  const fake = (
    url: string,
    init?: RecordedCall['init']
  ): Promise<{ status: number; ok: boolean; json: () => Promise<unknown> }> => {
    const parsed = init?.body
      ? (JSON.parse(init.body) as { channel: string; args: unknown[] })
      : { channel: '', args: [] };
    calls.push({ url, init: init ?? {} });
    const r = responder(parsed.channel, parsed.args);
    const status = r.status ?? 200;
    return Promise.resolve({
      status,
      ok: status >= 200 && status < 300,
      json: async () => r.body
    });
  };
  return {
    calls,
    set: (fn: typeof responder): void => {
      responder = fn;
    },
    fetchImpl: fake as unknown as typeof fetch
  };
}

interface FakeES {
  url: string;
  onopen: (() => void) | null;
  onmessage: ((e: { data: string }) => void) | null;
  onerror: (() => void) | null;
  closed: boolean;
  emitOpen(): void;
  emit(channel: string, payload: unknown): void;
  emitError(): void;
  close(): void;
}

function makeFakeEventSource() {
  const instances: FakeES[] = [];
  class FakeEventSource {
    url: string;
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    constructor(url: string) {
      this.url = url;
      instances.push(this as unknown as FakeES);
    }
    emitOpen(): void {
      this.onopen?.();
    }
    emit(channel: string, payload: unknown): void {
      this.onmessage?.({ data: JSON.stringify({ channel, payload }) });
    }
    emitError(): void {
      this.onerror?.();
    }
    close(): void {
      this.closed = true;
    }
  }
  return {
    instances,
    last: (): FakeES => instances[instances.length - 1],
    Class: FakeEventSource,
    EventSourceImpl: FakeEventSource as unknown as typeof EventSource
  };
}

function makeBridge(opts: {
  fetchImpl?: typeof fetch;
  EventSourceImpl?: typeof EventSource;
  onStateChange?: (state: RemoteBridgeState) => void;
  onUnauthenticated?: () => void;
  registerRetry?: (fn: () => void) => void;
}) {
  const states: RemoteBridgeState[] = [];
  const fetchEnv = makeFakeFetch();
  const esEnv = makeFakeEventSource();
  const bridge = createRemoteBridge({
    fetchImpl: opts.fetchImpl ?? fetchEnv.fetchImpl,
    EventSourceImpl: opts.EventSourceImpl ?? esEnv.EventSourceImpl,
    onStateChange: (s) => {
      states.push(s);
      opts.onStateChange?.(s);
    },
    onUnauthenticated: opts.onUnauthenticated,
    registerRetry: opts.registerRetry,
    minReconnectMs: 10,
    maxReconnectMs: 50
  });
  return { bridge, states, fetchEnv, esEnv };
}

// ---------------------------------------------------------------------------
// 1e: name parity — preload and remote bridge expose the same method names.
// ---------------------------------------------------------------------------

test('1e: preload and remote bridge expose exactly the same method names', () => {
  // The type contract: every method signature declared on SakugaApi.
  const dts = fs.readFileSync(path.join(ROOT, 'ui', 'global.d.ts'), 'utf8');
  const dtsNames = [...dts.matchAll(/^  ([a-zA-Z0-9]+)\(/gm)].map(
    (m) => m[1]
  );
  assert.ok(
    dtsNames.length >= 100,
    `expected ~103 SakugaApi methods, parsed ${dtsNames.length}`
  );
  assert.strictEqual(
    new Set(dtsNames).size,
    dtsNames.length,
    'dts has duplicate method names'
  );

  // The shared single source of truth (both bridges build from it).
  const sharedNames = [
    ...Object.keys(BRIDGE_INVOKE),
    ...Object.keys(BRIDGE_INVOKE_SPECIAL),
    ...Object.keys(BRIDGE_EVENTS),
    'log'
  ];
  assert.deepStrictEqual(
    [...sharedNames].sort(),
    [...dtsNames].sort(),
    'shared bridge names must equal the SakugaApi method names'
  );

  // No duplicate names anywhere in the shared surface.
  assert.strictEqual(
    new Set(sharedNames).size,
    sharedNames.length,
    'shared bridge surface has duplicate names'
  );
  assert.strictEqual(
    new Set(BRIDGE_METHOD_NAMES).size,
    BRIDGE_METHOD_NAMES.length,
    'BRIDGE_METHOD_NAMES has duplicates'
  );

  // The live remote bridge object exposes exactly BRIDGE_METHOD_NAMES
  // (the 103 methods plus the synchronous bootTheme property).
  const { bridge } = makeBridge({});
  assert.deepStrictEqual(
    Object.keys(bridge).sort(),
    [...BRIDGE_METHOD_NAMES].sort(),
    'remote bridge keys must equal BRIDGE_METHOD_NAMES'
  );

  // The preload builds from the same shared module (structural guarantee:
  // preload.ts cannot be imported in Node because it imports electron).
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'core', 'preload.ts'), 'utf8');
  assert.match(preloadSrc, /from '\.\.\/shared\/bridge-channels'/);
  assert.match(preloadSrc, /buildPlainInvokeMethods/);
  const remoteSrc = fs.readFileSync(
    path.join(ROOT, 'ui', 'remote', 'bridge.ts'),
    'utf8'
  );
  assert.match(remoteSrc, /from '\.\.\/\.\.\/shared\/bridge-channels'/);
  assert.ok(BRIDGE_LOG_CHANNEL === 'log');
});

// ---------------------------------------------------------------------------
// 1e: call round-trip through the fake server.
// ---------------------------------------------------------------------------

test('1e: remote bridge round-trips calls through POST /api/invoke', async () => {
  const { bridge, fetchEnv, esEnv } = makeBridge({});
  void esEnv; // stream left unopened: no timers
  fetchEnv.set((channel, args) => ({
    body: { ok: true, result: { channel, args } }
  }));

  const settings = await (
    bridge.getSettings as (...args: unknown[]) => Promise<unknown>
  )();
  assert.deepStrictEqual(settings, { channel: 'settings:get', args: [] });

  const progress = await (
    bridge.saveProgress as (...args: unknown[]) => Promise<unknown>
  )(42, 7);
  assert.deepStrictEqual(progress, {
    channel: 'progress:save',
    args: [42, 7]
  });

  // Every call went to /api/invoke with the 1d API JSON envelope.
  assert.ok(fetchEnv.calls.length >= 2);
  for (const call of fetchEnv.calls) {
    assert.strictEqual(call.url, '/api/invoke');
    assert.strictEqual(call.init.method, 'POST');
    assert.strictEqual(call.init.headers?.['Content-Type'], 'application/json');
    const parsed = JSON.parse(call.init.body ?? '') as {
      channel: string;
      args: unknown[];
    };
    assert.ok(typeof parsed.channel === 'string' && Array.isArray(parsed.args));
  }

  // Handler errors surface with the server's message.
  fetchEnv.set(() => ({
    body: { ok: false, error: { message: 'Channel is not available for remote use.' } }
  }));
  await assert.rejects(
    (bridge.appInfo as (...args: unknown[]) => Promise<unknown>)(),
    /not available for remote use/
  );
});

// ---------------------------------------------------------------------------
// 1e: events over the multiplexed SSE stream.
// ---------------------------------------------------------------------------

test('1e: remote bridge receives events over the stream and supports unsubscribe', async () => {
  const { bridge, states, esEnv } = makeBridge({});
  const es = esEnv.last();
  assert.strictEqual(es.url, '/api/events');

  const matchProgress: unknown[] = [];
  const netDegraded: unknown[] = [];
  const offMatch = (
    bridge.onMalMatchProgress as (cb: (p: unknown) => void) => () => void
  )((p) => matchProgress.push(p));
  const offNet = (
    bridge.onNetDegraded as (cb: (p: unknown) => void) => () => void
  )((p) => netDegraded.push(p));

  es.emitOpen();
  assert.deepStrictEqual(states, ['online']);

  es.emit('mal:matchProgress', { done: 3, total: 10, title: 'Test' });
  es.emit('net:degraded', true);
  es.emit('net:degraded', false);
  es.emit('embed:blocked', { kind: 'host', host: 'x.example' });
  assert.deepStrictEqual(matchProgress, [{ done: 3, total: 10, title: 'Test' }]);
  assert.deepStrictEqual(netDegraded, [true, false]);

  // Unsubscribe stops delivery.
  offMatch();
  offNet();
  es.emit('mal:matchProgress', { done: 4, total: 10, title: 'Test' });
  es.emit('net:degraded', true);
  assert.deepStrictEqual(matchProgress, [{ done: 3, total: 10, title: 'Test' }]);
  assert.deepStrictEqual(netDegraded, [true, false]);

  // Malformed frames are skipped without breaking the stream.
  es.onmessage?.({ data: '{not json' });
  es.emit('tray:continue', { id: 1 });
});

// ---------------------------------------------------------------------------
// 1e: 401 handling (pairing page trigger).
// ---------------------------------------------------------------------------

test('1e: 401 fires onUnauthenticated once and rejects the call', async () => {
  let unauth = 0;
  const { bridge, fetchEnv } = makeBridge({
    onUnauthenticated: () => {
      unauth++;
    }
  });
  fetchEnv.set(() => ({ status: 401, body: { error: 'No active pairing code.' } }));

  await assert.rejects(
    (bridge.getSettings as (...args: unknown[]) => Promise<unknown>)(),
    /unauthenticated/
  );
  await assert.rejects(
    (bridge.appInfo as (...args: unknown[]) => Promise<unknown>)(),
    /unauthenticated/
  );
  assert.strictEqual(unauth, 1, 'onUnauthenticated must fire exactly once');
});

// ---------------------------------------------------------------------------
// 1e: reconnect with backoff after a stream failure.
// ---------------------------------------------------------------------------

test('1e: remote bridge reconnects with backoff after a stream failure', async () => {
  const { bridge, states, esEnv } = makeBridge({});
  void bridge;
  const es1 = esEnv.last();
  es1.emitOpen();
  es1.emitError();
  assert.deepStrictEqual(states, ['online', 'offline']);
  assert.strictEqual(es1.closed, true);

  await sleep(60); // backoff is 10ms (min); generous margin
  assert.strictEqual(esEnv.instances.length, 2, 'second EventSource expected');
  const es2 = esEnv.last();
  assert.notStrictEqual(es2, es1);
  es2.emitOpen();
  assert.deepStrictEqual(states, ['online', 'offline', 'connecting', 'online']);
});

test('1e: EventSource construction failure degrades to offline and recovers', async () => {
  const base = makeFakeEventSource();
  let attempts = 0;
  class FlakyEventSource extends base.Class {
    constructor(url: string) {
      attempts++;
      if (attempts === 1) throw new Error('EventSource not supported here');
      super(url);
    }
  }
  const states: RemoteBridgeState[] = [];
  const fetchEnv = makeFakeFetch();
  const bridge = createRemoteBridge({
    fetchImpl: fetchEnv.fetchImpl,
    EventSourceImpl: FlakyEventSource as unknown as typeof EventSource,
    onStateChange: (s) => states.push(s),
    minReconnectMs: 10,
    maxReconnectMs: 20
  });
  void bridge;
  assert.strictEqual(attempts, 1);
  assert.deepStrictEqual(states, ['offline']);

  await sleep(60);
  assert.strictEqual(attempts, 2, 'expected a retry after the first failure');
  assert.deepStrictEqual(states, ['offline', 'connecting']);
  const es = base.last();
  es.emitOpen();
  assert.deepStrictEqual(states, ['offline', 'connecting', 'online']);
});

// ---------------------------------------------------------------------------
// 1e: per-bridge special handling.
// ---------------------------------------------------------------------------

test('1e: coverUrl remaps covercache:// URLs to /cover/', async () => {
  const coverUrl = 'https://img.example.com/anime/cover-123.jpg';
  const hash = crypto
    .createHash('sha256')
    .update(coverUrl, 'utf8')
    .digest('hex');
  const { bridge, fetchEnv } = makeBridge({});
  fetchEnv.set((channel) =>
    channel === 'covers:url'
      ? { body: { ok: true, result: `covercache://${hash}` } }
      : { body: { ok: true, result: null } }
  );

  const remapped = await (
    bridge.coverUrl as (url: string) => Promise<string>
  )(coverUrl);
  assert.strictEqual(remapped, `/cover/${hash}`);

  // The remote call still went to the covers:url channel with the raw URL.
  const call = fetchEnv.calls[0];
  const parsed = JSON.parse(call.init.body ?? '') as {
    channel: string;
    args: unknown[];
  };
  assert.strictEqual(parsed.channel, 'covers:url');
  assert.deepStrictEqual(parsed.args, [coverUrl]);
});

test('1e: special methods wrap positional args into objects', async () => {
  const { bridge, fetchEnv } = makeBridge({});
  fetchEnv.set((channel, args) => ({ body: { ok: true, result: { channel, args } } }));

  const confirm = await (
    bridge.malConfirm as (libraryId: number, malId: number) => Promise<unknown>
  )(11, 22);
  assert.deepStrictEqual(confirm, {
    channel: 'mal:confirm',
    args: [{ libraryId: 11, malId: 22 }]
  });

  const exportRes = await (
    bridge.malExport as (
      includeStatuses: string[],
      updateExisting: boolean,
      includeExtras: boolean
    ) => Promise<unknown>
  )(['watched'], true, false);
  assert.deepStrictEqual(exportRes, {
    channel: 'mal:export',
    args: [{ includeStatuses: ['watched'], updateExisting: true, includeExtras: false }]
  });

  const backup = await (
    bridge.backupImportApply as (mode: string, file: string) => Promise<unknown>
  )('merge', '/tmp/sakuga-backup.json');
  assert.deepStrictEqual(backup, {
    channel: 'backup:import:apply',
    args: [{ mode: 'merge', path: '/tmp/sakuga-backup.json' }]
  });
});

test('1e: remote log() is a no-op and bootTheme is null', async () => {
  const { bridge, fetchEnv } = makeBridge({});
  assert.strictEqual(bridge.bootTheme, null);
  const before = fetchEnv.calls.length;
  assert.doesNotThrow(() =>
    (bridge.log as (...args: unknown[]) => void)(
      'info',
      'test',
      'hello',
      { a: 1 }
    )
  );
  assert.strictEqual(fetchEnv.calls.length, before, 'log() must not hit the network');
});

// ---------------------------------------------------------------------------
// 2e: download channels become browser downloads; openExternal is a
// browser stand-in for the denied channel.
// ---------------------------------------------------------------------------

test('2e: download results become browser downloads, content is stripped', async () => {
  const fetchEnv = makeFakeFetch();
  fetchEnv.set((channel: string) => {
    if (channel === 'backup:export') {
      return {
        body: {
          ok: true,
          result: {
            ok: true,
            cancelled: false,
            counts: { library: 3 },
            filename: 'sakuga-backup-2026-10-13.json',
            mime: 'application/json',
            content: '{"app":"sakuga"}'
          }
        }
      };
    }
    if (channel === 'mal:export') {
      return {
        body: {
          ok: true,
          result: {
            ok: true,
            count: 2,
            filename: 'sakuga-mal-export.xml',
            mime: 'application/xml',
            content: '<mal></mal>'
          }
        }
      };
    }
    return { body: { ok: true, result: null } };
  });
  const esEnv = makeFakeEventSource();
  const downloads: [string, string, string][] = [];
  const bridge = createRemoteBridge({
    fetchImpl: fetchEnv.fetchImpl,
    EventSourceImpl: esEnv.EventSourceImpl,
    minReconnectMs: 10,
    maxReconnectMs: 50,
    download: (f, m, c) => {
      downloads.push([f, m, c]);
    }
  });
  const r1 = (await (bridge.backupExport as () => Promise<unknown>)()) as Record<
    string,
    unknown
  >;
  assert.equal(r1.ok, true);
  assert.equal(r1.filename, 'sakuga-backup-2026-10-13.json');
  assert.deepEqual(r1.counts, { library: 3 });
  assert.equal(r1.content, undefined, 'content must not reach the caller');
  const r2 = (await (
    bridge.malExport as (
      a: string[],
      b: boolean,
      c: boolean
    ) => Promise<unknown>
  )(['watching'], true, true)) as Record<string, unknown>;
  assert.equal(r2.filename, 'sakuga-mal-export.xml');
  assert.equal(r2.content, undefined);
  assert.equal(downloads.length, 2);
  assert.deepEqual(downloads[0], [
    'sakuga-backup-2026-10-13.json',
    'application/json',
    '{"app":"sakuga"}'
  ]);
  assert.deepEqual(downloads[1], [
    'sakuga-mal-export.xml',
    'application/xml',
    '<mal></mal>'
  ]);
});

test('2e: openExternal opens https links only', async () => {
  const fetchEnv = makeFakeFetch();
  const esEnv = makeFakeEventSource();
  const opened: string[] = [];
  const bridge = createRemoteBridge({
    fetchImpl: fetchEnv.fetchImpl,
    EventSourceImpl: esEnv.EventSourceImpl,
    minReconnectMs: 10,
    maxReconnectMs: 50,
    openWindow: (u) => {
      opened.push(u);
    }
  });
  await (bridge.openExternal as (u: string) => Promise<void>)(
    'https://myanimelist.net/import.php'
  );
  await (bridge.openExternal as (u: string) => Promise<void>)(
    'http://insecure.example'
  );
  await (bridge.openExternal as (u: string) => Promise<void>)(
    'javascript:alert(1)'
  );
  await (bridge.openExternal as (u: string) => Promise<void>)('not a url');
  assert.deepEqual(opened, ['https://myanimelist.net/import.php']);
});

test('2f: serverProtectionRemoteList forwards to its channel', async () => {
  const fetchEnv = makeFakeFetch();
  fetchEnv.set((channel: string) => {
    if (channel === 'server-protection:remote:list') {
      return {
        body: {
          ok: true,
          result: [{ serverKey: 'src::vid', level: 'off', updatedAt: 1 }]
        }
      };
    }
    return { body: { ok: true, result: null } };
  });
  const esEnv = makeFakeEventSource();
  const bridge = createRemoteBridge({
    fetchImpl: fetchEnv.fetchImpl,
    EventSourceImpl: esEnv.EventSourceImpl,
    minReconnectMs: 10,
    maxReconnectMs: 50
  });
  const rows = await (
    bridge.serverProtectionRemoteList as () => Promise<unknown>
  )();
  const parsed = JSON.parse(fetchEnv.calls[0].init.body ?? '') as {
    channel: string;
    args: unknown[];
  };
  assert.equal(parsed.channel, 'server-protection:remote:list');
  assert.deepEqual(rows, [{ serverKey: 'src::vid', level: 'off', updatedAt: 1 }]);
});

// ---------------------------------------------------------------------------
// 3d: retry force-reconnects the event stream immediately.
// ---------------------------------------------------------------------------

test('3d: registerRetry exposes an immediate stream reconnect', () => {
  let retry: (() => void) | null = null;
  const { states, esEnv } = makeBridge({
    registerRetry: (fn) => {
      retry = fn;
    }
  });
  assert.ok(retry, 'retry function must be registered during boot');

  // initial connect: online
  esEnv.last().emitOpen();
  assert.equal(states[states.length - 1], 'online');

  // drop the stream; retry must open a NEW EventSource immediately, without
  // waiting for the backoff timer.
  esEnv.last().emitError();
  assert.equal(states[states.length - 1], 'offline');
  const before = esEnv.instances.length;
  retry!();
  assert.equal(
    esEnv.instances.length,
    before + 1,
    'retry opens a fresh stream at once'
  );
  assert.equal(states[states.length - 1], 'connecting');

  // and the stream comes back online normally after the retry
  esEnv.last().emitOpen();
  assert.equal(states[states.length - 1], 'online');
});

// ---------------------------------------------------------------------------
// the silence watchdog. A phone behind `tailscale serve` can lose
// its SSE stream with NO error event - EventSource simply goes quiet, the page
// loads, and then nothing ever updates. That is a big part of the "white
// screen, then it stops responding" report. The watchdog treats a
// quiet connection as a dead one and reconnects it.
//
// These tests use a FAKE clock so they run in milliseconds: the watchdog polls
// on a short real interval, and the tests move `now()` to simulate the silence.
// ---------------------------------------------------------------------------

function makeQuietBridge(o: { silenceLimitMs?: number; watchdogMs?: number } = {}) {
  let t = 1_000_000;
  const now = () => t;
  const states: RemoteBridgeState[] = [];
  const fetchEnv = makeFakeFetch();
  const esEnv = makeFakeEventSource();
  let retry: (() => void) | null = null;
  const bridge = createRemoteBridge({
    fetchImpl: fetchEnv.fetchImpl,
    EventSourceImpl: esEnv.EventSourceImpl,
    onStateChange: (s) => states.push(s),
    registerRetry: (fn) => {
      retry = fn;
    },
    minReconnectMs: 5,
    maxReconnectMs: 20,
    silenceLimitMs: o.silenceLimitMs ?? 50,
    watchdogMs: o.watchdogMs ?? 5,
    now
  });
  const advance = (ms: number) => {
    t += ms;
  };
  const settle = (ms = 30) => new Promise<void>((r) => setTimeout(r, ms));
  return { bridge, states, esEnv, advance, settle, retry: () => retry, now: () => t };
}

test('5b: a stream that goes silent is reconnected without an error event', async () => {
  const b = makeQuietBridge();
  b.esEnv.last().emitOpen();
  assert.equal(b.states[b.states.length - 1], 'online');
  const before = b.esEnv.instances.length;

  b.advance(60); // past the 50 ms silence limit, nothing ever emitted an error
  await b.settle();

  assert.equal(b.esEnv.instances.length, before + 1, 'the quiet stream was replaced');
  assert.equal(b.esEnv.last().closed, false, 'the replacement is live');
  b.esEnv.last().emitOpen();
  assert.equal(b.states[b.states.length - 1], 'online', 'and it comes back online');
});

test('5b: a stream with traffic is never touched by the watchdog', async () => {
  const b = makeQuietBridge();
  const first = b.esEnv.last();
  first.emitOpen();
  // the fake server heartbeats: each message rewinds the silence clock
  for (let i = 0; i < 4; i++) {
    b.advance(40); // always < the 50 ms limit since the last message
    first.emit('library:changed', { n: i });
    await b.settle(12);
  }
  assert.equal(b.esEnv.instances.length, 1, 'a live stream is left alone');
});

test('5b: the watchdog fires once per silence, not once per poll', async () => {
  const b = makeQuietBridge();
  b.esEnv.last().emitOpen();
  const before = b.esEnv.instances.length;
  // advance far, but never open the replacement stream: the bridge is now in
  // backoff, and polling must not spawn a new EventSource every 5 ms.
  b.advance(500);
  await b.settle(60);
  const created = b.esEnv.instances.length - before;
  assert.ok(created <= 2, `watchdog storm: ${created} streams opened`);
});

test('5b: a foreground return rewinds the silence clock (boot.ts glue)', async () => {
  const b = makeQuietBridge();
  b.esEnv.last().emitOpen();
  const before = b.esEnv.instances.length;
  b.retry()!(); // what visibilitychange calls when the tab becomes visible
  assert.equal(b.esEnv.instances.length, before + 1, 'the manual reconnect opened one stream');
  b.esEnv.last().emitOpen(); // it comes back, rewinding the silence clock
  b.advance(30); // backoff + clock reset: no reconnect for another 20 ms
  await b.settle(20);
  assert.equal(
    b.esEnv.instances.length,
    before + 1,
    'no extra reconnect right after a manual one'
  );
});

test('5b: boot.ts reconnects the stream when the phone returns to the foreground', () => {
  const src = fs.readFileSync(path.join(ROOT, 'ui', 'remote', 'boot.ts'), 'utf8');
  assert.match(src, /addEventListener\(\s*'visibilitychange'/, 'the listener exists');
  assert.match(src, /visibilityState\s*===\s*'visible'/, 'only on becoming visible');
  assert.match(src, /retryStream\?\.\(\)/, 'it force-reconnects the bridge stream');
});
