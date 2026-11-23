/**
 * ReAnime.to extension.
 *
 * Source: https://reanime.to  (SvelteKit, server-rendered; since 2026-11 the
 * .to host 301-redirects to reanime.cz — fetch follows it, and the extension
 * keeps .to as its entry so a later move is followed the same way)
 *
 * All data is fetched with plain HTTP (global `fetch`, available in the main
 * process). No Cloudflare, no cookies, no bypass of any protection.
 *
 * Data paths (observed, not guessed):
 *   search    GET /search?q=<q>&limit=30&offset=<n>
 *             -> LiveView HTML embedding `initial:{results:[...],total}`
 *   latest    GET /api/v1/home/new-on-site?limit=12[&cursor=<next_cursor>]
 *             -> JSON { data:[...], has_more, next_cursor } ; the home page's
 *                "new on site" feed, newest first, cursor-paged over plain
 * HTTP. Page 1 falls back to the `homeData`
 *                blob in GET /home when the API fails.
 *   details   GET /anime/<anime_id>
 *             -> LiveView HTML embedding an `anime` object
 *   episodes  GET /watch/<anime_id>?ep=1
 *             -> LiveView HTML embedding `episodes:[...]` + `anime.anilist_id`
 *   servers   GET /api/flix/<anilist_id>/<ep>
 *             -> JSON { success, servers:[{$id,serverName,dataLink,dataType}] }
 *   stream    servers' `dataLink` is a flixcloud.cc public embed (no
 *             X-Frame-Options), so getStream returns it as type:'embed'. The
 *             real video is flixcloud-encrypted HLS (DRM-like) which we do NOT
 *             bypass; the player renders the embed in an iframe.
 * SUB AND DUB SHARE ONE dataLink: the API lists
 *             HD-1/HD-2 once with dataType "sub" and once with "dub", same
 *             link. The site's own watch page picks the English track by
 *             adding `a=1` to the link when the dub tab is chosen, so dub
 *             servers get `a=1` here and sub servers never do.
 *
 * Id scheme:
 *   anime entry id        = <anime_id> slug            (e.g. "naruto-shippuden-rtyjpy")
 *   episode id            = "<anilist_id>:<n>"          (e.g. "1735:1")
 *   server id             = JSON { l: dataLink, a: lang }
 */

const BASE = 'https://reanime.to';
const UA =
  'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
const PAGE_SIZE = 30;

// ---------------------------------------------------------------------------
// small self-contained helpers (no core imports; extension stays independent)
// ---------------------------------------------------------------------------

async function fetchText(url, referer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.8',
        ...(referer ? { Referer: referer } : {})
      },
      signal: controller.signal
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// The LiveView pages embed their state as JS object literals inside:
//   kit.start(app, element, { node_ids:[...], data:[ {type:"data",data:{...}}, ... ] })
// This extracts every inner `data:{...}` object (as a parsed value).
function extractDataObjects(html) {
  const TOKEN = '{type:"data",data:{';
  const out = [];
  let idx = 0;
  while ((idx = html.indexOf(TOKEN, idx + 1)) !== -1) {
    const start = idx + TOKEN.length - 1; // the inner opening '{'
    const text = matchBalanced(html, start);
    if (!text) continue;
    try {
      out.push(new Function('return (' + text + ');')());
    } catch {
      /* skip unparseable blob */
    }
  }
  return out;
}

function matchBalanced(s, start) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      continue;
    }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

function pickTitle(titleObj, fallback) {
  if (!titleObj) return fallback || '';
  return (
    titleObj.english ||
    titleObj.romaji ||
    titleObj.user_preferred ||
    titleObj.native ||
    fallback ||
    ''
  );
}

function pickCover(coverObj) {
  if (!coverObj) return '';
  return coverObj.large || coverObj.medium || coverObj.extra_large || '';
}

/**
 * The player link for one server. Dub and sub rows carry the same flixcloud
 * link; the dub audio is chosen with `a=1` (what reanime's own player does).
 */
function embedLink(link, lang) {
  if (lang !== 'dub') return link;
  try {
    const u = new URL(link);
    u.searchParams.set('a', '1');
    return u.toString();
  } catch {
    return link + (link.indexOf('?') === -1 ? '?' : '&') + 'a=1';
  }
}

function toEntry(a) {
  return {
    title: pickTitle(a.title, a.anime_id),
    url: BASE + '/anime/' + a.anime_id,
    cover: pickCover(a.cover_image),
    id: a.anime_id
  };
}

// "New on site" pages: page n is fetched with the cursor page n-1 returned.
// Cached for 10 minutes; a missing cursor rebuilds the chain from page 1.
const LATEST_TTL_MS = 10 * 60 * 1000;
const latestPages = new Map(); // page -> { at, items, next, more }

async function latestApiPage(page) {
  const hit = latestPages.get(page);
  if (hit && Date.now() - hit.at < LATEST_TTL_MS) return hit;
  let cursor = '';
  if (page > 1) {
    const prev = await latestApiPage(page - 1);
    if (!prev || !prev.more || !prev.next) return { at: Date.now(), items: [], next: '', more: false };
    cursor = prev.next;
  }
  const qs = 'limit=12' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
  const body = JSON.parse(await fetchText(BASE + '/api/v1/home/new-on-site?' + qs, BASE + '/home'));
  const out = {
    at: Date.now(),
    items: Array.isArray(body && body.data) ? body.data : [],
    next: (body && typeof body.next_cursor === 'string' && body.next_cursor) || '',
    more: !!(body && body.has_more)
  };
  latestPages.set(page, out);
  return out;
}

