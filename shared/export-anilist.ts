/**
 * AniList list writes: the data rules, the document, and what the page says
 * it will send.
 *
 * Ground truth is `tests/fixtures/anilist/export-*` (captured from the live
 * API). What was measured, and only that:
 *
 *  - `MediaListStatus`'s enum, read from the schema itself:
 *    `CURRENT / PLANNING / COMPLETED / DROPPED / PAUSED / REPEATING`. There
 *    is no `HIDDEN`, and the app never writes `REPEATING` (a library has no
 *    "rewatching" state — inventing one would move a row the user left on
 *    hold).
 *  - an anonymous client cannot see the write surface at all, so the write
 *    document was NOT measured against a live provider. The rule that keeps
 *    honest here is structural: the page's "what will be exported" summary is
 *    generated from the SAME object the document is built from, so the
 *    summary cannot disagree with the write. A field the provider rejects
 *    answers 400 with `errors[]`, and that row is reported with the
 *    provider's message rather than counted.
 * - progress comes from `title_progress`, which is
 *    keyed by the library entry and the 1-based episode number: a title added
 *    from two sources is ONE entry and ONE count. The per-source ledger
 *    would have written two.
 */
import type { LibraryStatus } from './ipc';

/** The six names the provider's own enum carries (measured in 4a). */
export type AnilistStatus =
  'CURRENT'
  | 'PLANNING'
  | 'COMPLETED'
  | 'DROPPED'
  | 'PAUSED'
  | 'REPEATING';

export const ANILIST_STATUSES: readonly AnilistStatus[] = [
  'CURRENT',
  'PLANNING',
  'COMPLETED',
  'DROPPED',
  'PAUSED',
  'REPEATING'
];

/**
 * One library status maps to exactly one AniList status. `on_hold` is
 * `PAUSED`, not `REPEATING`: "on hold" is a stopped-but-unfinished list
 * state, which is what PAUSED's own description says ("Paused
 * watching/reading").
 */
export const ANILIST_STATUS_BY_LIB_STATUS: Record<LibraryStatus, AnilistStatus> = {
  watching: 'CURRENT',
  completed: 'COMPLETED',
  on_hold: 'PAUSED',
  dropped: 'DROPPED',
  plan_to_watch: 'PLANNING'
};

/** Episode progress as the ledger keeps it: one row per episode number. */
export type TitleProgress = Record<number, { completed: boolean }>;

/**
 * One write document, and the only place the app names these fields.
 *
 * A row without an AniList id is not sent and never silently dropped: the
 * caller keeps it in `skipped` with the reason, the same pattern the MAL
 * export's skipped list uses.
 */
export interface AnilistWrite {
  /** The library row's title, for the page's summary only. */
  title: string;
  /** AniList media id (`anilist_id`). */
  anilistId: number;
  /** The GraphQL document and its variables — one object, one truth. */
  document: string;
  variables: {
    media: { type: 'ANIME' | 'MANGA'; id: number };
    input: Record<string, unknown>;
  };
  /** What this write carries, in the words the page shows the user. The
   *   page renders THIS list, so a claim cannot survive a changed document. */
  fields: string[];
}

export const SAVE_DOCUMENT =
  'query ($input: SaveListInput, $media: SaveListMedia) {' +
  ' saveListEntry(input: $input, media: $media) { id } }';

