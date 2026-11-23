/**
 * channel policy + dispatcher.
 *
 * - Enumerates every registered ipcMain.handle channel from the source and
 *   FAILS if one is unclassified in the remote policy (a new channel can
 *   never be exposed to remote clients by accident).
 * - Every `deny` channel is refused by the dispatcher with the generic error.
 * - Unknown / unclassified channels get the SAME generic error.
 * - `allow` channels dispatch to the handler with a synthetic remote event.
 * - Argument size caps (2 MB default, 20 MB for upload).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { classify } from '../core/remote/policy';
import { dispatch, genericInvokeError } from '../core/remote/dispatch';
import type { IpcHandler } from '../core/log/ipc-log';

const ROOT = path.join(__dirname, '..');
const CORE_FILES = [
  'core/ipc.ts',
  'core/main.ts',
  'core/adblock/index.ts',
  'core/embed-guard.ts'
];

/** All channels registered via ipcMain.handle, parsed from the source. */
function registeredChannels(): string[] {
  const re = /ipcMain\.handle\(\s*['"]([a-zA-Z0-9:_-]+)['"]/g;
  const set = new Set<string>();
  for (const f of CORE_FILES) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) set.add(m[1]);
  }
  return [...set].sort();
}

const registered = registeredChannels();

test('1a: every registered channel is classified in the remote policy', () => {
  assert.ok(registered.length > 90, 'sanity: the parse must find the real channels');
  const unclassified = registered.filter((c) => classify(c) === undefined);
  assert.deepEqual(
    unclassified,
    [],
    'these registered channels are missing from core/remote/policy.ts'
  );
});

test('2a: remote:overview is desktop-only', () => {
  // The combined panel poll replaces the four remote:* calls on desktop;
  // remote clients never poll it (the phone Settings shows a note).
  assert.equal(classify('remote:overview'), 'deny');
});

test('4b: embed ad-free control channels are remote-allowed (phone + desktop)', () => {
  // The embed view control (override + failure read + Try again) must work
  // on the phone too; all three are ids-only, no URLs.
  assert.equal(classify('resolver:override-get'), 'allow');
  assert.equal(classify('resolver:override-set'), 'allow');
  assert.equal(classify('resolver:failure'), 'allow');
  assert.equal(classify('resolver:clear-failure'), 'allow');
  // The full Settings lists stay desktop-only.
  assert.equal(classify('resolver:failures'), 'deny');
  assert.equal(classify('resolver:attempts'), 'deny');
});

test('1a: deny channels are refused by the dispatcher (generic error)', async () => {
  const deny = registered.filter((c) => classify(c) === 'deny');
  assert.ok(deny.length >= 7, 'sanity: expected the deny set');
  const handlers = new Map<string, IpcHandler>();
  for (const c of deny) {
    handlers.set(c, () => 'must-not-run');
  }
  const expected = genericInvokeError();
  for (const c of deny) {
    const r = await dispatch(handlers, c, []);
    assert.equal(r.ok, false, c + ' must be denied');
    if (!r.ok) assert.deepEqual(r.error, expected, c + ' must use the generic error');
  }
});

test('1a: unknown and unclassified channels get the same generic error', async () => {
  const handlers = new Map<string, IpcHandler>();
  const expected = genericInvokeError();
  const r1 = await dispatch(handlers, 'nope:never-registered', []);
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.deepEqual(r1.error, expected);
  // installed later, but the prefix rule denies it before registration
  const r2 = await dispatch(handlers, 'extensions:install:url', []);
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.deepEqual(r2.error, expected);
});

test('1a: allow channels dispatch with a synthetic remote event', async () => {
  let sawEvent: unknown = null;
  let sawArgs: unknown[] = [];
  const handlers = new Map<string, IpcHandler>();
  handlers.set(
    'settings:get',
    (event, ...args) => {
      sawEvent = event;
      sawArgs = args;
      return { ok: true, data: 'x' };
    }
  );
  const r = await dispatch(handlers, 'settings:get', ['arg1']);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.result, { ok: true, data: 'x' });
  assert.deepEqual(sawEvent, { remote: true });
  assert.deepEqual(sawArgs, ['arg1']);
});

test('1a: argument size caps (2 MB default, 20 MB for upload)', async () => {
  const handlers = new Map<string, IpcHandler>();
  const big3mb = 'x'.repeat(3 * 1024 * 1024);
  handlers.set('progress:save', () => ({ ok: true }));
  handlers.set('backup:import:apply', () => ({ ok: true }));

  const denied = await dispatch(handlers, 'progress:save', [big3mb]);
  assert.equal(denied.ok, false, '3 MB into an allow channel must be capped');

  const big5mb = 'x'.repeat(5 * 1024 * 1024);
  const upload = await dispatch(handlers, 'backup:import:apply', [
    { mode: 'merge', text: big5mb }
  ]);
  assert.equal(upload.ok, true, '5 MB into an upload channel is under the 20 MB cap');
});

test('1a: handler errors come back as a clean message, no stack', async () => {
  const handlers = new Map<string, IpcHandler>();
  handlers.set('settings:get', () => {
    throw new Error('boom ' + new Error().stack);
  });
  const r = await dispatch(handlers, 'settings:get', []);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.ok(r.error.message.length < 200);
    assert.ok(!r.error.message.includes('at '));
  }
});
