/**
 * The automatic-downloads engine with a fake source, queue and clock:
 * baseline, new episodes, keep ahead after watching, list caching, errors,
 * pause, clean up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { AutoDownloads, LIST_TTL_MS, type AutoDeps, type EpisodeRef } from '../core/downloads/auto';
import type { DownloadRule } from '../shared/auto-downloads';

const DAY = 24 * 60 * 60 * 1000;

function rule(p: Partial<DownloadRule> = {}): DownloadRule {
  return {
    id: 1,
    media: 'anime',
    anilistId: 5,
    sourceId: 'src',
    animeId: 'a1',
    title: 'Show',
    cover: '',
    audio: null,
    quality: 'highest',
    folder: null,
    newEps: false,
    keepAhead: 0,
    deleteAfterDays: null,
    baseline: null,
    checkedAt: 0,
    lastError: '',
    createdAt: 0,
    ...p
  };
}

function harness(r: DownloadRule) {
  const state = {
    rule: r,
    listed: 8,
    fetches: 0,
    fail: '' as string,
    queued: [] as number[],
    have: new Set<number>(),
    watched: new Map<number, number>(),
    removed: [] as string[],
    paused: false,
    now: 1000 * DAY,
    enqueueError: ''
  };
  const deps: AutoDeps = {
    listRules: () => [state.rule],
    episodes: async () => {
      state.fetches++;
      if (state.fail) return { error: true, message: state.fail };
      return Array.from({ length: state.listed }, (_, i): EpisodeRef => ({ number: i + 1, episodeId: `e${i + 1}` }));
    },
    have: () => new Set([...state.have, ...state.queued]),
    downloaded: () => [...state.have].map((n) => ({ titleId: 't', key: `k${n}`, number: n })),
    watchedAt: () => state.watched,
    enqueue: (_r, items) => {
      if (state.enqueueError) throw new Error(state.enqueueError);
      state.queued.push(...items.map((i) => i.number));
      return { added: items.length };
    },
    remove: (_t, keys) => {
      state.removed.push(...keys);
      for (const k of keys) state.have.delete(Number(k.slice(1)));
    },
    setChecked: (_id, baseline, error) => {
      state.rule = { ...state.rule, baseline, lastError: error, checkedAt: state.now };
    },
    paused: () => state.paused,
    now: () => state.now
  };
  return { state, auto: new AutoDownloads(deps) };
}

test('new episodes: baseline first, then only what comes out', async () => {
  const { state, auto } = harness(rule({ newEps: true }));
  await auto.kick();
  assert.equal(state.rule.baseline, 8);
  assert.deepEqual(state.queued, []);
  state.listed = 10;
  await auto.kick();
  assert.equal(state.fetches, 1, 'a fresh list is not fetched again');
  state.now += LIST_TTL_MS;
  await auto.kick();
  assert.equal(state.fetches, 2);
  assert.deepEqual(state.queued, [9, 10]);
  assert.equal(state.rule.baseline, 10);
  assert.ok(auto.takeQueued('anime', 'src', 'e9'));
  assert.ok(!auto.takeQueued('anime', 'src', 'e9'), 'taken once');
});

test('keep ahead tops up after watching, from the cached list', async () => {
  const { state, auto } = harness(rule({ keepAhead: 2 }));
  await auto.kick();
  assert.deepEqual(state.queued, [1, 2]);
  state.watched.set(1, state.now);
  await auto.kick();
  assert.deepEqual(state.queued, [1, 2, 3]);
  assert.equal(state.fetches, 1);
});

test('a source error is recorded and nothing is queued', async () => {
  const { state, auto } = harness(rule({ keepAhead: 2 }));
  state.fail = 'site down';
  await auto.kick();
  assert.equal(state.rule.lastError, 'site down');
  assert.deepEqual(state.queued, []);
  state.fail = '';
  state.now += LIST_TTL_MS;
  await auto.kick();
  assert.equal(state.rule.lastError, '');
  assert.deepEqual(state.queued, [1, 2]);
});

test('a refused queue keeps the baseline, so the episodes are tried again', async () => {
  const { state, auto } = harness(rule({ newEps: true, baseline: 6 }));
  state.enqueueError = 'Choose a download folder first';
  await auto.kick();
  assert.equal(state.rule.baseline, 6);
  assert.match(state.rule.lastError, /folder/);
  state.enqueueError = '';
  auto.forget(1);
  await auto.kick();
  assert.deepEqual(state.queued, [7, 8]);
  assert.equal(state.rule.baseline, 8);
});

test('paused: no fetch, no queue, no clean up', async () => {
  const { state, auto } = harness(rule({ keepAhead: 2, deleteAfterDays: 0 }));
  state.paused = true;
  state.have.add(1);
  state.watched.set(1, state.now - DAY);
  await auto.kick();
  assert.equal(state.fetches, 0);
  assert.deepEqual(state.queued, []);
  assert.deepEqual(state.removed, []);
});

test('clean up deletes watched downloads after the set time', async () => {
  const { state, auto } = harness(rule({ deleteAfterDays: 7 }));
  state.have = new Set([1, 2, 3]);
  state.watched.set(1, state.now - 8 * DAY);
  state.watched.set(2, state.now - 2 * DAY);
  await auto.kick();
  assert.deepEqual(state.removed, ['k1']);
  assert.equal(state.fetches, 0, 'a clean-up-only rule needs no list');
});
