/**
 * MangaDex manga source.
 *
 * Source: https://mangadex.org — through its public, documented API
 * (https://api.mangadex.org). No scraping, no login.
 *
 * MangaDex asks API clients to identify themselves: a browser User-Agent is
 * sent to their bot page ("if this isn't a browser, don't send a browser
 * UA"), so every request carries the app's own UA. Requests are spaced under
 * their 5 requests / second limit.
 *
 * Data paths:
 *   search    GET /manga?title=&limit&offset&includes[]=cover_art
 *               &contentRating[]…&availableTranslatedLanguage[]…&order[relevance]=desc
 *   latest    GET /manga?order[latestUploadedChapter]=desc&hasAvailableChapters=true …
 *   details   GET /manga/{id}?includes[]=cover_art&includes[]=author&includes[]=artist
 *               links.al / links.mal are the AniList / MyAnimeList ids
 *   chapters  GET /manga/{id}/feed?translatedLanguage[]…&order[chapter]=asc
 *               &includes[]=scanlation_group, paged by 500. Chapters with an
 *               externalUrl or 0 pages are official-publisher links with no
 *               pages here, so they are left out.
 *   pages     GET /at-home/server/{chapterId}
 *               -> { baseUrl, chapter: { hash, data[] } }; a page is
 *               baseUrl/data/hash/file. baseUrl expires after ~15 minutes, so
 *               each page carries a stable key "hash/file" for the cache.
 */

