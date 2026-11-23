/**
 * Atsumaru manga source.
 *
 * Source: https://atsu.moe — through the public endpoints its own site uses,
 * all of which answer a plain request (no login, no token, no challenge).
 * Every request carries the app's own User-Agent and requests are spaced.
 *
 * Data paths:
 *   search    GET /collections/manga/documents/search  (Typesense)
 *               q, query_by=title,englishTitle,otherNames,authors,acronyms,
 *               filter_by=hidden:!=true [&& isAdult:=false], page, per_page
 *   feed      the same search with q=* and sort_by=trending:desc (the index
 *               has no "recently updated" field, so the row is "trending")
 *   details   GET /api/manga/page?id={id}  -> { mangaPage }
 *               anilistId / malId are stated by the site (strings)
 *   chapters  GET /api/manga/allChapters?mangaId={id}  -> { chapters[] }
 *               English only (the site has no other language); the group is
 *               the scanlator named in mangaPage.scanlators
 *   pages     GET /api/read/chapter?mangaId={id}&chapterId={cid}
 *               -> { readChapter: { pages[]: { image: "/static/…" } } }
 *               Images are served from https://cdn.atsu.moe.
 *
 * A chapter id handed to the app is "{mangaId}:{chapterId}", because the
 * pages endpoint needs both and the app passes only the chapter id.
 */

const SITE = 'https://atsu.moe';
const CDN = 'https://cdn.atsu.moe';
const UA = 'Sakuga/0.7.3 (desktop anime and manga app)';
const PAGE_SIZE = 30;
const MIN_GAP_MS = 250;
const QUERY_BY = 'title,englishTitle,otherNames,authors,acronyms';
const FIELDS = 'id,title,englishTitle,poster,posterMedium,isAdult,type,status,year';

