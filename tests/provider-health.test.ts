import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isOpen,
  noteProviderDown,
  noteProviderUp,
  providerDown,
  providerDownUntil,
  resetProviderBreaker,
  PROVIDER_DOWN_MS
} from '../core/net/provider-health';

/**
 * The provider breaker decides whether a metadata call is attempted at all, so
 * the state machine itself is pinned here; which failures trip it is pinned in
 * tests/anilist-client.test.ts.
 */
test('a provider starts open=false and a hard failure closes it for the window', () => {
  resetProviderBreaker();
  assert.equal(isOpen('anilist'), false);
  noteProviderDown('anilist');
  assert.equal(isOpen('anilist'), true);
  assert.ok(providerDownUntil('anilist') > Date.now() + PROVIDER_DOWN_MS - 2000);
  assert.deepEqual(providerDown(), ['anilist']);
});

test('the two providers are independent', () => {
  resetProviderBreaker();
  noteProviderDown('mal');
  assert.equal(isOpen('mal'), true);
  assert.equal(isOpen('anilist'), false);
  assert.deepEqual(providerDown(), ['mal']);
});

test('a success reopens the provider', () => {
  resetProviderBreaker();
  noteProviderDown('anilist');
  noteProviderUp('anilist');
  assert.equal(isOpen('anilist'), false);
  assert.equal(providerDownUntil('anilist'), 0);
});

test('the breaker expires on its own (no manual reset)', () => {
  resetProviderBreaker();
  noteProviderDown('anilist', 20);
  assert.equal(isOpen('anilist'), true);
  const t0 = Date.now();
  while (Date.now() - t0 < 40) {
    /* spin: no fake timers in this module, the window is a parameter */
  }
  assert.equal(isOpen('anilist'), false);
  assert.deepEqual(providerDown(), []);
});

test('reset without argument clears every provider', () => {
  resetProviderBreaker();
  noteProviderDown('anilist');
  noteProviderDown('mal');
  resetProviderBreaker();
  assert.equal(isOpen('anilist'), false);
  assert.equal(isOpen('mal'), false);
});

test('the most recent failure decides the window', () => {
  resetProviderBreaker();
  noteProviderDown('anilist', 60_000);
  const first = providerDownUntil('anilist');
  noteProviderDown('anilist', 10);
  // Deliberate: the LAST caller that observed a failure decides the window, so a
  // provider that keeps failing keeps a live window instead of a stale long one.
  assert.ok(providerDownUntil('anilist') <= first);
  assert.ok(providerDownUntil('anilist') > 0);
});
