/**
 * MAL matching runner.
 *
 * Walks the library and resolves every entry to a provider entry: a mal_id
 * stored on the library row is kept as-is; everything else is
 * searched through the provider chain — AniList first, the official MyAnimeList
 * API behind it — and scored by shared/mal-match.ts. Results land in the
 * mal_map table. One run at a time; progress is reported via callback;
 * cancelling stops after the current entry.
 *
 * Two id spaces live in one table. A candidate with a MyAnimeList id is stored
 * as id_space='mal'; a title that only AniList knows (no `idMal`) is stored as
 * id_space='anilist' with the AniList id in both id columns, because `mal_id`
 * has never been allowed to be NULL and its consumers have never checked for
 * one. The XML export skips 'anilist'-space rows — there is no MyAnimeList
 * entry to attach them to — and the review screen labels them.
 */
import {
  listLibrary,
  listMalMap,
  removeMalMap,
  upsertMalMap,
  unskipMalEntry
} from '../../db/db';
import { classifyMalMatch, stripSeasonSuffix } from '../../shared/mal-match';
import type { MalAnime } from '../../shared/mal';
import { searchMalAnimes } from './discover';
import type { ChainDeps } from './discover';

type IdSpace = 'mal' | 'anilist';

export interface MalMatchProgress {
  done: number;
  total: number;
  title: string;
}

export interface MalMatchSummary {
  total: number;
  matched: number;
  uncertain: number;
  unmatched: number;
  cancelled: boolean;
  /** True when the metadata service went down mid-run. */
  serviceDown: boolean;
}

interface Run {
  cancelled: boolean;
}

let active: Run | null = null;

/** Request cancellation of the current run (no-op when none is running). */
export function cancelMalMatch(): void {
  if (active) active.cancelled = true;
}

export function isMalMatchRunning(): boolean {
  return active !== null;
}

/**
 * `deps` is the provider chain's seam (anilist fetch / MAL fetch / limiter);
 * production passes nothing and gets the module defaults, a test passes a stub
 * transport so the run can be driven offline.
 */
export async function runMalMatch(
  clientId: string | null,
  onProgress: (p: MalMatchProgress) => void,
  deps: ChainDeps = {}
): Promise<MalMatchSummary> {
  if (active) throw new Error('Matching is already running.');
  const rows = listLibrary(null);
  // User-confirmed choices (review screen) are never re-asked.
  const stored = new Map(listMalMap().map((m) => [m.library_id, m]));
  const run: Run = { cancelled: false };
  active = run;
  const summary: MalMatchSummary = {
    total: rows.length,
    matched: 0,
    uncertain: 0,
    unmatched: 0,
    cancelled: false,
    serviceDown: false
  };
  try {
    for (let i = 0; i < rows.length; i++) {
      if (run.cancelled) {
        summary.cancelled = true;
        break;
      }
      const row = rows[i];
      onProgress({ done: i, total: rows.length, title: row.title });
      const existing = stored.get(row.id);
      if (existing && existing.confirmed) {
        summary.matched++;
        continue;
      }
      // Re-matching is an explicit re-evaluation: clear any skip.
      unskipMalEntry(row.id);
      // A stored mal_id is already a confident match — keep it as-is. It came
      // from a MyAnimeList id, so it stays in the MAL space.
      if (row.mal_id !== null) {
        upsertMalMap(
          row.id,
          row.mal_id,
          row.title,
          row.known_episode_count,
          { confirmed: true, verdict: 'matched', candidates: [] }
        );
        summary.matched++;
        continue;
      }
      const { base } = stripSeasonSuffix(row.title);
      if (base.replace(/\s+/g, ' ').trim().length < 3) {
        removeMalMap(row.id);
        summary.unmatched++;
        continue;
      }
      const res = await searchMalAnimes(base, clientId, deps);
      if (res.source === null) {
        // Keep failing is pointless; the remaining rows stay as they are.
        summary.serviceDown = true;
        summary.unmatched++;
        break;
      }
      // The matcher scores titles and episode counts, and hands back whichever
      // candidate it picked. Its candidate list is MalAnime-shaped (one integer
      // id per candidate), so an AniList-only title enters that list with its
      // AniList id in the `malId` slot and `spaceOf` remembers which space that
      // id was — that is the whole difference between the two spaces here.
      const candidates: MalAnime[] = [];
      const spaceOf = new Map<number, { space: IdSpace; anilistId: number | null }>();
      for (const a of res.animes) {
        const hasMal = typeof a.malId === 'number' && a.malId > 0;
        const hasAnilist = typeof a.anilistId === 'number' && a.anilistId > 0;
        if (!hasMal && !hasAnilist) continue; // no usable id in either space
        const id = hasMal ? (a.malId as number) : (a.anilistId as number);
        if (spaceOf.has(id)) continue; // both providers listed the same row
        spaceOf.set(id, {
          space: hasMal ? 'mal' : 'anilist',
          anilistId: hasAnilist ? (a.anilistId as number) : null
        });
        candidates.push({
          malId: id,
          title: a.title,
          altTitles: a.altTitles ?? [],
          episodes: a.episodes ?? null,
          status: a.status ?? '',
          mediaType: a.mediaType ?? 'unknown',
          genres: a.genres ?? [],
          synopsis: a.synopsis ?? '',
          score: a.score ?? null,
          studios: a.studios ?? [],
          coverUrl: a.coverUrl ?? '',
          season: a.season ?? '',
          year: a.year ?? null
        });
      }
      if (candidates.length === 0) {
        removeMalMap(row.id);
        summary.unmatched++;
        continue;
      }
      const result = classifyMalMatch(base, candidates, {
        episodes: row.known_episode_count
      });
      if (result.mal) {
        const chosen = spaceOf.get(result.mal.malId) ?? {
          space: 'mal' as IdSpace,
          anilistId: null
        };
        upsertMalMap(
          row.id,
          result.mal.malId,
          result.mal.title,
          result.mal.episodes,
          {
            verdict: result.verdict === 'matched' ? 'matched' : 'uncertain',
            idSpace: chosen.space,
            anilistId: chosen.anilistId,
            candidates: result.candidates.map((c) => ({
              malId: c.malId,
              title: c.title,
              episodes: c.episodes,
              anilistId: spaceOf.get(c.malId)?.anilistId ?? null
            }))
          }
        );
        if (result.verdict === 'matched') summary.matched++;
        else summary.uncertain++;
      } else {
        removeMalMap(row.id);
        summary.unmatched++;
      }
    }
    onProgress({ done: rows.length, total: rows.length, title: '' });
  } finally {
    active = null;
  }
  return summary;
}
