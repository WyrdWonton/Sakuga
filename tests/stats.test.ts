/**
 * Step 2c: pure Statistics-tab aggregation functions.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  ASSUMED_EPISODE_SECONDS,
  computeStats,
  countCompletedThisYear,
  estimateWatchSeconds,
  episodesPerMonth,
  genreBreakdown,
  mostWatchedTop,
  titlesPerStatus,
  type StatsTitleInput
} from '../shared/stats';

function title(p: Partial<StatsTitleInput>): StatsTitleInput {
  return {
    id: 1,
    sourceId: 'mock',
    animeId: 'a',
    title: 'Title A',
    cover: '',
    status: 'watching',
    finishedAt: null,
    completedEpisodes: 0,
    knownDurationSeconds: 0,
    completedWithoutDuration: 0,
    genres: [],
    ...p
  };
}

test('estimateWatchSeconds: known durations only, no estimate flag', () => {
  assert.deepEqual(estimateWatchSeconds(3, 3 * 1440, 0), {
    seconds: 4320,
    estimated: false
  });
});

test('estimateWatchSeconds: missing durations assume 24 min, flag estimated', () => {
  assert.equal(ASSUMED_EPISODE_SECONDS, 1440);
  assert.deepEqual(estimateWatchSeconds(4, 1440, 2), {
    seconds: 1440 + 2 * 1440,
    estimated: true
  });
  assert.deepEqual(estimateWatchSeconds(0, 0, 0), {
    seconds: 0,
    estimated: false
  });
});

test('titlesPerStatus: counts every status, zeros when empty', () => {
  const out = titlesPerStatus([
    title({ id: 1, status: 'watching' }),
    title({ id: 2, status: 'completed' }),
    title({ id: 3, status: 'completed' })
  ]);
  assert.equal(out.completed, 2);
  assert.equal(out.watching, 1);
  assert.equal(out.on_hold, 0);
  assert.equal(out.dropped, 0);
  assert.equal(out.plan_to_watch, 0);
});

test('countCompletedThisYear: only completed titles finished in the local year', () => {
  const now = new Date(2026, 9, 12).getTime();
  const jan2026 = Math.floor(new Date(2026, 0, 2, 12, 0).getTime() / 1000);
  const dec2025 = Math.floor(new Date(2025, 11, 31, 12, 0).getTime() / 1000);
  const titles = [
    title({ id: 1, status: 'completed', finishedAt: jan2026 }),
    title({ id: 2, status: 'completed', finishedAt: dec2025 }),
    title({ id: 3, status: 'completed', finishedAt: null }),
    title({ id: 4, status: 'watching', finishedAt: jan2026 })
  ];
  assert.equal(countCompletedThisYear(titles, now), 1);
});

test('genreBreakdown: per-title counts, deduped, sorted, metadata count', () => {
  const { top, titlesWithMetadata } = genreBreakdown([
    title({ id: 1, genres: ['Action', 'Drama'] }),
    title({ id: 2, genres: ['Action', 'Action'] }),
    title({ id: 3 })
  ]);
  assert.equal(titlesWithMetadata, 2);
  assert.deepEqual(top, [
    { name: 'Action', count: 2 },
    { name: 'Drama', count: 1 }
  ]);
});

test('mostWatchedTop: top 5 by episodes, ties by title', () => {
  const titles = [
    title({ id: 1, title: 'AAA', completedEpisodes: 2 }),
    title({ id: 2, title: 'BBB', completedEpisodes: 5 }),
    title({ id: 3, title: 'CCC', completedEpisodes: 5 }),
    title({ id: 4, title: 'DDD', completedEpisodes: 3 }),
    title({ id: 5, title: 'EEE', completedEpisodes: 1 }),
    title({ id: 6, title: 'FFF', completedEpisodes: 9 }),
    title({ id: 7, title: 'GGG', completedEpisodes: 0 })
  ];
  const top = mostWatchedTop(titles);
  assert.equal(top.length, 5);
  assert.deepEqual(
    top.map((t) => t.title),
    ['FFF', 'BBB', 'CCC', 'DDD', 'AAA']
  );
});

test('episodesPerMonth: 12 local-month buckets, current included, older dropped', () => {
  const now = new Date(2026, 9, 12, 10, 0).getTime(); // local Oct 12, 2026
  const inThisMonth = new Date(2026, 9, 3, 8, 0).getTime();
  const inLastMonth = new Date(2026, 8, 30, 8, 0).getTime();
  const tooOld = new Date(2025, 9, 31, 8, 0).getTime(); // outside window
  const buckets = episodesPerMonth(
    [inThisMonth, inLastMonth, tooOld, inThisMonth],
    now
  );
  assert.equal(buckets.length, 12);
  assert.equal(buckets[0].label, 'Nov');
  assert.equal(buckets[0].count, 0);
  assert.equal(buckets[10].label, 'Sep');
  assert.equal(buckets[10].count, 1);
  assert.equal(buckets[11].label, 'Oct');
  assert.equal(buckets[11].count, 2);
  assert.equal(
    buckets.reduce((a, b) => a + b.count, 0),
    3
  );
});

test('computeStats: full summary over a small library', () => {
  const now = new Date(2026, 9, 12).getTime();
  const titles: StatsTitleInput[] = [
    title({
      id: 1,
      title: 'AAA',
      status: 'watching',
      completedEpisodes: 2,
      knownDurationSeconds: 2880,
      genres: ['Action']
    }),
    title({
      id: 2,
      title: 'BBB',
      status: 'completed',
      finishedAt: Math.floor(new Date(2026, 0, 5).getTime() / 1000),
      completedEpisodes: 12,
      knownDurationSeconds: 0,
      completedWithoutDuration: 12,
      genres: ['Action', 'Drama']
    }),
    title({
      id: 3,
      title: 'CCC',
      status: 'on_hold',
      completedEpisodes: 1,
      knownDurationSeconds: 1440
    })
  ];
  const events = [
    new Date(2026, 9, 1).getTime(),
    new Date(2026, 9, 2).getTime(),
    new Date(2026, 8, 20).getTime()
  ];
  const s = computeStats(titles, events, now);
  assert.equal(s.titles, 3);
  assert.equal(s.totalEpisodesWatched, 15);
  assert.equal(s.estimatedSeconds, 2880 + 12 * 1440 + 1440);
  assert.equal(s.estimated, true);
  assert.equal(s.titlesPerStatus.completed, 1);
  assert.equal(s.titlesPerStatus.watching, 1);
  assert.equal(s.completedThisYear, 1);
  assert.equal(s.months.length, 12);
  assert.equal(s.months[11].count, 2);
  assert.deepEqual(s.topGenres, [
    { name: 'Action', count: 2 },
    { name: 'Drama', count: 1 }
  ]);
  assert.equal(s.titlesWithMetadata, 2);
  assert.deepEqual(
    s.mostWatched.map((m) => m.title),
    ['BBB', 'AAA', 'CCC']
  );
});
