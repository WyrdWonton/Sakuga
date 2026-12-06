/**
 * Title aliases: an AniList title → the source rows that
 * carry it, with the evidence kept next to every choice.
 *
 * A library entry IS an AniList title (db/db.ts, migration 24). What makes it
 * playable is the list of ALIASES recorded here — one extension row per source
 * that carries the title. The only thing this app may guess is which extension
 * row corresponds to which title, so the resolver keeps what it saw (how sure
 * it was, and how a row's own episodes line up with the title's) and the UI
 * shows that instead of a conclusion.
 *
 * The caps and rules are the measurements of (`tests/fixtures/resolve/
 * README.md`):
 *   - 164 extension searches over 47 shows averaged 63 ms (max 428 ms): a few
 *     name queries per source is affordable, one per installed source is not.
 *   - searching the PRIMARY name first found 18/20 season-split shows that
 *     searching only the season name missed, and an alternate name alone added
 *     none — so the primary name goes first and the first name that answers
 *     ends the loop.
 *   - a real source (anikoto's giant-gorg-eligf) numbers rows [1..7, 9..26]:
 *     a gap and an extra, so episode-number matching cannot be the only rule.
 *     `episodeNumberMap` maps such a list by position and records that it did.
 *   - another source lists one 22-episode "Season 3" where AniList splits
 *     12+10 — so a row count never rejects a title.
 *
 * A source that fails is reported and skipped: nothing here throws, because an
 * extension that fails must not remove the sources that answered.
 */
import {
  AniCard,
  SourceCandidate,
  VerifyResult,
  nameSetOf,
  verifyCandidate,
  baseNameOf,
  unclaimedSeasonRows,
  chooseCandidate,
  episodeNumberMap
} from '../shared/title-identity';
import {
  attachAlias,
  libraryRowByAnilist,
  listAliases,
  markTitleResolved,
  titleResolvedAt
} from '../db/db';
import type { AliasRow } from '../db/db';
import {
  AliasInfo,
  AliasStats,
  SourcesFindResult
} from '../shared/ipc';
import {
  AnimeEntry,
  AnimeExtension,
  ExtensionError,
  Result,
  isExtensionError
} from '../shared/extension-api';
import {
  getDetail,
  getRelations,
  type MediaRef
} from './anilist/discover';
import { searchAnimeMeta } from './anilist/search';
import type { AnilistDeps } from './anilist/client';
import type { AnimeMeta } from '../shared/mal';
import type { AnimeRelationEntry } from '../shared/ipc';

/** Search caps. Grounded by see the header for the measurements. */
export const NAME_QUERIES_MAX = 6;
/**
 * 6 (was 3). The sources are searched in parallel, so another source
 * costs no waiting; the cap of 3 dated from when three sources were built in
 * and silently left a fourth (bundled or installed from a URL) out of every
 * title page.
 */
export const SOURCES_MAX = 6;
/** related anime whose names are read (each is one cached AniList lookup) */
export const RELATED_MAX = 6;
/** Rows kept per name query; past this the source's own limit decides. */
export const SEARCH_ROWS_MAX = 24;

/** What the caller knows about the title. */
export interface TitleLook {
  anilistId: number;
  /** What the user typed, or what the title page shows. Tried FIRST. */
  title: string;
  /** Extra names to try after the primary one. AniList's own synonyms are
   *  added by this module; these are the caller's words (a search box). */
  altTitles?: string[];
  /** Which season/part of a multi-part title this is ('' = the title itself).
   *  The sibling cards that make a season answerable come from AniList's
   *  relations — the app does not read "Season 2" out of a string. */
  season?: string;
}

export interface AliasRequest {
  look: TitleLook;
  /** The library entry to attach the answer under, when one exists. */
  libraryId?: number | null;
  /** The episode the player wants — the answer is ordered by this. */
  episodeNumber?: number | null;
  /** Ignore what was already recorded and ask the sources again. */
  refresh?: boolean;
  /** Injectable AniList transport (the shared stub, or a live caller's own). */
  deps?: AnilistDeps;
  /** The enabled extensions to ask. This module never decides what is enabled. */
  sources: AnimeExtension[];
  /** Hears each row as soon as its source is done (the title page draws it). */
  onAlias?: (alias: AliasInfo) => void;
}

/** The answer, in the shapes the bridge and the UI speak (shared/ipc.ts). */
export interface AliasFind extends SourcesFindResult {}

/** One source row that failed, and what it said. */
interface AliasFailure {
  sourceId: string;
  message: string;
}

