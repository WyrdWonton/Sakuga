/**
 * Pure-function tests for watched-episode tracking.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  badgeForEntry,
  clampWatchedThreshold,
  isOpenedOnly,
  unwatchedCount
} from '../shared/watched';
import type { LibraryEntryInfo } from '../shared/ipc';

test('clampWatchedThreshold keeps values in 50..100', () => {
  assert.equal(clampWatchedThreshold(70), 70);
  assert.equal(clampWatchedThreshold(50), 50);
  assert.equal(clampWatchedThreshold(100), 100);
  assert.equal(clampWatchedThreshold(30), 50);
  assert.equal(clampWatchedThreshold(140), 100);
  assert.equal(clampWatchedThreshold(66.4), 66);
  assert.equal(clampWatchedThreshold(Number.NaN), 70);
  assert.equal(clampWatchedThreshold(null), 70);
  assert.equal(clampWatchedThreshold(undefined), 70);
});

test('isOpenedOnly: only embed-opened progress rows', () => {
  assert.ok(isOpenedOnly({ position: 0, duration: 0, completed: false }));
  assert.ok(
    !isOpenedOnly({ position: 12.5, duration: 600, completed: false })
  );
  assert.ok(!isOpenedOnly({ position: 0, duration: 0, completed: true }));
  assert.ok(!isOpenedOnly({ position: 0, duration: 600, completed: false }));
});

test('unwatchedCount: null when unknown, clamped at 0', () => {
  assert.equal(unwatchedCount(null, 3), null);
  assert.equal(unwatchedCount(12, 3), 9);
  assert.equal(unwatchedCount(12, 12), 0);
  assert.equal(unwatchedCount(10, 12), 0);
});

function mkEntry(over: Partial<LibraryEntryInfo>): LibraryEntryInfo {
  return {
    id: 1,
    sourceId: 'mock',
    animeId: 'frieren',
    title: 'Frieren',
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
    ...over
  };
}

test('badgeForEntry: badge rules per status/known total', () => {
  // watching with unwatched episodes -> "N new"
  assert.deepEqual(badgeForEntry(mkEntry({ knownEpisodeCount: 12, completedEpisodes: 3 })), {
    text: '9 new',
    cls: ''
  });
  // watching, fully caught up -> no badge
  assert.equal(badgeForEntry(mkEntry({ knownEpisodeCount: 12, completedEpisodes: 12 })), null);
  // watching, episode count unknown -> no badge
  assert.equal(badgeForEntry(mkEntry({ knownEpisodeCount: null, completedEpisodes: 3 })), null);
  // plan_to_watch with known total -> total badge
  assert.deepEqual(
    badgeForEntry(mkEntry({ status: 'plan_to_watch', knownEpisodeCount: 24, completedEpisodes: 0 })),
    { text: '24 eps', cls: 'ep-badge-total' }
  );
  // plan_to_watch, total unknown -> no badge
  assert.equal(badgeForEntry(mkEntry({ status: 'plan_to_watch', knownEpisodeCount: null })), null);
  // completed -> never a badge
  assert.equal(
    badgeForEntry(mkEntry({ status: 'completed', knownEpisodeCount: 12, completedEpisodes: 3 })),
    null
  );
  // on_hold / dropped -> never a badge
  assert.equal(
    badgeForEntry(mkEntry({ status: 'on_hold', knownEpisodeCount: 12, completedEpisodes: 3 })),
    null
  );
});
