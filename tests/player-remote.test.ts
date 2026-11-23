/**
 * The phone remote: command and route checks, state cleaning, policy.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanCommand, cleanPlayRoute, cleanState } from '../shared/player-remote';
import { classify } from '../core/remote/policy';

test('commands: known actions only, values bounded', () => {
  assert.deepEqual(cleanCommand({ action: 'toggle' }), { action: 'toggle' });
  assert.deepEqual(cleanCommand({ action: 'seek', value: 90 }), { action: 'seek', value: 90 });
  assert.equal(cleanCommand({ action: 'seek', value: -1 }), null);
  assert.deepEqual(cleanCommand({ action: 'skip', value: 5000 }), { action: 'skip', value: 600 });
  assert.equal(cleanCommand({ action: 'skip', value: 0 }), null);
  assert.deepEqual(cleanCommand({ action: 'volume', value: 3 }), { action: 'volume', value: 1 });
  assert.equal(cleanCommand({ action: 'eval' }), null);
  assert.equal(cleanCommand('toggle'), null);
});

test('only player routes open on the computer', () => {
  assert.equal(cleanPlayRoute('#/play/src/a1/e1'), '#/play/src/a1/e1');
  assert.equal(cleanPlayRoute('#/play/src/a1/e1/srv'), '#/play/src/a1/e1/srv');
  assert.equal(cleanPlayRoute('#/settings'), null);
  assert.equal(cleanPlayRoute('javascript:alert(1)'), null);
  assert.equal(cleanPlayRoute('#/play/src/a1'), null);
});

test('state: inactive unless it says active, fields bounded', () => {
  assert.equal(cleanState(null).active, false);
  const s = cleanState({ active: true, title: 'x'.repeat(500), position: 12, paused: true, junk: 1 });
  assert.equal(s.title?.length, 300);
  assert.equal(s.position, 12);
  assert.equal((s as unknown as Record<string, unknown>).junk, undefined);
});

test('policy: phones may read the state and send commands, never publish it', () => {
  assert.equal(classify('player:state:get'), 'allow');
  assert.equal(classify('player:remote'), 'allow');
  assert.equal(classify('player:playOnComputer'), 'allow');
  assert.equal(classify('player:state'), 'deny');
});
