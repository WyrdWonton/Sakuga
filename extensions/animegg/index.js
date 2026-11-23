/**
 * ANIMEGG extension.
 * Source: https://www.animegg.org  (classic server-rendered pages + jQuery)
 *
 * Plain HTTP only: no Cloudflare, no tokens, no protection to get around. The
 * site's ad scripts are never fetched or run; only its HTML is read.
 *
 * Why this source: like AnimeHeaven it plays plain MP4 files (so the app's own
 * player, resume and Anime4K work), and it has English DUBS and a large list.
 *
 * Data paths (observed against the live site):
 *   search    GET /search/?q=<q>          -> <a href="/series/<slug>" class="mse">
 *               cards (<img src>, <h2>title</h2>). One page.
 *   latest    GET /releases                -> the 10 newest releases
 *               (<a href="/series/<slug>" class="releaseLink">), one page
 *               (the site ignores ?page), then
 *             GET /popular-series?ongoing=true&start=N  -> popular (25 a page;
 *               an explicit &limit= answers 55, so it is not sent)
 *               airing shows (<div class="img"><img> + .rightpop title).
 *   details   GET /series/<slug>           -> <h1>, cover in .media img,
 *               .ptext synopsis, /genre/<g> links, "Status: Ongoing".
 *   episodes  the same page: <a href="/<slug>-episode-<n>">.
 *   servers   GET /<slug>-episode-<n>      -> tabs, one per version:
 *               data-id='<embedId>' data-version="subbed|dubbed|raw".
 *             GET /embed/<embedId>          -> `videoSources = [{file:
 *               "/play/<id>/video.mp4?for=..", label: "1080p"}, ...]`
 *               One server per version x quality, marked sub / dub.
 *   stream    /play/... redirects twice to a vidcache.net MP4 (206, byte
 *             ranges, `Access-Control-Allow-Origin: *`). getStream follows the
 *             redirects and hands the player the last address (Anime4K). The
 *             ?for= value is the site's per-page token, so getStream reads a
 *             fresh embed page every time.
 *
 * Ids:
 *   anime   = <slug>                         ("sousou-no-frieren")
 *   episode = <slug>:<number>                ("sousou-no-frieren:28")
 *   server  = JSON { e: episodePath, d: embedId, q: label }
 */

const BASE = 'https://www.animegg.org';
const UA = 'Sakuga/0.7.3 (desktop anime and manga app)';

async function fetchText(url, referer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/json', ...(referer ? { Referer: referer } : {}) },
      signal: controller.signal
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function decode(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function strip(s) {
  return decode(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function abs(u) {
  if (!u) return '';
  if (u.startsWith('//')) return 'https:' + u;
  if (u.startsWith('/')) return BASE + u;
  return u;
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,200}$/;

/** Search result cards. */
function parseSearch(html) {
  const out = [];
  const seen = new Set();
  const re = /<a href="\/series\/([a-z0-9-]+)" class="mse">([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const slug = m[1];
    if (seen.has(slug)) continue;
    seen.add(slug);
    const img = /<img src="([^"]+)"/.exec(m[2]);
    const title = /<h2>([\s\S]*?)<\/h2>/.exec(m[2]);
    out.push({ id: slug, title: strip(title ? title[1] : slug), url: BASE + '/series/' + slug, cover: abs(img ? img[1] : '') });
  }
  return out;
}

/** The newest releases (one card per series). */
function parseReleases(html) {
  const out = [];
  const seen = new Set();
  const re = /<li class="fea release">([\s\S]*?)<\/li>\s*<\/ul>/g;
  let m;
  while ((m = re.exec(html))) {
    const link = /<a href="\/series\/([a-z0-9-]+)" class="releaseLink">([\s\S]*?)<\/a>/.exec(m[1]);
    if (!link || seen.has(link[1])) continue;
    seen.add(link[1]);
    const img = /<div class="releaseImg"><img src="([^"]+)"/.exec(m[1]);
    out.push({ id: link[1], title: strip(link[2]), url: BASE + '/series/' + link[1], cover: abs(img ? img[1] : '') });
  }
  return out;
}

/** "Popular, ongoing" cards: <li class="fea"> with the cover and title. */
function parsePopular(html) {
  const out = [];
  const seen = new Set();
  const re = /<div class="img"><img src="([^"]+)"><a href="\/series\/([a-z0-9-]+)" class="fealink">[\s\S]*?<div class="rightpop"><a href="\/series\/\2">([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    if (seen.has(m[2])) continue;
    seen.add(m[2]);
    out.push({ id: m[2], title: strip(m[3]), url: BASE + '/series/' + m[2], cover: abs(m[1]) });
  }
  return out;
}

const POPULAR_PAGE = 25;