// ---------------------------------------------------------------------------
// extension API
// ---------------------------------------------------------------------------

module.exports = {
  // exposed for tests only (not part of the extension API)
  _embedLink: embedLink,
  metadata: {
    id: 'reanime',
    name: 'ReAnime.to',
    version: '1.0.0',
    baseUrl: BASE,
    audio: ['sub', 'dub'],
    player: 'site'
  },

  async search(query, page) {
    try {
      const q = (query || '').trim();
      const offset = (Math.max(1, page) - 1) * PAGE_SIZE;
      const url =
        BASE +
        '/search?q=' +
        encodeURIComponent(q) +
        '&limit=' +
        PAGE_SIZE +
        '&offset=' +
        offset;
      const html = await fetchText(url, BASE + '/');
      const objs = extractDataObjects(html);
      const obj = objs.find((o) => o.initial && Array.isArray(o.initial.results));
      if (!obj) {
        // No results blob: either zero hits or a layout change. Zero hits is the
        // common case, so return [] rather than an error.
        return [];
      }
      const results = obj.initial.results || [];
      return results.map((r) => ({
        title: pickTitle(r.title, r.anime_id),
        url: BASE + '/anime/' + r.anime_id,
        cover: pickCover(r.cover_image),
        id: r.anime_id
      }));
    } catch (e) {
      return { error: true, message: 'search failed: ' + e.message };
    }
  },

  async getDetails(id) {
    try {
      if (!id) return { error: true, message: 'missing anime id' };
      const html = await fetchText(BASE + '/anime/' + id, BASE + '/');
      const objs = extractDataObjects(html);
      const obj = objs.find((o) => o.anime && o.anime.anime_id);
      if (!obj) return { error: true, message: 'anime not found: ' + id };
      const a = obj.anime;
      return {
        title: pickTitle(a.title, a.anime_id),
        description: a.description || '',
        cover: pickCover(a.cover_image),
        genres: Array.isArray(a.genres) ? a.genres : [],
        status: a.status || 'unknown'
      };
    } catch (e) {
      return { error: true, message: 'getDetails failed: ' + e.message };
    }
  },

  async getEpisodes(id) {
    try {
      if (!id) return { error: true, message: 'missing anime id' };
      // The full episode list is embedded in the watch page for any episode.
      const html = await fetchText(BASE + '/watch/' + id + '?ep=1', BASE + '/anime/' + id);
      const objs = extractDataObjects(html);
      const obj = objs.find((o) => Array.isArray(o.episodes) && o.episodes.length);
      if (!obj) return { error: true, message: 'no episodes found: ' + id };
      const anime = obj.anime || {};
      const anilist_id = anime.anilist_id || anime.mal_id || 0;
      if (!anilist_id) {
        return {
          error: true,
          message: 'could not resolve anilist_id for ' + id
        };
      }
      return obj.episodes.map((e) => ({
        number: e.number,
        title: e.title || 'Episode ' + e.number,
        id: anilist_id + ':' + e.number
      }));
    } catch (e) {
      return { error: true, message: 'getEpisodes failed: ' + e.message };
    }
  },

  async getServers(episodeId) {
    try {
      const parts = String(episodeId).split(':');
      if (parts.length !== 2) {
        return { error: true, message: 'invalid episode id: ' + episodeId };
      }
      const [anilist_id, ep] = parts;
      const body = await fetchText(
        BASE + '/api/flix/' + anilist_id + '/' + ep,
        BASE + '/watch/'
      );
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        return { error: true, message: 'unparseable server list' };
      }
      if (!data || !Array.isArray(data.servers)) {
        return { error: true, message: 'no servers in response' };
      }
      const seen = new Set();
      const servers = [];
      for (const s of data.servers) {
        if (!s.dataLink) continue;
        const lang = s.dataType === 'dub' ? 'Dub' : 'Sub';
        const name = (s.serverName || 'Server') + ' · ' + lang;
        const id = JSON.stringify({ l: s.dataLink, a: s.dataType });
        if (seen.has(id)) continue;
        seen.add(id);
        servers.push({ name: name, id: id, variant: s.dataType === 'dub' ? 'dub' : 'sub' });
      }
      return servers;
    } catch (e) {
      return { error: true, message: 'getServers failed: ' + e.message };
    }
  },

  async getStream(serverId) {
    try {
      let info;
      try {
        info = JSON.parse(serverId);
      } catch {
        return { error: true, message: 'invalid server id' };
      }
      if (!info || typeof info.l !== 'string' || !info.l) {
        return { error: true, message: 'invalid server id: no link' };
      }
      return {
        url: embedLink(info.l, info.a),
        type: 'embed',
        headers: { Referer: 'https://flixcloud.cc/' }
      };
    } catch (e) {
      return { error: true, message: 'getStream failed: ' + e.message };
    }
  },

  async getLatest(page) {
    const n = Math.max(1, Number(page) || 1);
    const valid = (a) => a && typeof a.anime_id === 'string' && a.anime_id;
    try {
      const p = await latestApiPage(n);
      return p.items.filter(valid).map(toEntry);
    } catch (e) {
      if (n > 1) return { error: true, message: 'getLatest failed: ' + e.message };
      // Page 1 fallback: the first window embedded in the home page.
      try {
        const html = await fetchText(BASE + '/home', BASE + '/');
        const obj = extractDataObjects(html).find(
          (o) => o.homeData && Array.isArray(o.homeData.new_on_site)
        );
        return obj ? obj.homeData.new_on_site.filter(valid).map(toEntry) : [];
      } catch (e2) {
        return { error: true, message: 'getLatest failed: ' + e2.message };
      }
    }
  }
};