/**
 * The AniList card for a title — its names, its format, its episode count and
 * its sibling cards (prequel/sequel/…) — the input to the verification rules.
 * The siblings matter because that is where another source's spelling of the
 * same show comes from: measured, the SEQUEL edge of one card carries its own
 * title, and sources spell that sibling differently (`Attack on Titan 2nd
 * Season` vs `Season 2`).
 */
export async function titleCardOf(
  anilistId: number,
  deps: AnilistDeps = {}
): Promise<{ card: AniCard; meta: AnimeMeta | null }> {
  const ref: MediaRef = { anilistId };
  const [detail, relations] = await Promise.all([
    getDetail(ref, deps),
    getRelations(ref, deps)
  ]);
  if (!detail) {
    return { card: { id: anilistId }, meta: null };
  }
  // the related anime (prequel, sequel, side stories) with their own names:
  // a site row named as one of them is that title, not this one. The
  // relations answer carries their names, format and length, so this costs no
  // lookup per related title (it used to cost one each, and AniList allows 20
  // requests a minute for the whole app).
  const related = relations.filter((r) => r.media !== 'manga' && Number(r.anilistId) > 0 && Number(r.anilistId) !== anilistId).slice(0, RELATED_MAX);
  const nodes = await Promise.all(
    related.map(async (r) => {
      if (Array.isArray(r.altTitles)) {
        const node: AniCard = {
          id: Number(r.anilistId),
          title: { romaji: r.title },
          synonyms: r.altTitles,
          ...(r.mediaType ? { format: r.mediaType } : {}),
          ...(Number(r.episodes) > 0 ? { episodes: Number(r.episodes) } : {})
        };
        return { relationType: r.relation, node };
      }
      // an answer cached before relations carried names
      const d = await getDetail({ anilistId: Number(r.anilistId) }, deps).catch(() => null);
      const node: AniCard = d
        ? { id: Number(r.anilistId), title: { romaji: d.title }, synonyms: d.altTitles, format: d.mediaType, episodes: d.episodes }
        : { id: Number(r.anilistId), title: { romaji: r.title } };
      return { relationType: r.relation, node };
    })
  );
  const card: AniCard = {
    id: anilistId,
    title: { romaji: detail.title },
    synonyms: detail.altTitles,
    format: detail.mediaType,
    episodes: detail.episodes,
    seasonYear: detail.year,
    relations: { edges: nodes }
  };
  return { card, meta: detail };
}

type NameAnswer = { rows: AnimeEntry[]; error: string | null };
type NameSearch = (ext: AnimeExtension, name: string) => Promise<NameAnswer>;

/** Ask one source for one name. Never throws; a failed source is reported. */
async function searchOneName(
  ext: AnimeExtension,
  name: string
): Promise<NameAnswer> {
  let got: Result<AnimeEntry[]>;
  try {
    got = await ext.search(name, 1);
  } catch (e) {
    return { rows: [], error: e instanceof Error ? e.message : String(e) };
  }
  if (isExtensionError(got)) {
    return { rows: [], error: String((got as ExtensionError).message) };
  }
  const rows = Array.isArray(got) ? (got as AnimeEntry[]) : [];
  const kept: AnimeEntry[] = [];
  for (const row of rows.slice(0, SEARCH_ROWS_MAX)) {
    if (row && typeof row.id === 'string' && row.id !== '') kept.push(row);
  }
  return { rows: kept, error: null };
}

/** One answer per source and name for the length of one request, so a search
 *  started early (before the AniList card arrives) is not asked twice. */
function nameSearchMemo(): NameSearch {
  const memo = new Map<string, Promise<NameAnswer>>();
  return (ext, name) => {
    const key = ext.metadata.id + '\u0000' + name.trim().toLowerCase().replace(/\s+/g, ' ');
    let hit = memo.get(key);
    if (!hit) {
      hit = searchOneName(ext, name);
      memo.set(key, hit);
    }
    return hit;
  };
}

