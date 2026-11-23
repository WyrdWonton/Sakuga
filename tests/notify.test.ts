/**
 * Step 15h: new-episode notifications (hermetic, temp dir, injected
 * notifier — tests never show real OS notifications).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import {
  detectNewEpisodes,
  planNotifications,
  kickEpisodeNotifications,
  type NotifyCandidate,
  type NotifyDeps,
  type PlannedNotification
} from '../core/notify';

function fresh(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-notify-'));
  db.openDb(dir);
}

function finish(): void {
  db.closeDb();
}

function addEntry(animeId: string, status?: db.LibraryStatus, favorite = false): void {
  db.addLibrary('mock', animeId, animeId, '', status);
  if (favorite) db.updateLibraryFields('mock', animeId, { favorite: true });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(fn: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error('timeout waiting for condition');
    await sleep(25);
  }
}

function cand(
  animeId: string,
  currentCount: number | null,
  lastNotified: number | null,
  title?: string
): NotifyCandidate {
  return {
    sourceId: 'mock',
    animeId,
    title: title ?? animeId,
    currentCount,
    lastNotified
  };
}

// ---- pure: detection ----

test('detectNewEpisodes: first check is baseline only (no notification)', () => {
  const r = detectNewEpisodes([cand('a', 12, null)]);
  assert.equal(r.baseline.length, 1);
  assert.equal(r.baseline[0].animeId, 'a');
  assert.equal(r.newEpisodes.length, 0);
});

test('detectNewEpisodes: count above last notified is a new episode', () => {
  const r = detectNewEpisodes([cand('a', 14, 12)]);
  assert.equal(r.baseline.length, 0);
  assert.equal(r.newEpisodes.length, 1);
  assert.equal(r.newEpisodes[0].currentCount, 14);
});

test('detectNewEpisodes: same/lower count or failed fetch notifies nothing', () => {
  const r = detectNewEpisodes([
    cand('a', 12, 12),
    cand('b', 10, 12),
    cand('c', null, null),
    cand('d', null, 12)
  ]);
  assert.equal(r.baseline.length, 0);
  assert.equal(r.newEpisodes.length, 0);
});

// ---- pure: batching ----

test('planNotifications: one notification per title up to three', () => {
  const p = planNotifications([cand('a', 5, 4), cand('b', 9, 8)]);
  assert.equal(p.length, 2);
  assert.equal(p[0].kind, 'single');
  assert.equal(p[0].title, 'a: Episode 5 available');
  assert.equal(p[1].title, 'b: Episode 9 available');
  assert.deepEqual(p[0].target, { sourceId: 'mock', animeId: 'a' });
});

test('planNotifications: more than three collapses into one summary', () => {
  const p = planNotifications([
    cand('a', 5, 4),
    cand('b', 9, 8),
    cand('c', 2, 1),
    cand('d', 7, 6)
  ]);
  assert.equal(p.length, 1);
  assert.equal(p[0].kind, 'summary');
  assert.equal(p[0].title, '4 new episodes available');
  for (const t of ['a: Episode 5', 'b: Episode 9', 'c: Episode 2', 'd: Episode 7']) {
    assert.ok(p[0].body.includes(t), `body missing ${t}`);
  }
  // The summary click opens the first title.
  assert.deepEqual(p[0].target, { sourceId: 'mock', animeId: 'a' });
});

test('planNotifications: empty input plans nothing', () => {
  assert.deepEqual(planNotifications([]), []);
});

// ---- db: migration 17 + candidates ----

test('migration 17: last_notified_episode defaults to null', () => {
  fresh();
  addEntry('a');
  assert.equal(db.getLibraryEntry('mock', 'a')!.last_notified_episode, null);
  finish();
});

test('listNotifyCandidates: status, favorites, interval, limit', () => {
  fresh();
  addEntry('a');
  addEntry('b');
  addEntry('done', 'completed');
  addEntry('fav', undefined, true);
  const hr = 60 * 60 * 1000;
  const ids = (rows: { anime_id: string }[]): string[] =>
    rows.map((r) => r.anime_id).sort();
  // Only watching by default...
  assert.deepEqual(ids(db.listNotifyCandidates(10, hr, true, false)), ['a', 'b', 'fav']);
  // ...unless onlyWatching is off (completed joins).
  assert.deepEqual(ids(db.listNotifyCandidates(10, hr, false, false)), [
    'a',
    'b',
    'done',
    'fav'
  ]);
  // ...and favorites-only narrows to the favorite.
  assert.deepEqual(ids(db.listNotifyCandidates(10, hr, true, true)), ['fav']);
  // A fresh check takes the entry out until the interval passes.
  db.setKnownEpisodeCount('mock', 'a', 5, Date.now());
  assert.deepEqual(ids(db.listNotifyCandidates(10, hr, true, false)), ['b', 'fav']);
  db.setKnownEpisodeCount('mock', 'a', 5, Date.now() - hr - 1000);
  assert.deepEqual(ids(db.listNotifyCandidates(10, hr, true, false)), ['a', 'b', 'fav']);
  // Limit is respected.
  assert.equal(db.listNotifyCandidates(2, hr, true, false).length, 2);
  finish();
});

test('setLastNotifiedEpisode: round-trip and null, scoped to one entry', () => {
  fresh();
  addEntry('a');
  addEntry('b');
  db.setLastNotifiedEpisode('mock', 'a', 5);
  assert.equal(db.getLibraryEntry('mock', 'a')!.last_notified_episode, 5);
  db.setLastNotifiedEpisode('mock', 'a', null);
  assert.equal(db.getLibraryEntry('mock', 'a')!.last_notified_episode, null);
  assert.equal(db.getLibraryEntry('mock', 'b')!.last_notified_episode, null);
  finish();
});

// ---- cycle (injected notifier + fetcher, real db in temp dir) ----

interface CycleState {
  calls: PlannedNotification[];
  fetches: string[];
  inFlight: number;
  maxInFlight: number;
}

function makeDeps(
  counts: Record<string, number | null>,
  enabled: boolean,
  supported = true
): { state: CycleState; deps: NotifyDeps } {
  const state: CycleState = {
    calls: [],
    fetches: [],
    inFlight: 0,
    maxInFlight: 0
  };
  const deps: NotifyDeps = {
    fetchEpisodeCount: async (_s, id) => {
      state.inFlight++;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      await sleep(10);
      state.inFlight--;
      state.fetches.push(id);
      const c = counts[id];
      return c === undefined ? null : c;
    },
    config: () => ({
      enabled,
      intervalMinutes: 60,
      onlyWatching: true,
      onlyFavorites: false
    }),
    notifier: (n) => state.calls.push(n),
    isSupported: () => supported,
    jitterMs: 0
  };
  return { state, deps };
}

async function settle(state: CycleState, n: number): Promise<void> {
  await waitFor(() => state.fetches.length >= n && state.inFlight === 0);
}

test('cycle: first check records the baseline only, notifies nothing', async () => {
  fresh();
  addEntry('a');
  addEntry('b');
  const { state, deps } = makeDeps({ a: 5, b: 7 }, true);
  kickEpisodeNotifications(deps);
  await settle(state, 2);
  assert.equal(state.calls.length, 0);
  assert.equal(db.getLibraryEntry('mock', 'a')!.last_notified_episode, 5);
  assert.equal(db.getLibraryEntry('mock', 'b')!.last_notified_episode, 7);
  assert.equal(db.getLibraryEntry('mock', 'a')!.known_episode_count, 5);
  finish();
});

test('cycle: a grown count notifies once and advances the baseline', async () => {
  fresh();
  addEntry('a');
  addEntry('b');
  db.setLastNotifiedEpisode('mock', 'a', 5);
  db.setLastNotifiedEpisode('mock', 'b', 7);
  const { state, deps } = makeDeps({ a: 6, b: 7 }, true);
  kickEpisodeNotifications(deps);
  await settle(state, 2);
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].kind, 'single');
  assert.equal(state.calls[0].title, 'a: Episode 6 available');
  assert.equal(state.calls[0].target.animeId, 'a');
  assert.equal(db.getLibraryEntry('mock', 'a')!.last_notified_episode, 6);
  // Second cycle right after: entries are fresh, so nothing refetches or
  // re-notifies.
  const again = makeDeps({ a: 6, b: 7 }, true);
  kickEpisodeNotifications(again.deps);
  await sleep(150);
  assert.equal(again.state.fetches.length, 0);
  assert.equal(again.state.calls.length, 0);
  finish();
});

test('cycle: more than three new episodes become one summary', async () => {
  fresh();
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    addEntry(id);
    db.setLastNotifiedEpisode('mock', id, 1);
  }
  const { state, deps } = makeDeps({ a: 2, b: 3, c: 4, d: 5, e: 6 }, true);
  kickEpisodeNotifications(deps);
  await settle(state, 5);
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].kind, 'summary');
  assert.equal(state.calls[0].title, '5 new episodes available');
  for (const t of [
    'a: Episode 2',
    'b: Episode 3',
    'c: Episode 4',
    'd: Episode 5',
    'e: Episode 6'
  ]) {
    assert.ok(state.calls[0].body.includes(t), `body missing ${t}`);
  }
  assert.equal(db.getLibraryEntry('mock', 'e')!.last_notified_episode, 6);
  finish();
});

test('cycle: at most two checks run at a time', async () => {
  fresh();
  for (const id of ['a', 'b', 'c', 'd', 'e']) addEntry(id);
  const { state, deps } = makeDeps({ a: 1, b: 1, c: 1, d: 1, e: 1 }, true);
  kickEpisodeNotifications(deps);
  await settle(state, 5);
  assert.equal(state.maxInFlight, 2);
  finish();
});

test('cycle: disabled config or unsupported platform does nothing', async () => {
  fresh();
  addEntry('a');
  const off = makeDeps({ a: 1 }, false);
  kickEpisodeNotifications(off.deps);
  await sleep(100);
  assert.equal(off.state.fetches.length, 0);
  const unsup = makeDeps({ a: 1 }, true, false);
  kickEpisodeNotifications(unsup.deps);
  await sleep(100);
  assert.equal(unsup.state.fetches.length, 0);
  finish();
});

test('cycle: failed fetch marks checked but keeps the entry un-baselined', async () => {
  fresh();
  addEntry('a');
  const { state, deps } = makeDeps({ a: null }, true);
  kickEpisodeNotifications(deps);
  await settle(state, 1);
  assert.equal(state.calls.length, 0);
  const row = db.getLibraryEntry('mock', 'a')!;
  assert.equal(row.last_notified_episode, null);
  assert.equal(row.known_episode_count, null);
  assert.ok(row.known_episode_checked_at !== null);
  finish();
});
