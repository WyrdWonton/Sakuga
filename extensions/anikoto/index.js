/**
 * Anikoto extension.
 *
 * Source: https://anikototv.to  (classic SSR + jQuery site; since 2026-11 it
 * 301-redirects to anikototv.bz and its own links use .bz — fetch follows it,
 * and .to stays the entry so a later move is followed the same way)
 *
 * All data is fetched with plain HTTP (global `fetch`, available in the main
 * process). No Cloudflare, no cookies, no bypass of any protection.
 *
 * Data paths (observed, not guessed):
 *   search    GET /filter?keyword=<q>
 *             -> SSR page; result cards are <div class="item"> blocks holding
 *                the watch URL, cover image, title and an AniList-ish id.
 *             The filter is single-page (a `page` query param 404s), so this
 *             returns every card the site shows in one shot.
 *   latest    GET /ajax/home/widget/updated-all?page=<n>
 *             -> JSON { result: "<html>" } ; the same .item card blocks as
 *                the search page, 12 per page, newest first (the endpoint
 *                behind the home page's "Latest Episode" All tab).
 *   details   GET /watch/<slug>/ep-1
 *             -> SSR page; the #w-info block holds title, cover, synopsis,
 *                genres and status.
 *   episodes  GET /watch/<slug>/ep-1  (for the show id)
 *             GET /ajax/episode/list/<showId>?style=grid&vrf=<vrf>
 *             -> JSON { result: "<html>" } ; each episode is
 *                <li title="Ep name"><a data-num data-ids ...>
 *                `vrf` is a small site token (see vrf() below).
 *   servers   GET /ajax/server/list?servers=<data-ids token>
 *             -> JSON { result: "<html>" } ; servers are <li data-link-id>
 *                grouped under <div class="type" data-type="sub|dub">.
 *   stream    GET /ajax/server?get=<data-link-id token>
 *             -> JSON { result: { url } } ; the url is a third-party embed
 * player page (megaplay.buzz, no X-Frame-Options). an earlier version
 * megaplay.buzz/stream/… answers "We're Sorry! We
 *                can't find the file…" to a request WITHOUT a Referer (any
 *                Referer passes; /videojs/… and vidtube.site do not check).
 *                The Referer below is what the app now sends with the embed
 *                (core/embed-referer.ts), so these servers load. So
 *                getStream returns it as type:'embed'. If the site ever
 *                starts handing out raw .m3u8 / .mp4 urls we detect and use
 *                those types instead.
 *
 * Id scheme:
 *   anime entry id        = <watch slug>                    (e.g. "naruto-eybxz")
 *   episode id            = "<showId>:<n>"                  (e.g. "958:1")
 *   server id             = JSON { l: linkId, n: label, t: 'sub'|'dub' }
 *
 * The `vrf` token is required by the episode-list endpoint. It is a tiny
 * RC4-based transform the site ships in its own bundle (key "simple-hash"),
 * reproduced here faithfully — this is reading the site's public behaviour,
 * not bypassing any protection.
 */

const BASE = 'https://anikototv.to';
const UA =
  'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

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

// RC4 (as shipped in the site's own /anikoto/js/main.js), key "simple-hash".
function rc4(key, str) {
  const a = [];
  let n = 0;
  let s = 0;
  let o = '';
  for (s = 0; s < 256; s++) a[s] = s;
  for (s = 0; s < 256; s++) {
    n = (n + a[s] + key.charCodeAt(s % key.length)) % 256;
    const i = a[s];
    a[s] = a[n];
    a[n] = i;
  }
  n = s = 0;
  for (let r = 0; r < str.length; r++) {
    const i = a[(s = (s + 1) % 256)];
    a[s] = a[(n = (n + a[s]) % 256)];
    a[n] = i;
    o += String.fromCharCode(
      str.charCodeAt(r) ^ a[(a[s] + a[n]) % 256]
    );
  }
  return o;
}

// vrf(input) == btoa(rc4("simple-hash", input))  (browser-equivalent).
function vrf(input) {
  return Buffer.from(rc4('simple-hash', String(input)), 'binary').toString(
    'base64'
  );
}

