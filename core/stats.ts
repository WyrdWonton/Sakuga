/**
 * Library statistics assembly. Reads local data only —
 * library rows, completed-episode progress, watch events, and cached
 * MyAnimeList metadata — and hands plain data to the pure functions in
 * shared/stats.ts. No network access.
 */
import { listLibrary } from '../db/db';
import { getDb } from '../db/db';
import type { LibraryStatus } from '../shared/ipc';
import type { MalAnime } from '../shared/mal';
import { malCacheGetStale } from './mal/cache';
import {
  computeStats,
  type StatsSummary,
  type StatsTitleInput
} from '../shared/stats';

/**
 * Build the full statistics summary. `nowMs` anchors the calendar
 * (this-year count, month buckets) in the user's local time zone.
 */
export function buildStatsSummary(nowMs: number, media: 'anime' | 'manga' = 'anime'): StatsSummary {
  if (media === 'manga') return buildMangaStatsSummary(nowMs);
  const d = getDb();
  const titles = d
    .prepare(
      `SELECT id, source_id, anime_id, title, cover, status, mal_id, finished_at
       FROM library WHERE media = 'anime'`
    )
    .all() as Array<{
    id: number;
    source_id: string;
    anime_id: string;
    title: string;
    cover: string;
    status: string;
    mal_id: number | null;
    finished_at: number | null;
  }>;
  const prog = d
    .prepare(
      `SELECT source_id, anime_id,
              COUNT(*) AS completed,
              COALESCE(SUM(CASE WHEN duration > 0 THEN duration ELSE 0 END), 0) AS known,
              COALESCE(SUM(CASE WHEN duration > 0 THEN 0 ELSE 1 END), 0) AS nod
       FROM episode_progress
       WHERE completed = 1
       GROUP BY source_id, anime_id`
    )
    .all() as Array<{
    source_id: string;
    anime_id: string;
    completed: number;
    known: number;
    nod: number;
  }>;
  const progByKey = new Map(
    prog.map((p) => [`${p.source_id}\u0000${p.anime_id}`, p])
  );
  const eventTimes = (
    d.prepare("SELECT e.at FROM watch_events e JOIN library l ON l.id = e.library_id WHERE l.media = 'anime'").all() as Array<{ at: number }>
  ).map((r) => r.at);

  const inputs: StatsTitleInput[] = titles.map((t) => {
    const p = progByKey.get(`${t.source_id}\u0000${t.anime_id}`);
    let genres: string[] = [];
    if (t.mal_id !== null && t.mal_id !== undefined) {
      const cached = malCacheGetStale<MalAnime>(`anime:${t.mal_id}`);
      if (cached && Array.isArray(cached.value.genres)) {
        genres = cached.value.genres.filter(
          (g): g is string => typeof g === 'string' && g.trim() !== ''
        );
      }
    }
    return {
      id: t.id,
      sourceId: t.source_id,
      animeId: t.anime_id,
      title: t.title,
      cover: t.cover,
      status: t.status as LibraryStatus,
      finishedAt: t.finished_at,
      completedEpisodes: p?.completed ?? 0,
      knownDurationSeconds: p?.known ?? 0,
      completedWithoutDuration: p?.nod ?? 0,
      genres
    };
  });

  return computeStats(inputs, eventTimes, nowMs);
}

/**
 * the manga Statistics. The same summary, counted in chapters: a
 * title's chapters read are the highest chapter read (as AniList counts), the
 * months count reading events (a chapter read to its end), and there is no
 * watch time.
 */
function buildMangaStatsSummary(nowMs: number): StatsSummary {
  const d = getDb();
  const rows = listLibrary(null, 'manga');
  const eventTimes = (
    d.prepare("SELECT e.at FROM watch_events e JOIN library l ON l.id = e.library_id WHERE l.media = 'manga'").all() as Array<{ at: number }>
  ).map((r) => r.at);
  const inputs: StatsTitleInput[] = rows.map((t) => ({
    id: t.id,
    sourceId: t.source_id,
    animeId: t.anime_id,
    title: t.title,
    cover: t.cover,
    status: t.status,
    finishedAt: t.finished_at,
    completedEpisodes: Math.max(0, Math.floor(Number(t.completed_episodes ?? 0))),
    knownDurationSeconds: 0,
    completedWithoutDuration: 0,
    genres: []
  }));
  const out = computeStats(inputs, eventTimes, nowMs);
  return { ...out, estimatedSeconds: 0, estimated: false };
}

