/**
 * AniList list writes: the rows, and running them.
 *
 * The rules are in `shared/export-anilist.ts` (pure, unit-tested, fixtures
 * quoted there); this file is the DB and the network. Two rules come from
 * 4a's measurement:
 *
 * - progress comes from `title_progress` ('s provider-neutral
 *    ledger), keyed by the library entry and the 1-based episode number: a
 *    title added from two sources is ONE entry and ONE count. `getProgress
 *    (source, anime)` is the per-source ledger and would have written a count
 *    per source.
 *  - a row with no `anilist_id` is not sent, and it is not silently missing:
 *    it is returned in `skipped` with the reason, the same pattern the
 *    MyAnimeList export's skipped list uses.
 *
 * The page shows the user `plan` BEFORE anything is sent, and the answer it
 * gets back is counted from the same writes: nothing is reported that the
 * page did not offer.
 */
import { listMangaLibrary } from '../../db/manga';
import { listLibrary, getTitleProgress } from '../../db/db';
import type { LibraryStatus } from '../../db/db';
import { gql, AnilistDeps } from '../anilist/client';
import type { GqlResult, GqlFailure } from '../anilist/client';
import {
  buildAnilistWrite,
  readAnswer,
  answerText,
  classifyMessages,
  completedCount,
  AnilistAnswer,
  ANILIST_STATUS_BY_LIB_STATUS
} from '../../shared/export-anilist';

/** Every library status: "write my whole list". */
export const ANILIST_ALL_STATUSES: ReadonlySet<LibraryStatus> = new Set(
  Object.keys(ANILIST_STATUS_BY_LIB_STATUS) as LibraryStatus[]
);

interface AnilistPlanRow {
  title: string;
  anilistId: number;
  status: LibraryStatus;
  /** What this write carries, in the words the page shows the user. */
  fields: string[];
  document: string;
  variables: { media: { type: 'ANIME' | 'MANGA'; id: number }; input: Record<string, unknown> };
}

export interface AnilistPlan {
  writes: AnilistPlanRow[];
  skipped: Array<{ title: string; reason: string }>;
}

export interface AnilistExportResult {
  ok: boolean;
  written: number;
  rejected: Array<{ title: string; message: string }>;
  rateLimited: boolean;
  plan: AnilistPlan;
  /** Why nothing ran: `no-registration` / `anonymous-schema` / … */
  failure?: string;
}

/**
 * the manga list's plan - the manga library, progress = the highest
 * chapter read (AniList counts chapters), same rules and same words.
 */
export function collectMangaAnilistPlan(includeStatuses: ReadonlySet<LibraryStatus>): AnilistPlan {
  const writes: AnilistPlanRow[] = [];
  const skipped: Array<{ title: string; reason: string }> = [];
  for (const r of listMangaLibrary()) {
    if (!includeStatuses.has(r.status)) continue;
    const built = buildAnilistWrite(
      {
        title: r.title,
        anilistId: r.anilist_id,
        status: r.status,
        watched: Math.max(0, Math.floor(Number(r.completed_episodes ?? 0))),
        score: r.score,
        notes: r.notes,
        repeat: 0
      },
      {},
      'MANGA'
    );
    if ('skip' in built) {
      skipped.push({ title: r.title, reason: built.skip.replace('the app never matched this title to AniList', 'the source does not name an AniList entry for it') });
      continue;
    }
    writes.push({ title: built.title, anilistId: built.anilistId, status: r.status, fields: built.fields, document: built.document, variables: built.variables });
  }
  return { writes, skipped };
}

/** The rows the page would offer, without sending one request. */
export async function collectAnilistPlan(
  includeStatuses: ReadonlySet<LibraryStatus>,
  media: 'anime' | 'manga' = 'anime'
): Promise<AnilistPlan> {
  if (media === 'manga') return collectMangaAnilistPlan(includeStatuses);
  const rows = listLibrary(null);
  const writes: AnilistPlanRow[] = [];
  const skipped: Array<{ title: string; reason: string }> = [];
  for (const r of rows) {
    if (!includeStatuses.has(r.status)) continue;
    const progress = getTitleProgress(r.id);
    const built = buildAnilistWrite(
      {
        title: r.title,
        anilistId: r.anilist_id,
        status: r.status,
        watched: completedCount(progress, r.completed_episodes),
        score: r.score,
        notes: r.notes,
        // The library has no "times replayed"; the app sends nothing for it.
        repeat: 0
      },
      progress
    );
    if ('skip' in built) {
      skipped.push({ title: r.title, reason: String((built as { skip: string }).skip) });
      continue;
    }
    const w = built as { title: string; anilistId: number; document: string; variables: unknown; fields: string[] };
    writes.push({
      title: w.title,
      anilistId: w.anilistId,
      status: r.status,
      fields: w.fields,
      document: w.document,
      variables: w.variables as AnilistPlanRow['variables']
    });
  }
  return { writes, skipped };
}

/** Read a provider answer the way 4a measured them (shared's classifier). */
function answerOf(res: GqlResult<unknown>): AnilistAnswer {
  if (res.ok === true) return 'write';
  const f = res as GqlFailure;
  const status = Number((f as { status?: number }).status ?? 0);
  return classifyMessages(f.messages, status);
}

/**
 * Send the plan. One document per row, the token attached by the caller; a
 * row the provider rejects keeps the provider's own words in `rejected`
 * rather than being counted.
 */
export async function runAnilistExport(
  includeStatuses: ReadonlySet<LibraryStatus>,
  accessToken: string,
  deps: AnilistDeps = {},
  media: 'anime' | 'manga' = 'anime'
): Promise<AnilistExportResult> {
  const plan = await collectAnilistPlan(includeStatuses, media);
  if (accessToken === '') {
    return {
      ok: false,
      written: 0,
      rejected: [],
      rateLimited: false,
      plan,
      failure: 'no-registration'
    };
  }
  const withToken: AnilistDeps = { ...deps, accessToken };
  let written = 0;
  let rateLimited = false;
  const rejected: Array<{ title: string; message: string }> = [];
  let schemaSeen = false;
  for (const w of plan.writes) {
    const res = await gql(w.document, w.variables, withToken);
    const answer = answerOf(res);
    if (answer === 'write') {
      written++;
      continue;
    }
    if (answer === 'rate-limit') {
      rateLimited = true;
      continue;
    }
    if (answer === 'anonymous-schema') {
      // Every row gets the same answer, so it is named once and the run
      // stops: a document the client was not given will not start
      // working on the tenth try.
      schemaSeen = true;
      rejected.push({
        title: w.title,
        message: answerText({ errors: resMessages(res) })
      });
      break;
    }
    rejected.push({
      title: w.title,
      message:
        answerText({ errors: resMessages(res) }) ||
        'the provider gave no words'
    });
  }
  return {
    ok: rejected.length === 0 && !rateLimited,
    written,
    rejected,
    rateLimited,
    plan,
    failure:
      schemaSeen
        ? 'anonymous-schema'
        : rejected.length > 0 && rejected.every((r) => r.message.includes('Invalid token'))
          ? 'invalid-token'
          : undefined
  };
}

/** The message list a failed answer carries, as the fixture shape. */
function resMessages(res: GqlResult<unknown>): Array<{ message: string }> {
  if (res.ok === true) return [];
  const f = res as GqlFailure;
  return (f.messages ?? []).map((m) => {
    return { message: String(m) };
  });
}
