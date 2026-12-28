/**
 * Watch-history events (watch_events table + recording).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';

function fresh(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-watch-events-'));
  db.openDb(dir);
}

function finish(): void {
  db.closeDb();
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// The schema number is pinned on purpose: adding a migration must be a
// conscious act, so this test is edited (never deleted) when one lands.
// added migration 23 (mal_map.anilist_id + id_space);
// added migration 24 (the title identity: library.anilist_id,
// source_map, title_progress).
test('migration 18: watch_events exists and is empty, LATEST_DB_VERSION is 33', () => {
  fresh();
  assert.equal(db.LATEST_DB_VERSION, 33); // bumped with migration 33 (title variants)
  assert.equal(db.listWatchEvents(10).length, 0);
  finish();
});

test('playback: completed save records one playback event, repeats do not', () => {
  fresh();
  db.addLibrary('mock', 'a', 'Title A', '');
  db.saveProgress('mock', 'a', 'e1', 10, 1440, false, 1);
  assert.equal(db.listWatchEvents(10).length, 0);
  db.saveProgress('mock', 'a', 'e1', 1440, 1440, true, 1);
  const ev = db.listWatchEvents(10);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].origin, 'playback');
  assert.equal(ev[0].episode, 1);
  assert.equal(ev[0].durationSeconds, 1440);
  assert.equal(ev[0].sourceId, 'mock');
  assert.equal(ev[0].animeId, 'a');
  assert.equal(ev[0].title, 'Title A');
  assert.ok(ev[0].at > 0);
  // Sticky completed: saving again must not add a second event.
  db.saveProgress('mock', 'a', 'e1', 1440, 1440, true, 1);
  assert.equal(db.listWatchEvents(10).length, 1);
  finish();
});

test('manual: setWatched records a manual event; unwatch + rewatch records again', async () => {
  fresh();
  db.addLibrary('mock', 'a', 'Title A', '');
  db.setEpisodeWatched('mock', 'a', 'e1', true, 1);
  let ev = db.listWatchEvents(10);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].origin, 'manual');
  assert.equal(ev[0].episode, 1);
  db.setEpisodeWatched('mock', 'a', 'e1', false);
  assert.equal(db.listWatchEvents(10).length, 1);
  // Let the clock tick so the rewatch is a distinct event.
  await sleep(5);
  db.setEpisodeWatched('mock', 'a', 'e1', true, 1);
  assert.equal(db.listWatchEvents(10).length, 2);
  finish();
});

test('manual: markUpTo records one event per newly watched episode', () => {
  fresh();
  db.addLibrary('mock', 'a', 'Title A', '');
  db.markUpToWatched('mock', 'a', ['e1', 'e2', 'e3'], [1, 2, 3]);
  const ev = db.listWatchEvents(10);
  assert.equal(ev.length, 3);
  assert.deepEqual(ev.map((e) => e.episode).sort(), [1, 2, 3]);
  // Re-running the same action adds nothing.
  db.markUpToWatched('mock', 'a', ['e1', 'e2', 'e3'], [1, 2, 3]);
  assert.equal(db.listWatchEvents(10).length, 3);
  finish();
});

test('events without a known episode number store null episode', () => {
  fresh();
  db.addLibrary('mock', 'a', 'Title A', '');
  db.setEpisodeWatched('mock', 'a', 'e1', true, null);
  const ev = db.listWatchEvents(10);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].episode, null);
  finish();
});

test('removing a library entry removes its events (cascade)', () => {
  fresh();
  db.addLibrary('mock', 'a', 'Title A', '');
  db.setEpisodeWatched('mock', 'a', 'e1', true, 1);
  db.removeLibrary('mock', 'a');
  assert.equal(db.listWatchEvents(10).length, 0);
  finish();
});

test('clearing progress keeps watch events (history is separate)', () => {
  fresh();
  db.addLibrary('mock', 'a', 'Title A', '');
  db.setEpisodeWatched('mock', 'a', 'e1', true, 1);
  db.clearProgress('mock', 'a');
  assert.equal(db.listWatchEvents(10).length, 1);
  finish();
});

test('listWatchEvents: newest first, limit, beforeId cursor, clear removes all', () => {
  fresh();
  db.addLibrary('mock', 'a', 'Title A', '');
  for (let i = 1; i <= 5; i++) db.setEpisodeWatched('mock', 'a', `e${i}`, true, i);
  const all = db.listWatchEvents(10);
  assert.equal(all.length, 5);
  assert.deepEqual(all.map((e) => e.episode), [5, 4, 3, 2, 1]);
  const first = db.listWatchEvents(2);
  assert.deepEqual(first.map((e) => e.episode), [5, 4]);
  const rest = db.listWatchEvents(10, first[first.length - 1].id);
  assert.deepEqual(rest.map((e) => e.episode), [3, 2, 1]);
  assert.equal(db.clearWatchEvents(), 5);
  assert.equal(db.listWatchEvents(10).length, 0);
  finish();
});
