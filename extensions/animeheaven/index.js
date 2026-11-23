/**
 * AnimeHeaven extension.
 *
 * Source: https://animeheaven.me  (classic SSR + a little vanilla JS)
 *
 * All data is fetched with plain HTTP (global `fetch`, available in the main
 * process). No Cloudflare, no cookies beyond the one the site's own player
 * flow sets, no bypass of any protection. The site's ad/popunder scripts are
 * never fetched or executed; we only read its HTML.
 *
 * Data paths (observed against the live site, not guessed):
 *   search    GET /search.php?s=<q>
 *             -> SSR page; result cards are <div class='similarimg'> blocks
 *                with an anime link, a cover <img src='image.php?<code>'> and
 *                the title anchor. Single page (no paging params).
 *   latest    GET /new.php  ("New Episodes")
 *             -> SSR page; cards are <div class='chartimg'> blocks with the
 *                same anime link + cover markup. Single page, newest first.
 *   details   GET /anime.php?<showId>
 *             -> SSR page; the info block holds infotitle (title),
 *                infotitlejp, infodes (synopsis), poster img, tag links
 *                (genres) and an `Episodes: N / Year / Score` line.
 *   episodes  GET /anime.php?<showId>
 *             -> each playable episode is one anchor:
 *                <a class='c' id ="<32 hex>" onclick='gatea("<32 hex>")'
 *                   onmouseover='gateh("<32 hex>")' href='gate.php'>
 *                  ...<div class='watch2 bc ' >13</div>...
 *                The 32-hex value is the episode's playback key (the site
 *                stores it in a cookie); the number in `watch2` is the
 *                episode number. Episodes the site has not encoded are
 *                simply absent, so the numbering can have gaps (e.g. One
 *                Piece lists 292 of its 1180 numbered episodes).
 *   servers   the site's own player flow: the click handler `gatea(x)` sets
 *             cookie `key=<episode key>` and opens /gate.php. That page's
 *             <video> element lists the source chain: the first <source> is
 *             the episode CDN on a HOST THAT ROTATES per request (co/cy/cu/
 *             rk...), the urls marked `&error` / `&error2` are emergency
 *             fallbacks (verified: they answer 404 even with the right token)
 *             and the last source is a duplicate of the first. The page also
 *             carries a commented-out CDN url (verified: it serves an 88 KB
 *             stub file, not the episode). So exactly ONE source is usable;
 *             we offer that one and nothing else (verified over repeated
 *             fetches of three different episodes).
 *   stream    same /gate.php page: that <source> url is a plain MP4
 *             (verified: 206 Partial Content, Accept-Ranges: bytes, no
 *             Referer required, full episode file), so getStream returns type
 *             'mp4'. No DRM, no m3u8. The gate page is cached briefly so the
 *             url the user was offered is the url that gets played.
 *
 * The site's ad/popunder scripts are HTML only to us; nothing is executed.
 *
 * Id scheme:
 *   anime entry id   = <showId>                  (e.g. "3fb9u")
 *   episode id       = "<showId>:<number>"       (e.g. "9236m:13")
 *   server id        = JSON { a: showId, n: number, i: index }
 *                      (index into /gate.php's source list; the episode key
 *                       is resolved from the show page every time so the
 *                       site can rotate its tokens without breaking ids)
 */

const BASE = 'https://animeheaven.me';
const UA =
  'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

// ---------------------------------------------------------------------------
// small self-contained helpers (no core imports; extension stays independent)
// ---------------------------------------------------------------------------

async function fetchText(url, opts) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.8',
        ...(opts && opts.referer ? { Referer: opts.referer } : {}),
        ...(opts && opts.cookie ? { Cookie: opts.cookie } : {})
      },
      signal: controller.signal,
      redirect: 'follow'
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function strip(html) {
  return (html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#039;|&apos;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function attr(text, re) {
  const m = text.match(re);
  return m ? m[1] : null;
}

// The site prints relative urls; make them absolute for the app (covers are
// loaded by the renderer, watch links by the "open in browser" action).
function abs(u) {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.charAt(0) === '/') return BASE + u;
  return BASE + '/' + u;
}

// Search cards (similarimg) and New Episodes cards (chartimg) share the same
// inner markup: anime link + cover img (alt = title) + title anchor.
function parseCards(html, cardClass) {
  const out = [];
  const seen = new Set();
  // Card markup differs per page (search wraps the link in an extra div), so
  // we cut the page at each card marker and read the fields from the chunk.
  const chunks = String(html || '')
    .split(new RegExp("<div class='" + cardClass + "'"))
    .slice(1);
  for (const raw of chunks) {
    const inner = raw.slice(0, 500);
    const id = attr(inner, /href='anime\.php\?([a-z0-9]+)'/);
    if (!id || seen.has(id)) continue;
    const cover = attr(inner, /<img[^>]*src='([^']+)'/);
    let title = attr(inner, /class='similarname c'><a[^>]*>([^<]+)</);
    if (!title) title = attr(inner, /<img[^>]*alt='([^']+)'/);
    if (!title) continue;
    seen.add(id);
    out.push({
      id: id,
      title: strip(title),
      url: BASE + '/anime.php?' + id,
      cover: abs(cover)
    });
  }
  return out;
}

