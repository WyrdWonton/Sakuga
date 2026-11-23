/**
 * Opening-skip range logic tests.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  validOpening,
  inOpening,
  openingSkipTarget,
  type OpeningRange
} from '../shared/opening';

test('validOpening accepts a sane range', () => {
  assert.equal(validOpening(30, 120), true);
  assert.equal(validOpening(0, 1), true);
});

test('validOpening rejects invalid ranges', () => {
  assert.equal(validOpening(120, 120), false); // end == start
  assert.equal(validOpening(120, 30), false); // end < start
  assert.equal(validOpening(-1, 30), false); // negative start
  assert.equal(validOpening(Number.NaN, 30), false);
  assert.equal(validOpening(30, Number.NaN), false);
  assert.equal(validOpening(30, Infinity), false);
});

test('inOpening: boundaries (start inclusive, end exclusive)', () => {
  const r: OpeningRange = { start: 30, end: 120 };
  assert.equal(inOpening(r, 30), true); // exactly at start
  assert.equal(inOpening(r, 30.5), true);
  assert.equal(inOpening(r, 75), true);
  assert.equal(inOpening(r, 119.999), true);
  assert.equal(inOpening(r, 120), false); // exactly at end
  assert.equal(inOpening(r, 121), false);
  assert.equal(inOpening(r, 0), false);
  assert.equal(inOpening(r, 29.9), false);
});

test('inOpening: invalid range or time is never inside', () => {
  const bad: OpeningRange = { start: 120, end: 30 };
  assert.equal(inOpening(bad, 60), false);
  const nan: OpeningRange = { start: Number.NaN, end: 120 };
  assert.equal(inOpening(nan, 60), false);
  const r: OpeningRange = { start: 30, end: 120 };
  assert.equal(inOpening(r, -5), false);
  assert.equal(inOpening(r, Number.NaN), false);
  assert.equal(inOpening(r, Infinity), false);
});

test('openingSkipTarget returns the end while inside, null otherwise', () => {
  const r: OpeningRange = { start: 30, end: 120 };
  assert.equal(openingSkipTarget(r, 30), 120);
  assert.equal(openingSkipTarget(r, 90), 120);
  assert.equal(openingSkipTarget(r, 120), null);
  assert.equal(openingSkipTarget(r, 5), null);
  assert.equal(openingSkipTarget(null, 60), null);
});
