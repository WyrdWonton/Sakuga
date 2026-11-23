/**
 * Step 12c: automatic dates (started_at on first playback, finished_at on
 * completion, never auto-cleared). Pure-function tests plus db integration.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { autoDatePatch } from '../shared/library-dates';

test('autoDatePatch: playback sets started_at only when empty', () => {
  assert.deepEqual(
    autoDatePatch({ startedAt: null, finishedAt: null }, { type: 'playback', now: 1234.7 }),
    { startedAt: 1234 }
  );
  // Already set: never touched (no overwrite).
  assert.equal(
    autoDatePatch({ startedAt: 999, finishedAt: null }, { type: 'playback', now: 1234 }),
    null
  );
  // Invalid now: nothing.
  for (const now of [0, -5, Number.NaN, Infinity]) {
    assert.equal(
      autoDatePatch({ startedAt: null, finishedAt: null }, { type: 'playback', now }),
      null
    );
  }
});

test('autoDatePatch: only completed sets finished_at, only when empty', () => {
  assert.deepEqual(
    autoDatePatch(
      { startedAt: null, finishedAt: null },
      { type: 'status', status: 'completed', now: 2000.9 }
    ),
    { finishedAt: 2000 }
  );
  // Other statuses never write dates.
  for (const s of ['watching', 'plan_to_watch', 'on_hold', 'dropped'] as const) {
    assert.equal(
      autoDatePatch(
        { startedAt: null, finishedAt: null },
        { type: 'status', status: s, now: 2000 }
      ),
      null
    );
  }
  // Already finished: never touched (never auto-clear, never overwrite).
  assert.equal(
    autoDatePatch(
      { startedAt: null, finishedAt: 111 },
      { type: 'status', status: 'completed', now: 2000 }
    ),
    null
  );
  for (const now of [0, Number.NaN]) {
    assert.equal(
      autoDatePatch(
        { startedAt: null, finishedAt: null },
        { type: 'status', status: 'completed', now }
      ),
      null
    );
  }
});

test('db: first playback stamps started_at; completion stamps finished_at; nothing auto-clears', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-dates-'));
  db.openDb(dir);
  try {
    db.addLibrary('mock', 'a', 'A', '');
    let e = db.getLibraryEntry('mock', 'a');
    assert.ok(e);
    assert.equal(e.started_at, null);
    assert.equal(e.finished_at, null);

    // First playback stamps started_at.
    db.saveProgress('mock', 'a', 'e1', 10, 600, false);
    e = db.getLibraryEntry('mock', 'a');
    assert.ok(e && e.started_at !== null && e.started_at > 0);
    const started = e.started_at;
    // Further playback does not move it.
    db.saveProgress('mock', 'a', 'e2', 20, 600, false);
    e = db.getLibraryEntry('mock', 'a');
    assert.ok(e);
    assert.equal(e.started_at, started);

    // Non-completed status changes leave finished_at empty.
    db.setLibraryStatus('mock', 'a', 'watching');
    e = db.getLibraryEntry('mock', 'a');
    assert.ok(e);
    assert.equal(e.finished_at, null);

    // Completion stamps finished_at.
    db.setLibraryStatus('mock', 'a', 'completed');
    e = db.getLibraryEntry('mock', 'a');
    assert.ok(e);
    assert.ok(e.finished_at !== null && e.finished_at > 0); // stamped on completion
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
