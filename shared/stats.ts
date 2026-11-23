/**
 * Pure aggregation functions for the Library Statistics tab
 *. Inputs are plain data assembled in the main process;
 * there is no DB access and no implicit clock (a `nowMs` parameter is
 * passed in wherever calendar context is needed).
 */
import type { LibraryStatus } from './ipc';

/** One library title with its pre-aggregated watch data. */
export interface StatsTitleInput {
  id: number;
  sourceId: string;
  animeId: string;
  title: string;
  cover: string;
  status: LibraryStatus;
  /** Completion date in epoch seconds (local), or null when unset. */
  finishedAt: number | null;
  completedEpisodes: number;
  /** Sum of known playback durations of completed episodes, seconds. */
  knownDurationSeconds: number;
  /** Completed episodes that have no known duration. */
  completedWithoutDuration: number;
  /** Genres from cached metadata; empty when unavailable. */
  genres: string[];
}

export interface GenreCount {
  name: string;
  count: number;
}

export interface MonthBucket {
  /** 'YYYY-MM' in the user's local time zone. */
  key: string;
  label: string;
  count: number;
}

export interface MostWatchedEntry {
  id: number;
  sourceId: string;
  animeId: string;
  title: string;
  cover: string;
  episodes: number;
}

export interface StatsSummary {
  titles: number;
  totalEpisodesWatched: number;
  estimatedSeconds: number;
  /** True when any completed episode had an assumed duration. */
  estimated: boolean;
  titlesPerStatus: Record<LibraryStatus, number>;
  completedThisYear: number;
  months: MonthBucket[];
  topGenres: GenreCount[];
  titlesWithMetadata: number;
  mostWatched: MostWatchedEntry[];
}

/** Assumed duration for a completed episode without a known one, seconds. */
export const ASSUMED_EPISODE_SECONDS = 24 * 60;

/** Total watch seconds; `estimated` is true when a duration was assumed. */
export function estimateWatchSeconds(
  completed: number,
  knownSeconds: number,
  withoutDuration: number
): { seconds: number; estimated: boolean } {
  const c = Math.max(0, Math.round(completed));
  const nod = Math.max(0, Math.min(Math.round(withoutDuration), c));
  const known = Math.max(0, knownSeconds);
  return { seconds: known + nod * ASSUMED_EPISODE_SECONDS, estimated: nod > 0 };
}

export function titlesPerStatus(
  titles: StatsTitleInput[]
): Record<LibraryStatus, number> {
  const out: Record<LibraryStatus, number> = {
    watching: 0,
    completed: 0,
    on_hold: 0,
    dropped: 0,
    plan_to_watch: 0
  };
  for (const t of titles) {
    if (t.status in out) out[t.status] += 1;
  }
  return out;
}

/**
 * Titles with status 'completed' whose finished_at falls in the local
 * calendar year of `nowMs`. Completed titles without a finished_at do
 * not count (nothing is backfilled).
 */
export function countCompletedThisYear(
  titles: StatsTitleInput[],
  nowMs: number
): number {
  const year = new Date(nowMs).getFullYear();
  let n = 0;
  for (const t of titles) {
    if (t.status !== 'completed' || t.finishedAt === null) continue;
    if (new Date(t.finishedAt * 1000).getFullYear() === year) n += 1;
  }
  return n;
}

/**
 * Count titles per genre (each title counted once per genre, duplicates
 * within a title ignored). Returns the sorted top list plus how many
 * titles had any genre metadata.
 */
export function genreBreakdown(
  titles: StatsTitleInput[],
  limit = 8
): { top: GenreCount[]; titlesWithMetadata: number } {
  const counts = new Map<string, number>();
  let withMeta = 0;
  for (const t of titles) {
    if (t.genres.length === 0) continue;
    withMeta += 1;
    const seen = new Set<string>();
    for (const g of t.genres) {
      const name = g.trim();
      if (name === '' || seen.has(name)) continue;
      seen.add(name);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const top = [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, Math.max(1, limit));
  return { top, titlesWithMetadata: withMeta };
}

/** Top titles by completed-episode count (ties broken by title). */
export function mostWatchedTop(
  titles: StatsTitleInput[],
  limit = 5
): MostWatchedEntry[] {
  return titles
    .filter((t) => t.completedEpisodes > 0)
    .map((t) => ({
      id: t.id,
      sourceId: t.sourceId,
      animeId: t.animeId,
      title: t.title,
      cover: t.cover,
      episodes: t.completedEpisodes
    }))
    .sort((a, b) => b.episodes - a.episodes || a.title.localeCompare(b.title))
    .slice(0, Math.max(1, limit));
}

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const;

/**
 * Bucket watch-event timestamps (epoch ms) by local month across the last
 * `months` months, including the current month. Events outside the window
 * are ignored.
 */
export function episodesPerMonth(
  eventTimesMs: number[],
  nowMs: number,
  months = 12
): MonthBucket[] {
  const now = new Date(nowMs);
  const buckets: MonthBucket[] = [];
  const counts = new Map<string, number>();
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    counts.set(key, 0);
    buckets.push({ key, label: MONTH_NAMES[d.getMonth()], count: 0 });
  }
  for (const t of eventTimesMs) {
    const d = new Date(t);
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    const c = counts.get(key);
    if (c !== undefined) counts.set(key, c + 1);
  }
  for (const b of buckets) b.count = counts.get(b.key) ?? 0;
  return buckets;
}

/** Combine every aggregation into the summary the UI renders. */
export function computeStats(
  titles: StatsTitleInput[],
  eventTimesMs: number[],
  nowMs: number
): StatsSummary {
  let total = 0;
  let known = 0;
  let nod = 0;
  for (const t of titles) {
    total += t.completedEpisodes;
    known += t.knownDurationSeconds;
    nod += t.completedWithoutDuration;
  }
  const est = estimateWatchSeconds(total, known, nod);
  const { top, titlesWithMetadata } = genreBreakdown(titles);
  return {
    titles: titles.length,
    totalEpisodesWatched: total,
    estimatedSeconds: est.seconds,
    estimated: est.estimated,
    titlesPerStatus: titlesPerStatus(titles),
    completedThisYear: countCompletedThisYear(titles, nowMs),
    months: episodesPerMonth(eventTimesMs, nowMs),
    topGenres: top,
    titlesWithMetadata,
    mostWatched: mostWatchedTop(titles)
  };
}
