/**
 * Step 12f: stale-title suggestion logic (pure functions in shared/stale.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import type { LibraryEntryInfo } from '../shared/ipc';
import {
  clampStaleThreshold,
  isStaleDismissed,
  sanitizeStaleDismissals,
  staleCandidates,
  STALE_DISMISS_DAYS
} from '../shared/stale';

const NOW = 1_800_000_000; // arbitrary fixed "now" (epoch s)
const DAY = 86400;

function mk(over: Partial<LibraryEntryInfo>): LibraryEntryInfo {
  return {
    id: 0,
    sourceId: 'mock',
    animeId: 'x',
    title: 'Title',
    cover: '',
    bookshelfIds: [],
    status: 'watching',
    knownEpisodeCount: null,
    completedEpisodes: 0,
    lastEpisodeId: null,
    lastEpisodeNumber: null,
    lastPosition: 0,
    lastDuration: 0,
    lastWatchedAt: 0,
    addedAt: 0,
    score: null,
    notes: '',
    startedAt: null,
    finishedAt: null,
    favorite: false,
    tags: [],
    ...over
  };
}

test('staleCandidates: watching + old only; boundary inclusive', () => {
  const stale = mk({ id: 1, title: 'stale', lastWatchedAt: NOW - 61 * DAY });
  const boundary = mk({
    id: 2,
    title: 'boundary',
    lastWatchedAt: NOW - 60 * DAY
  });
  const recent = mk({ id: 3, title: 'recent', lastWatchedAt: NOW - 10 * DAY });
  const completed = mk({
    id: 4,
    title: 'done',
    status: 'completed',
    lastWatchedAt: NOW - 200 * DAY
  });
  const out = staleCandidates(
    [stale, boundary, recent, completed],
    60,
    NOW
  ).map((e) => e.title);
  assert.deepEqual(out, ['stale', 'boundary']);
});

test('staleCandidates: never-watched entries use addedAt', () => {
  const oldAdded = mk({ id: 1, addedAt: NOW - 90 * DAY });
  const fresh = mk({ id: 2, addedAt: NOW - 3 * DAY });
  const out = staleCandidates([oldAdded, fresh], 60, NOW).map((e) => e.id);
  assert.deepEqual(out, [1]);
});

test('staleCandidates: dismissals hide entries until they expire', () => {
  const a = mk({ id: 1, lastWatchedAt: NOW - 90 * DAY });
  const b = mk({ id: 2, lastWatchedAt: NOW - 90 * DAY });
  const dismissals = {
    '1': NOW + DAY, // still dismissed
    '2': NOW - DAY // expired yesterday
  };
  const out = staleCandidates([a, b], 60, NOW, dismissals).map((e) => e.id);
  assert.deepEqual(out, [2]);
  assert.equal(isStaleDismissed(dismissals, 1, NOW), true);
  assert.equal(isStaleDismissed(dismissals, 2, NOW), false);
  assert.equal(isStaleDismissed(null, 1, NOW), false);
});

test('clampStaleThreshold: range 30-365, garbage -> 60', () => {
  assert.equal(clampStaleThreshold(10), 30);
  assert.equal(clampStaleThreshold(999), 365);
  assert.equal(clampStaleThreshold('75'), 75);
  assert.equal(clampStaleThreshold(undefined), 60);
  assert.equal(clampStaleThreshold(Number.NaN), 60);
});

test('sanitizeStaleDismissals: keeps only finite positive numbers', () => {
  const ok = sanitizeStaleDismissals({ '1': 123, '2': '456' });
  assert.deepEqual(ok, { '1': 123, '2': 456 });
  assert.equal(sanitizeStaleDismissals(null), null);
  assert.equal(sanitizeStaleDismissals('junk'), null);
  assert.equal(sanitizeStaleDismissals([1, 2]), null);
  assert.equal(sanitizeStaleDismissals({ '1': Number.NaN }), null);
  assert.equal(STALE_DISMISS_DAYS, 30);
});
