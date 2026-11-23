/**
 * The download queue's rows.
 */
import { getDb } from './db';
import type { DownloadAudio, DownloadJobInfo, DownloadMedia, JobState } from '../shared/downloads';
import type { DownloadRule } from '../shared/auto-downloads';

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

// ---------------------------------------------------------------- automatic downloads

interface RuleRow {
  id: number;
  media: string;
  anilist_id: number | null;
  source_id: string;
  anime_id: string;
  title: string;
  cover: string;
  audio: string | null;
  quality: string;
  folder: string | null;
  new_eps: number;
  keep_ahead: number;
  delete_after_days: number | null;
  baseline: number | null;
  checked_at: number;
  last_error: string;
  created_at: number;
}

function toRule(r: RuleRow): DownloadRule {
  const q = r.quality;
  return {
    id: Number(r.id),
    media: r.media === 'manga' ? 'manga' : 'anime',
    anilistId: r.anilist_id === null ? null : Number(r.anilist_id),
    sourceId: r.source_id,
    animeId: r.anime_id,
    title: r.title,
    cover: r.cover,
    audio: r.audio === 'sub' || r.audio === 'dub' ? r.audio : null,
    quality: q === '1080p' || q === '720p' || q === '480p' ? q : 'highest',
    folder: r.folder,
    newEps: Number(r.new_eps) === 1,
    keepAhead: Number(r.keep_ahead),
    deleteAfterDays: r.delete_after_days === null ? null : Number(r.delete_after_days),
    baseline: r.baseline === null ? null : Number(r.baseline),
    checkedAt: Number(r.checked_at),
    lastError: r.last_error,
    createdAt: Number(r.created_at)
  };
}

export function listRules(): DownloadRule[] {
  return (getDb().prepare('SELECT * FROM download_rules ORDER BY title COLLATE NOCASE, id').all() as RuleRow[]).map(toRule);
}

export function getRule(id: number): DownloadRule | null {
  const r = getDb().prepare('SELECT * FROM download_rules WHERE id = ?').get(id) as RuleRow | undefined;
  return r ? toRule(r) : null;
}

export function ruleFor(media: DownloadMedia, sourceId: string, animeId: string): DownloadRule | null {
  const r = getDb().prepare('SELECT * FROM download_rules WHERE media = ? AND source_id = ? AND anime_id = ?').get(media, sourceId, animeId) as RuleRow | undefined;
  return r ? toRule(r) : null;
}

/** Rules for one AniList title (any source). */
export function rulesForAnilist(media: DownloadMedia, anilistId: number): DownloadRule[] {
  return (getDb().prepare('SELECT * FROM download_rules WHERE media = ? AND anilist_id = ?').all(media, anilistId) as RuleRow[]).map(toRule);
}

/**
 * Create or change the rule of a media + source + title. Turning "new
 * episodes" on (again) clears the baseline, so the first check records it.
 */