/** Search one source for a title: primary name first, stop at the first hit. */
async function searchOneSource(
  ext: AnimeExtension,
  names: string[],
  matches: (title: string) => boolean = () => true,
  extraNames: string[] = [],
  search: NameSearch = searchOneName
): Promise<{
  candidates: Array<SourceCandidate & { cover: string }>;
  nameSearches: number;
  failures: AliasFailure[];
}> {
  const sourceId = ext.metadata.id;
  const candidates: Array<SourceCandidate & { cover: string }> = [];
  const failures: AliasFailure[] = [];
  let nameSearches = 0;
  const seen = new Set<string>();
  let answeredWithoutMatch = 0;
  const regular = names.slice(0, NAME_QUERIES_MAX);
  // the names in order, then the base names (searched only when no name found
  // a row that matches: a site may name the title differently)
  for (const [i, name] of [...regular, ...extraNames].entries()) {
    // two names answered with other titles only: the remaining spellings buy
    // noise, so go straight to the base names
    if (i < regular.length && answeredWithoutMatch >= 2) continue;
    nameSearches++;
    const got = await search(ext, name);
    if (got.error !== null) {
      // a source that fails fails for every name: report it once, ask no more
      failures.push({ sourceId, message: got.error });
      break;
    }
    if (got.rows.length === 0) continue;
    for (const row of got.rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      candidates.push({
        sourceId,
        animeId: row.id,
        title: row.title,
        cover: row.cover
      });
    }
    // a later name adds rows for the same show only when the earlier ones
    // missed it: stop at the first name that found a matching row
    if (got.rows.some((r) => matches(r.title))) break;
    answeredWithoutMatch++;
  }
  return { candidates, nameSearches, failures };
}

/**
 * Does this source row carry the requested episode, and do its rows line up
 * with the title's by number or by order? `episodeNumberMap` is the rule, and
 * the reason it exists (a real list numbered [1..7, 9..26]) is in that module.
 */
async function mappingFor(
  ext: AnimeExtension,
  animeId: string,
  episodeNumber: number | null | undefined
): Promise<{ mapping: 'number' | 'position'; hasRequestedEpisode: boolean }> {
  const want = Number(episodeNumber ?? 0);
  if (!(want > 0)) return { mapping: 'number', hasRequestedEpisode: false };
  const got = await ext.getEpisodes(animeId);
  if (isExtensionError(got)) return { mapping: 'number', hasRequestedEpisode: false };
  const list = (got as unknown[])
    .map((raw) => {
      const e = raw as { number?: unknown; id?: unknown };
      return { number: Number(e.number ?? 0), id: String(e.id ?? '') };
    })
    .filter((e) => e.id !== '');
  const map = episodeNumberMap(null, list);
  return {
    mapping: map.mapping,
    hasRequestedEpisode: map.at(want) !== null
  };
}

/** An alias that was already recorded, read back with its evidence. Exported
 * so the IPC layer answers with the same shape the resolver produces. */
export function recordedAlias(a: AliasRow): AliasInfo {
  return {
    sourceId: a.sourceId,
    animeId: a.animeId,
    title: a.title,
    cover: a.cover,
    verdict: a.verdict,
    confidence: a.confidence,
    mapping: a.mapping,
    notes: a.notes,
    at: a.at,
    hasRequestedEpisode: false
  };
}

/**
 * The answer for one title. The library entry, if there is one, is found by the
 * AniList id — never by a title.
 */
