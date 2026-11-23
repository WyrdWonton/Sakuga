/**
 * Step 2b: manual watched controls (db level, hermetic temp dir).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';

function fresh(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-db-'));
  db.openDb(dir);
  db.addLibrary('mock', 'frieren', 'Frieren', 'https://c/f.png');
}

function finish(): void {
  db.closeDb();
}

test('setEpisodeWatched toggles a single episode', () => {
  fresh();
  db.setEpisodeWatched('mock', 'frieren', 'ep-1', true, 1);
  let p = db.getProgress('mock', 'frieren');
  assert.equal(p['ep-1'].completed, true);
  assert.equal(p['ep-1'].position, 0);
  assert.equal(db.getLibraryEntry('mock', 'frieren')?.last_episode_id, 'ep-1');
  // A partial watch is preserved when an episode is marked completed.
  db.saveProgress('mock', 'frieren', 'ep-2', 120, 600, false, 2);
  db.setEpisodeWatched('mock', 'frieren', 'ep-2', true, 2);
  p = db.getProgress('mock', 'frieren');
  assert.equal(p['ep-2'].completed, true);
  assert.equal(p['ep-2'].position, 120);
  assert.equal(p['ep-2'].duration, 600);
  // Unwatching a bare (no position) row removes it entirely.
  db.setEpisodeWatched('mock', 'frieren', 'ep-1', false);
  p = db.getProgress('mock', 'frieren');
  assert.equal(p['ep-1'], undefined);
  // Unwatching a partial row keeps the position so playback can resume.
  db.setEpisodeWatched('mock', 'frieren', 'ep-2', false);
  p = db.getProgress('mock', 'frieren');
  assert.equal(p['ep-2'].completed, false);
  assert.equal(p['ep-2'].position, 120);
  finish();
});

test('markUpToWatched marks the prefix and moves the pointer', () => {
  fresh();
  db.saveProgress('mock', 'frieren', 'ep-2', 300, 600, false, 2);
  db.markUpToWatched('mock', 'frieren', ['ep-1', 'ep-2', 'ep-3'], [1, 2, 3]);
  const p = db.getProgress('mock', 'frieren');
  assert.equal(p['ep-2'].episode_number, 2);
  assert.equal(p['ep-3'].episode_number, 3);
  assert.equal(p['ep-1'].completed, true);
  assert.equal(p['ep-2'].completed, true);
  assert.equal(p['ep-2'].position, 300);
  assert.equal(p['ep-3'].completed, true);
  const lib = db.getLibraryEntry('mock', 'frieren');
  assert.equal(lib?.last_episode_id, 'ep-3');
  assert.equal(lib?.last_episode_number, 3);
  // ep-3 was marked manually with no playback, so its position is 0.
  assert.equal(lib?.last_position, 0);
  // Episodes outside the prefix are untouched.
  assert.equal(p['ep-4'], undefined);
  finish();
});

test('clearProgress wipes rows and the library pointer', () => {
  fresh();
  db.saveProgress('mock', 'frieren', 'ep-1', 60, 600, false, 1);
  db.setEpisodeWatched('mock', 'frieren', 'ep-1', true, 1);
  db.clearProgress('mock', 'frieren');
  assert.deepEqual(db.getProgress('mock', 'frieren'), {});
  const lib = db.getLibraryEntry('mock', 'frieren');
  assert.equal(lib?.last_episode_id, null);
  assert.equal(lib?.last_position, 0);
  finish();
});
