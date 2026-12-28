/**
 * AniList title variants for the library (the title-language option).
 *
 * A matched library entry can be shown in any of AniList's title languages
 * (Settings > Anime data > Title language). The variants are fetched once
 * per entry — in pages of VARIANT_BATCH ids, the same `id_in` shape
 * core/auto-shelves.ts uses for genres — and stored in the library row
 * (migration 33), so every later render is a display-time pick, never a
 * second network round.
 *
 * The fetch is best-effort by design: AniList down, offline, or an outage
 * leaves the rows exactly as they are (the stored words show) and the pass
 * runs again on a later render, because a failed batch stamps nothing. A
 * batch that SUCCEEDS without an id (removed, or hidden by the adult choice)
 * stamps that entry with nothing — there is no answer coming.
 */
import { libraryVariantCandidates, storeTitleVariants, type LibraryMedia } from '../../db/db';
import type { TitleVariants } from '../../shared/title-language';
import { gql, type AnilistDeps, type GqlResult } from './client';

/** AniList accepts 50 ids per Media(id_in:) call without complaint. */
export const VARIANT_BATCH = 50;

const VARIANTS_DOC = `query ($ids: [Int], $type: MediaType, $perPage: Int) {
  Page(page: 1, perPage: $perPage) {
    media(id_in: $ids, type: $type) { id title { romaji english native } }
  }
}`;

/** One entry's variants as AniList states them (trimmed strings or null). */
export interface TitleVariantRow {
  anilistId: number;
  romaji: string | null;
  english: string | null;
  native: string | null;
}

export type VariantFetch = (
  ids: number[],
  media: LibraryMedia,
  deps?: AnilistDeps
) => Promise<Map<number, TitleVariantRow> | null>;

function variantOf(raw: { romaji?: string | null; english?: string | null; native?: string | null } | null | undefined) {
  const s = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
  return {
    romaji: s(raw?.romaji),
    english: s(raw?.english),
    native: s(raw?.native)
  };
}

/** AniList title variants for up to VARIANT_BATCH ids, or null when AniList
 *  did not answer (the caller then stamps nothing and retries later). */
export const fetchTitleVariants: VariantFetch = async (ids, media, deps) => {
  if (ids.length === 0) return new Map();
  const res: GqlResult<{
    Page?: { media?: Array<{ id: number; title?: TitleVariants | null }> };
  }> = await gql(
    VARIANTS_DOC,
    {
      ids,
      type: media === 'manga' ? 'MANGA' : 'ANIME',
      perPage: VARIANT_BATCH
    },
    deps
  );
  if (!res.ok) return null;
  const out = new Map<number, TitleVariantRow>();
  for (const m of res.data.Page?.media ?? []) {
    const id = Number(m.id);
    if (!Number.isInteger(id)) continue;
    out.set(id, { anilistId: id, ...variantOf(m.title) });
  }
  return out;
};

export interface VariantBackfillResult {
  /** ids asked for (all pages). */
  asked: number;
  /** entries stored with a fetched variant set (may carry nulls). */
  stored: number;
  /** ids AniList did not return in a successful batch — stamped, not retried. */
  absent: number;
  /** batches AniList did not answer — left unstamped for a later render. */
  failedBatches: number;
}

/**
 * One backfill pass for one medium: every matched entry whose variants were
 * never fetched, in pages of VARIANT_BATCH. `fetchVariants` is injectable
 * (tests stub it the way core/auto-shelves.ts stubs the genre fetch).
 */
export async function backfillLibraryVariants(
  media: LibraryMedia,
  fetchVariants: VariantFetch = fetchTitleVariants,
  deps?: AnilistDeps
): Promise<VariantBackfillResult> {
  const candidates = libraryVariantCandidates(media);
  const byId = new Map<number, number>();
  for (const c of candidates) byId.set(c.anilistId, c.libraryId);
  const ids = [...byId.keys()];
  const result: VariantBackfillResult = {
    asked: ids.length,
    stored: 0,
    absent: 0,
    failedBatches: 0
  };
  for (let i = 0; i < ids.length; i += VARIANT_BATCH) {
    const batch = ids.slice(i, i + VARIANT_BATCH);
    const got = await fetchVariants(batch, media, deps);
    if (got === null) {
      result.failedBatches += 1;
      continue;
    }
    for (const id of batch) {
      const libraryId = byId.get(id);
      if (libraryId === undefined) continue;
      const row = got.get(id);
      if (row === undefined) {
        // The batch answered and this id is not in it: nothing more to ask.
        storeTitleVariants(libraryId, null);
        result.absent += 1;
        continue;
      }
      storeTitleVariants(libraryId, {
        romaji: row.romaji,
        english: row.english,
        native: row.native
      });
      result.stored += 1;
    }
  }
  return result;
}