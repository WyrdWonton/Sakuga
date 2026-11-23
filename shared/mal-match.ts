/**
 * MAL candidate scoring.
 *
 * Pure functions that rank MyAnimeList search results against a library
 * title. MAL treats every season/part as a SEPARATE entry, while sources
 * often label the same show "Season 2" / "Part 2" / "2nd Season" / "S2" —
 * so the season suffix is stripped from the query (and from candidate
 * titles) and the season number is used to disambiguate candidates
 * instead. Ambiguous cases come back as "uncertain" for the review
 * screen, never as a confident match.
 */
import type { MalAnime } from './mal';
import { titleSim } from './match';

/** "Season 2", "season second", "third season", "2nd Season", "Part 3", "S2", ... */
const SEASON_PATTERNS: RegExp[] = [
  /\bseason\s*([0-9]+|first|second|third)\b/i,
  /\b(first|second|third)\s+(?:season|part)\b/i,
  /\b([0-9]+)(?:st|nd|rd|th)\s+season\b/i,
  /\bpart\s*([0-9]+|first|second|third)\b/i,
  /\b([0-9]+)(?:st|nd|rd|th)\s+part\b/i,
  /\bs([0-9]{1,2})\b/i
];

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3 };

function toNum(w: string): number | null {
  const lw = w.toLowerCase();
  if (/^[0-9]+$/.test(lw)) return Number(lw);
  return ORDINALS[lw] ?? null;
}

/** Season/part number mentioned in `s` (1-based), or null. */
export function findSeason(s: string): number | null {
  for (const re of SEASON_PATTERNS) {
    const m = re.exec(s);
    if (m) {
      const n = toNum(m[1]);
      if (n !== null && n >= 1) return n;
    }
  }
  return null;
}

/**
 * Strip a trailing season/part suffix (and a trailing "(year)"
 * disambiguator) from a title. "Gintama Season 2 (2013)" → base "Gintama",
 * season 2. Titles without a suffix come back unchanged (trimmed).
 */
export function stripSeasonSuffix(
  title: string
): { base: string; season: number | null } {
  const season = findSeason(title);
  let base = title;
  if (season !== null) {
    for (const re of SEASON_PATTERNS) {
      const m = re.exec(title);
      if (m && toNum(m[1]) === season) {
        base = title.slice(0, m.index) + title.slice(m.index + m[0].length);
        break;
      }
    }
  }
  base = base.replace(/\s*\(\s*\d{4}\s*\)\s*$/, '');
  base = base
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:.,()]+/, '')
    .replace(/[\s\-–—:.,()]+$/, '')
    .trim();
  return { base, season };
}

/** Season number of a candidate entry (title first, then alt titles). */
export function candidateSeason(m: MalAnime): number | null {
  const t = findSeason(m.title);
  if (t !== null) return t;
  for (const alt of m.altTitles) {
    const n = findSeason(alt);
    if (n !== null) return n;
  }
  return null;
}

export interface MalScored {
  mal: MalAnime;
  /** Combined score in [0, 1]. */
  score: number;
  /** Title-only similarity in [0, 1]. */
  titleScore: number;
}

export interface MalMatchOpts {
  /** Known total episodes of the source entry, if any. */
  episodes?: number | null;
  /** Source media type, if known (the extensions don't expose one today). */
  mediaType?: string | null;
}

const MATCHED_MIN = 0.75;
const UNCERTAIN_MIN = 0.55;
const CLEAR_GAP = 0.08;
const SEASON_BONUS = 0.12;
const SEASON_MISMATCH_PENALTY = 0.3;
const SEASON_UNMARKED_PENALTY = 0.2;
const EP_MATCH_BONUS = 0.1;
const EP_MISMATCH_PENALTY = 0.15;
const TYPE_MATCH_BONUS = 0.05;
const TYPE_MISMATCH_PENALTY = 0.1;

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function maxSim(a: string, titles: string[]): number {
  let best = 0;
  for (const t of titles) {
    const s = titleSim(a, t);
    if (s > best) best = s;
  }
  return best;
}