export async function findTitleAliases(
  req: AliasRequest,
  started = Date.now()
): Promise<AliasFind> {
  const stats: AliasStats = {
    nameSearches: 0,
    sourcesTried: 0,
    candidates: 0,
    cached: false,
    seconds: 0,
    errors: []
  };
  const look = req.look;
  const anilistId = Number(look.anilistId);
  if (!(anilistId > 0)) {
    return { aliases: [], needsChoice: [], libraryId: null, stats };
  }

  // The entry this title is, whether or not the caller asked for a new search:
  // `refresh` skips reusing a recorded answer, it does not un-name the title.
  const entry = libraryRowByAnilist(anilistId);
  if (entry && !req.refresh && titleResolvedAt(entry.id) !== null) {
    // The question was already asked for this entry: the recorded rows ARE the
    // answer, and re-showing them asks nothing of any source.
    const owned = listAliases(entry.id);
    stats.cached = true;
    stats.seconds = (Date.now() - started) / 1000;
    return {
      aliases: owned.map(recordedAlias),
      needsChoice: owned
        .filter((a) => a.verdict === 'ambiguous')
        .map(recordedAlias),
      libraryId: entry.id,
      stats
    };
  }

  const sources = req.sources.slice(0, SOURCES_MAX);
  // A title that is not in the library has nowhere to record its answer, so
  // the answer is kept for a while in memory: going back to a title page, or
  // opening it again from another list, asks no source twice.
  const memoKey = answerKey(anilistId, req.episodeNumber, sources);
  if (!entry && !req.refresh) {
    const kept = answerMemo.get(memoKey);
    if (kept && Date.now() - kept.at < ANSWER_MEMO_MS) {
      return { ...kept.answer, stats: { ...kept.answer.stats, cached: true, seconds: (Date.now() - started) / 1000 } };
    }
  }

  // The name the caller shows is searched first on every source anyway, so
  // those searches start now, while AniList answers with the title's other
  // names and its related titles. Nothing is decided before the card is in:
  // every row is still verified against it.
  const search = nameSearchMemo();
  const shown = String(look.title ?? '').trim();
  if (shown) for (const ext of sources) void search(ext, shown);

  const found = await titleCardOf(anilistId, req.deps ?? {});
  const names: string[] = [];
  const seen = new Set<string>();
  const pushName = (value: unknown) => {
    const t = String(value ?? '').trim();
    if (t === '') return;
    const key = t.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) return;
    seen.add(key);
    names.push(t);
  };
  // The typed/shown title first (1a: it alone covers 18/20 of the season
  // cases), then AniList's own names, then the caller's words.
  pushName(look.title);
  for (const n of nameSetOf(found.card)) pushName(n);
  for (const n of Array.isArray(look.altTitles) ? look.altTitles : []) pushName(n);

  // The sources run the way the Browse search already does (core/ipc.ts,
  // browse:search): one call per source, a failing source affecting only
  // itself. The cap (SOURCES_MAX) only bounds a long list of installed
  // extensions; the calls run in parallel.
  stats.sourcesTried = sources.length;
  const card = found.card;
  const baseNames = [...new Set(nameSetOf(card).slice(0, 3).map(baseNameOf).filter((n) => n && !seen.has(n.toLowerCase())))].slice(0, 2);
  const matchesCard = (title: string): boolean => verifyCandidate(card, { sourceId: '', animeId: '', title }).verdict === 'match';
  const aliases: AliasInfo[] = [];
  const needsChoice: AliasInfo[] = [];
  // Each source is searched, verified and recorded on its own, so a slow site
  // holds up only its own row: the caller hears of every row the moment its
  // source is done (`onAlias`), and the whole answer when the last one is.
  const settle = async (ext: AnimeExtension): Promise<void> => {
    const one = await searchOneSource(ext, names, matchesCard, baseNames, search);
    stats.nameSearches += one.nameSearches;
    stats.errors.push(...one.failures);
    const rows: Array<SourceCandidate & { cover: string }> = [];
    const verdicts: VerifyResult[] = [];
    for (const c of one.candidates) {
      rows.push(c);
      verdicts.push(verifyCandidate(card, { sourceId: c.sourceId, animeId: c.animeId, title: c.title }));
    }
    stats.candidates += verdicts.filter((v) => v.verdict === 'match').length;
    let pick = chooseCandidate(verdicts);
    if (pick.verdict === 'none') {
      // a row named as another season that another row on the site already
      // is: this title's when its episode count agrees
      const spare = unclaimedSeasonRows(card, rows.map((r) => r.title), verdicts);
      for (const i of spare) {
        if (!card.episodes) break;
        const eps = await Promise.resolve(ext.getEpisodes(rows[i].animeId)).catch(() => null);
        if (Array.isArray(eps) && eps.length === card.episodes) {
          verdicts[i] = { verdict: 'match', confidence: 0.4, notes: ['site-season-name'] };
          pick = { verdict: 'pick', index: i };
          break;
        }
      }
      if (pick.verdict === 'none') return;
    }
    const ambiguous = pick.verdict === 'ambiguous';
    const chosen = ambiguous ? (pick.indexes ?? []).slice(0, 1) : [pick.index ?? 0];
    for (const i of chosen) {
      const c = rows[i];
      const verified = verdicts[i];
      if (!c || !verified) continue;
      const map = await mappingFor(ext, c.animeId, req.episodeNumber).catch(() => ({ mapping: 'number' as const, hasRequestedEpisode: false }));
      const alias: AliasInfo = {
        sourceId: c.sourceId,
        animeId: c.animeId,
        title: c.title,
        cover: c.cover,
        verdict: ambiguous ? 'ambiguous' : 'auto',
        confidence: Number(verified.confidence),
        mapping: map.mapping,
        notes: Array.isArray(verified.notes) ? verified.notes : [],
        at: Date.now(),
        hasRequestedEpisode: map.hasRequestedEpisode
      };
      // Recording the answer is what makes the next run free.
      if (entry) {
        attachAlias(entry.id, alias.sourceId, alias.animeId, alias.title, alias.cover, alias.verdict, alias.confidence, alias.mapping, alias.notes);
      }
      aliases.push(alias);
      if (ambiguous) needsChoice.push(alias);
      try {
        req.onAlias?.(alias);
      } catch {
        // a listener that fails never changes the answer
      }
    }
  };
  await Promise.all(sources.map((ext) => settle(ext).catch((e: unknown) => {
    stats.errors.push({ sourceId: ext.metadata.id, message: e instanceof Error ? e.message : String(e) });
  })));
  // the same order whichever source answered first
  const order = new Map(sources.map((e, i) => [e.metadata.id, i]));
  aliases.sort((x, y) => (order.get(x.sourceId) ?? 0) - (order.get(y.sourceId) ?? 0));
  needsChoice.sort((x, y) => (order.get(x.sourceId) ?? 0) - (order.get(y.sourceId) ?? 0));
  stats.errors.sort((x, y) => (order.get(x.sourceId) ?? 0) - (order.get(y.sourceId) ?? 0));

  if (entry) {
    // Say the question was asked, so a re-visit costs no searches.
    markTitleResolved(entry.id);
  }

  // the source that carries the episode you asked for comes first, then
  // the one the evidence was surest about. Choosing is the player's job; the
  // reason stays in the row.
  aliases.sort(
    (a, b) =>
      Number(b.hasRequestedEpisode) - Number(a.hasRequestedEpisode) ||
      Number(b.confidence) - Number(a.confidence)
  );
  stats.seconds = (Date.now() - started) / 1000;
  const answer: AliasFind = {
    aliases,
    needsChoice,
    libraryId: entry ? entry.id : null,
    stats
  };
  // only a complete answer is kept: a source that failed is asked again
  if (!entry && stats.errors.length === 0 && found.meta) {
    answerMemo.set(memoKey, { at: Date.now(), answer });
    if (answerMemo.size > ANSWER_MEMO_MAX) answerMemo.delete(answerMemo.keys().next().value as string);
  }
  return answer;
}

