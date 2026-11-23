/**
 * Client-side backup summary.
 *
 * A phone browser has no file dialog (backup:import:pick is denied for
 * remote), so the backup file is picked with <input type="file"> and its
 * text is later sent to backup:import:apply through the upload channel.
 * Before showing the replace/merge card the UI builds a summary from the
 * JSON itself. The server re-validates everything on apply, so this helper
 * only needs to reject garbage early; row names mirror TABLES in
 * core/backup.ts.
 */
import type { BackupCounts, BackupSummary } from './ipc';

export function backupSummaryFromText(text: string): BackupSummary {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  const f = j as {
    app?: unknown;
    schemaVersion?: unknown;
    appVersion?: unknown;
    exportedAt?: unknown;
    data?: Record<string, unknown>;
    settings?: unknown;
  };
  if (
    f === null ||
    typeof f !== 'object' ||
    f.app !== 'sakuga' ||
    typeof f.schemaVersion !== 'number' ||
    typeof f.data !== 'object' ||
    f.data === null
  ) {
    throw new Error('Not a Sakuga backup file.');
  }
  const data: Record<string, unknown> = f.data;
  const rows = (k: string): number =>
    Array.isArray(data[k]) ? (data[k] as unknown[]).length : 0;
  const counts: BackupCounts = {
    bookshelves: rows('bookshelves'),
    library: rows('library'),
    memberships: rows('library_bookshelves'),
    episodeProgress: rows('episode_progress'),
    watchEvents: rows('watch_events'),
    malMap: rows('mal_map'),
    malSkip: rows('mal_skip'),
    recentSearches: rows('recent_searches'),
    tags: rows('tags'),
    libraryTags: rows('library_tags'),
    sourceMap: rows('source_map'),
    titleProgress: rows('title_progress')
  };
  return {
    schemaVersion: f.schemaVersion,
    appVersion: typeof f.appVersion === 'string' ? f.appVersion : 'unknown',
    exportedAt: typeof f.exportedAt === 'number' ? f.exportedAt : 0,
    counts,
    hasSettings: f.settings !== undefined
  };
}
