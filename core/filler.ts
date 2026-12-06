/**
 * Filler episodes, from animefillerlist.com.
 *
 * The site lists about 360 shows. Each show page has one table row per
 * episode, classed as manga canon, mixed canon/filler, filler or anime canon.
 * There is no API, so two pages are read:
 *
 *   - the show index (/shows), kept for a week, to find a show by name;
 *   - the show's own page, kept for three days (airing shows gain rows).
 *
 * Finding the show is the part that must not guess. A title maps to a show
 * only when one of its AniList names equals one of the show's names exactly
 * (case, accents and punctuation aside), and the show page's own heading
 * names it too: the index has a few links that point at another show's page
 * (seen: "Fractale" linking to a Boruto list), and "One Pace (One Piece)" is a
 * fan edit that shares a name with One Piece. A season AniList lists as its
 * own title ("… 2nd Season") has its own name and so no show here; that is
 * an empty answer, never another season's list.
 *
 * Nothing here throws to the caller: no answer is `null`.
 *
 * A lookup must stay cheap, because a phone shares six connections with
 * everything else on its page: pages asking at the same time share one fetch,
 * a fetch gives up after 8 s, and after a failed fetch the site is left
 * alone for ten minutes (the cached pages still answer).
 */
import { malCacheGet, malCacheSet } from './mal/cache';
import type { FillerAnswer, FillerKind } from '../shared/filler';
export type { FillerAnswer, FillerKind } from '../shared/filler';

export const FILLER_SITE = 'https://www.animefillerlist.com';
const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
const INDEX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SHOW_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 8_000;
const DOWN_MS = 10 * 60 * 1000;

export interface FillerDeps {
  fetchText?: (url: string) => Promise<string>;
  now?: () => number;
}

interface IndexShow {
  slug: string;
  names: string[];
}

/** until when the site is left alone after a failed fetch */
let downUntil = 0;
/** fetches in flight, by url: concurrent lookups share one */
const inflight = new Map<string, Promise<string>>();

/** For tests: forget a failure and any fetch in flight. */
export function resetFillerState(): void {
  downUntil = 0;
  inflight.clear();
}

/** One fetch per url at a time, none while the site is marked down. */
function fetchShared(url: string, deps: FillerDeps): Promise<string> {
  const now = (deps.now ?? Date.now)();
  if (now < downUntil) return Promise.reject(new Error('site unreachable a moment ago'));
  let p = inflight.get(url);
  if (!p) {
    p = (deps.fetchText ?? defaultFetchText)(url)
      .catch((e: unknown) => {
        // a missing page (4xx) is an answer from a site that is up
        if (!/^HTTP 4\d\d/.test(e instanceof Error ? e.message : String(e))) {
          downUntil = (deps.now ?? Date.now)() + DOWN_MS;
        }
        throw e;
      })
      .finally(() => inflight.delete(url));
    inflight.set(url, p);
  }
  return p;
}

async function defaultFetchText(url: string): Promise<string> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: ctl.signal, redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function decode(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&#0?39;|&apos;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)));
}

/** The comparable form of a name: no case, accents, punctuation or spacing. */
export function fillerNameKey(name: string): string {
  return decode(String(name ?? ''))
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '');
}

/** "My Hero Academia (Boku no Hero Academia)" → both names. */
function namesOfLabel(label: string): string[] {
  const t = decode(label).trim();
  const m = t.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  return m ? [m[1].trim(), m[2].trim()].filter(Boolean) : [t];
}

export function parseShowIndex(html: string): IndexShow[] {
  const out: IndexShow[] = [];
  const re = /<a href="\/shows\/([a-z0-9-]+)"[^>]*>([^<]+)<\/a>/g;
  let m: RegExpExecArray | null;
  const seen = new Set<string>();
  while ((m = re.exec(String(html ?? ''))) !== null) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ slug: m[1], names: namesOfLabel(m[2]) });
  }
  return out;
}