// The show page's episode anchors: playback key + episode number.
// Anchors are listed newest first; we return them in ascending order.
function parseEpisodes(html) {
  const re =
    /id\s*=\s*"([0-9a-f]{32})"[\s\S]{0,500}?class=\s*'\s*watch2 bc\s*'\s*>(\d+)/g;
  const byNumber = new Map();
  let m;
  while ((m = re.exec(html)) !== null) {
    const key = m[1];
    const num = parseInt(m[2], 10);
    if (!num || byNumber.has(num)) continue;
    byNumber.set(num, key);
  }
  const eps = [];
  for (const [number, key] of byNumber) {
    eps.push({
      number: number,
      title: 'Episode ' + number,
      id: JSON.stringify({ k: key })
    });
  }
  eps.sort((a, b) => a.number - b.number);
  return eps;
}

function episodeKey(showId, number) {
  if (!showId || !Number.isInteger(number) || number < 1) return null;
  return String(showId) + ':' + String(number);
}

// /gate.php hands out the player page for the episode whose key sits in the
// `key` cookie (exactly what the site's own gatea()/gateh() handlers set).
// The page is cached for a short while: fetching it twice (once to list the
// servers, once to play) would otherwise rotate the CDN host and hand the
// player a different url than the one shown in the list.
const CACHE_TTL_MS = 5 * 60 * 1000;
const gateCache = new Map();

async function fetchGate(showId, key) {
  const hit = gateCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.urls;
  const html = await fetchText(BASE + '/gate.php', {
    referer: BASE + '/anime.php?' + showId,
    cookie: 'key=' + encodeURIComponent(key)
  });
  // Only <source> elements inside the <video> tag are real candidates: the
  // page also carries a commented-out CDN url (an 88 KB stub file, verified)
  // that a plain regex would happily pick up.
  const video = html.match(/<video[\s\S]*?<\/video>/i);
  const urls = [];
  const seen = new Set();
  const re = /<source\s+src=['"]([^'"]+)['"]/gi;
  let m;
  if (video) {
    while ((m = re.exec(video[0])) !== null) {
      const u = abs(m[1]);
      if (!u || seen.has(u)) continue;
      // `&error`/`&error2` sources are the site's emergency fallbacks: verified
      // to answer 404 when fetched directly, so they are never offered.
      if (/&error\d*(&|$)/.test(u)) continue;
      seen.add(u);
      urls.push(u);
    }
  }
  if (urls.length) gateCache.set(key, { urls: urls, at: Date.now() });
  return urls;
}

// The episode's playback key, read from the show page (keys rotate, so ids
// never embed them).
const keyCache = new Map();

function keyMapFromHtml(html) {
  const map = new Map();
  for (const ep of parseEpisodes(html)) map.set(ep.number, JSON.parse(ep.id).k);
  return map;
}

