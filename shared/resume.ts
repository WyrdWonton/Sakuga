/**
 * Pure decision logic for the resume prompt.
 *
 * Given the saved position for an episode, the episode duration, and the
 * "Always resume without asking" setting, decide what the player should do
 * once the duration is known:
 *   - 'none':       nothing to resume (no saved position / no duration yet)
 *   - 'start-over': too early or too far along to bother — play from 0
 *   - 'prompt':     show "Resume from mm:ss?" (Resume / Start over)
 *   - 'resume':     seek to the saved position silently
 *
 * No I/O, no DOM: runs in renderer and node tests.
 */

export type ResumeDecision = 'none' | 'start-over' | 'prompt' | 'resume';

/** Positions at or before this many seconds are treated as "just started". */
export const RESUME_MIN_SECONDS = 30;
/** Positions at or beyond this fraction of the duration are "effectively done". */
export const RESUME_MAX_FRACTION = 0.95;

export function decideResume(
  savedPosition: number,
  duration: number,
  alwaysResume: boolean
): ResumeDecision {
  if (!(duration > 0) || !(savedPosition > 0)) return 'none';
  if (
    savedPosition <= RESUME_MIN_SECONDS ||
    savedPosition >= duration * RESUME_MAX_FRACTION
  ) {
    return 'start-over';
  }
  if (alwaysResume) return 'resume';
  return 'prompt';
}

/**
 * Item 7: what to do with a saved timestamp when the playback
 * cannot seek. The entry is one title and can be played through more than
 * one source, and the sources differ in what their player can do: a stream
 * the app can measure (`shared/stream-measure.ts` — it answers with a real
 * duration) resumes inside the episode; an embed cannot (the player has no
 * position to seek to and no duration to check it against). The timestamp is
 * still stored — the entry remembers where the user left it — but it must
 * not be applied silently where it cannot work, and it must not be dropped
 * without saying either: an entry that restarts with no word reads as if the
 * watch had no record.
 */
export interface UnmeasurableResumeOffer {
  /** True when there is a saved position worth speaking about at all. */
  worthSaying: boolean;
  /** The saved position in seconds (what the words name). */
  positionSeconds: number;
}

export function unmeasurableResumeOffer(savedPosition: number): UnmeasurableResumeOffer {
  /* The same floor `decideResume` above uses: a position at or before it is
     "just started", and there is nothing to say about it. */
  const p = Number(savedPosition);
  if (!(p > RESUME_MIN_SECONDS)) {
    return { worthSaying: false, positionSeconds: 0 };
  }
  return { worthSaying: true, positionSeconds: p };
}

/** mm:ss, the same words the resume prompt uses. */
export function clockWords(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds)));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

/** The statement an unmeasurable playback shows. It says what was saved and
 *   what will happen, in the user's words; it asks nothing, so it is not a
 *   control (a control would offer a choice this player cannot honour). */
export function leftEpisodeWords(title: string, episodeNumber: number | null, positionSeconds: number): string {
  const ep = Number(episodeNumber ?? 0) > 0 ? ` episode ${Number(episodeNumber)}` : '';
  const what = ep !== '' ? `inside episode ${Number(episodeNumber)}` : 'inside it';
  return `${title}${ep} was left at ${clockWords(positionSeconds)} — this player cannot resume ${what}, so it starts from the beginning.`;
}
