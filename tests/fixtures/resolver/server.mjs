/**
 * Local HTTP origins for the resolver integration test (v0.5.0 step 2b).
 *
 * Two origins on random 127.0.0.1 ports (distinct origins, like real sites):
 *   player origin: the fake "player" pages — /click (does nothing until
 *      clicked; a transparent overlay swallows the first click and opens a
 *      popup; the page sets a cookie; the second click makes the player
 *      fetch the playlist from the media origin), /never (never plays),
 *      /challenge (looks like a bot-check page), /popup.html (popup target
 *      that must never load).
 *   media origin:  the "CDN". Every response REQUIRES the player page's
 *      cookie (rp=fixture123) AND a non-empty Referer header; anything
 *      else is 403. Serves a small master playlist, a media playlist with
 *      an EXT-X-KEY (key.bin) and 20 distinct 2-second segments (40 s).
 *
 * The cookie + Referer gate is what makes the test meaningful: the driver's
 * session-fetch arm (which carries the session's cookie jar) must succeed
 * where a plain fetch without the cookie fails. Nothing here touches the
 * network beyond 127.0.0.1.
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const FIXTURE_COOKIE = 'rp=fixture123';

function clickHtml(playerBase, mediaBase) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Fixture Player</title>
<style>
  html, body { margin: 0; padding: 0; height: 100%; background: #101014; color: #ddd; font-family: sans-serif; }
  #play { position: absolute; left: 0; top: 0; width: 100%; height: 100%; z-index: 1; }
  #overlay { position: absolute; left: 0; top: 0; width: 100%; height: 100%; z-index: 10; background: rgba(0, 0, 0, 0.001); }
  #hint { position: absolute; top: 20px; left: 20px; z-index: 2; }
</style>
</head>
<body>
  <div id="hint">Click to play</div>
  <div id="play"></div>
  <div id="overlay"></div>
  <script>
    var MEDIA = ${JSON.stringify(mediaBase)};
    var POPUP = ${JSON.stringify(playerBase + '/popup.html')};
    var started = false;
    // (c) the page sets a cookie; the media origin requires it.
    document.cookie = ${JSON.stringify(FIXTURE_COOKIE)} + '; path=/';
    // (b) transparent overlay swallows the FIRST click and opens a popup.
    document.getElementById('overlay').addEventListener('click', function () {
      this.remove();
      try { window.open(POPUP, '_blank'); } catch (e) {}
    });
    // (a) the player does nothing until clicked; the (second) click that
    // reaches this layer starts playback and fetches the playlist.
    document.getElementById('play').addEventListener('click', function () {
      if (started) return;
      started = true;
      fetch(${JSON.stringify(mediaBase + '/master.m3u8')}).catch(function () {});
    });
  </script>
</body>
</html>`;
}

const NEVER_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Fixture Never</title></head>
<body style="background:#101014;color:#888;font-family:sans-serif"><div>Fixture page that never starts playback.</div></body>
</html>`;

const CHALLENGE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Just a moment</title></head>
<body style="background:#fff;color:#222;font-family:sans-serif">
<h1>Checking your browser...</h1>
<p>Are you a robot? Attention required: verify you are human.</p>
</body>
</html>`;

const POPUP_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Popup (test fixture)</title></head>
<body id="popup"><h1>POPUP (test fixture) — this page must never load</h1></body>
</html>`;

const MASTER_M3U8 = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
media.m3u8
`;

// 20 x 2 s segments = 40 s total (v0.5.0 step 4a): long enough for the
// desktop playback check to seek to 32 s — past the 70 % watched threshold
// AND past the 30 s resume minimum, so resume + watched are observable.
// Every segment serves the same real encrypted TS (segBytes ignores the
// name), which is valid: hls.js only needs decodable 2 s chunks.
const MEDIA_M3U8 = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:2',
  '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000001'
]
  .concat(
    Array.from({ length: 20 }, (_, i) => [
      '#EXTINF:2.0,',
      `seg${i + 1}.ts`
    ]).flat()
  )
  .concat(['#EXT-X-ENDLIST', ''])
  .join('\n');

const KEY_BYTES = Buffer.alloc(16, 0x42);

// 20 real 2-second H.264 MPEG-TS chunks (40 s of continuous DTS, keyframe
// aligned), each AES-128-CBC encrypted with KEY_BYTES and the IV from
// MEDIA_M3U8. Real, distinct, DTS-continuous chunks matter: the desktop
// <video> pipeline appends segments, and repeating one fragment restarts
// the DTS sequence (Chromium: CHUNK_DEMUXER_ERROR_APPEND_FAILED, "Parsed
// buffers not in DTS sequence"). Stored base64 in ./segments/segNN.b64.
const SEGMENTS = Array.from({ length: 20 }, (_, i) => {
  const name = `seg${String(i).padStart(2, '0')}.b64`;
  return Buffer.from(
    readFileSync(fileURLToPath(new URL(`./segments/${name}`, import.meta.url)), 'utf8'),
    'base64'
  );
});
function segBytes(name) {
  const m = /^seg(\d+)$/.exec(name);
  if (!m) throw new Error('fixture: unknown segment ' + name);
  return SEGMENTS[Number(m[1]) - 1];
}

function listen(handler, stats) {
  const server = http.createServer((req, res) => {
    try {
      handler(req, res);
    } catch (e) {
      try {
        res.writeHead(500);
        res.end('fixture error');
      } catch {
        /* already gone */
      }
    }
  });
  server.on('request', (req) => {
    stats.hits[(req.url || '/').split('?')[0]] = (stats.hits[(req.url || '/').split('?')[0]] || 0) + 1;
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        port,
        base: `http://127.0.0.1:${port}`,
        stats,
        close: () =>
          new Promise((res) => {
            server.close(() => res());
            // Force-close keep-alive sockets so close() always finishes.
            setTimeout(() => res(), 500).unref();
          })
      });
    });
  });
}