export function buildAnilistWrite(
  row: {
    title: string;
    anilistId: number | null;
    status: LibraryStatus;
    /** Provider-neutral watched count, from the ledger. */
    watched: number;
    score: number | null;
    notes: string;
    /** Times replayed (the app has no such library field; 0 = not sent). */
    repeat: number;
  },
  progress: TitleProgress,
  /** manga entries go to the user's manga list (progress = chapters read). */
  mediaType: 'ANIME' | 'MANGA' = 'ANIME'
): AnilistWrite | { skip: string } {
  if (row.anilistId === null) {
    return { skip: 'no AniList id: the app never matched this title to AniList' };
  }
  const input: Record<string, unknown> = {
    status: ANILIST_STATUS_BY_LIB_STATUS[row.status]
  };
  const fields: string[] = ['status'];
  // Progress is written from the ledger, not from a source's own row: the
  // count the app shows is the count it sends.
  const completed = completedCount(progress, row.watched);
  if (completed > 0) {
    input.progress = completed;
    fields.push('progress');
  }
  if (row.score !== null && row.score >= 1) {
    input.score = row.score;
    fields.push('score');
  }
  if (row.notes) {
    input.notes = row.notes;
    fields.push('notes');
  }
  if (row.repeat > 0) {
    input.repeat = row.repeat;
    fields.push('repeat');
  }
  return {
    title: row.title,
    anilistId: row.anilistId,
    document: SAVE_DOCUMENT,
    variables: {
      media: { type: mediaType, id: row.anilistId },
      input
    },
    fields
  };
}

/**
 * The ledger is the truth when it has rows; a caller that only has the entry's
 * own remembered count is used only when the ledger is empty (a library that
 * predates the ledger still says what it knows).
 */
export function completedCount(progress: TitleProgress, fallback: number): number {
  let n = 0;
  for (const v of Object.values(progress)) if (v && v.completed) n++;
  return n > 0 ? n : Math.max(0, Math.floor(Number(fallback) || 0));
}

/* ------------------------------------------------------------------ *
 * Reading a provider answer. Only the shapes 4a measured are named here;
 * anything else the provider can answer is reported as "the provider said
 * X", never as a guess about what happened.
 * ------------------------------------------------------------------ */

export type AnilistAnswer =
  | 'write'
  // the answer carries no errors: the write ran (the payload is not read —
  // 4a could not measure an accepted write's answer, so nothing is claimed
  // about it)
  | 'invalid-token'
  // {"data":null,"errors":[{"message":"Invalid token"}]}
  | 'anonymous-schema'
  // the write is not in the schema this client was given
  | 'rate-limit'
  | 'rejected';

/**
 * The words of an answer, plus its HTTP status, are the only things read. The
 * client's failure union carries the same `errors[]` text the provider sent
 * (`core/anilist/client.ts` normalises it), so a live answer and a fixture
 * go through this function - one classifier, no second copy of the names.
 */
export function classifyMessages(messages: string[], status: number): AnilistAnswer {
  const text = messages.join(' ').toLowerCase();
  if (status === 429 || text.includes('rate limit') || text.includes('ratelimit')) return 'rate-limit';
  if (text.includes('invalid token')) return 'invalid-token';
  if (
    text.includes('savelistinput') ||
    text.includes('savelistentry') ||
    text.includes('unknown type')
  ) {
    return 'anonymous-schema';
  }
  if (messages.length > 0) return 'rejected';
  return 'write';
}

export function readAnswer(body: unknown): AnilistAnswer {
  const errors = (body as { errors?: unknown }).errors;
  const list = Array.isArray(errors) ? errors : [];
  const messages = list.map((e) =>
    String(
      (e as { message?: unknown }).message ??
        (e as { error?: unknown }).error ??
        ''
    )
  );
  const status = list.length
    ? Number((list[0] as { status?: unknown }).status ?? 0)
    : 0;
  const classified = classifyMessages(messages, status);
  if (classified !== 'write') return classified;
  const data = (body as { data?: unknown }).data;
  if (data && typeof data === 'object' && Object.keys(data).length > 0) return 'write';
  return 'rejected';
}

/** The provider's own words for an answer the page can show the user. */
export function answerText(body: unknown): string {
  const errors = (body as { errors?: unknown }).errors;
  const list = Array.isArray(errors) ? errors : [];
  if (list.length === 0) return '';
  return list
    .map((e) =>
      String(
        (e as { message?: unknown }).message ??
          (e as { error?: unknown }).error ??
          '')
    )
    .filter(Boolean)
    .join(' · ')
    .slice(0, 300);
}
