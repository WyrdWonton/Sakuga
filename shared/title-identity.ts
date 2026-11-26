/**
 * AniList title identity and cross-source verification.
 *
 * Pure: no DOM, no network, no DB — unit-tested against the real payloads in
 * `tests/fixtures/resolve/` (captured by `tmp/resolve-mkfixtures.mjs`).
 *
 * The point of this module is that the release's two hard rules can be
 * falsified separately: "produce candidates" (name sets, breadth-first search
 * results) and "accept a candidate" (exact normalized identity + agreement
 * checks). A similarity threshold alone cannot prove either half, so
 * acceptance is exact against the card's own name keys, and similarity is only
 * ever used to *order* what the caller should do next.
 *
 * Every decoration form handled below is one that was measured on the
 * installed sources: `Attack on Titan 2nd Season`,
 * `Attack on Titan 3rd Season: Part II` (animeheaven), `Attack on Titan Season
 * 2`, `Attack on Titan Final Season Part 2` (anikoto/reanime). Nothing here is
 * a guessed site behaviour.
 */
import { normalizeTitle } from './match';

/**
 * A unicode-aware name key. `shared/match.ts`'s `normalizeTitle` keeps only a-z
 * and 0-9 (it was written for latin cross-source grouping), so a native title
 * such as `進巨の巨人` or a fullwidth `Season ２` collapses to nothing there.
 * Keying is what this module compares, so it keys on letters and numbers of any
 * script, with NFKC folding the fullwidth forms. The two normalizations are
 * deliberately different and neither is shared with the other's callers.
 */