/**
 * Start both fixture origins. Returns
 * { player: { base, stats }, media: { base, stats }, close() }.
 */
export async function startResolverFixture() {
  const playerStats = { hits: {}, forbidden: 0 };
  const mediaStats = { hits: {}, forbidden: 0, lastMaster: [] };

  // The CDN hands out its token cookie on EVERY response (a real-world
  // handshake: even error responses carry Set-Cookie). The driver's session
  // fetch therefore picks the cookie up on its first 403 and retries once
  // with it; a plain fetch (no cookie jar) always gets 403.
  const setCookie = { 'set-cookie': FIXTURE_COOKIE + '; Path=/' };
  const media = await listen((req, res) => {
    const url = (req.url || '/').split('?')[0];
    const cookie = req.headers.cookie || '';
    const referer = req.headers.referer || '';
    if (url === '/master.m3u8') {
      mediaStats.lastMaster.push({
        hasCookie: cookie.includes(FIXTURE_COOKIE),
        referer: referer || null,
        ua: (req.headers['user-agent'] || '').slice(0, 60) || null
      });
      if (mediaStats.lastMaster.length > 20) mediaStats.lastMaster.shift();
    }
    if (!cookie.includes(FIXTURE_COOKIE) || referer.length === 0) {
      mediaStats.forbidden += 1;
      res.writeHead(403, { 'content-type': 'text/plain', ...setCookie });
      res.end('forbidden: cookie + referer required');
      return;
    }
    if (url === '/master.m3u8') {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', ...setCookie });
      res.end(MASTER_M3U8);
    } else if (url === '/media.m3u8') {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', ...setCookie });
      res.end(MEDIA_M3U8);
    } else if (url === '/key.bin') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', ...setCookie });
      res.end(KEY_BYTES);
    } else if (/^\/seg\d+\.ts$/.test(url)) {
      // The 40 s media playlist references seg1..seg20 (distinct,
      // DTS-continuous chunks — see SEGMENTS above).
      res.writeHead(200, { 'content-type': 'video/mp2t', ...setCookie });
      res.end(segBytes(url.slice(1, -3)));
    } else {
      res.writeHead(404, { 'content-type': 'text/plain', ...setCookie });
      res.end('not found');
    }
  }, mediaStats);

  const player = await listen(
    (req, res) => {
      const url = (req.url || '/').split('?')[0];
      if (url === '/click') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(clickHtml(player.base, media.base));
      } else if (url === '/never') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(NEVER_HTML);
      } else if (url === '/challenge') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(CHALLENGE_HTML);
      } else if (url === '/popup.html') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(POPUP_HTML);
      } else {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
      }
    },
    playerStats
  );

  return {
    player: { base: player.base, stats: playerStats, close: player.close },
    media: { base: media.base, stats: mediaStats, close: media.close },
    close: async () => {
      await player.close();
      await media.close();
    }
  };
}