/** How long an answer for a title outside the library is reused. */
export const ANSWER_MEMO_MS = 30 * 60 * 1000;
const ANSWER_MEMO_MAX = 200;
const answerMemo = new Map<string, { at: number; answer: AliasFind }>();

function answerKey(anilistId: number, episodeNumber: number | null | undefined, sources: AnimeExtension[]): string {
  const ids = sources.map((e) => `${e.metadata.id}@${e.metadata.version ?? ''}`).sort().join(',');
  return `${anilistId}|${Number(episodeNumber ?? 0) || 0}|${ids}`;
}

/** Forget every kept answer (tests; a source installed or removed changes the
 *  key on its own). */
export function clearAnswerMemo(): void {
  answerMemo.clear();
}

/* ------------------------------------------------------------------ *
 * The reverse direction: a SOURCE row → the AniList title
 * it is.
 *
 * The user's own instruction: "the Search section is entirely AniList… take
 * the logic used there, you just have to reverse it". Reversing means asking
 * the provider with the row's OWN words and accepting only what the ACCEPT
 * rule accepts — `verifyCandidate`'s exact-name rule plus the agreement
 * checks, the rule that already refuses `Attack on Titan 2nd Season` for the
 * card of `Attack on Titan Season 2`. Nothing here is a similarity guess:
 * `chooseCandidate` decides between accepted cards by independent agreements,
 * and an ambiguous answer is REPORTED as ambiguous and kept as no identity —
 * the one-entry-per-title rule is that an unhonest match is refused, never guessed, so the
 * entry keeps its own source row and every page says it is unmatched.
 *
 * The bound is not decoration: "Add to library" is a click the user is waiting
 * on, and the shared AniList limiter can make a search wait ~25 s (measured
 * during the phone walks). An add that cannot name the title is still a
 * complete answer — the entry is added without an identity, the app says so,
 * and the title's own resolve path (`findTitleAliases`, the MAL review step,
 * or adding from the Search section) fills the identity when it can. A slow
 * provider must not make the click fail.
 * ------------------------------------------------------------------ */

/** How long an add waits for the provider before it stops asking. */
export const ROW_RESOLVE_MAX_MS = 8_000;
/** Cards taken from one provider page (the page itself is the Search cap). */
export const ROW_RESOLVE_CANDIDATES_MAX = 12;

