/**
 * MyAnimeList export: data rules and XML builder.
 *
 * The pure functions (computeWatched, resolveExport, cdata, buildMalXml)
 * are unit-tested offline in tests/mal-export.test.ts.
 */
import {
  getProgress,
  listLibrary,
  listMalMap,
  listMalSkip
} from '../../db/db';
import type { LibraryStatus, ProgressMap } from '../../db/db';

export type MalStatus =
  | 'Watching'
  | 'Completed'
  | 'On-Hold'
  | 'Dropped'
  | 'Plan to Watch';

/** Direct status mapping (the completed/watching edge cases live in resolveExport). */
export const MAL_STATUS_BY_LIB_STATUS: Record<LibraryStatus, MalStatus> = {
  watching: 'Watching',
  completed: 'Completed',
  on_hold: 'On-Hold',
  dropped: 'Dropped',
  plan_to_watch: 'Plan to Watch'
};

export interface ExportEntryInput {
  malId: number;
  title: string;
  /** MAL's total episode count, or null when unknown (e.g. still airing). */
  episodesTotal: number | null;
  status: LibraryStatus;
  /** Per-episode progress rows for this library entry. */
  progress: ProgressMap;
  /** User score 1..10 or null. */
  score: number | null;
  /** User notes, exported as my_comments. */
  notes: string;
  /** Tag names, exported comma-separated as my_tags. */
  tags: string[];
  /** Epoch seconds the entry was started, or null. */
  startedAt: number | null;
  /** Epoch seconds the entry was completed, or null. */
  finishedAt: number | null;
}

export interface ResolvedExportEntry {
  malId: number;
  title: string;
  episodesTotal: number | null;
  malStatus: MalStatus;
  watched: number;
  score: number | null;
  notes: string;
  tags: string[];
  /** 'YYYY-MM-DD' (UTC) or null when unset. */
  startDate: string | null;
  /** 'YYYY-MM-DD' (UTC) or null when unset. */
  finishDate: string | null;
}

/**
 * Epoch seconds -> 'YYYY-MM-DD' using the UTC calendar date, null when unset
 * or invalid. UTC keeps the export deterministic across time zones.
 */
export function formatMalDate(
  sec: number | null | undefined
): string | null {
  if (sec === null || sec === undefined) return null;
  const n = Math.floor(Number(sec));
  if (!Number.isFinite(n) || n <= 0) return null;
  const d = new Date(n * 1000);
  const p = (x: number): string => String(x).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/**
 * Watched episodes = number of episodes marked watched, but if the user
 * has watched episodes 1..N contiguously, use N (MAL's watched count is a
 * progress marker, so episodes past a gap do not count). Never negative,
 * and clamped to the MAL total when it is known.
 */
export function computeWatched(progress: ProgressMap, total: number | null): number {
  const completedNums = new Set<number>();
  let marked = 0;
  for (const ep of Object.values(progress)) {
    if (!ep.completed) continue;
    marked += 1;
    const n = ep.episode_number;
    if (n !== null && Number.isInteger(n) && n >= 1) completedNums.add(n);
  }
  let n = 0;
  while (completedNums.has(n + 1)) n += 1;
  let watched = n > 0 ? n : marked;
  if (total !== null && Number.isFinite(total)) {
    watched = Math.min(watched, Math.max(0, Math.floor(total)));
  }
  return Math.max(0, Math.floor(watched));
}

/**
 * Map Sakuga status + watched + total to the MAL status and final watched
 * count:
 * - completed + total known -> Completed with watched = total
 * - completed + total unknown (airing) -> Watching (noted on the review screen)
 * - every episode watched + total known + status not dropped/on_hold/
 *   plan_to_watch -> Completed
 */
export function resolveExport(
  status: LibraryStatus,
  watched: number,
  total: number | null
): { malStatus: MalStatus; watched: number } {
  if (status === 'completed') {
    if (total !== null && total > 0) {
      return { malStatus: 'Completed', watched: Math.floor(total) };
    }
    return { malStatus: 'Watching', watched };
  }
  if (status === 'on_hold') return { malStatus: 'On-Hold', watched };
  if (status === 'dropped') return { malStatus: 'Dropped', watched };
  if (status === 'plan_to_watch') return { malStatus: 'Plan to Watch', watched };
  // watching
  if (total !== null && total > 0 && watched >= Math.floor(total)) {
    return { malStatus: 'Completed', watched: Math.floor(total) };
  }
  return { malStatus: 'Watching', watched };
}

export function resolveEntry(input: ExportEntryInput): ResolvedExportEntry {
  const watched = computeWatched(input.progress, input.episodesTotal);
  const r = resolveExport(input.status, watched, input.episodesTotal);
  return {
    malId: input.malId,
    title: input.title,
    episodesTotal: input.episodesTotal,
    malStatus: r.malStatus,
    watched: r.watched,
    score: input.score,
    notes: input.notes,
    tags: input.tags,
    startDate: formatMalDate(input.startedAt),
    finishDate: formatMalDate(input.finishedAt)
  };
}

/**
 * CDATA-safe text wrapping. `]]>` cannot appear inside a CDATA section, so
 * it is split across two adjacent CDATA sections (standard technique).
 */
export function cdata(text: string): string {
  return `<![CDATA[${text.replace(/\]\]>/g, ']]]]><![CDATA[>')}]]>`;
}

/**
 * Build the MyAnimeList import XML. With `includeExtras` (default on,
 * ) the optional per-title fields are included: my_score (when set),
 * my_comments (notes, when non-empty), my_tags (comma separated, when any),
 * my_start_date / my_finish_date (YYYY-MM-DD, when set).
 */
export function buildMalXml(
  entries: ResolvedExportEntry[],
  updateExisting: boolean,
  includeExtras: boolean = true
): string {
  const flag = updateExisting ? '1' : '0';
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" ?>',
    '<myanimelist>',
    '  <myinfo>',
    '    <user_export_type>1</user_export_type>',
    '  </myinfo>'
  ];
  for (const e of entries) {
    lines.push(
      '  <anime>',
      `    <series_animedb_id>${Math.floor(e.malId)}</series_animedb_id>`,
      `    <series_title>${cdata(e.title)}</series_title>`,
      `    <series_episodes>${
        e.episodesTotal !== null ? Math.floor(e.episodesTotal) : 0
      }</series_episodes>`,
      `    <my_watched_episodes>${e.watched}</my_watched_episodes>`,
      `    <my_status>${e.malStatus}</my_status>`
    );
    if (includeExtras) {
      if (e.score !== null) {
        lines.push(`    <my_score>${Math.floor(e.score)}</my_score>`);
      }
      const notes = e.notes.trim();
      if (notes !== '') {
        lines.push(`    <my_comments>${cdata(notes)}</my_comments>`);
      }
      if (e.tags.length > 0) {
        lines.push(`    <my_tags>${cdata(e.tags.join(', '))}</my_tags>`);
      }
      if (e.startDate !== null) {
        lines.push(`    <my_start_date>${e.startDate}</my_start_date>`);
      }
      if (e.finishDate !== null) {
        lines.push(`    <my_finish_date>${e.finishDate}</my_finish_date>`);
      }
    }
    lines.push(
      `    <update_on_import>${flag}</update_on_import>`,
      '  </anime>'
    );
  }
  lines.push('</myanimelist>');
  return lines.join('\n');
}