function strip(html) {
  return (html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function attr(html, re) {
  const m = html.match(re);
  return m ? m[1] : null;
}

// Search results and the "Latest Episode" home widget share the same card
// markup: <div class="item"> blocks with a watch link, cover img and a
// d-title anchor. Both are parsed with this one function.
function parseItemBlocks(html) {
  const out = [];
  const chunks = String(html || '').split(/<div class="item/).slice(1);
  for (const chunk of chunks) {
    const href = attr(chunk, /href="(https:\/\/[^"]*\/watch\/[^"]+)"/);
    if (!href) continue;
    const cover = attr(chunk, /<img[^>]*src="([^"]+)"/);
    let title = attr(chunk, /class="name d-title"[^>]*>([^<]+)</);
    if (!title) title = attr(chunk, /<img[^>]*alt="([^"]+)"/);
    if (!title) continue;
    const slug = href.match(/watch\/([^/]+)\//);
    out.push({
      title: strip(title),
      url: href,
      cover: cover || '',
      id: slug ? slug[1] : href
    });
  }
  return out;
}

// Fetch + parse the episode-list AJAX endpoint; returns the result HTML.
async function fetchEpisodeListHtml(showId, referer) {
  const url =
    BASE +
    '/ajax/episode/list/' +
    encodeURIComponent(showId) +
    '?style=grid&vrf=' +
    encodeURIComponent(vrf(showId));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest',
        ...(referer ? { Referer: referer } : {})
      },
      signal: controller.signal
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for episode list');
    const body = await res.json();
    if (!body || body.status !== 200 || typeof body.result !== 'string') {
      throw new Error('unexpected episode-list response');
    }
    return body.result;
  } finally {
    clearTimeout(timer);
  }
}

// The watch page carries the numeric show id the episode-list API is keyed on.
function showIdFromWatchPage(html) {
  return attr(html, /layout-page-watchtv[^>]*data-id="(\d+)"/) || null;
}

// ---------------------------------------------------------------------------
// extension API
// ---------------------------------------------------------------------------