export interface RowResolveRequest {
  sourceId: string;
  animeId: string;
  /** The row's own words — the only thing asked. */
  title: string;
  /** What the source says about the row, when it says anything (the same
   *   agreement facts `verifyCandidate` reads). */
  yearKnown?: number | null;
  episodeCountKnown?: number | null;
}

export interface RowResolveResult {
  /** What the reverse matching concluded, in the words the app can show. */
  verdict:
    | 'matched'
    | 'ambiguous'
    | 'unmatched'
    | 'provider-did-not-answer'
    | 'out-of-time';
  /** The title the entry gets (null = no identity, which is the answer). */
  anilistId: number | null;
  /** Cards the rule looked at. Kept for the log, never for a decision. */
  considered: number;
  ms: number;
}

/** Ask the provider within a bound. A provider that does not answer in time
 * is reported, and the caller's answer is the honest one it can already give.
 */
/** What one bounded provider search returned (the words of the answer are
 * `RowResolveResult`'s; this adds the raw rows and the two states that only
 * a search can be in). */
export interface RowSearchResult {
  verdict:
    | 'answered'
    | 'provider-did-not-answer'
    | 'out-of-time';
  anilistId: number | null;
  considered: number;
  ms: number;
  meta: AnimeMeta[];
}

async function searchWithinBound(
  title: string,
  deps: AnilistDeps,
  boundMs: number
): Promise<RowSearchResult> {
  const started = Date.now();
  const asked =
    searchAnimeMeta(title, deps)
      .then((m) =>
        ({
          verdict: m === null ? 'provider-did-not-answer' : 'answered',
          meta: Array.isArray(m) ? m : []
        }) as RowSearchResult)
      .catch(() =>
        ({
          verdict: 'provider-did-not-answer',
          meta: [] as AnimeMeta[]
        }) as RowSearchResult);
  const out = await Promise.race([
    asked,
    new Promise<RowSearchResult>(
      (finish) => {
        const timer = setTimeout(() => void finish({
          verdict: 'out-of-time',
          anilistId: null,
          considered: 0,
          ms: 0,
          meta: [] as AnimeMeta[]
        }), boundMs);
        void timer;
        return void finish;
      }
    )
  ]);
  return { ...out, ms: Number(out.ms) + (Date.now() - started) };
}

export async function resolveRowToAnilist(
  req: RowResolveRequest,
  deps: AnilistDeps = {},
  boundMs = ROW_RESOLVE_MAX_MS
): Promise<RowResolveResult> {
  const title = String(req.title ?? '').trim();
  if (title === '') {
    return { verdict: 'unmatched', anilistId: null, considered: 0, ms: 0 };
  }
  const asked = await searchWithinBound(title, deps, boundMs);
  if (asked.verdict !== 'answered') {
    return {
      verdict: asked.verdict,
      anilistId: null,
      considered: 0,
      ms: asked.ms
    };
  }
  // The card shape `verifyCandidate` reads, built from what the provider
  // returned. Only the fields the ACCEPT rule uses are carried; a card with
  // no id cannot name an entry, so it is not a candidate.
  const cards: AniCard[] = [];
  for (const e of asked.meta) {
    const id = Number(e.anilistId ?? 0);
    if (!(id > 0)) continue;
    cards.push({
      id,
      title: { romaji: String(e.title ?? '') },
      synonyms: Array.isArray(e.altTitles) ? e.altTitles : [],
      format: e.mediaType,
      episodes: e.episodes,
      seasonYear: e.year
    });
    if (cards.length >= ROW_RESOLVE_CANDIDATES_MAX) break;
  }
  if (cards.length === 0) {
    return {
      verdict: 'unmatched',
      anilistId: null,
      considered: 0,
      ms: asked.ms
    };
  }
  const verdicts: VerifyResult[] = cards.map((card) =>
    verifyCandidate(
      card,
      {
        sourceId: String(req.sourceId),
        animeId: String(req.animeId),
        title,
        yearKnown: req.yearKnown ?? null,
        episodeCountKnown: req.episodeCountKnown ?? null
      }
    )
  );
  const pick = chooseCandidate(verdicts);
  const ms = asked.ms;
  if (pick.verdict === 'pick' && pick.index !== undefined) {
    return {
      verdict: 'matched',
      anilistId: cards[pick.index].id,
      considered: cards.length,
      ms
    };
  }
  return {
    verdict: pick.verdict === 'ambiguous' ? 'ambiguous' : 'unmatched',
    anilistId: null,
    considered: cards.length,
    ms
  };
}