export function nameKey(name: unknown): string {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The subset of an AniList `Media` card this module reads (see
 *   `core/anilist/types.ts` for the full wire shape). */
export interface AniCard {
  id: number;
  title?: { romaji?: string | null; english?: string | null; native?: string | null } | null;
  synonyms?: string[] | null;
  format?: string | null;
  episodes?: number | null;
  seasonYear?: number | null;
  relations?: { edges?: { relationType?: string | null; node?: AniCard | null }[] | null } | null;
}

/** What a source says about one title. `getDetails` fields are optional because
 *  the Extension API does not require them; measured today: no installed source
 *  states a year or a format on `search()` results, and only some state an
 *  episode count. A rule whose input is always null stays in place so that
 *  adding the field later turns it on without touching any rule. */
export interface SourceCandidate {
  sourceId: string;
  animeId: string;
  title: string;
  yearKnown?: number | null;
  episodeCountKnown?: number | null;
  formatKnown?: string | null;
}

export type VerifyVerdict = 'match' | 'reject';
export type RejectReason = 'title' | 'season' | 'format';

export interface VerifyResult {
  verdict: VerifyVerdict;
  reason?: RejectReason;
  /** 1 = several independent facts agree; lower = fewer facts agreed. */
  confidence: number;
  notes?: string[];
  /** reason 'season': the AniList title in the franchise the row is named as */
  siblingId?: number;
}

/** ------------------------------------------------------------------ *
 * Name sets (R1's input)
 * ------------------------------------------------------------------ */

/**
 * The names an AniList card goes by, in the order the resolver should try them:
 * romaji, english, native, then the remaining synonyms shortest-first. 1a
 * measured the main *Attack on Titan* card carrying 18 names; the three primary
 * ones already reach every copy every installed source has, and the long
 * foreign-script spellings return unrelated rows on anikoto — so the resolver's
 * cap (≤ 6) drops the widening names last.
 */
export function nameSetOf(card: AniCard): string[] {
  const primary: string[] = [];
  const widening: string[] = [];
  const seen = new Set<string>();
  const push = (name: unknown) => {
    if (typeof name !== 'string') return;
    const key = nameKey(name);
    if (!key || seen.has(key)) return;
    seen.add(key);
    (primary.length < 3 ? primary : widening).push(name.trim());
  };
  push(card.title?.romaji);
  push(card.title?.english);
  push(card.title?.native);
  for (const s of Array.isArray(card.synonyms) ? card.synonyms : []) push(s);
  widening.sort((a, b) => (a.length - b.length) || nameKey(a).localeCompare(nameKey(b)));
  return [...primary, ...widening];
}

/**
 * The other names a ALREADY-SHOWN title goes by, when the typed text is one
 * of them. This is the second half of the alt-title rule:
 * the provider answers nothing for some spellings (measured today: 'Atak
 * Tytanów' and 'Ataque dos Titãs' answer 0 rows), and there is no card on the
 * page to read names from — but the page the user was just looking at has the
 * title and its `altTitles`, so the names come from there. Only a name-set
 * match counts: the typed text must be one of a shown title's names, which is
 * what keeps a fresh, unrelated search from searching anything extra.
 *
 * `limit` caps the names, and the order is the one `nameSetOf` uses — the
 * provider declares the primary names first (`AnimeMeta.title` then
 * `altTitles`, which `altTitlesAnilist` builds in that same order), and the
 * widening synonyms are the ones that answer unrelated rows, so a capped
 * choice is the same choice every time and prefers the primary names.
 */
export function altNamesForShown(rows: unknown[], asked: string, limit: number): string[] {
  const typed = nameKey(asked);
  if (typed === '') return [];
  for (const row of rows) {
    const meta = row as { title?: unknown; altTitles?: unknown };
    const names: string[] = [];
    const own = [meta?.title, ...(Array.isArray(meta?.altTitles) ? (meta.altTitles as unknown[]) : [])];
    let hit = false;
    for (const n of own) {
      const name = String(n ?? '').trim();
      if (name === '') continue;
      if (nameKey(name) === typed) hit = true;
      else if (!names.includes(name)) names.push(name);
    }
    if (!hit) continue;
    return names.slice(0, Math.max(0, limit));
  }
  return [];
}

/** ------------------------------------------------------------------ *
 * Keys: what a title is allowed to equal
 * ------------------------------------------------------------------ */

const ORDINAL_DIGIT = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];
const WORD_ORDINAL: Record<string, string> = {
  first: '1',
  second: '2',
  third: '3',
  fourth: '4',
  fifth: '5',
  sixth: '6',
  seventh: '7',
  eighth: '8',
  ninth: '9',
  tenth: '10'
};
const ROMAN_DIGIT: Record<string, string> = {
  i: '1',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6'
};

/**
 * Canonical season/part text: ordinals become digits, and a digit next to
 * `season`/`part` is always written after the word, so `2nd Season`,
 * `Season 2` and `Season 2 (TV Series)`-style noise collapse to one key.
 * Only numbers adjacent to those words are moved, so an unrelated number in a
 * title ("Kaiou 3") is never turned into a season marker.
 */
export function canonicalSeasonText(key: string): string {
  const ordinals = key.replace(
    new RegExp('(?:\\b' + ORDINAL_DIGIT.join('|') + ')', 'g'),
    (m) => ' ' + m.replace(/[^0-9]/g, '') + ' '
  );
  const words = Object.entries(WORD_ORDINAL).reduce(
    (acc, [word, digit]) => acc.replace(new RegExp('\\b' + word + '\\b', 'g'), ' ' + digit + ' '),
    ordinals
  );
  // One pass over tokens, both word orders handled, so a digit can only be moved
  // once: `3rd Season: Part II` -> `season 3 part 2`, `2 Season` -> `season 2`.
  const out: string[] = [];
  const seq = words.trim().split(/\s+/);
  for (let i = 0; i < seq.length; i++) {
    const t = seq[i];
    const next = seq[i + 1] ?? '';
    if ((t === 'season' || t === 'part') && ROMAN_DIGIT[next] !== undefined) {
      out.push(t + ' ' + ROMAN_DIGIT[next]);
      i++;
      continue;
    }
    if (/^\d+$/.test(t) && (next === 'season' || next === 'part')) {
      out.push(next + ' ' + t);
      i++;
      continue;
    }
    if ((t === 'season' || t === 'part') && /^\d+$/.test(next)) {
      out.push(t + ' ' + next);
      i++;
      continue;
    }
    out.push(t);
  }
  return out.join(' ');
}

