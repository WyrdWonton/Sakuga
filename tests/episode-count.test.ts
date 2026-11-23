/**
 * Step 2c: known episode count + background refresh (hermetic, temp dir).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { kickEpisodeRefresh } from '../core/refresh';

function fresh(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-db-'));
  db.openDb(dir);
}

function finish(): void {
  db.closeDb();
}

function addEntry(animeId: string, status?: db.LibraryStatus): void {
  db.addLibrary('mock', animeId, animeId, '', status);
}

async function waitFor(fn: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('timeout waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('migration 4 adds known-episode columns (default null)', () => {
  fresh();
  addEntry('frieren');
  const row = db.getLibraryEntry('mock', 'frieren')!;
  assert.equal(row.known_episode_count, null);
  assert.equal(row.known_episode_checked_at, null);
  assert.equal(row.completed_episodes, 0);
  finish();
});

test('listStaleWatching selects only stale watching entries, limit respected', () => {
  fresh();
  addEntry('a');
  addEntry('b');
  addEntry('c');
  addEntry('done', 'completed');
  addEntry('ptw', 'plan_to_watch');
  const all = db.listStaleWatching(10, 60 * 60 * 1000);
  assert.deepEqual(all.map((r) => r.anime_id).sort(), ['a', 'b', 'c']);
  assert.equal(db.listStaleWatching(2, 60 * 60 * 1000).length, 2);
  // A checked entry is not stale within the interval...
  db.setKnownEpisodeCount('mock', 'a', 12, Date.now());
  const after = db.listStaleWatching(10, 60 * 60 * 1000);
  assert.deepEqual(after.map((r) => r.anime_id).sort(), ['b', 'c']);
  // ...but is stale again after the interval.
  db.setKnownEpisodeCount('mock', 'a', 12, Date.now() - 61 * 60 * 1000);
  const after2 = db.listStaleWatching(10, 60 * 60 * 1000);
  assert.ok(after2.some((r) => r.anime_id === 'a'));
  finish();
});

test('completed_episodes counts completed progress rows', () => {
  fresh();
  addEntry('frieren');
  db.saveProgress('mock', 'frieren', 'ep-1', 10, 20, true, 1);
  db.saveProgress('mock', 'frieren', 'ep-2', 10, 20, false, 2);
  const row = db.getLibraryEntry('mock', 'frieren')!;
  assert.equal(row.completed_episodes, 1);
  finish();
});

test('kickEpisodeRefresh: watching only, at most 2 in flight, silent failures', async () => {
  fresh();
  addEntry('a');
  addEntry('b');
  addEntry('c');
  addEntry('d');
  addEntry('e');
  addEntry('done', 'completed');
  let maxInFlight = 0;
  let inFlight = 0;
  const calls: string[] = [];
  kickEpisodeRefresh({
    fetchEpisodeCount: async (_s: string, animeId: string) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      calls.push(animeId);
      await new Promise((r) => setTimeout(r, 30));
      inFlight--;
      if (animeId === 'a') throw new Error('boom');
      return 20;
    }
  });
  await waitFor(() => {
    const rows = db.listLibrary(null);
    return ['a', 'b', 'c', 'd', 'e'].every(
      (id) =>
        rows.find((x) => x.anime_id === id)?.known_episode_checked_at != null
    );
  });
  const rows = db.listLibrary(null);
  // Failure: count null, but check time recorded (at most once per hour).
  assert.equal(rows.find((x) => x.anime_id === 'a')!.known_episode_count, null);
  assert.notEqual(rows.find((x) => x.anime_id === 'a')!.known_episode_checked_at, null);
  // Success: count stored.
  assert.equal(rows.find((x) => x.anime_id === 'b')!.known_episode_count, 20);
  // Non-watching entry untouched.
  assert.equal(rows.find((x) => x.anime_id === 'done')!.known_episode_checked_at, null);
  assert.equal(calls.length, 5);
  assert.ok(maxInFlight <= 2, `max in flight was ${maxInFlight}`);
  finish();
});
