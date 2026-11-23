/** the phone's offline progress, applied on the computer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { applyOfflineEvents } from '../core/offline-sync';

function fresh(): Map<string, (...a: unknown[]) => unknown> {
  db.openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-sync-')));
  db.addLibrary('local', 'a9', 'Show', '', 'watching', null, 9);
  const calls = new Map<string, (...a: unknown[]) => unknown>();
  calls.set('progress:save', (_e, s, a, ep, pos, dur, done, n) =>
    db.saveProgress(String(s), String(a), String(ep), Number(pos), Number(dur), done === true, n as number | null)
  );
  return calls;
}

const row = (ep: string) =>
  db.getDb().prepare('SELECT position, completed, updated_at FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?').get('local', 'a9', ep) as
    | { position: number; completed: number; updated_at: number }
    | undefined;

test('offline progress is applied, oldest first (the last thing done wins)', async () => {
  const h = fresh();
  const t = Date.now() - 60_000;
  const r = await applyOfflineEvents(
    [
      { channel: 'progress:save', args: ['local', 'a9', 'a9:1', 300, 1400, false, 1], at: t + 2000 },
      { channel: 'progress:save', args: ['local', 'a9', 'a9:1', 100, 1400, false, 1], at: t + 1000 }
    ],
    h as never
  );
  assert.deepEqual(r, { applied: 2, skippedNewer: 0, rejected: 0 });
  assert.equal(row('a9:1')!.position, 300);
  db.closeDb();
});

test('a newer record on the computer is kept; watched is never undone', async () => {
  const h = fresh();
  db.saveProgress('local', 'a9', 'a9:2', 1400, 1400, true, 2); // watched on the computer, now
  const r = await applyOfflineEvents([{ channel: 'progress:save', args: ['local', 'a9', 'a9:2', 50, 1400, false, 2], at: Date.now() - 3_600_000 }], h as never);
  assert.equal(r.skippedNewer, 1);
  assert.equal(row('a9:2')!.position, 1400);
  // an older computer record: the phone's later progress applies, watched stays
  db.getDb().prepare('UPDATE episode_progress SET updated_at = 1 WHERE episode_id = ?').run('a9:2');
  await applyOfflineEvents([{ channel: 'progress:save', args: ['local', 'a9', 'a9:2', 60, 1400, false, 2], at: Date.now() - 1000 }], h as never);
  assert.equal(row('a9:2')!.completed, 1, 'watched stays');
  db.closeDb();
});

test('anything else is rejected: unknown channels, bad times, junk', async () => {
  const h = fresh();
  const r = await applyOfflineEvents(
    [
      { channel: 'library:remove', args: ['x'], at: Date.now() },
      { channel: 'progress:save', args: ['local', 'a9', 'a9:3', 1, 1, false, 3], at: Date.now() + 9e9 },
      'junk',
      null
    ],
    h as never
  );
  assert.deepEqual(r, { applied: 0, skippedNewer: 0, rejected: 4 });
  db.closeDb();
});