/**
 * Every key a title may be compared by: the plain normalized title plus its
 * canonical season/part form. Nothing fuzzy here — this returns the forms, the
 * caller decides whether any of them is in the card's set.
 */
export function titleKeys(title: string): string[] {
  const raw = nameKey(title);
  if (!raw) return [];
  const canon = canonicalSeasonText(raw);
  return [...new Set([raw, canon].filter((k) => k !== ''))];
}

/** Keys of an AniList title (its own names). */
export function cardKeys(card: AniCard): Set<string> {
  const out = new Set<string>();
  for (const name of nameSetOf(card)) {
    for (const k of titleKeys(name)) out.add(k);
  }
  return out;
}

/** ------------------------------------------------------------------ *
 * Candidates: R1's union, then R2's verification
 * ------------------------------------------------------------------ */

/**
 * Union of per-name search results, deduplicated by `(sourceId, animeId)`, in
 * name-searched order. Pure — fetching is the resolver's job; "no row a source
 * returned is lost on the way here" is this function's job, and the test says
 * so with a real multi-name fixture.
 */
export function unionCandidates(resultsPerName: { name: string; candidates: SourceCandidate[] }[]): SourceCandidate[] {
  const byKey = new Map<string, SourceCandidate>();
  for (const r of resultsPerName) {
    for (const c of r.candidates ?? []) {
      if (!c || !c.sourceId || !c.animeId || !c.title) continue;
      const key = c.sourceId + '\u0000' + c.animeId;
      if (!byKey.has(key)) byKey.set(key, c);
    }
  }
  return [...byKey.values()];
}

/** Another AniList title in the same franchise whose own names contain this
 *  candidate title. Measured: the main card's `SEQUEL` edge points at the
 *  Season 2 card with its name set and episode count, so the site's `2nd
 *  Season` row can be identified as a *sibling*, not as a near miss. */
function siblingCardId(card: AniCard, candKeys: string[]): number | null {
  const own = cardKeys(card);
  if (candKeys.some((k) => own.has(k))) return null;
  for (const e of card.relations?.edges ?? []) {
    const node = e.node;
    if (!node || !node.id || node.id === card.id) continue;
    const keys = cardKeys(node);
    if (candKeys.some((k) => keys.has(k))) return node.id;
  }
  return null;
}

/**
 * Verify one candidate. Only three rejections exist, each with a named reason:
 * the title is not this title (`title`), it is another AniList title in the
 * franchise (`season`), or the formats genuinely contradict (`format`, only
 * when both sides state a format in a known family).
 *
 * Counts and years are deliberately **not** rejections — 1a measured anikoto
 * listing `Season 3` as one 22-episode row while AniList carries `Season 3`
 * (12) plus a separate `Season 3 Part 2` (10), and some sites state a dub year.
 * Rejecting on those would break R1 (no false empties). They lower confidence
 * and are recorded, and R3 handles the operational case (no episode N) later.
 */
