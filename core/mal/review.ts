/**
 * MAL review list: combines library rows with mal_map match
 * results and mal_skip flags so the review screen can group entries as
 * Matched / Uncertain / Unmatched / Skipped. Pure read; no network.
 */
import { listLibrary, listMalMap, listMalSkip } from '../../db/db';
import type { MalReviewEntry } from '../../shared/ipc';

export function listMalReview(): MalReviewEntry[] {
  const rows = listLibrary(null);
  const byId = new Map(listMalMap().map((m) => [m.library_id, m]));
  const skipped = new Set(listMalSkip());
  return rows.map((r) => {
    const m = byId.get(r.id);
    return {
      libraryId: r.id,
      title: r.title,
      status: r.status,
      watched: r.completed_episodes,
      knownEpisodes: r.known_episode_count,
      mal: m
        ? {
            malId: m.mal_id,
            /** Which provider `malId` names; 'anilist' rows are not exported. */
            idSpace: m.id_space,
            anilistId: m.anilist_id,
            title: m.title,
            episodes: m.episodes,
            confirmed: m.confirmed,
            // A confirmed choice is never re-asked, even if a later
            // re-match would call it uncertain.
            verdict: m.confirmed ? 'matched' : m.verdict,
            candidates: m.candidates
          }
        : null,
      skipped: skipped.has(r.id)
    };
  });
}
