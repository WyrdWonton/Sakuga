/**
 * Step 2b: pure History-tab helpers (day grouping, labels, times) plus the
 * playback-only origin filter used by the History timeline.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import {
  dayLabel,
  formatEventTime,
  groupHistoryByDay,
  type HistoryEventInfo
} from '../shared/history';

function ev(id: number, at: number, episode: number | null = 1): HistoryEventInfo {
  return {
    id,
    sourceId: 'mock',
    animeId: 'a',
    title: 'Title A',
    cover: '',
    episode,
    at
  };
}

test('dayLabel: Today / Yesterday / date in local calendar days', () => {
  const now = new Date(2026, 9, 12, 9, 30).getTime(); // local Oct 12, 2026
  assert.equal(dayLabel(now - 3_600_000, now), 'Today');
  assert.equal(dayLabel(now - 26 * 3_600_000, now), 'Yesterday');
  assert.equal(dayLabel(now - 3 * 86_400_000, now), 'Oct 9, 2026');
});

test('groupHistoryByDay: newest first, one group per day, order kept', () => {
  const now = new Date(2026, 9, 12, 20, 0).getTime();
  const items = [
    ev(5, now - 1_000),
    ev(4, now - 3_600_000),
    ev(3, now - 26 * 3_600_000),
    ev(2, now - 30 * 3_600_000),
    ev(1, now - 3 * 86_400_000)
  ];
  const groups = groupHistoryByDay(items, now);
  assert.deepEqual(
    groups.map((g) => g.label),
    ['Today', 'Yesterday', 'Oct 9, 2026']
  );
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[1].items.length, 2);
  assert.equal(groups[2].items.length, 1);
  assert.deepEqual(groups[0].items.map((i) => i.id), [5, 4]);
  assert.deepEqual(groups[1].items.map((i) => i.id), [3, 2]);
});

test('groupHistoryByDay: empty input yields no groups', () => {
  const now = new Date(2026, 9, 12, 20, 0).getTime();
  assert.deepEqual(groupHistoryByDay([], now), []);
});

test('formatEventTime: local H:MM', () => {
  assert.equal(formatEventTime(new Date(2026, 0, 2, 0, 5).getTime()), '0:05');
  assert.equal(
    formatEventTime(new Date(2026, 0, 2, 14, 30).getTime()),
    '14:30'
  );
});

test('listWatchEvents: origin filter splits playback from manual', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-history-'));
  db.openDb(dir);
  db.addLibrary('mock', 'a', 'Title A', '');
  db.saveProgress('mock', 'a', 'e1', 1440, 1440, true, 1); // playback
  db.setEpisodeWatched('mock', 'a', 'e2', true, 2); // manual
  assert.equal(db.listWatchEvents(50).length, 2);
  const playback = db.listWatchEvents(50, undefined, 'playback');
  assert.equal(playback.length, 1);
  assert.equal(playback[0].origin, 'playback');
  assert.equal(playback[0].episode, 1);
  const manual = db.listWatchEvents(50, undefined, 'manual');
  assert.equal(manual.length, 1);
  assert.equal(manual[0].origin, 'manual');
  assert.equal(manual[0].episode, 2);
  db.closeDb();
});