const API = 'https://api.mangadex.org';
const SITE = 'https://mangadex.org';
const COVERS = 'https://uploads.mangadex.org/covers';
const UA = 'Sakuga/0.7.3 (desktop anime and manga app)';
const PAGE_SIZE = 30;
const MIN_GAP_MS = 220; // under the 5 req/s limit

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
    const res = await fetch(API + pathAndQuery, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: controller.signal
    });
    if (res.status === 429) throw new Error('MangaDex asked to slow down; try again in a moment');
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.result === 'error') {
      const why = body && Array.isArray(body.errors) && body.errors[0] ? body.errors[0].detail || body.errors[0].title : 'HTTP ' + res.status;
      throw new Error(why);
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

function qs(params) {
  const parts = [];
  for (const [k, v] of params) parts.push(encodeURIComponent(k).replace(/%5B/g, '[').replace(/%5D/g, ']') + '=' + encodeURIComponent(v));
  return parts.join('&');
}

function ratings(prefs) {
  const r = ['safe', 'suggestive'];
  if (prefs && prefs.adult) r.push('erotica', 'pornographic');
  return r;
}

function langs(prefs) {
  const l = prefs && Array.isArray(prefs.languages) && prefs.languages.length ? prefs.languages : ['en'];
  return l.slice(0, 12);
}

/** English title, else romaji (ja-ro / ko-ro / zh-ro), else the first one. */
function pickTitle(attrs) {
  const t = attrs.title || {};
  const alts = Array.isArray(attrs.altTitles) ? attrs.altTitles : [];
  if (t.en) return t.en;
  const altEn = alts.find((a) => a && a.en);
  if (altEn) return altEn.en;
  for (const k of ['ja-ro', 'ko-ro', 'zh-ro']) if (t[k]) return t[k];
  const first = Object.values(t)[0];
  return first ? String(first) : 'Untitled';
}

function altTitlesOf(attrs) {
  const out = [];
  for (const v of Object.values(attrs.title || {})) out.push(String(v));
  for (const a of attrs.altTitles || []) for (const v of Object.values(a || {})) out.push(String(v));
  return [...new Set(out)];
}

function coverOf(manga, size) {
  const rel = (manga.relationships || []).find((r) => r.type === 'cover_art');
  const file = rel && rel.attributes && rel.attributes.fileName;
  if (!file) return '';
  return COVERS + '/' + manga.id + '/' + file + (size ? '.' + size + '.jpg' : '');
}

function toEntry(m) {
  const a = m.attributes || {};
  return {
    id: m.id,
    title: pickTitle(a),
    url: SITE + '/title/' + m.id,
    cover: coverOf(m, 512),
    // The AniList / MyAnimeList ids MangaDex links ("Where to read"
    // matches a row to a title by the id the source states).
    anilistId: toInt(a.links && a.links.al),
    malId: toInt(a.links && a.links.mal)
  };
}

function listParams(prefs, page) {
  const p = [
    ['limit', String(PAGE_SIZE)],
    ['offset', String((Math.max(1, Number(page) || 1) - 1) * PAGE_SIZE)],
    ['includes[]', 'cover_art']
  ];
  for (const r of ratings(prefs)) p.push(['contentRating[]', r]);
  for (const l of langs(prefs)) p.push(['availableTranslatedLanguage[]', l]);
  return p;
}

function toInt(v) {
  const n = parseInt(String(v || ''), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseManga(body) {
  const m = body.data;
  const a = m.attributes || {};
  const desc = a.description || {};
  const people = (m.relationships || [])
    .filter((r) => (r.type === 'author' || r.type === 'artist') && r.attributes && r.attributes.name)
    .map((r) => r.attributes.name);
  return {
    title: pickTitle(a),
    description: String(desc.en || Object.values(desc)[0] || '').trim(),
    cover: coverOf(m, 512),
    genres: (a.tags || []).map((t) => (t.attributes && t.attributes.name && (t.attributes.name.en || Object.values(t.attributes.name)[0])) || '').filter(Boolean),
    status: a.status || 'unknown',
    authors: [...new Set(people)],
    anilistId: toInt(a.links && a.links.al),
    malId: toInt(a.links && a.links.mal),
    altTitles: altTitlesOf(a)
  };
}

function parseChapters(items) {
  const out = [];
  for (const c of items) {
    const a = c.attributes || {};
    if (a.externalUrl || !(a.pages > 0) || a.isUnavailable) continue; // no pages here
    const group = (c.relationships || []).find((r) => r.type === 'scanlation_group');
    const num = a.chapter == null || a.chapter === '' ? null : Number(a.chapter);
    out.push({
      id: c.id,
      number: Number.isFinite(num) ? num : null,
      title: a.title ? String(a.title) : '',
      volume: a.volume ? String(a.volume) : null,
      language: a.translatedLanguage || '',
      group: (group && group.attributes && group.attributes.name) || 'No group',
      publishedAt: a.publishAt || a.readableAt || null
    });
  }
  return out;
}

function parsePages(body) {
  const ch = body.chapter || {};
  const base = String(body.baseUrl || '').replace(/\/+$/, '');
  return {
    pages: (ch.data || []).map((file) => ({ url: base + '/data/' + ch.hash + '/' + file, key: ch.hash + '/' + file }))
  };
}

module.exports = {
  metadata: { id: 'mangadex', name: 'MangaDex', version: '1.0.0', baseUrl: SITE, type: 'manga' },

  // exposed for tests only
  _parse: { pickTitle, parseManga, parseChapters, parsePages, toEntry, qs, listParams },

  async search(query, page, prefs) {
    try {
      const q = String(query || '').trim();
      if (!q) return [];
      const p = listParams(prefs, page);
      p.push(['title', q], ['order[relevance]', 'desc']);
      const body = await getJson('/manga?' + qs(p));
      return (body.data || []).map(toEntry);
    } catch (e) {
      return { error: true, message: 'search failed: ' + e.message };
    }
  },

  async getLatest(page, prefs) {
    try {
      const p = listParams(prefs, page);
      p.push(['hasAvailableChapters', 'true'], ['order[latestUploadedChapter]', 'desc']);
      const body = await getJson('/manga?' + qs(p));
      return (body.data || []).map(toEntry);
    } catch (e) {
      return { error: true, message: 'getLatest failed: ' + e.message };
    }
  },

  async getDetails(id) {
    try {
      if (!/^[0-9a-f-]{36}$/i.test(String(id))) return { error: true, message: 'invalid manga id' };
      const body = await getJson('/manga/' + id + '?' + qs([['includes[]', 'cover_art'], ['includes[]', 'author'], ['includes[]', 'artist']]));
      return parseManga(body);
    } catch (e) {
      return { error: true, message: 'getDetails failed: ' + e.message };
    }
  },

  async getChapters(id, prefs) {
    try {
      if (!/^[0-9a-f-]{36}$/i.test(String(id))) return { error: true, message: 'invalid manga id' };
      const all = [];
      for (let offset = 0; offset < 10000; offset += 500) {
        const p = [['limit', '500'], ['offset', String(offset)], ['order[chapter]', 'asc'], ['includes[]', 'scanlation_group']];
        for (const l of langs(prefs)) p.push(['translatedLanguage[]', l]);
        for (const r of ['safe', 'suggestive', 'erotica', 'pornographic']) p.push(['contentRating[]', r]);
        const body = await getJson('/manga/' + id + '/feed?' + qs(p));
        all.push(...parseChapters(body.data || []));
        if (offset + 500 >= Number(body.total || 0)) break;
      }
      return all;
    } catch (e) {
      return { error: true, message: 'getChapters failed: ' + e.message };
    }
  },

  async getPages(chapterId) {
    try {
      if (!/^[0-9a-f-]{36}$/i.test(String(chapterId))) return { error: true, message: 'invalid chapter id' };
      const body = await getJson('/at-home/server/' + chapterId);
      const out = parsePages(body);
      if (out.pages.length === 0) return { error: true, message: 'this chapter has no pages' };
      return out;
    } catch (e) {
      return { error: true, message: 'getPages failed: ' + e.message };
    }
  }
};
