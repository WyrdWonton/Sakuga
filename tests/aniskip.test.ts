/** opening / ending times from AniSkip. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { getSkipTimes, pickSkipTimes } from '../core/aniskip';

// The live answer for Attack on Titan episode 1 (measured), trimmed.
const AOT1 = [
  { interval: { startTime: 47.365, endTime: 137.365 }, skipType: 'op', episodeLength: 1540.061 },
  { interval: { startTime: 1342.795, endTime: 1430.616 }, skipType: 'ed', episodeLength: 1446.9973 },
  { interval: { startTime: 75, endTime: 135 }, skipType: 'mixed-op', episodeLength: 1420 },
  { interval: { startTime: 24.41, endTime: 114.41 }, skipType: 'mixed-ed', episodeLength: 1464.4 }
];

test('plain op / ed before mixed ones; same length = the times as given', () => {
  const t = pickSkipTimes(AOT1, 1446.9973);
  assert.deepEqual(t.op, { start: 47.365, end: 137.365 });
  assert.deepEqual(t.ed, { start: 1342.795, end: 1430.616 });
});

test('an ending timed on a different-length release is placed by its distance from the end', () => {
  const t = pickSkipTimes(AOT1, 1426.9973); // 20 s shorter release
  assert.ok(t.ed);
  assert.ok(Math.abs(t.ed!.start - 1322.795) < 0.001);
  assert.ok(Math.abs(t.ed!.end - 1410.616) < 0.001);
  assert.deepEqual(t.op, { start: 47.365, end: 137.365 }, 'openings stay where they are');
});

test('the nearest length wins among several submissions', () => {
  const rows = [
    { interval: { startTime: 10, endTime: 100 }, skipType: 'op', episodeLength: 1500 },
    { interval: { startTime: 20, endTime: 110 }, skipType: 'op', episodeLength: 1420 }
  ];
  assert.deepEqual(pickSkipTimes(rows, 1421).op, { start: 20, end: 110 });
});

test('nothing usable: no times (bad intervals, empty, junk)', () => {
  assert.deepEqual(pickSkipTimes([], 1400), { op: null, ed: null });
  assert.deepEqual(pickSkipTimes(null, 1400), { op: null, ed: null });
  assert.equal(pickSkipTimes([{ interval: { startTime: 50, endTime: 40 }, skipType: 'op' }], 1400).op, null);
});

test('AniSkip has nothing (404) or is unreachable: no times, no throw', async () => {
  const notFound = async () => ({ ok: false, status: 404, json: async () => ({}) });
  assert.deepEqual(await getSkipTimes(999999, 1, 1400, notFound), { op: null, ed: null });
  const down = async () => {
    throw new Error('offline');
  };
  assert.deepEqual(await getSkipTimes(999998, 1, 1400, down as never), { op: null, ed: null });
  assert.deepEqual(await getSkipTimes(0, 1, 1400, notFound), { op: null, ed: null }, 'no MAL id: not asked');
});
