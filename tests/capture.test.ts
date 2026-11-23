import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Logger } from '../core/log/logger';
import {
  loggedHandler,
  patchIpcMain,
  summarizeArgs,
  type IpcHandler,
  type IpcMainLike
} from '../core/log/ipc-log';
import { acceptRendererLog, isRendererLogPayload } from '../core/log/bridge';
import { FixedWindowRateLimiter } from '../shared/rate-limit';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sakuga-10b-'));
const log = new Logger({ dataDir: tmp, flushIntervalMs: 1_000_000 });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test('rate limiter: allows up to max per window, then blocks, then resets', () => {
  const rl = new FixedWindowRateLimiter(3);
  assert.equal(rl.take(1000), true);
  assert.equal(rl.take(1500), true);
  assert.equal(rl.take(1600), true);
  assert.equal(rl.take(1700), false);
  assert.equal(rl.take(2601), true);
});

test('summarizeArgs truncates to 200 chars and redacts', () => {
  const s = summarizeArgs(['x'.repeat(300)], (v) => v);
  assert.equal(s.length, 201);
  assert.ok(s.endsWith('…'));
  const s2 = summarizeArgs([{ apiKey: 'abc' }], (v) => v.replace('abc', '***'));
  assert.ok(!s2.includes('abc'));
  assert.ok(s2.includes('***'));
});

test('loggedHandler logs ok, slow and error paths', async () => {
  const ok: IpcHandler = async () => {
    await sleep(2);
    return 42;
  };
  assert.equal(await loggedHandler(log, 'test:ok', ok, 1000)({}, { a: 1 }), 42);

  const slow: IpcHandler = () => sleep(10);
  await loggedHandler(log, 'test:slow', slow, 1)({}, null);

  const bad: IpcHandler = () => Promise.reject(new Error('boom'));
  await assert.rejects(() => loggedHandler(log, 'test:err', bad, 1000)({}, null), /boom/);

  const ring = log.ring();
  assert.ok(
    ring.some(
      (e) => e.component === 'ipc' && e.level === 'debug' && e.message.includes('test:ok ok')
    )
  );
  assert.ok(ring.some((e) => e.level === 'warn' && e.message.includes('slow ipc test:slow')));
  const errEntry = ring.find((e) => e.level === 'error' && e.message.includes('test:err failed'));
  assert.ok(errEntry);
  assert.ok(typeof errEntry?.fields?.stack === 'string');
});

test('patchIpcMain wraps every handler registered afterwards', async () => {
  const calls = new Map<string, IpcHandler>();
  const ipcMain: IpcMainLike = {
    handle: (channel, fn) => {
      calls.set(channel, fn);
    }
  };
  patchIpcMain(log, ipcMain, 1000);
  ipcMain.handle('test:patch', async (_e, x: unknown) => (x as number) * 2);
  assert.ok(calls.has('test:patch'));
  assert.equal(await calls.get('test:patch')!({}, 21), 42);
});

test('renderer log bridge validates payloads before logging', () => {
  assert.equal(isRendererLogPayload(null), false);
  assert.equal(isRendererLogPayload({ level: 'nope', component: 'ui', message: 'x' }), false);
  assert.equal(
    isRendererLogPayload({ level: 'error', component: 'ui', message: 'x', fields: { a: 1 } }),
    true
  );
  assert.equal(acceptRendererLog(log, { level: 'warn', component: 'ui', message: 'hello' }), true);
  assert.equal(acceptRendererLog(log, { level: 'warn', component: 'ui' }), false);
  const entry = log.ring().find((e) => e.message === 'hello');
  assert.ok(entry && entry.level === 'warn' && entry.component === 'ui');
});

test('cleanup', () => {
  log.close();
});