let nextSlot = 0;
async function slot() {
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + MIN_GAP_MS;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

async function getJson(pathAndQuery) {
  await slot();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(SITE + pathAndQuery, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: controller.signal
    });
    if (res.status === 429) throw new Error('Atsumaru asked to slow down; try again in a moment');
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new Error('HTTP ' + res.status);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

function qs(params) {
  return params.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
}

/** "/static/x.jpg", "posters/x.jpg" or a full URL -> a CDN URL. */
function img(path) {
  if (!path) return '';
  const p = String(path);
  if (/^https?:\/\//i.test(p)) return p;
  return CDN + (p.startsWith('/static/') ? p : '/static/' + p.replace(/^\/+/, ''));
}

function toInt(v) {
  const n = parseInt(String(v == null ? '' : v), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function wantsEnglish(prefs) {
  const l = prefs && Array.isArray(prefs.languages) && prefs.languages.length ? prefs.languages : ['en'];
  return l.some((x) => String(x).toLowerCase().split('-')[0] === 'en');
}

function searchParams(q, page, prefs, sortBy) {
  const filter = ['hidden:!=true'];
  if (!(prefs && prefs.adult)) filter.push('isAdult:=false');
  const p = [
    ['q', q],
    ['query_by', QUERY_BY],
    ['include_fields', FIELDS],
    ['filter_by', filter.join(' && ')],
    ['page', String(Math.max(1, Number(page) || 1))],
    ['per_page', String(PAGE_SIZE)]
  ];
  if (sortBy) p.push(['sort_by', sortBy]);
  return qs(p);
}

function toEntry(doc) {
  return {
    id: String(doc.id),
    title: String(doc.englishTitle || doc.title || 'Untitled'),
    url: SITE + '/manga/' + doc.id,
    cover: img(doc.posterMedium || doc.poster)
  };
}

function parseDetails(page) {
  const m = page || {};
  const poster = m.poster || {};
  return {
    title: String(m.englishTitle || m.title || 'Untitled'),
    description: String(m.synopsis || '').trim(),
    cover: img(poster.mediumImage || poster.image),
    genres: (m.genres || []).map((g) => g && g.name).filter(Boolean),
    status: String(m.status || 'unknown').toLowerCase(),
    authors: [...new Set((m.authors || []).map((a) => a && a.name).filter(Boolean))],
    anilistId: toInt(m.anilistId),
    malId: toInt(m.malId),
    altTitles: [...new Set([m.title, m.englishTitle, ...(m.otherNames || [])].filter(Boolean).map(String))]
  };
}

function parseChapters(mangaId, list, groups) {
  const out = [];
  for (const c of list || []) {
    if (!c || !c.id || !(Number(c.pageCount) > 0)) continue;
    const num = c.number == null || c.number === '' ? null : Number(c.number);
    const title = String(c.title || '');
    out.push({
      id: mangaId + ':' + c.id,
      number: Number.isFinite(num) ? num : null,
      // "Chapter 12" says nothing the number does not; a real name is kept
      title: /^chapter\s+[\d.]+$/i.test(title.trim()) ? '' : title,
      volume: null,
      language: 'en',
      group: groups.get(c.scanlationMangaId) || 'Atsumaru',
      publishedAt: typeof c.createdAt === 'number' ? new Date(c.createdAt).toISOString() : c.createdAt || null
    });
  }
  out.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  return out;
}

function parsePages(read) {
  const ch = (read && read.readChapter) || {};
  return { pages: (ch.pages || []).filter((p) => p && p.image).map((p) => ({ url: img(p.image), key: 'atsu' + p.image })) };
}

const ID_RE = /^[A-Za-z0-9_-]{2,40}$/;

module.exports = {
  metadata: { id: 'atsumaru', name: 'Atsumaru', version: '1.0.0', baseUrl: SITE, type: 'manga' },

  // exposed for tests only
  _parse: { img, toEntry, parseDetails, parseChapters, parsePages, searchParams },

  async search(query, page, prefs) {
    try {
      const q = String(query || '').trim();
      if (!q) return [];
      const body = await getJson('/collections/manga/documents/search?' + searchParams(q, page, prefs));
      return (body.hits || []).map((h) => toEntry(h.document || {}));
    } catch (e) {
      return { error: true, message: 'search failed: ' + e.message };
    }
  },

  async getLatest(page, prefs) {
    try {
      const body = await getJson('/collections/manga/documents/search?' + searchParams('*', page, prefs, 'trending:desc'));
      return (body.hits || []).map((h) => toEntry(h.document || {}));
    } catch (e) {
      return { error: true, message: 'getLatest failed: ' + e.message };
    }
  },

  async getDetails(id) {
    try {
      if (!ID_RE.test(String(id))) return { error: true, message: 'invalid manga id' };
      const body = await getJson('/api/manga/page?' + qs([['id', String(id)]]));
      if (!body.mangaPage) return { error: true, message: 'this title is not on Atsumaru' };
      return parseDetails(body.mangaPage);
    } catch (e) {
      return { error: true, message: 'getDetails failed: ' + e.message };
    }
  },

  async getChapters(id, prefs) {
    try {
      if (!ID_RE.test(String(id))) return { error: true, message: 'invalid manga id' };
      if (!wantsEnglish(prefs)) return [];
      const [page, all] = await Promise.all([
        getJson('/api/manga/page?' + qs([['id', String(id)]])),
        getJson('/api/manga/allChapters?' + qs([['mangaId', String(id)]]))
      ]);
      const groups = new Map(((page.mangaPage && page.mangaPage.scanlators) || []).map((s) => [s.id, s.name]));
      return parseChapters(String(id), all.chapters, groups);
    } catch (e) {
      return { error: true, message: 'getChapters failed: ' + e.message };
    }
  },

  async getPages(chapterId) {
    try {
      const [mangaId, cid] = String(chapterId).split(':');
      if (!ID_RE.test(mangaId || '') || !ID_RE.test(cid || '')) return { error: true, message: 'invalid chapter id' };
      const body = await getJson('/api/read/chapter?' + qs([['mangaId', mangaId], ['chapterId', cid]]));
      const out = parsePages(body);
      if (out.pages.length === 0) return { error: true, message: 'this chapter has no pages' };
      return out;
    } catch (e) {
      return { error: true, message: 'getPages failed: ' + e.message };
    }
  }
};