function parseDetails(html) {
  const title = /<div class="first">\s*<h1>([\s\S]*?)<\/h1>/.exec(html);
  if (!title) return null;
  const cover = /<div class="media"><a[^>]*class="pull-left"><img src="([^"]+)"/.exec(html);
  const desc = /class="ptext">([\s\S]*?)<\/p>/.exec(html);
  const genres = [];
  for (const g of html.matchAll(/href="\/genre\/([^"]+)"[^>]*>([^<]*)</g)) genres.push(strip(g[2]) || decodeURIComponent(g[1]));
  const st = /Status:\s*([A-Za-z]+)/.exec(html);
  const status = st ? (/ongoing/i.test(st[1]) ? 'ongoing' : /completed/i.test(st[1]) ? 'completed' : st[1].toLowerCase()) : 'unknown';
  return {
    title: strip(title[1]),
    description: strip(desc ? desc[1] : ''),
    cover: abs(cover ? cover[1] : ''),
    genres: [...new Set(genres)],
    status
  };
}

/** Episodes of a series page, ascending. */
function parseEpisodes(html, slug) {
  const out = new Map();
  const re = new RegExp('href="/(' + slug.replace(/[-]/g, '\\-') + '-episode-([0-9]+(?:\\.[0-9]+)?))"', 'g');
  let m;
  while ((m = re.exec(html))) {
    const n = Number(m[2]);
    if (!Number.isFinite(n) || out.has(n)) continue;
    out.set(n, { number: n, title: 'Episode ' + m[2], id: slug + ':' + m[2] });
  }
  return [...out.values()].sort((a, b) => a.number - b.number);
}

/** The version tabs of an episode page: embed id and sub / dub / raw. */
function parseTabs(html) {
  const out = [];
  const re = /data-id='([0-9]+)'\s+data-mirror="([^"]*)"\s+data-version="([a-z]+)"/g;
  let m;
  while ((m = re.exec(html))) out.push({ embed: m[1], mirror: m[2], version: m[3] });
  return out;
}

/** The qualities an embed page offers. */
function parseSources(html) {
  const list = /videoSources\s*=\s*\[([\s\S]*?)\]/.exec(html);
  if (!list) return [];
  const out = [];
  const re = /file:\s*"([^"]+)"\s*,\s*label:\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(list[1]))) out.push({ file: abs(m[1]), label: m[2] });
  return out;
}

const VARIANT = { subbed: 'sub', dubbed: 'dub' };
const WORD = { subbed: 'Sub', dubbed: 'Dub', raw: 'Raw' };

function episodePath(episodeId) {
  const i = String(episodeId || '').lastIndexOf(':');
  if (i <= 0) return null;
  const slug = episodeId.slice(0, i);
  const n = episodeId.slice(i + 1);
  if (!SLUG.test(slug) || !/^[0-9]+(\.[0-9]+)?$/.test(n)) return null;
  return '/' + slug + '-episode-' + n;
}

/**
 * Where `/play/...` ends up. It answers with two redirects (www.animegg.org ->
 * vidcache.net -> sNNN.vidcache.net). A <video> whose file arrived through a
 * redirect from another site is one the browser will not let the app read
 * frames from, so Anime4K could not run on it (measured: "SecurityError"). The
 * last host answers `Access-Control-Allow-Origin: *`, so the player is given
 * that address directly. Only the Location headers are read (a 1-byte range,
 * body discarded). On any failure the original address is returned: it still
 * plays, only without Anime4K.
 */
