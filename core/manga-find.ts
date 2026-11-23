/**
 * "Where to read": which manga source rows are this AniList title.
 *
 * The anime resolver's question, asked of the manga sources. Each loaded manga
 * source is searched with the title's names (the shown title first, then
 * AniList's other names, at most three searches per source, stopping at the
 * first answer). A row whose source STATES the AniList id (MangaDex links
 * every title it can) is a match. A row that states a different id is never
 * one. A row that states nothing matches only when its title is the same
 * words as one of the names (after the shared normalizer), and says so in its
 * notes, so the page can show the evidence.
 *
 * When the title is a manga entry in the library, the rows found by id are
 * recorded as its aliases (`source_map`), exactly as the anime resolver does,
 * so the same manga from two sources is one entry.
 */
import { getDb, attachAlias, listAliases, markTitleResolved } from '../db/db';
import { recordedAlias } from './title-aliases';
import { normalizeTitle } from '../shared/match';
import type { AliasInfo, SourcesFindResult } from '../shared/ipc';
import type { MangaPrefs } from '../shared/manga-api';
import type { LoadedMangaExtension } from './extensions/loader';

const MAX_NAMES = 3;
/** Rows per search whose details are read when the search names no ids. */
const DETAIL_CHECKS = 3;
const CACHE_MS = 30 * 60 * 1000;
const cache = new Map<string, { at: number; result: SourcesFindResult }>();

export interface MangaFindRequest {
  anilistId: number;
  /** The shown title first, then the other names AniList lists. */
  names: string[];
  sources: LoadedMangaExtension[];
  prefs: MangaPrefs;
  refresh?: boolean;
}

function mangaEntryId(anilistId: number): number | null {
  const r = getDb()
    .prepare("SELECT id FROM library WHERE anilist_id = ? AND media = 'manga'")
    .get(anilistId) as { id: number } | undefined;
  return r ? r.id : null;
}

function uniqueNames(names: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    const t = String(n ?? '').trim();
    const k = normalizeTitle(t);
    if (!t || !k || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

export function clearMangaFindCache(): void {
  cache.clear();
}

export async function findMangaRows(req: MangaFindRequest): Promise<SourcesFindResult> {
  const started = Date.now();
  const anilistId = Number(req.anilistId);
  const libraryId = anilistId > 0 ? mangaEntryId(anilistId) : null;
  const stats = { nameSearches: 0, sourcesTried: req.sources.length, candidates: 0, cached: false, seconds: 0, errors: [] as Array<{ sourceId: string; message: string }> };
  if (!(anilistId > 0)) return { aliases: [], needsChoice: [], libraryId, stats };

  const key = `${anilistId}|${req.sources.map((s) => s.metadata.id).join(',')}|${req.prefs.languages.join(',')}|${req.prefs.adult ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit && !req.refresh && Date.now() - hit.at < CACHE_MS) {
    return { ...hit.result, libraryId, stats: { ...hit.result.stats, cached: true } };
  }

  const names = uniqueNames(req.names).slice(0, MAX_NAMES);
  const wanted = new Set(names.map(normalizeTitle));
  const perSource = await Promise.all(
    req.sources.map(async (ext) => {
      const id = ext.metadata.id;
      const rows: AliasInfo[] = [];
      const seen = new Set<string>();
      for (const name of names) {
        stats.nameSearches += 1;
        const r = await ext.search(name, 1, req.prefs);
        if (!Array.isArray(r)) {
          stats.errors.push({ sourceId: id, message: r.message });
          break;
        }
        stats.candidates += r.length;
        // a source whose search rows name no AniList id (Atsumaru
        // states it only on the title) is asked for the top rows' details,
        // so its rows can still be matched by id rather than by words.
        if (r.length > 0 && r.every((e) => (e as { anilistId?: unknown }).anilistId == null)) {
          await Promise.all(
            r.slice(0, DETAIL_CHECKS).map(async (e) => {
              const d = await ext.getDetails(e.id, req.prefs);
              if (!Array.isArray(d) && !('error' in d && (d as { error?: unknown }).error)) {
                (e as { anilistId?: number | null }).anilistId = (d as { anilistId?: number | null }).anilistId ?? 0;
              }
            })
          );
        }
        for (const e of r) {
          if (!e || !e.id || seen.has(e.id)) continue;
          const stated = Number((e as { anilistId?: unknown }).anilistId ?? 0);
          if (stated > 0 && stated !== anilistId) continue;
          const byId = stated === anilistId;
          const byWords = !byId && stated === 0 && wanted.has(normalizeTitle(e.title));
          if (!byId && !byWords) continue;
          seen.add(e.id);
          rows.push({
            sourceId: id,
            animeId: e.id,
            title: e.title,
            cover: e.cover,
            verdict: 'auto',
            confidence: byId ? 1 : 0.7,
            mapping: 'number',
            notes: byId ? ['source-states-anilist-id'] : ['same-title-words'],
            at: Date.now(),
            hasRequestedEpisode: false
          });
        }
        // An id match is the answer; more names would only add noise.
        if (rows.some((x) => x.confidence === 1)) break;
      }
      // Rows found by id outrank rows found by words on the same source.
      if (rows.some((x) => x.confidence === 1)) return rows.filter((x) => x.confidence === 1);
      return rows.slice(0, 1);
    })
  );

  const aliases: AliasInfo[] = [];
  for (const rows of perSource) aliases.push(...rows);

  // Rows the user already chose for this entry stay listed (first), even when
  // a source did not return them this time.
  if (libraryId !== null) {
    for (const a of aliases) {
      if (a.confidence === 1) attachAlias(libraryId, a.sourceId, a.animeId, a.title, a.cover, 'auto', 1);
    }
    markTitleResolved(libraryId);
    const recorded = listAliases(libraryId).map(recordedAlias);
    for (const r of recorded.reverse()) {
      if (!aliases.some((a) => a.sourceId === r.sourceId && a.animeId === r.animeId)) aliases.unshift(r);
    }
  }

  stats.seconds = (Date.now() - started) / 1000;
  const result: SourcesFindResult = { aliases, needsChoice: [], libraryId, stats };
  if (stats.errors.length === 0) cache.set(key, { at: Date.now(), result });
  return result;
}