export function verifyCandidate(card: AniCard, candidate: SourceCandidate): VerifyResult {
  const candKeys = titleKeys(candidate.title);
  const own = cardKeys(card);
  const direct = candKeys.some((k) => own.has(k));

  if (!direct) {
    const sib = siblingCardId(card, candKeys);
    if (sib !== null) return { verdict: 'reject', reason: 'season', confidence: 0, siblingId: sib };
    return { verdict: 'reject', reason: 'title', confidence: 0 };
  }

  if (candidate.formatKnown && card.format) {
    const a = formatFamily(candidate.formatKnown);
    const b = formatFamily(card.format);
    if (a !== 'unknown' && b !== 'unknown' && a !== b) {
      return { verdict: 'reject', reason: 'format', confidence: 0 };
    }
  }

  const notes: string[] = [];
  // Base credit for the exact title match; every further agreement adds some,
  // so a match never depends on one strong signal and never reaches 1 without a
  // second independent fact.
  let confidence = 0.5;
  if (candidate.episodeCountKnown && card.episodes) {
    const parts = partsTotal(card);
    if (candidate.episodeCountKnown === card.episodes) {
      confidence += 0.4;
    } else if (parts !== null && candidate.episodeCountKnown === parts) {
      notes.push('merged-parts');
      confidence += 0.3;
    } else {
      notes.push('count-mismatch');
      confidence += 0.1;
    }
  }
  if (candidate.yearKnown && card.seasonYear) {
    if (candidate.yearKnown === card.seasonYear) {
      confidence += 0.3;
    } else {
      notes.push('year-mismatch');
    }
  }
  return {
    verdict: 'match',
    confidence: Math.min(1, Number(confidence)),
    ...(notes.length ? { notes } : {})
  };
}

/** The card's episodes plus the episodes of its `Part N` siblings (measured:
 *  anikoto's single 22-episode `Season 3` row = 12 + 10), or null when the
 *  card carries no parts. */
export function partsTotal(card: AniCard): number | null {
  const own = typeof card.episodes === 'number' && card.episodes > 0 ? card.episodes : null;
  if (!own) return null;
  const ownKeys = cardKeys(card);
  let total = own;
  let found = false;
  for (const e of card.relations?.edges ?? []) {
    const node = e.node;
    if (!node || !node.id || node.id === card.id) continue;
    if (typeof node.episodes !== 'number' || node.episodes <= 0) continue;
    // A part sibling is named "<card name> part <n>" — a season sibling is not.
    const nodeKeys = [...cardKeys(node)];
    const isPart = nodeKeys.some((k) => /\bpart \d+\b/.test(k) && [...ownKeys].some((ok) => k === ok || k.startsWith(ok + ' part')));
    if (!isPart) continue;
    total += node.episodes;
    found = true;
  }
  return found ? total : null;
}

/**
 * Choose among verified candidates. Two source rows that both match with equal
 * confidence are **ambiguous** — the UI offers a chooser and picks nothing.
 * A winner is decided only by a strictly higher confidence (more independent
 * agreements), never by extension order or list order.
 */
export function chooseCandidate(results: VerifyResult[]): {
  verdict: 'pick' | 'ambiguous' | 'none';
  index?: number;
  indexes?: number[];
} {
  const accepted = results
    .map((r, i) => ({ c: r.confidence, i }))
    .filter((x) => results[x.i].verdict === 'match')
    .sort((a, b) => b.c - a.c);
  if (accepted.length === 0) return { verdict: 'none' };
  const best = accepted[0].c;
  const tied = accepted.filter((x) => x.c === best).map((x) => x.i);
  if (tied.length > 1) return { verdict: 'ambiguous', indexes: tied };
  return { verdict: 'pick', index: accepted[0].i };
}

function formatFamily(f: string): string {
  const x = (f || '').toUpperCase();
  if (x === 'TV' || x === 'TV_SHORT' || x === 'ONA') return 'series';
  if (x === 'MOVIE') return 'movie';
  if (x === 'SPECIAL') return 'special';
  if (x === 'OVA' || x === 'OVA' || x === 'OVN') return 'short';
  if (x === 'MUSIC') return 'music';
  return 'unknown';
}

/** ------------------------------------------------------------------ *
 * Episodes
 * ------------------------------------------------------------------ */

export interface SourceEpisode {
  number: number;
  id: string;
  title?: string;
}

