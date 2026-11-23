/**
 * - remote access lifecycle hardening (support work).
 *
 * The two races the controller used to lose:
 *   - two settings saves in a row could reach listen() while the previous
 *     socket was still closing -> EADDRINUSE, and the panel said "not
 *     running" for as long as the app stayed open
 *   - any transient listen failure was never retried
 *
 * Plain Node: real http servers on ephemeral ports, injected sleeps so the
 * retry test does not actually wait 7 seconds.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { RemoteAccess, isRetriableListenError } from '../core/remote/controller';
import type { RemoteServerDeps } from '../core/remote/server';
import type { SettingsData } from '../shared/ipc';
import type { Logger } from '../core/log/logger';

const quiet: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
} as unknown as Logger;

function tmpRenderer(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-ctrl-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  return dir;
}

function settings(over: Partial<SettingsData> = {}): SettingsData {
  return {
    remoteEnabled: true,
    remotePort: 0,
    remoteMode: 'local',
    remoteKeepAwake: false,
    remoteExtraHosts: [],
    ...over
  } as SettingsData;
}

function mkCtl(
  over: Partial<RemoteServerDeps> = {},
  opts: ConstructorParameters<typeof RemoteAccess>[4] = {}
): { ctl: RemoteAccess; statuses: any[]; renderer: string } {
  const renderer = tmpRenderer();
  const statuses: any[] = [];
  const deps: RemoteServerDeps = {
    rendererDir: renderer,
    logger: quiet,
    settings: () => ({ remoteEnabled: true, remoteMode: 'local', remotePort: 0, remoteKeepAwake: false, remoteExtraHosts: [] }),
    appInfo: { name: 'Sakuga', version: 'test' },
    handlers: () => new Map(),
    ...over
  };
  return { ctl: new RemoteAccess(deps, (s) => statuses.push(s), opts), statuses, renderer };
}

/** True if something answers HTTP on 127.0.0.1:port. */
function answers(port: number, ms = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/hello', timeout: ms }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

test('5b: isRetriableListenError only fires for a busy port', () => {
  assert.equal(isRetriableListenError({ running: false, port: 0, error: 'listen EADDRINUSE :::47800' }), true);
  assert.equal(isRetriableListenError({ running: false, port: 0, error: 'already in use' }), true);
  // EACCES (a port < 1024 without privileges) will never succeed on retry
  assert.equal(isRetriableListenError({ running: false, port: 0, error: 'listen EACCES: permission denied' }), false);
  // a running server is never an error to retry
  assert.equal(isRetriableListenError({ running: true, port: 47800, error: null }), false);
});

test('5b: rapid port changes are serialized - the last one wins, no EADDRINUSE', async () => {
  const { ctl, statuses } = mkCtl();
  try {
    // Three saves landing before any of them has finished closing/listening.
    ctl.sync(settings({ remotePort: 47801 }));
    ctl.sync(settings({ remotePort: 47802 }));
    ctl.sync(settings({ remotePort: 47803 }));
    await ctl.drained();
    const last = statuses[statuses.length - 1];
    assert.ok(last, 'a status was reported');
    assert.equal(last.running, true, 'remote access is running after the queue drains');
    assert.equal(last.error, null, 'no EADDRINUSE survived the churn');
    const live = ctl.status();
    assert.equal(live.running, true);
    assert.ok(await answers(live.port), 'the final port answers');
    // Exactly one server is listening: the older sockets are really closed.
    const others = [47801, 47802].filter((p) => p !== live.port);
    for (const p of others) {
      assert.equal(await answers(p, 200), false, `port ${p} was released`);
    }
  } finally {
    ctl.stop();
    await ctl.drained();
  }
});

test('5b: enable -> disable -> enable in one tick ends running and answering', async () => {
  const { ctl, statuses } = mkCtl();
  try {
    ctl.sync(settings({ remotePort: 47811 }));
    ctl.sync(settings({ remoteEnabled: false, remotePort: 47811 }));
    ctl.sync(settings({ remotePort: 47811 }));
    await ctl.drained();
    assert.equal(ctl.status().running, true);
    assert.ok(await answers(ctl.status().port), 'answers after the flip-flop');
    assert.equal(statuses[statuses.length - 1].running, true);
  } finally {
    ctl.stop();
    await ctl.drained();
    assert.equal(ctl.status().running, false);
    assert.equal(await answers(47811, 200), false, 'stop releases the port');
  }
});

test('5b: a busy port is retried, and the failure is reported once, honestly', async () => {
  const port = await freePort();
  // occupy the port for the whole test
  const blocker = net.createServer();
  await new Promise<void>((r) => blocker.listen(port, '127.0.0.1', r));
  const slept: number[] = [];
  const { ctl } = mkCtl(
    { settings: () => ({ remoteEnabled: true, remoteMode: 'local', remotePort: port, remoteKeepAwake: false, remoteExtraHosts: [] }) },
    {
      retryDelaysMs: [10, 20, 30],
      sleep: async (ms) => {
        slept.push(ms);
      }
    }
  );
  try {
    ctl.sync(settings({ remotePort: port }));
    await ctl.drained();
    const st = ctl.status();
    assert.equal(st.running, false, 'a port we cannot bind stays stopped');
    assert.match(st.error ?? '', /EADDRINUSE|already in use/);
    // 3 delays between 4 attempts, and no 4th delay after the last attempt
    assert.deepEqual(slept, [10, 20, 30], 'bounded backoff, then it gives up');
  } finally {
    ctl.stop();
    await ctl.drained();
    await new Promise<void>((r) => blocker.close(() => r()));
  }
});

test('5b: a port that frees up is caught by the retry (resume-from-sleep case)', async () => {
  const port = await freePort();
  const blocker = net.createServer();
  await new Promise<void>((r) => blocker.listen(port, '127.0.0.1', r));
  let n = 0;
  const { ctl, statuses } = mkCtl(undefined, {
    retryDelaysMs: [15, 15, 15],
    sleep: async () => {
      n++;
      if (n === 1) {
        // whatever held it (a restarting tailscale serve, an old socket) exits
        await new Promise<void>((r) => blocker.close(() => r()));
      }
    }
  });
  try {
    ctl.sync(settings({ remotePort: port }));
    await ctl.drained();
    assert.equal(n, 1, 'it waited exactly once');
    assert.equal(ctl.status().running, true, 'the second attempt bound the port');
    assert.ok(await answers(ctl.status().port), 'the retried server answers');
    assert.equal(statuses[statuses.length - 1].error, null);
  } finally {
    ctl.stop();
    await ctl.drained();
  }
});

test('5b: sync while already running on the same port+mode does not re-listen', async () => {
  const { ctl, statuses } = mkCtl();
  try {
    ctl.sync(settings({ remotePort: 47821 }));
    await ctl.drained();
    const first = ctl.status();
    const before = statuses.length;
    ctl.sync(settings({ remotePort: 47821 }));
    await ctl.drained();
    assert.equal(statuses.length, before, 'no new status: nothing changed');
    assert.deepEqual(ctl.status(), first);
    assert.ok(await answers(first.port), 'the original server is untouched');
  } finally {
    ctl.stop();
    await ctl.drained();
  }
});

test('5b: mode change restarts the server on the same port', async () => {
  const { ctl } = mkCtl();
  try {
    ctl.sync(settings({ remotePort: 47831, remoteMode: 'tailscale' }));
    await ctl.drained();
    const a = ctl.status();
    ctl.sync(settings({ remotePort: 47831, remoteMode: 'lan' }));
    await ctl.drained();
    const b = ctl.status();
    assert.equal(b.running, true);
    assert.equal(b.port, a.port, 'same port, different mode');
    assert.ok(await answers(b.port), 'the mode-restarted server answers');
  } finally {
    ctl.stop();
    await ctl.drained();
  }
});

test('5b: the queue never throws into the settings path', async () => {
  // A deps object that explodes must be logged, not thrown: sync() is called
  // from the settings-save path.
  const renderer = tmpRenderer();
  fs.rmSync(path.join(renderer, 'index.html')); // static root unusable
  const errors: string[] = [];
  const logger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (_c: string, m: string) => errors.push(m)
  } as unknown as Logger;
  const ctl = new RemoteAccess(
    {
      rendererDir: renderer,
      logger,
      settings: () => ({ remoteEnabled: true, remoteMode: 'local', remotePort: 0, remoteKeepAwake: false, remoteExtraHosts: [] }),
      appInfo: { name: 'Sakuga', version: 'test' },
      handlers: () => {
        throw new Error('handlers exploded');
      }
    },
    () => {}
  );
  try {
    ctl.sync(settings({ remotePort: 47841 }));
    await ctl.drained();
    const st = ctl.status();
    assert.equal(typeof st.running, 'boolean', 'a status always exists');
    if (st.running) {
      // A broken handlers map must not take the HTTP surface down: /api/hello
      // does not consult it, and an invoke of an unknown channel is answered
      // by the policy layer before handlers are ever read.
      assert.ok(await answers(st.port), 'the server still serves while handlers are broken');
    }
  } finally {
    ctl.stop();
    await ctl.drained();
  }
});