async function episodeKeyFor(showId, number) {
  const hit = keyCache.get(showId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.map.get(number) || null;
  const html = await fetchText(BASE + '/anime.php?' + encodeURIComponent(showId), {
    referer: BASE + '/'
  });
  const map = keyMapFromHtml(html);
  // only successful, non-empty show pages get cached (a failure must not be
  // remembered for the whole TTL)
  if (map.size) keyCache.set(showId, { map: map, at: Date.now() });
  return map.get(number) || null;
}

// Labels are positional because the episode CDN host rotates on every request
// (so putting a host in the name would be meaningless) and because the site
// occasionally lists more than one usable source.
function serverName(index, total) {
  if (total <= 1) return 'AnimeHeaven CDN';
  if (index === 0) return 'AnimeHeaven CDN (primary)';
  return 'AnimeHeaven CDN (alt ' + index + ')';
}

module.exports = {
  metadata: {
    id: 'animeheaven',
    name: 'AnimeHeaven',
    version: '1.1.0',
    baseUrl: BASE,
    audio: ['sub'],
    player: 'app'
  },

  /**
 * Header rules for OUR hosts.
   *
   * The CDN behind `*.animeheaven.me` answers **HTTP 400** to a plain MP4 range
   * request that carries `Sec-Fetch-Site: cross-site`. In the desktop app the
   * `<video>` element is in a `file://` page, so Chromium sends exactly that
   * header, and the player surfaces the 400 as "Media error (code 4)". The
   * remote/proxy path never hit this because Node's fetch sends no
   * `Sec-Fetch-*` headers at all.
   *
   * Measured (Electron session, one header removed, everything else identical):
   *   keep `Sec-Fetch-Site: cross-site` -> ERROR code=4 (HTTP 400, text/html)
   *   remove it                         -> 206, video/*, `<video>` plays
   * The durable proof
   * is tests/live/animeheaven-headers.live.ts). Do NOT "clean this up": the
   * header is not the only such check the CDN could add, and the host set
   * rotates (`co.`/`cz.`/`cu.`/`rk.` all seen), which is why the rule is a
   * wildcard over our own domain rather than a list of one-host exceptions.
   *
   * Scope: this removes ONE request header, for hosts under animeheaven.me
   * only. It sets nothing, and it is not a way to spoof identity — requests to
   * any other host keep every header Chromium sends.
   */
  mediaHeaders() {
    return [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }];
  },

  async search(query, page) {
    try {
      const q = (query || '').trim();
      if (!q) return [];
      if (page && page > 1) {
        // search.php is single-page (no paging params); nothing more to show.
        return [];
      }
      const html = await fetchText(BASE + '/search.php?s=' + encodeURIComponent(q), {
        referer: BASE + '/'
      });
      return parseCards(html, 'similarimg');
    } catch (e) {
      return { error: true, message: 'search failed: ' + e.message };
    }
  },

  async getLatest(page) {
    try {
      const p = Number.isInteger(page) && page > 0 ? page : 1;
      if (p > 1) return []; // new.php is one page, newest first
      const html = await fetchText(BASE + '/new.php', { referer: BASE + '/' });
      return parseCards(html, 'chartimg');
    } catch (e) {
      return { error: true, message: 'getLatest failed: ' + e.message };
    }
  },

  async getDetails(id) {
    try {
      if (!id) return { error: true, message: 'missing anime id' };
      const html = await fetchText(BASE + '/anime.php?' + encodeURIComponent(id), {
        referer: BASE + '/'
      });
      const title = attr(html, /<div class='infotitle c'>([\s\S]*?)<\/div>/);
      if (!title) return { error: true, message: 'anime not found: ' + id };
      const description = strip(
        attr(html, /<div class='infodes c'>([\s\S]*?)<\/div>/) || ''
      );
      const cover = attr(html, /<img class='posterimg' src='([^']+)'/);
      const genres = [];
      for (const m of html.matchAll(/href='tags\.php\?tag=([^']+)'/g)) {
        genres.push(strip(decodeURIComponent(m[1].replace(/\+/g, ' '))));
      }
      // The site prints "Episodes: <n> Year: <y> Score: <s>" and, for shows
      // still on air, a "Countdown to Episode N+1" block instead of a status
      // word. Derive the status from that (airing while a countdown exists).
      let status = 'unknown';
      if (/Countdown to Episode/i.test(html)) status = 'airing';
      else if (/<div class='infoyear c'>/.test(html)) status = 'completed';
      return {
        title: strip(title),
        description: description,
        cover: abs(cover),
        genres: Array.from(new Set(genres)),
        status: status
      };
    } catch (e) {
      return { error: true, message: 'getDetails failed: ' + e.message };
    }
  },

  async getEpisodes(id) {
    try {
      if (!id) return { error: true, message: 'missing anime id' };
      const html = await fetchText(BASE + '/anime.php?' + encodeURIComponent(id), {
        referer: BASE + '/'
      });
      const eps = parseEpisodes(html);
      if (!eps.length) {
        return { error: true, message: 'no episodes found: ' + id };
      }
      // id carries the show id only; the per-episode key is re-resolved from
      // the show page by getServers, so ids stay stable across token rotation.
      return eps.map((ep) => ({
        number: ep.number,
        title: ep.title,
        id: episodeKey(id, ep.number)
      }));
    } catch (e) {
      return { error: true, message: 'getEpisodes failed: ' + e.message };
    }
  },

  async getServers(episodeId) {
    try {
      const parts = String(episodeId || '').split(':');
      if (parts.length !== 2) {
        return { error: true, message: 'invalid episode id: ' + episodeId };
      }
      const showId = parts[0];
      const number = parseInt(parts[1], 10);
      if (!showId || !Number.isInteger(number)) {
        return { error: true, message: 'invalid episode id: ' + episodeId };
      }
      const key = await episodeKeyFor(showId, number);
      if (!key) {
        return {
          error: true,
          message: 'this episode is not available on the source (episode ' + number + ')'
        };
      }
      const urls = await fetchGate(showId, key);
      if (!urls.length) {
        return { error: true, message: 'no servers for episode ' + number };
      }
      return urls.map((url, i) => ({
        name: serverName(i, urls.length),
        id: JSON.stringify({ a: showId, n: number, i: i })
      }));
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
      if (!info || !info.a || !Number.isInteger(info.n)) {
        return { error: true, message: 'invalid server id: ' + serverId };
      }
      const key = await episodeKeyFor(info.a, info.n);
      if (!key) {
        return { error: true, message: 'episode key no longer listed for ' + serverId };
      }
      const urls = await fetchGate(info.a, key);
      if (!urls.length) {
        return { error: true, message: 'no stream url in gate page' };
      }
      const idx = Number.isInteger(info.i) && info.i < urls.length ? info.i : 0;
      const url = urls[idx];
      // Plain MP4 (verified: 206 + Accept-Ranges). The CDN does not check
      // Referer/Origin — verified both with and without them — but sending
      // what the site's own player sends costs nothing and survives the CDN
      // ever starting to check.
      return {
        url: url,
        type: 'mp4',
        headers: { Referer: BASE + '/gate.php', Origin: BASE }
      };
    } catch (e) {
      return { error: true, message: 'getStream failed: ' + e.message };
    }
  }
};
