/**
 * What the library's play control does.
 *
 * One decision for every card variant. exists because three copies of
 * the same control disagree: two of them attached their click handler inside
 * `if (e.lastEpisodeId)`, so a row with no last episode was rendered,
 * pressable, and answered nothing. Fixing that by patching one of them would
 * leave two copies still disagreeing, so this module decides and the renderer
 * only builds.
 *
 * The return type has no "nothing" case: a play control always has a target
 * and always has a name. A row the app cannot resolve to an AniList title
 * (Step 1d's stated fallback) gets the old, correct-but-worse answer - the
 * source-level detail page - because a title with no AniList identity has no
 * title page to ask about. That the no-op is gone everywhere is what the
 * tests check; which rows get the better answer follows from Step 1c's `anilist_id`.
 */
import type { LibraryStatus } from './ipc';

/** The title page asks for an episode; the detail page is the fallback (Step 1d). */
export type LibraryPlayAction = 'resume' | 'open-title' | 'open-detail';

/**
 * The row as the decision sees it: the entry's own source identity, its AniList
 * id (Step 1c, nullable), and what the provider-neutral ledger knows about it
 * (Step 1d). Nothing here is measured per source - the ledger already merges
 * the aliases.
 */
export interface LibraryPlayRow {
  sourceId: string;
  animeId: string;
  /** Which source row the last episode actually came from (
   *  the entry is one title, and the last watch may be on any of its rows).
   *  Optional: an entry that never recorded one resumes from its own row,
   *  which is the row the record was made against. */
  lastSourceId?: string | null;
  lastAnimeId?: string | null;
  /** The last episode the app recorded for this entry, or none. */
  lastEpisodeId: string | null;
  /** The AniList title this entry is (Step 1c), or null = never matched. */
  anilistId: number | null;
  /** Episode numbers the ledger says are finished (for the “continue from”
   *   offer). Optional: a builder that has not read the ledger passes none,
   *   and the title page reads the ledger itself (Step 1e). */
  knownEpisodeNumbers?: number[];
  /** What the entry is on the list for (no decision reads it today; it is
   * here so a status can never be the reason a control does nothing.) */
  status?: LibraryStatus;
  /** a manga entry resumes in the reader at its saved page. */
  media?: 'anime' | 'manga';
  /** The saved page (manga: last_position holds the page). */
  lastPosition?: number;
}

export interface LibraryPlayDecision {
  action: LibraryPlayAction;
  /** The address the control navigates to. Built here, never per variant. */
  hash: string;
  /** The control's accessible name. Never empty: a nameless control is a
   *   control the user cannot tell apart from any other. */
  label: string;
  /** What the user is being asked, shown where the action asks. */
  hint?: string;
  /** Episode numbers the app can offer to start with (Episode 1 always). */
  startAt?: number[];
}

/** The words the not-started case asks the user with (one place, both UIs). */
export const LIBRARY_PLAY_START_HINT = 'Which episode do you want to start with?';

export function decideLibraryPlay(row: LibraryPlayRow): LibraryPlayDecision {
  const src = encodeURIComponent(String(row.sourceId));
  const anime = encodeURIComponent(String(row.animeId));
  if (row.lastEpisodeId !== null && String(row.lastEpisodeId) !== '') {
    // "Continue" replays on the source row the last watch was actually on: an
    // episode id belongs to the source that listed it, so a row named by a
    // different source is a different episode. When the entry never recorded
    // which row, its own row is the one the record was made against (shared/
    // library-identity.ts's `lastWatchRowOf` states the same rule).
    const resumeSrc = String(row.lastSourceId ?? row.sourceId);
    const resumeAni = String(row.lastAnimeId ?? row.animeId);
    if (row.media === 'manga') {
      return {
        action: 'resume',
        hash:
          '#/read/' +
          encodeURIComponent(resumeSrc) +
          '/' +
          encodeURIComponent(resumeAni) +
          '/' +
          encodeURIComponent(String(row.lastEpisodeId)) +
          '?page=' +
          Math.max(0, Math.floor(Number(row.lastPosition ?? 0))),
        label: 'Continue'
      };
    }
    return {
      action: 'resume',
      hash:
        '#/play/' +
        encodeURIComponent(resumeSrc) +
        '/' +
        encodeURIComponent(resumeAni) +
        '/' +
        encodeURIComponent(String(row.lastEpisodeId)),
      label: 'Continue'
    };
  }
  const known = (row.knownEpisodeNumbers ?? [])
    .map((n) => Number(n))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 12);
  // Episode 1 is always offered. What the ledger already reached is offered
  // as "continue from": the NEXT unfinished episode, not one the user
  // already watched.
  const maxDone = known.reduce((a, b) => (b > a ? b : a), 0);
  const startAt = maxDone > 0 ? [1, maxDone + 1] : [1];
  if (row.anilistId !== null && Number(row.anilistId) > 0) {
    return {
      action: 'open-title',
      hash: '#/title/' + Number(row.anilistId),
      label: row.media === 'manga' ? 'Read' : 'Play',
      hint: LIBRARY_PLAY_START_HINT,
      // Episode 1 is always offered; anything the ledger already reached is
      // offered as "continue from", which is Step 1d's rule over the bridge.
      startAt
    };
  }
  // The stated fallback for a row with no AniList identity: the source-level
  // page. Worse, because that page is one source's list of episodes rather
  // than the title's own picker - and it is still an action, not silence.
  // The same question is asked there, so the same words are returned.
  return {
    action: 'open-detail',
    hash: (row.media === 'manga' ? '#/manga/' : '#/detail/') + src + '/' + anime,
    label: row.media === 'manga' ? 'Read' : 'Play',
    hint: LIBRARY_PLAY_START_HINT
  };
}