/**
 * AniList episode number → the source's episode id. `'number'` is returned only
 * for a list that really is 1..N in order, which is the Extension API's
 * contract. Any deviation maps by position and **records** that it did (1a
 * measured a real one: 25 rows numbered `[1..7, 9..26]`); the caller must not
 * auto-continue a position-mapped title without re-checking. A number past the
 * end of the list has no episode — never a neighbour.
 */
export function episodeNumberMap(
  cardEpisodes: number | null,
  episodes: SourceEpisode[]
): {
  mapping: 'number' | 'position';
  note?: string;
  known: number;
  at: (n: number) => string | null;
} {
  const list = Array.isArray(episodes) ? episodes.filter((e) => e && e.id) : [];
  const strict = list.length > 0 && list.every((e, i) => Number(e.number) === i + 1);
  if (strict) {
    return {
      mapping: 'number',
      known: list.length,
      at: (n: number) => (n >= 1 && n <= list.length ? list[n - 1].id : null)
    };
  }
  const off = list.filter((e, i) => Number(e.number) !== i + 1).length;
  return {
    mapping: 'position',
    note: list.length === 0 ? 'no-episodes' : off > 0 ? `numbers-not-1..n(${off})` : 'unnumbered',
    known: list.length,
    at: (n: number) => (n >= 1 && n <= list.length ? list[n - 1].id : null)
  };
}

/**
 * The franchise name a title starts with ("Mushoku Tensei: Jobless
 * Reincarnation Cour 2" -> "Mushoku Tensei"): the text before a subtitle colon,
 * else the title without its season / part / cour marker. Some sites name a
 * season differently from AniList, and searching the base name is what finds
 * their row; the exact-name rule still decides what matches.
 */
export function baseNameOf(title: string): string {
  const t = String(title ?? '').trim();
  const colon = t.split(/\s*[:：]\s*/)[0];
  if (colon.length >= 3 && colon.length < t.length) return colon;
  const stripped = t
    .replace(/\s*[-–(]?\s*(?:\d+(?:st|nd|rd|th)\s+season|season\s+\w+|part\s+\w+|cour\s+\w+|\b(?:ii|iii|iv|2|3|4)\b)\s*\)?\s*$/i, '')
    .trim();
  return stripped.length >= 3 && stripped !== t ? stripped : '';
}

/** Keys of a card's main titles only (romaji, English, native), not its synonyms. */
function mainKeys(card: AniCard): Set<string> {
  const out = new Set<string>();
  for (const n of [card.title?.romaji, card.title?.english, card.title?.native]) {
    if (typeof n === 'string') for (const k of titleKeys(n)) out.add(k);
  }
  return out;
}

/**
 * Rows a site names as another season that another row on the same site
 * already is. Measured: a site lists AniList's "Part 2" as "<title> 2nd Season"
 * and the real season 2 separately as "<title> II: ...". AniList gives season
 * 2 "2nd Season" only as a synonym, so the first row is rejected as season 2
 * although the second row carries season 2's own title. A row qualifies when
 * it matches the sibling only through a synonym and another row matches the
 * sibling's main title; the caller then requires the episode count to agree.
 */
export function unclaimedSeasonRows(card: AniCard, titles: string[], verdicts: VerifyResult[]): number[] {
  const nodes = new Map<number, AniCard>();
  for (const e of card.relations?.edges ?? []) if (e.node?.id && e.node.id !== card.id) nodes.set(e.node.id, e.node);
  const keysOf = titles.map((t) => titleKeys(t));
  const out: number[] = [];
  for (let i = 0; i < verdicts.length; i++) {
    const v = verdicts[i];
    if (v.verdict !== 'reject' || v.reason !== 'season' || v.siblingId === undefined) continue;
    const node = nodes.get(v.siblingId);
    if (!node) continue;
    const main = mainKeys(node);
    if (keysOf[i].some((k) => main.has(k))) continue; // it is the sibling by its own title
    const other = keysOf.some((ks, j) => j !== i && ks.some((k) => main.has(k)));
    if (other) out.push(i);
  }
  return out;
}
