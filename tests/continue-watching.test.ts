/** hiding a title from Continue watching, and watching it again. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inContinueWatching } from '../shared/continue-watching';

test('a Watching entry is on the row; other statuses are not', () => {
  assert.equal(inContinueWatching({ status: 'watching', lastWatchedAt: 10 }), true);
  assert.equal(inContinueWatching({ status: 'completed', lastWatchedAt: 10 }), false);
  assert.equal(inContinueWatching({ status: 'plan_to_watch', lastWatchedAt: 0 }), false);
});

test('a hidden entry stays off the row until it is watched again', () => {
  assert.equal(inContinueWatching({ status: 'watching', lastWatchedAt: 1000, cwHiddenAt: 2000 }), false);
  assert.equal(inContinueWatching({ status: 'watching', lastWatchedAt: 0, cwHiddenAt: 2000 }), false);
  assert.equal(inContinueWatching({ status: 'watching', lastWatchedAt: 3000, cwHiddenAt: 2000 }), true, 'watched after hiding');
  assert.equal(inContinueWatching({ status: 'watching', lastWatchedAt: 1000, cwHiddenAt: 0 }), true, 'undo clears the mark');
});

// End to end on a real (temporary) database: hide, the entry stays; watch an
// episode, the card is back.
test('hide keeps the library entry; watching again brings the card back', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const db = await import('../db/db');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-cw-'));
  db.closeDb();
  db.openDb(dir);
  try {
    db.addLibrary('src', 'show-1', 'Some Show', '', 'watching');
    const entry = () => db.listLibrary(null).find((r) => r.anime_id === 'show-1')!;
    const asCandidate = () => ({ status: entry().status, lastWatchedAt: entry().last_watched_at, cwHiddenAt: entry().cw_hidden_at });
    assert.equal(inContinueWatching(asCandidate()), true);
    db.setContinueHidden('src', 'show-1', true);
    assert.equal(inContinueWatching(asCandidate()), false, 'hidden');
    assert.equal(entry().status, 'watching', 'the library entry is untouched');
    await new Promise((r) => setTimeout(r, 5));
    db.setLastEpisode('src', 'show-1', 'ep-2', 2, 30, 1400);
    assert.equal(inContinueWatching(asCandidate()), true, 'watched again');
    db.setContinueHidden('src', 'show-1', true);
    db.setContinueHidden('src', 'show-1', false);
    assert.equal(inContinueWatching(asCandidate()), true, 'undo');
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
