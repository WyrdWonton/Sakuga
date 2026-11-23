import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FailureCounter,
  OFFLINE_FAILURE_THRESHOLD,
  OFFLINE_FAILURE_WINDOW_MS,
  shouldShowOfflineBanner
} from '../shared/offline';

test('banner: offline always shows; failures need the threshold', () => {
  assert.equal(shouldShowOfflineBanner({ online: false, failures: 0 }), true);
  assert.equal(shouldShowOfflineBanner({ online: true, failures: 0 }), false);
  assert.equal(
    shouldShowOfflineBanner({
      online: true,
      failures: OFFLINE_FAILURE_THRESHOLD - 1
    }),
    false
  );
  assert.equal(
    shouldShowOfflineBanner({
      online: true,
      failures: OFFLINE_FAILURE_THRESHOLD
    }),
    true
  );
});

test('FailureCounter: sliding window expiry and success reset', () => {
  let t = 1_000_000;
  const c = new FailureCounter(() => t);
  c.recordFailure();
  c.recordFailure();
  assert.equal(c.failuresInWindow(OFFLINE_FAILURE_WINDOW_MS), 2);
  t += OFFLINE_FAILURE_WINDOW_MS + 1;
  assert.equal(c.failuresInWindow(OFFLINE_FAILURE_WINDOW_MS), 0);
  c.recordFailure();
  c.recordFailure();
  c.recordSuccess();
  assert.equal(c.failuresInWindow(OFFLINE_FAILURE_WINDOW_MS), 0);
  c.recordFailure();
  c.reset();
  assert.equal(c.failuresInWindow(OFFLINE_FAILURE_WINDOW_MS), 0);
});