async function finalUrl(url) {
  let at = url;
  try {
    for (let i = 0; i < 5; i++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      let res;
      try {
        res = await fetch(at, {
          redirect: 'manual',
          headers: { 'User-Agent': UA, Referer: BASE + '/', Range: 'bytes=0-0' },
          signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
      }
      const loc = res.headers.get('location');
      try {
        await res.body?.cancel();
      } catch {
        /* nothing to read */
      }
      if (res.status >= 300 && res.status < 400 && loc) {
        const next = new URL(loc, at);
        if (next.protocol !== 'https:') return url;
        at = next.href;
        continue;
      }
      return res.ok ? at : url;
    }
  } catch {
    return url;
  }
  return url;
}

function qualityRank(label) {
  const n = parseInt(String(label), 10);
  return Number.isFinite(n) ? n : 0;
}

module.exports = {
  metadata: {
    id: 'animegg',
    name: 'ANIMEGG',
    version: '1.0.0',
    baseUrl: BASE,
    audio: ['sub', 'dub'],
    player: 'app'
  },

  /**
   * Header rules for the site and its video host. `/play/...` redirects to
   * vidcache.net, and both answer HTTP 500 without the site's Referer
   * (measured in the app: the <video> in the app's own page sends none, and
   * vidcache.net:8161 answered 500; with Referer https://www.animegg.org/ the
   * chain ends in 206 video/mp4). The site's address is set for these hosts
   * only; nothing else is changed.
   */
  mediaHeaders() {
    return [
      { host: 'www.animegg.org', set: { Referer: BASE + '/' } },
      { host: 'vidcache.net', set: { Referer: BASE + '/' } },
      { host: '*.vidcache.net', set: { Referer: BASE + '/' } }
    ];
  },

  // exposed for tests only
  _parse: { parseSearch, parseReleases, parsePopular, parseDetails, parseEpisodes, parseTabs, parseSources, episodePath },

  async search(query, page) {
    try {
      const q = String(query || '').trim();
      if (!q || (page && page > 1)) return [];
      return parseSearch(await fetchText(BASE + '/search/?q=' + encodeURIComponent(q), BASE + '/'));
    } catch (e) {
      return { error: true, message: 'search failed: ' + e.message };
    }
  },

  /**
   * The site's release list is 10 releases, often two of one show, and it
   * ignores ?page (measured 2026-11-18: 8 shows), which left the Browse row
   * short. Page 1 is those releases, then the site's own "Popular, ongoing"
   * list (25 a page, with covers); later pages continue that list.
   */
  async getLatest(page) {
    try {
      const n = page && page > 1 ? Math.floor(page) : 1;
      const popular = (p) =>
        fetchText(BASE + '/popular-series?ongoing=true&start=' + (p - 1) * POPULAR_PAGE, BASE + '/').then(parsePopular);
      if (n > 1) return await popular(n);
      const [releases, more] = await Promise.all([
        fetchText(BASE + '/releases', BASE + '/').then(parseReleases),
        popular(1).catch(() => [])
      ]);
      const seen = new Set(releases.map((r) => r.id));
      return releases.concat(more.filter((r) => !seen.has(r.id)));
    } catch (e) {
      return { error: true, message: 'getLatest failed: ' + e.message };
    }
  },

  async getDetails(id) {
    try {
      if (!SLUG.test(String(id))) return { error: true, message: 'invalid anime id' };
      const d = parseDetails(await fetchText(BASE + '/series/' + id, BASE + '/'));
      return d || { error: true, message: 'anime not found: ' + id };
    } catch (e) {
      return { error: true, message: 'getDetails failed: ' + e.message };
    }
  },

  async getEpisodes(id) {
    try {
      if (!SLUG.test(String(id))) return { error: true, message: 'invalid anime id' };
      const eps = parseEpisodes(await fetchText(BASE + '/series/' + id, BASE + '/'), String(id));
      return eps.length ? eps : { error: true, message: 'no episodes found: ' + id };
    } catch (e) {
      return { error: true, message: 'getEpisodes failed: ' + e.message };
    }
  },

  async getServers(episodeId) {
    try {
      const path = episodePath(episodeId);
      if (!path) return { error: true, message: 'invalid episode id: ' + episodeId };
      const page = BASE + path;
      const tabs = parseTabs(await fetchText(page, BASE + '/'));
      if (!tabs.length) return { error: true, message: 'this episode has no players on the source' };
      const servers = [];
      const embeds = await Promise.all(
        tabs.map(async (t) => {
          try {
            return { t, sources: parseSources(await fetchText(BASE + '/embed/' + t.embed, page)) };
          } catch {
            return { t, sources: [] };
          }
        })
      );
      for (const { t, sources } of embeds) {
        const sorted = sources.slice().sort((a, b) => qualityRank(b.label) - qualityRank(a.label));
        for (const s of sorted) {
          const word = WORD[t.version] || t.version;
          const server = { name: word + ' ' + s.label, id: JSON.stringify({ e: path, d: t.embed, q: s.label }) };
          if (VARIANT[t.version]) server.variant = VARIANT[t.version];
          servers.push(server);
        }
      }
      return servers.length ? servers : { error: true, message: 'no playable video for this episode' };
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
      if (!info || !/^\/[a-z0-9-]+-episode-[0-9.]+$/.test(String(info.e)) || !/^[0-9]+$/.test(String(info.d))) {
        return { error: true, message: 'invalid server id' };
      }
      // the ?for= value belongs to the page it came from: read the embed now
      const sources = parseSources(await fetchText(BASE + '/embed/' + info.d, BASE + info.e));
      const pick = sources.find((s) => s.label === info.q) || sources.slice().sort((a, b) => qualityRank(b.label) - qualityRank(a.label))[0];
      if (!pick) return { error: true, message: 'the video is no longer listed' };
      return { url: await finalUrl(pick.file), type: 'mp4', headers: { Referer: BASE + '/' } };
    } catch (e) {
      return { error: true, message: 'getStream failed: ' + e.message };
    }
  }
};