module.exports = {
  metadata: {
    id: 'anikoto',
    name: 'Anikoto',
    version: '1.0.0',
    baseUrl: BASE,
    audio: ['sub', 'dub'],
    player: 'mixed'
  },

  async search(query, page) {
    try {
      const q = (query || '').trim();
      if (!q) return [];
      if (page && page > 1) {
        // The filter page is single-page (a page param 404s); nothing more.
        return [];
      }
      const html = await fetchText(
        BASE + '/filter?keyword=' + encodeURIComponent(q),
        BASE + '/'
      );
      return parseItemBlocks(html);
    } catch (e) {
      return { error: true, message: 'search failed: ' + e.message };
    }
  },

  async getLatest(page) {
    try {
      const p = Number.isInteger(page) && page > 0 ? page : 1;
      // Same widget the home page's "Latest Episode" tabs load
      // (main.js: a.o.ajax("ajax/home/widget/<tab>", {data:{page}})).
      const url = BASE + '/ajax/home/widget/updated-all?page=' + p;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      let body;
      try {
        const res = await fetch(url, {
          headers: {
            'User-Agent': UA,
            Accept: 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: BASE + '/home'
          },
          signal: controller.signal
        });
        if (!res.ok) throw new Error('HTTP ' + res.status + ' for latest list');
        body = await res.json();
      } finally {
        clearTimeout(timer);
      }
      if (!body || body.status !== 200 || typeof body.result !== 'string') {
        throw new Error('unexpected latest-list response');
      }
      return parseItemBlocks(body.result);
    } catch (e) {
      return { error: true, message: 'getLatest failed: ' + e.message };
    }
  },

  async getDetails(id) {
    try {
      if (!id) return { error: true, message: 'missing anime id' };
      const html = await fetchText(BASE + '/watch/' + id + '/ep-1', BASE + '/');
      const title = attr(html, /<h1 itemprop="name"[^>]*>([^<]+)</);
      const cover = attr(html, /<img itemprop="image" src="([^"]+)"/);
      const syn = html.indexOf('class="synopsis');
      let description = '';
      if (syn !== -1) {
        const seg = html.slice(syn, syn + 4000);
        const c = seg.match(/<div class="content">([\s\S]*?)<\/div>/);
        if (c) description = strip(c[1]);
      }
      const genres = [];
      const gm = html.match(/Genres:[\s\S]*?<\/div>/);
      if (gm) {
        for (const m of gm[0].matchAll(/\/genre\/[^"]*"[^>]*>([^<]+)</g)) {
          genres.push(strip(m[1]));
        }
      }
      let status = '';
      const sm = html.match(/Status:[\s\S]*?<\/div>/);
      if (sm) status = strip((sm[0].match(/>([^<]+)</) || [])[1] || '');
      if (!title) return { error: true, message: 'anime not found: ' + id };
      return {
        title: strip(title),
        description,
        cover: cover || '',
        genres,
        status: status || 'unknown'
      };
    } catch (e) {
      return { error: true, message: 'getDetails failed: ' + e.message };
    }
  },

  async getEpisodes(id) {
    try {
      if (!id) return { error: true, message: 'missing anime id' };
      const html = await fetchText(BASE + '/watch/' + id + '/ep-1', BASE + '/');
      const showId = showIdFromWatchPage(html);
      if (!showId) {
        return { error: true, message: 'could not resolve show id for ' + id };
      }
      const listHtml = await fetchEpisodeListHtml(
        showId,
        BASE + '/watch/' + id + '/ep-1'
      );
      const eps = [];
      const re =
        /<li[^>]*title="([^"]*)"[^>]*>\s*<a[^>]*data-num="(\d+)"[^>]*data-ids="([^"]*)"/g;
      let m;
      while ((m = re.exec(listHtml)) !== null) {
        const num = parseInt(m[2], 10);
        eps.push({
          number: num,
          title: strip(m[1]) || 'Episode ' + num,
          id: showId + ':' + num
        });
      }
      if (!eps.length) {
        return { error: true, message: 'no episodes found: ' + id };
      }
      return eps;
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
      const [showId, num] = parts;
      const listHtml = await fetchEpisodeListHtml(showId, BASE + '/watch/');
      const re =
        /<a[^>]*data-num="(\d+)"[^>]*data-ids="([^"]*)"/g;
      let token = null;
      let m;
      while ((m = re.exec(listHtml)) !== null) {
        if (m[1] === num) {
          token = m[2];
          break;
        }
      }
      if (!token) {
        return { error: true, message: 'no server token for episode ' + num };
      }
      const url =
        BASE +
        '/ajax/server/list?servers=' +
        encodeURIComponent(token);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      let body;
      try {
        const res = await fetch(url, {
          headers: {
            'User-Agent': UA,
            Accept: 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: BASE + '/watch/'
          },
          signal: controller.signal
        });
        if (!res.ok) throw new Error('HTTP ' + res.status + ' for server list');
        body = await res.json();
      } finally {
        clearTimeout(timer);
      }
      if (!body || body.status !== 200 || typeof body.result !== 'string') {
        return { error: true, message: 'unexpected server-list response' };
      }
      const html = body.result;
      const servers = [];
      const seen = new Set();
      // servers are grouped under <div class="type" data-type="sub|dub">
      const blocks = html.split(/<div class="type" data-type="(\w+)">/);
      for (let i = 1; i < blocks.length; i += 2) {
        const type = blocks[i];
        const content = blocks[i + 1] || '';
        const sre =
          /data-cmid="[^"]*" data-sv-id="[^"]*" data-link-id="([^"]+)">([^<]*)<\/li>/g;
        let sm;
        while ((sm = sre.exec(content)) !== null) {
          const linkId = sm[1];
          const label = strip(sm[2]);
          if (!linkId || !label) continue;
          const id = JSON.stringify({ l: linkId, n: label, t: type });
          if (seen.has(id)) continue;
          seen.add(id);
          servers.push({
            name: label + ' (' + type + ')',
            id: id,
            variant: type === 'dub' ? 'dub' : type === 'sub' ? 'sub' : undefined
          });
        }
      }
      if (!servers.length) {
        return { error: true, message: 'no servers for episode ' + num };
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
      const url = BASE + '/ajax/server?get=' + encodeURIComponent(info.l);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      let body;
      try {
        const res = await fetch(url, {
          headers: {
            'User-Agent': UA,
            Accept: 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: BASE + '/watch/'
          },
          signal: controller.signal
        });
        if (!res.ok) throw new Error('HTTP ' + res.status + ' for stream');
        body = await res.json();
      } finally {
        clearTimeout(timer);
      }
      const streamUrl =
        body && body.status === 200 && body.result && body.result.url;
      if (!streamUrl) {
        return { error: true, message: 'no stream url in response' };
      }
      let type = 'embed';
      if (streamUrl.indexOf('.m3u8') !== -1) type = 'hls';
      else if (streamUrl.indexOf('.mp4') !== -1) type = 'mp4';
      return {
        url: streamUrl,
        type: type,
        headers: { Referer: BASE + '/' }
      };
    } catch (e) {
      return { error: true, message: 'getStream failed: ' + e.message };
    }
  }
};
