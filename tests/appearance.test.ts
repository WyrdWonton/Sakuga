import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UI_SCALE_DEFAULT,
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  clampUiScale,
  effectiveReduceMotion
} from '../shared/appearance';

test('clampUiScale: bounds, rounding, and bad values fall back to default', () => {
  assert.equal(clampUiScale(100), 100);
  assert.equal(clampUiScale(UI_SCALE_MIN), UI_SCALE_MIN);
  assert.equal(clampUiScale(UI_SCALE_MAX), UI_SCALE_MAX);
  assert.equal(clampUiScale(50), UI_SCALE_MIN);
  assert.equal(clampUiScale(199), UI_SCALE_MAX);
  assert.equal(clampUiScale(102.6), 103);
  assert.equal(clampUiScale('nope'), UI_SCALE_DEFAULT);
  assert.equal(clampUiScale(null), UI_SCALE_DEFAULT);
  assert.equal(clampUiScale(undefined), UI_SCALE_DEFAULT);
});

test('effectiveReduceMotion: null follows the system, explicit wins', () => {
  assert.equal(effectiveReduceMotion(null, true), true);
  assert.equal(effectiveReduceMotion(null, false), false);
  assert.equal(effectiveReduceMotion(true, false), true);
  assert.equal(effectiveReduceMotion(false, true), false);
});