/**
 * Rank `candidates` against a library title. Scores combine title
 * similarity (main title AND alt titles, with season suffixes stripped on
 * both sides), season agreement, episode-count agreement and media type.
 * Sorted best-first, deterministic tie-break on mal_id.
 */
export function scoreMalCandidates(
  queryTitle: string,
  candidates: MalAnime[],
  opts: MalMatchOpts = {}
): MalScored[] {
  const { base, season } = stripSeasonSuffix(queryTitle);
  const out: MalScored[] = [];
  for (const mal of candidates) {
    const cTitles = [mal.title, ...mal.altTitles];
    const cBases = cTitles.map((t) => stripSeasonSuffix(t).base);
    const titleScore = Math.max(maxSim(base, cTitles), maxSim(base, cBases));
    let score = titleScore;
    const cSeason = candidateSeason(mal);
    if (season !== null) {
      if (cSeason === season) score += SEASON_BONUS;
      else if (cSeason !== null) score -= SEASON_MISMATCH_PENALTY;
      else score -= SEASON_UNMARKED_PENALTY;
    } else if (cSeason !== null) {
      // Query has no season; a season-marked candidate may be a different
      // season of the same series — mild penalty, the gap rule decides.
      score -= SEASON_UNMARKED_PENALTY * 0.5;
    }
    if (opts.episodes != null && mal.episodes != null) {
      score +=
        opts.episodes === mal.episodes ? EP_MATCH_BONUS : -EP_MISMATCH_PENALTY;
    }
    const qType = (opts.mediaType ?? '').trim().toLowerCase();
    const cType = (mal.mediaType ?? '').trim().toLowerCase();
    if (qType !== '' && cType !== '') {
      score += qType === cType ? TYPE_MATCH_BONUS : -TYPE_MISMATCH_PENALTY;
    }
    out.push({ mal, score: clamp01(score), titleScore });
  }
  out.sort((a, b) => b.score - a.score || a.mal.malId - b.mal.malId);
  return out;
}

export type MalMatchVerdict = 'matched' | 'uncertain' | 'unmatched';

export interface MalMatchResult {
  verdict: MalMatchVerdict;
  /** Best candidate (null when unmatched). */
  mal: MalAnime | null;
  /** Top candidates (≤5, best first) for the review screen. */
  candidates: MalAnime[];
  score: number;
}

function seasonConsistent(qSeason: number | null, cSeason: number | null): boolean {
  if (qSeason === null) return cSeason === null;
  return cSeason === qSeason;
}

/**
 * Decide a verdict for one library title:
 *  - "matched": a clear single winner (≥0.75, gap ≥0.08, season-consistent)
 *  - "uncertain": a plausible candidate (≥0.55) but not decisive — the
 *    review screen lets the user pick from `candidates`
 *  - "unmatched": nothing plausible
 */
export function classifyMalMatch(
  queryTitle: string,
  candidates: MalAnime[],
  opts: MalMatchOpts = {}
): MalMatchResult {
  if (candidates.length === 0)
    return { verdict: 'unmatched', mal: null, candidates: [], score: 0 };
  const scored = scoreMalCandidates(queryTitle, candidates, opts);
  const best = scored[0];
  const second = scored[1] ?? null;
  const { season } = stripSeasonSuffix(queryTitle);
  let verdict: MalMatchVerdict = 'unmatched';
  if (best.score >= UNCERTAIN_MIN) {
    verdict =
      best.score >= MATCHED_MIN &&
      (second === null || best.score - second.score >= CLEAR_GAP) &&
      seasonConsistent(season, candidateSeason(best.mal))
        ? 'matched'
        : 'uncertain';
  }
  return {
    verdict,
    mal: verdict === 'unmatched' ? null : best.mal,
    candidates:
      verdict === 'unmatched' ? [] : scored.slice(0, 5).map((s) => s.mal),
    score: best.score
  };
}
