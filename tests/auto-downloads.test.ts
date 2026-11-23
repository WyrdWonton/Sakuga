/**
 * Automatic downloads: planning (new episodes, keep ahead, clean up) and
 * the rule rows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { getRule, listRules, removeRule, ruleFor, setRuleChecked, upsertRule, watchedTimes, openJobNumbers, insertJob } from '../db/downloads';
import { cleanDeleteAfter, cleanKeepAhead, planCleanup, planRule, ruleIsEmpty, ruleSummary } from '../shared/auto-downloads';

const DAY = 24 * 60 * 60 * 1000;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('new episodes: the first check only records the baseline', () => {
  const p = planRule({ newEps: true, keepAhead: 0, baseline: null, listed: range(1, 8), watched: new Set(), have: new Set() });
  assert.deepEqual(p, { queue: [], baseline: 8, skippedNew: 0 });
});

test('new episodes: later checks queue what is above the baseline and raise it', () => {
  const p = planRule({ newEps: true, keepAhead: 0, baseline: 8, listed: range(1, 10), watched: new Set(), have: new Set() });
  assert.deepEqual(p, { queue: [9, 10], baseline: 10, skippedNew: 0 });
  const same = planRule({ newEps: true, keepAhead: 0, baseline: 10, listed: range(1, 10), watched: new Set(), have: new Set() });
  assert.deepEqual(same, { queue: [], baseline: 10, skippedNew: 0 });
});

test('new episodes: a shorter list (source hiccup) never lowers the baseline', () => {
  const p = planRule({ newEps: true, keepAhead: 0, baseline: 10, listed: range(1, 3), watched: new Set(), have: new Set() });
  assert.deepEqual(p, { queue: [], baseline: 10, skippedNew: 0 });
});

test('keep ahead: the next N after the highest watched episode', () => {
  const p = planRule({ newEps: false, keepAhead: 3, baseline: null, listed: range(1, 12), watched: new Set([1, 2, 4]), have: new Set([5]) });
  assert.deepEqual(p.queue, [6, 7]);
  const none = planRule({ newEps: false, keepAhead: 2, baseline: null, listed: range(1, 12), watched: new Set(), have: new Set() });
  assert.deepEqual(none.queue, [1, 2]);
});

test('keep ahead stops at the end of the list', () => {
  const p = planRule({ newEps: false, keepAhead: 5, baseline: null, listed: range(1, 12), watched: new Set([11]), have: new Set() });
  assert.deepEqual(p.queue, [12]);
});

test('both together, without duplicates, capped per check', () => {
  const p = planRule({ newEps: true, keepAhead: 2, baseline: 10, listed: range(1, 16), watched: new Set([3]), have: new Set() });
  assert.deepEqual(p.queue, [4, 5, 11, 12, 13, 14, 15, 16]);
  assert.equal(p.baseline, 16);
  const many = planRule({ newEps: false, keepAhead: 12, baseline: null, listed: range(1, 30), watched: new Set(), have: new Set() });
  assert.equal(many.queue.length, 12);
});

test('a short first list does not make the back catalogue new', () => {
  // the first check saw 3 of 12 (site hiccup); the next lists all 12
  const p = planRule({ newEps: true, keepAhead: 0, baseline: 3, listed: range(1, 12), watched: new Set(), have: new Set() });
  assert.deepEqual(p, { queue: [], baseline: 12, skippedNew: 9 });
});

test('clean up: watched long enough, never inside the keep window', () => {
  const now = 100 * DAY;
  const watchedAt = new Map([
    [1, now - 10 * DAY],
    [2, now - 2 * DAY],
    [3, now - 1000]
  ]);
  assert.deepEqual(planCleanup({ deleteAfterDays: 7, keepAhead: 0, downloaded: [1, 2, 3, 4], watchedAt, now }), [1]);
  // "right away" waits out the grace period: episode 3 was finished a second ago
  assert.deepEqual(planCleanup({ deleteAfterDays: 0, keepAhead: 0, downloaded: [1, 2, 3, 4], watchedAt, now }), [1, 2]);
  assert.deepEqual(planCleanup({ deleteAfterDays: null, keepAhead: 0, downloaded: [1, 2, 3], watchedAt, now }), []);
});

test('input cleaning and summaries', () => {
  assert.equal(cleanKeepAhead(99), 12);
  assert.equal(cleanKeepAhead('x'), 0);
  assert.equal(cleanDeleteAfter(null), null);
  assert.equal(cleanDeleteAfter(-1), null);
  assert.equal(cleanDeleteAfter(7), 7);
  assert.ok(ruleIsEmpty({ newEps: false, keepAhead: 0, deleteAfterDays: null }));
  assert.ok(!ruleIsEmpty({ newEps: false, keepAhead: 0, deleteAfterDays: 0 }));
  assert.equal(ruleSummary({ media: 'anime', newEps: true, keepAhead: 3, deleteAfterDays: 7 }), 'New episodes · Keep 3 · Delete after 7 days');
  assert.equal(ruleSummary({ media: 'manga', newEps: true, keepAhead: 0, deleteAfterDays: 0 }), 'New chapters · Delete when read');
});

test('rule rows: insert, update, baseline reset, remove', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-rules-'));
  db.openDb(dir);
  const base = { media: 'anime' as const, anilistId: 21, sourceId: 'mock', animeId: 'm1', title: 'Show', cover: '', audio: null, quality: 'highest' as const, folder: null };
  const r = upsertRule({ ...base, newEps: true, keepAhead: 0, deleteAfterDays: null });
  assert.equal(r.baseline, null);
  setRuleChecked(r.id, 8, '');
  assert.equal(getRule(r.id)!.baseline, 8);
  const r2 = upsertRule({ ...base, newEps: true, keepAhead: 3, deleteAfterDays: 7 });
  assert.equal(r2.id, r.id);
  assert.equal(r2.baseline, 8, 'changing other fields keeps the baseline');
  upsertRule({ ...base, newEps: false, keepAhead: 3, deleteAfterDays: 7 });
  const r4 = upsertRule({ ...base, newEps: true, keepAhead: 3, deleteAfterDays: 7 });
  assert.equal(r4.baseline, null, 'turning new episodes on again starts a new baseline');
  assert.equal(listRules().length, 1);
  assert.ok(ruleFor('anime', 'mock', 'm1'));
  insertJob({ media: 'anime', title: 'Show', anilistId: 21, cover: '', sourceId: 'mock', animeId: 'm1', episodeId: 'e5', number: 5, audio: null, quality: 'highest', folder: dir });
  assert.deepEqual([...openJobNumbers('anime', 'mock', 'm1')], [5]);
  assert.equal(watchedTimes('anime', 21, 'mock', 'm1').size, 0);
  assert.ok(removeRule(r.id));
  assert.equal(listRules().length, 0);
  db.closeDb?.();
});

test('phone keep: save from the computer, ask for the rest, remove watched copies', async () => {
  const { planPhoneKeep } = await import('../shared/auto-downloads');
  const now = 50 * DAY;
  const p = planPhoneKeep({
    keepAhead: 3,
    removeAfterDays: 1,
    computer: [1, 2, 3, 4, 5],
    phone: [1, 2, 4],
    watched: new Set([1, 2]),
    watchedSince: new Map([
      [1, now - 2 * DAY],
      [2, now - 1000]
    ]),
    listed: [1, 2, 3, 4, 5, 6, 7],
    now
  });
  assert.deepEqual(p, { save: [3, 5], queue: [], remove: [1] });
  const q = planPhoneKeep({ keepAhead: 2, removeAfterDays: null, computer: [], phone: [], watched: new Set([4]), watchedSince: new Map(), listed: [1, 2, 3, 4, 5, 6, 7], now });
  assert.deepEqual(q, { save: [], queue: [5, 6], remove: [] });
  const unknown = planPhoneKeep({ keepAhead: 2, removeAfterDays: null, computer: [], phone: [], watched: new Set(), watchedSince: new Map(), listed: null, now });
  assert.deepEqual(unknown.queue, [], 'nothing is queued without a list');
});