/**
 * The library rows that will be exported: not skipped, status included,
 * and has a MAL match (matched or uncertain — skipping is the only way to
 * exclude a title). Progress is read from the per-episode table.
 */
export function collectExportRows(
  includeStatuses: ReadonlySet<LibraryStatus>
): ResolvedExportEntry[] {
  const libRows = listLibrary(null);
  const byLib = new Map(listMalMap().map((m) => [m.library_id, m]));
  const skipped = new Set(listMalSkip());
  const out: ResolvedExportEntry[] = [];
  for (const r of libRows) {
    if (skipped.has(r.id)) continue;
    if (!includeStatuses.has(r.status)) continue;
    const m = byLib.get(r.id);
    if (!m) continue;
    // A match that only AniList knows (no `idMal`) has no MyAnimeList entry to
    // attach this history to. Its mal_id column holds the AniList id — writing
    // that into the XML would silently overwrite someone else's entry.
    if (m.id_space === 'anilist') continue;
    out.push(
      resolveEntry({
        malId: m.mal_id,
        title: m.title,
        episodesTotal: m.episodes,
        status: r.status,
        progress: getProgress(r.source_id, r.anime_id),
        score: r.score,
        notes: r.notes,
        tags: r.tags,
        startedAt: r.started_at,
        finishedAt: r.finished_at
      })
    );
  }
  return out;
}

// ---- the manga list file ----

export const MAL_MANGA_STATUS_BY_LIB_STATUS: Record<LibraryStatus, string> = {
  watching: 'Reading',
  completed: 'Completed',
  on_hold: 'On-Hold',
  dropped: 'Dropped',
  plan_to_watch: 'Plan to Read'
};

export interface MangaExportRow {
  malId: number;
  title: string;
  status: LibraryStatus;
  chaptersRead: number;
  totalChapters: number | null;
  score: number | null;
  notes: string;
}

/** MyAnimeList's manga import file (export type 2, one <manga> per title). */
export function buildMalMangaXml(rows: MangaExportRow[], updateExisting: boolean, includeExtras = true): string {
  const flag = updateExisting ? '1' : '0';
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" ?>',
    '<myanimelist>',
    '  <myinfo>',
    '    <user_export_type>2</user_export_type>',
    '  </myinfo>'
  ];
  for (const r of rows) {
    lines.push(
      '  <manga>',
      `    <manga_mangadb_id>${Math.floor(r.malId)}</manga_mangadb_id>`,
      `    <manga_title>${cdata(r.title)}</manga_title>`,
      '    <manga_volumes>0</manga_volumes>',
      `    <manga_chapters>${r.totalChapters !== null ? Math.floor(r.totalChapters) : 0}</manga_chapters>`,
      '    <my_read_volumes>0</my_read_volumes>',
      `    <my_read_chapters>${Math.max(0, Math.floor(r.chaptersRead))}</my_read_chapters>`,
      `    <my_status>${MAL_MANGA_STATUS_BY_LIB_STATUS[r.status]}</my_status>`
    );
    if (includeExtras) {
      if (r.score !== null && r.score >= 1) lines.push(`    <my_score>${Math.floor(r.score)}</my_score>`);
      if (r.notes.trim()) lines.push(`    <my_comments>${cdata(r.notes.trim())}</my_comments>`);
    }
    lines.push(`    <update_on_import>${flag}</update_on_import>`, '  </manga>');
  }
  lines.push('</myanimelist>');
  return lines.join('\n');
}
