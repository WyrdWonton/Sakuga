/**
 * The download queue's rows.
 */
import { getDb } from './db';
import type { DownloadAudio, DownloadJobInfo, DownloadMedia, JobState } from '../shared/downloads';

interface JobRow {
  id: number;
  media: string;
  state: string;
  title: string;
  anilist_id: number | null;
  cover: string;
  source_id: string;
  anime_id: string;
  episode_id: string;
  number: number;
  audio: string | null;
  quality: string;
  folder: string;
  server_name: string;
  bytes_done: number;
  bytes_total: number;
  error: string;
  attempts: number;
  created_at: number;
  updated_at: number;
}

export interface DownloadJob extends DownloadJobInfo {
  cover: string;
  serverName: string;
}

function toJob(r: JobRow): DownloadJob {
  return {
    id: Number(r.id),
    media: r.media === 'manga' ? 'manga' : 'anime',
    state: r.state as JobState,
    title: r.title,
    anilistId: r.anilist_id === null ? null : Number(r.anilist_id),
    cover: r.cover,
    sourceId: r.source_id,
    animeId: r.anime_id,
    episodeId: r.episode_id,
    number: Number(r.number),
    audio: r.audio === 'sub' || r.audio === 'dub' ? r.audio : null,
    quality: r.quality,
    folder: r.folder,
    serverName: r.server_name,
    bytesDone: Number(r.bytes_done),
    bytesTotal: Number(r.bytes_total),
    speed: 0,
    error: r.error,
    attempts: Number(r.attempts),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at)
  };
}

export interface NewJob {
  media: DownloadMedia;
  title: string;
  anilistId: number | null;
  cover: string;
  sourceId: string;
  animeId: string;
  episodeId: string;
  number: number;
  audio: DownloadAudio | null;
  quality: string;
  folder: string;
}

export function insertJob(j: NewJob): number {
  const now = Date.now();
  const r = getDb()
    .prepare(
      `INSERT INTO download_jobs (media, state, title, anilist_id, cover, source_id, anime_id, episode_id, number, audio, quality, folder, created_at, updated_at)
       VALUES (?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(j.media, j.title, j.anilistId, j.cover, j.sourceId, j.animeId, j.episodeId, j.number, j.audio, j.quality, j.folder, now, now);
  return Number(r.lastInsertRowid);
}

export function listJobs(): DownloadJob[] {
  return (getDb().prepare('SELECT * FROM download_jobs ORDER BY id').all() as JobRow[]).map(toJob);
}

export function getJob(id: number): DownloadJob | null {
  const r = getDb().prepare('SELECT * FROM download_jobs WHERE id = ?').get(id) as JobRow | undefined;
  return r ? toJob(r) : null;
}

/** An open job (not done / cancelled) for the same episode of the same title. */
export function openJobFor(media: DownloadMedia, sourceId: string, episodeId: string): DownloadJob | null {
  const r = getDb()
    .prepare(
      "SELECT * FROM download_jobs WHERE media = ? AND source_id = ? AND episode_id = ? AND state NOT IN ('done', 'cancelled') LIMIT 1"
    )
    .get(media, sourceId, episodeId) as JobRow | undefined;
  return r ? toJob(r) : null;
}

export function nextQueued(): DownloadJob | null {
  const r = getDb().prepare("SELECT * FROM download_jobs WHERE state = 'queued' ORDER BY id LIMIT 1").get() as JobRow | undefined;
  return r ? toJob(r) : null;
}

export function updateJob(id: number, patch: Partial<{ state: JobState; error: string; attempts: number; bytesDone: number; bytesTotal: number; serverName: string }>): void {
  const cols: string[] = [];
  const vals: unknown[] = [];
  const map: Record<string, string> = { state: 'state', error: 'error', attempts: 'attempts', bytesDone: 'bytes_done', bytesTotal: 'bytes_total', serverName: 'server_name' };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || !(k in map)) continue;
    cols.push(`${map[k]} = ?`);
    vals.push(v);
  }
  if (!cols.length) return;
  cols.push('updated_at = ?');
  vals.push(Date.now(), id);
  getDb().prepare(`UPDATE download_jobs SET ${cols.join(', ')} WHERE id = ?`).run(...vals);
}

/** point a job at another source's copy of the same episode. */
export function switchJobSource(id: number, sourceId: string, animeId: string, episodeId: string): void {
  getDb()
    .prepare(
      `UPDATE download_jobs SET source_id = ?, anime_id = ?, episode_id = ?, server_name = '', attempts = 0, error = '',
         bytes_done = 0, bytes_total = 0, state = 'queued', updated_at = ? WHERE id = ?`
    )
    .run(sourceId, animeId, episodeId, Date.now(), id);
}

/** A job that was downloading when the app stopped goes back to the queue. */
export function requeueInterrupted(): number {
  return getDb().prepare("UPDATE download_jobs SET state = 'queued' WHERE state = 'downloading'").run().changes;
}

export function clearFinished(): number {
  return getDb().prepare("DELETE FROM download_jobs WHERE state IN ('done', 'cancelled')").run().changes;
}

export function setStateWhere(from: JobState[], to: JobState): number {
  const q = from.map(() => '?').join(', ');
  return getDb().prepare(`UPDATE download_jobs SET state = ?, updated_at = ? WHERE state IN (${q})`).run(to, Date.now(), ...from).changes;
}

/** The library entry of an AniList title (one per title and media), or null. */
export function libraryIdFor(media: DownloadMedia, anilistId: number): number | null {
  const r = getDb().prepare('SELECT id FROM library WHERE media = ? AND anilist_id = ? ORDER BY id LIMIT 1').get(media, anilistId) as { id: number } | undefined;
  return r ? Number(r.id) : null;
}

/** Episode / chapter numbers the user finished for an AniList title ("Delete watched"). */
export function watchedNumbers(media: DownloadMedia, anilistId: number): Set<number> {
  const id = libraryIdFor(media, anilistId);
  if (id === null) return new Set();
  if (media === 'anime') {
    const rows = getDb().prepare('SELECT episode_number FROM title_progress WHERE library_id = ? AND completed = 1').all(id) as Array<{ episode_number: number }>;
    return new Set(rows.map((r) => Number(r.episode_number)));
  }
  const rows = getDb()
    .prepare(
      `SELECT mp.chapter_number AS n FROM manga_progress mp
       JOIN source_map sm ON sm.source_id = mp.source_id AND sm.anime_id = mp.manga_id
       WHERE sm.library_id = ? AND mp.completed = 1 AND mp.chapter_number IS NOT NULL`
    )
    .all(id) as Array<{ n: number }>;
  return new Set(rows.map((r) => Number(r.n)));
}