const ROW_KIND: Record<string, FillerKind | 'canon'> = {
  manga_canon: 'canon',
  'mixed_canon/filler': 'mixed',
  filler: 'filler',
  anime_canon: 'anime-canon'
};

/** The show page: its heading's name and each episode's kind. */
export function parseShowPage(html: string): { show: string; kinds: Record<string, FillerKind>; total: number } | null {
  const text = String(html ?? '');
  const h1 = text.match(/<h1[^>]*>([^<]+)<\/h1>/i);
  if (!h1) return null;
  const show = decode(h1[1]).replace(/\s*Filler List\s*$/i, '').trim();
  const kinds: Record<string, FillerKind> = {};
  let total = 0;
  const re = /<tr class="([a-z_/]+) (?:odd|even)"[^>]*>\s*<td class="Number">\s*(\d+)\s*<\/td>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const kind = ROW_KIND[m[1]];
    const n = Number(m[2]);
    if (!kind || !(n > 0)) continue;
    total++;
    if (kind !== 'canon') kinds[String(n)] = kind;
  }
  return total > 0 ? { show, kinds, total } : null;
}

async function showIndex(deps: FillerDeps): Promise<IndexShow[] | null> {
  const now = (deps.now ?? Date.now)();
  const hit = malCacheGet<{ at: number; shows: IndexShow[] }>('filler:index:v1');
  if (hit && now - hit.at < INDEX_TTL_MS && hit.shows.length) return hit.shows;
  try {
    const shows = parseShowIndex(await fetchShared(`${FILLER_SITE}/shows`, deps));
    if (shows.length < 50) return hit?.shows ?? null; // a broken page is not an empty site
    malCacheSet('filler:index:v1', { at: now, shows });
    return shows;
  } catch {
    return hit?.shows ?? null;
  }
}

/**
 * The filler list of the title with these names (its AniList title first),
 * or null when the site has no show of that exact name.
 */
export async function fillerFor(names: string[], episodes: number | null, deps: FillerDeps = {}): Promise<FillerAnswer | null> {
  // only names written in Latin letters compare: "NARUTO -ナルト- 疾風伝" without
  // its Japanese is just "naruto", which is another show
  const latin = names.filter((n) => !/[^\u0000-\u024f\u2000-\u206f]/.test(decode(String(n ?? '')).normalize('NFKD')));
  const wanted = new Set(latin.map(fillerNameKey).filter((k) => k.length >= 2));
  if (!wanted.size) return null;
  const shows = await showIndex(deps);
  if (!shows) return null;
  // a show whose main name matches is tried before one whose other name does
  const firsts = shows.filter((s) => wanted.has(fillerNameKey(s.names[0])));
  const others = shows.filter((s) => !firsts.includes(s) && s.names.slice(1).some((n) => wanted.has(fillerNameKey(n))));
  const now = (deps.now ?? Date.now)();
  for (const s of [...firsts, ...others].slice(0, 3)) {
    const key = `filler:show:v1:${s.slug}`;
    const hit = malCacheGet<{ at: number; page: { show: string; kinds: Record<string, FillerKind>; total: number } | null }>(key);
    let page = hit && now - hit.at < SHOW_TTL_MS ? hit.page : undefined;
    if (page === undefined) {
      try {
        page = parseShowPage(await fetchShared(`${FILLER_SITE}/shows/${s.slug}`, deps));
        malCacheSet(key, { at: now, page });
      } catch {
        page = hit?.page ?? null;
      }
    }
    if (!page) continue;
    // the page must name the title too (the index has links to other shows)
    const pageNames = namesOfLabel(page.show).map(fillerNameKey);
    if (!pageNames.some((k) => wanted.has(k))) continue;
    const kinds: Record<string, FillerKind> = {};
    for (const [n, k] of Object.entries(page.kinds)) {
      if (episodes && episodes > 0 && Number(n) > episodes) continue;
      kinds[n] = k;
    }
    return { url: `${FILLER_SITE}/shows/${s.slug}`, show: page.show, kinds, total: page.total };
  }
  return null;
}