export function upsertRule(r: Omit<DownloadRule, 'id' | 'baseline' | 'checkedAt' | 'lastError' | 'createdAt'>): DownloadRule {
  const d = getDb();
  const old = ruleFor(r.media, r.sourceId, r.animeId);
  if (old) {
    const baseline = r.newEps && !old.newEps ? null : old.baseline;
    d.prepare(
      `UPDATE download_rules SET anilist_id = ?, title = ?, cover = ?, audio = ?, quality = ?, folder = ?, new_eps = ?, keep_ahead = ?,
         delete_after_days = ?, baseline = ?, checked_at = 0, last_error = '' WHERE id = ?`
    ).run(r.anilistId, r.title, r.cover, r.audio, r.quality, r.folder, r.newEps ? 1 : 0, r.keepAhead, r.deleteAfterDays, baseline, old.id);
    return getRule(old.id)!;
  }
  const res = d
    .prepare(
      `INSERT INTO download_rules (media, anilist_id, source_id, anime_id, title, cover, audio, quality, folder, new_eps, keep_ahead, delete_after_days, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(r.media, r.anilistId, r.sourceId, r.animeId, r.title, r.cover, r.audio, r.quality, r.folder, r.newEps ? 1 : 0, r.keepAhead, r.deleteAfterDays, Date.now());
  return getRule(Number(res.lastInsertRowid))!;
}

export function removeRule(id: number): boolean {
  return getDb().prepare('DELETE FROM download_rules WHERE id = ?').run(id).changes > 0;
}

export function setRuleChecked(id: number, baseline: number | null, error: string): void {
  getDb().prepare('UPDATE download_rules SET baseline = ?, checked_at = ?, last_error = ? WHERE id = ?').run(baseline, Date.now(), error.slice(0, 300), id);
}

export function setRuleError(id: number, error: string): void {
  getDb().prepare('UPDATE download_rules SET last_error = ? WHERE id = ?').run(error.slice(0, 300), id);
}

/** Open (not finished, not cancelled) job numbers of a title on a source. */
export function openJobNumbers(media: DownloadMedia, sourceId: string, animeId: string): Set<number> {
  const rows = getDb()
    .prepare("SELECT number FROM download_jobs WHERE media = ? AND source_id = ? AND anime_id = ? AND state NOT IN ('done', 'cancelled')")
    .all(media, sourceId, animeId) as Array<{ number: number }>;
  return new Set(rows.map((r) => Number(r.number)));
}

/** The library entry of a title: by AniList id, else by its source row. */
export function libraryIdOf(media: DownloadMedia, anilistId: number | null, sourceId: string, animeId: string): number | null {
  if (anilistId) {
    const id = libraryIdFor(media, anilistId);
    if (id !== null) return id;
  }
  const r = getDb().prepare('SELECT library_id FROM source_map WHERE source_id = ? AND anime_id = ? LIMIT 1').get(sourceId, animeId) as { library_id: number } | undefined;
  return r ? Number(r.library_id) : null;
}

/** Finished episode / chapter numbers of a title, with when they were finished. */
export function watchedTimes(media: DownloadMedia, anilistId: number | null, sourceId: string, animeId: string): Map<number, number> {
  const id = libraryIdOf(media, anilistId, sourceId, animeId);
  const out = new Map<number, number>();
  if (id === null) return out;
  const rows =
    media === 'anime'
      ? (getDb().prepare('SELECT episode_number AS n, updated_at AS at FROM title_progress WHERE library_id = ? AND completed = 1').all(id) as Array<{ n: number; at: number }>)
      : (getDb()
          .prepare(
            `SELECT mp.chapter_number AS n, MAX(mp.updated_at) AS at FROM manga_progress mp
             JOIN source_map sm ON sm.source_id = mp.source_id AND sm.anime_id = mp.manga_id
             WHERE sm.library_id = ? AND mp.completed = 1 AND mp.chapter_number IS NOT NULL GROUP BY mp.chapter_number`
          )
          .all(id) as Array<{ n: number; at: number }>);
  for (const r of rows) out.set(Number(r.n), Number(r.at) || 0);
  return out;
}

/** Source ids the library, progress, downloads and rules refer to (most used first). */
export function usedSourceIds(): string[] {
  const d = getDb();
  const counts = new Map<string, number>();
  const add = (sql: string): void => {
    try {
      for (const r of d.prepare(sql).all() as Array<{ s: string; n: number }>) counts.set(r.s, (counts.get(r.s) ?? 0) + Number(r.n));
    } catch {
      /* a table this database does not have */
    }
  };
  add('SELECT source_id AS s, COUNT(*) AS n FROM source_map GROUP BY source_id');
  add('SELECT source_id AS s, COUNT(*) AS n FROM library GROUP BY source_id');
  add('SELECT source_id AS s, COUNT(*) AS n FROM manga_library GROUP BY source_id');
  add('SELECT source_id AS s, COUNT(*) AS n FROM download_jobs GROUP BY source_id');
  add('SELECT source_id AS s, COUNT(*) AS n FROM download_rules GROUP BY source_id');
  return [...counts.entries()]
    .filter(([s]) => s && s !== 'local' && s !== 'anilist' && s !== 'mock')
    .sort((a, b) => b[1] - a[1])
    .map(([s]) => s);
}
