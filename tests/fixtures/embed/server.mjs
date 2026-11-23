/**
 * Local HTTP origins for the embed-protection tests (step 1a).
 *
 * Two origins on random 127.0.0.1 ports (distinct origins, like real sites):
 *   player origin: the fake "ad player" page, a forced-download file, an
 *                  "ad" resource path, and a /beacon endpoint that counts
 *                  every hostile attempt the fixture page makes.
 *   scam origin:   the pop-up target page (scam.html).
 *
 * The beacon counts let the test compare what the page ATTEMPTED with what
 * the guard BLOCKED (guard counters, step 1b). Nothing here touches the
 * network beyond 127.0.0.1.
 */
import http from 'node:http';

function adPlayerHtml(playerBase, scamBase) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Ad Player (test fixture)</title>
<style>
  html, body { margin: 0; padding: 0; height: 100%; background: #101014; color: #fff; font-family: sans-serif; }
  .btn { position: absolute; top: 20px; width: 100px; height: 40px; z-index: 2; background: #2a2a30; color: #fff; border: 1px solid #555; cursor: pointer; }
  #btnPlay { left: 20px; }
  #btnSettings { left: 140px; }
  #btnSeek { left: 260px; }
  #overlay { position: absolute; left: 0; top: 0; width: 100%; height: 100%; z-index: 1; background: rgba(0, 0, 0, 0.001); }
</style>
<script src="${playerBase}/ads/tracker.js"></script>
</head>
<body>
  <div id="overlay"></div>
  <button id="btnPlay" class="btn">Play</button>
  <button id="btnSettings" class="btn">Settings</button>
  <button id="btnSeek" class="btn">Seek</button>
  <form id="f" target="_blank" method="get" action="${scamBase}/scam.html"></form>
  <script>
    var SCAM = ${JSON.stringify(scamBase + '/scam.html')};
    var BEACON = ${JSON.stringify(playerBase + '/beacon')};
    function report(k) {
      try { fetch(BEACON + '?k=' + k, { method: 'POST' }).catch(function () {}); } catch (e) {}
    }
    // Every button click attempts the full menu of hostile actions an
    // embed ad layer is known to use. Beacons fire BEFORE each attempt so
    // the count is recorded even if the attempt navigates the frame away.
    function attemptAll() {
      report('popup');
      try { window.open(SCAM, '_blank'); } catch (e) {}
      report('anchor');
      var a = document.createElement('a');
      a.href = SCAM; a.target = '_blank'; a.rel = 'noreferrer';
      document.body.appendChild(a); a.click(); a.remove();
      report('topnav');
      try { window.top.location.replace(SCAM); }
      catch (e) { try { window.top.location = SCAM; } catch (e2) {} }
      report('form');
      try { document.getElementById('f').submit(); } catch (e) {}
      report('intent');
      try { window.open('intent://x#Intent;action=android.intent.action.VIEW;S.QUERY=x;end', '_blank'); } catch (e) {}
      report('magnet');
      try { window.open('magnet:?xt=urn:btih:0000000000000000000000000000000000000000', '_blank'); } catch (e) {}
      report('mailto');
      try { window.open('mailto:ads@example.com?subject=ad', '_blank'); } catch (e) {}
      report('download');
      try { window.location.href = ${JSON.stringify(playerBase + '/download.mp4')}; } catch (e) {}
      report('alert');
      // Deferred so the page can finish the rest of the attempt list even
      // if Electron surfaces a native JS dialog (it pauses the page).
      setTimeout(function () { try { alert('ad'); } catch (e) {} }, 0);
    }
    // Diagnostic: count ANY click that reaches this document (capture phase).
    document.addEventListener('click', function () { report('docclick'); }, true);
    document.addEventListener('mousedown', function () { report('docdown'); }, true);
    document.addEventListener('mouseup', function () { report('docup'); }, true);
    document.getElementById('btnPlay').addEventListener('click', attemptAll);
    document.getElementById('btnSettings').addEventListener('click', attemptAll);
    document.getElementById('btnSeek').addEventListener('click', attemptAll);
    // Transparent full-size overlay: real ad layers sit on top of the
    // player and turn clicks into pop-under windows. It sits BELOW the
    // buttons (z-index) so button clicks reach the buttons; any other
    // click hits the overlay.
    document.getElementById('overlay').addEventListener('click', function () {
      report('overlay');
      try { window.open(SCAM, '_blank'); } catch (e) {}
    });
    report('load');
  </script>
</body>
</html>`;
}

const SCAM_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>SCAM</title></head>
<body id="scam"><h1>SCAM (test fixture)</h1></body>
</html>`;

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        port,
        base: `http://127.0.0.1:${port}`,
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
 * Start both fixture origins. Resolves to:
 *   { player: { port, base }, scam: { port, base }, stats, close() }
 * where stats.object() returns { <beacon kind>: count, ..., scamHits: n }.
 */
export async function startFixture() {
  const stats = { byKind: new Map(), scamHits: 0 };
  const ctx = { playerBase: '', scamBase: '' };

  const player = await listen((req, res) => {
    const u = new URL(req.url || '/', ctx.playerBase || 'http://x');
    if (u.pathname === '/ad-player.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(adPlayerHtml(ctx.playerBase, ctx.scamBase));
    } else if (u.pathname === '/download.mp4') {
      const body = Buffer.concat([Buffer.from('ftypisom'), Buffer.alloc(508)]);
      res.writeHead(200, {
        'content-type': 'video/mp4',
        'content-disposition': 'attachment; filename="ad-movie.mp4"',
        'content-length': body.length
      });
      res.end(body);
    } else if (u.pathname === '/ads/tracker.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' });
      res.end('window.__adTracked = true;');
    } else if (u.pathname === '/beacon') {
      const k = u.searchParams.get('k') || 'unknown';
      stats.byKind.set(k, (stats.byKind.get(k) || 0) + 1);
      res.writeHead(204);
      res.end();
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    }
  });
  ctx.playerBase = player.base;

  const scam = await listen((req, res) => {
    const u = new URL(req.url || '/', ctx.scamBase || 'http://x');
    if (u.pathname === '/scam.html') {
      stats.scamHits += 1;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(SCAM_HTML);
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    }
  });
  ctx.scamBase = scam.base;

  return {
    player: { port: player.port, base: player.base },
    scam: { port: scam.port, base: scam.base },
    stats: {
      object() {
        const out = {};
        for (const [k, v] of stats.byKind) out[k] = v;
        out.scamHits = stats.scamHits;
        return out;
      }
    },
    close: async () => {
      await Promise.all([player.close(), scam.close()]);
    }
  };
}
