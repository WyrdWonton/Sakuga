/** test windows open on another display, never on top of the user's work. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isTestRun, pickTestDisplay, placeOn } from '../core/test-window';

const D = [
  { id: 1, label: 'LEN Y27q-20', workArea: { x: 0, y: 0, width: 2560, height: 1440 } },
  { id: 2, label: 'ASUS MG28U', workArea: { x: 2560, y: 0, width: 2560, height: 1400 } }
];

test('only harness launches count as test runs', () => {
  assert.equal(isTestRun({}), false);
  assert.equal(isTestRun({ SAKUGA_ENABLE_MOCK: '1' }), false);
  assert.equal(isTestRun({ SAKUGA_SCREENSHOT: '/tmp/x.png' }), true);
  assert.equal(isTestRun({ SAKUGA_MOBILE_TEST_OUT: '/tmp/o' }), true);
});

test('the default is the first non-primary display; primary/index/label choose explicitly', () => {
  assert.equal(pickTestDisplay(D, 1)?.id, 2);
  assert.equal(pickTestDisplay(D, 2)?.id, 1);
  assert.equal(pickTestDisplay(D, 1, 'primary')?.id, 1);
  assert.equal(pickTestDisplay(D, 1, '0')?.id, 1);
  assert.equal(pickTestDisplay(D, 1, 'asus')?.id, 2);
  assert.equal(pickTestDisplay([D[0]], 1)?.id, 1, 'one display: it is used');
  assert.equal(pickTestDisplay([], 1), null);
});

test('the window keeps its size, centred and clamped inside the work area', () => {
  assert.deepEqual(placeOn(D[1], { width: 1366, height: 768 }), { x: 3157, y: 316, width: 1366, height: 768 });
  const big = placeOn(D[1], { width: 4000, height: 3000 });
  assert.deepEqual([big.width, big.height, big.x, big.y], [2560, 1400, 2560, 0]);
});
