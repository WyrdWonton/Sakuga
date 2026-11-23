#!/usr/bin/env node
/**
 * embed resolver feasibility probe.
 *
 * NOT part of `npm test`. Run with the project's Electron:
 *
 *   SAKUGA_DATA_DIR=<temp dir> SAKUGA_PROBE_OUT=<result.json> \
 *     node_modules/.bin/electron scripts/resolver-probe.mjs
 *
 * SAKUGA_ENABLE_MOCK must be UNSET. Env:
 *   SAKUGA_DATA_DIR           required, temporary data dir (adblock cache/counters)
 *   SAKUGA_PROBE_OUT          required, result JSON path
 *   SAKUGA_PROBE_TIMEOUT_MS   per-capture timeout (default 20000)
 *   SAKUGA_PROBE_QUERY        search query override (default per extension)
 *
 * For each real extension: search a popular title -> first episode -> first
 * server -> getStream. If the result is an `embed` stream, open the embed
 * URL as a TOP-LEVEL page in a hidden locked-down BrowserWindow
 * (partition 'sakuga-resolver', in-memory; sandbox on; no preload; muted;
 * backgroundThrottling off), log every request through the SessionHooks
 * dispatcher (with the adblock handler active), click the center if nothing
 * is captured within 4 s (up to 3 clicks, 1.5 s apart), detect challenge
 * pages, and stop at the first playlist (+2 s grace) or the timeout.
 *
 * Then verify: fetch the captured playlist(s) through the SAME session
 * (session.fetch, only the Referer/Origin/User-Agent headers the window
 * used, cookies attached by the session) and through plain Node fetch
 * WITHOUT the session; confirm #EXTM3U, master/variant/segment/key.
 *
 * PRIVACY: the result file and all log lines carry host + path only — never
 * a full URL with a query string, never cookies or other headers.
 */
import { app, BrowserWindow, session } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const require = createRequire(path.join(root, 'package.json'));
const P = require(path.join(root, 'dist', 'core', 'resolver', 'prototype.js'));
const { Adblock } = require(path.join(root, 'dist', 'core', 'adblock', 'index.js'));

const OUT = process.env.SAKUGA_PROBE_OUT;
const DATA_DIR = process.env.SAKUGA_DATA_DIR;
const TIMEOUT_MS = Number(process.env.SAKUGA_PROBE_TIMEOUT_MS ?? 20000);
const MAX_CLICKS = Number(process.env.SAKUGA_PROBE_MAX_CLICKS ?? 3);
if (!OUT || !DATA_DIR) {
  console.error('SAKUGA_DATA_DIR and SAKUGA_PROBE_OUT are required');
  process.exit(2);
}
mkdirSync(DATA_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (line) => console.log(`[resolver-probe] ${line}`);
const withTimeout = (p, ms, label) =>
  Promise.race([
    p,
    sleep(ms).then(() => {
      throw new Error(label + ' timed out after ' + ms + 'ms');
    })
  ]);

// The probe's capture window is transient; closing it must NOT quit the
// app (Electron's default is to quit when the last window closes).
app.on('window-all-closed', () => {});

// --- Hang diagnostics (class): on AMD GPUs on Linux (Mesa radv),
// window/GPU work can freeze the main event loop, which also freezes any
// timer-based guard scheduled later. This top-level wall-clock guard is
// armed BEFORE app.whenReady(), and the heartbeat logs the last live phase
// so a frozen run still shows exactly where it stopped.
let phase = 'top';
const setPhase = (p) => {
  phase = p;
  log('phase: ' + p);
};
setInterval(() => log('hb phase=' + phase), 10000).unref?.();
const WALL_MS = Number(process.env.SAKUGA_PROBE_WALL_MS ?? 420000);
setTimeout(() => {
  try {
    writeFileSync(OUT, JSON.stringify({ error: 'wall-clock guard', phase }, null, 2));
  } catch {
    /* ignore */
  }
  app.exit(3);
}, WALL_MS).unref?.();

// Silent-death diagnostics: log any crash path with a reason.
process.on('uncaughtException', (e) => {
  log('UNCAUGHT EXCEPTION: ' + (e && e.stack ? e.stack : String(e)));
  app.exit(9);
});
process.on('unhandledRejection', (e) => {
  log('UNHANDLED REJECTION: ' + (e instanceof Error ? e.stack : String(e)));
  app.exit(10);
});
process.on('exit', (code) => {
  log('process exit code=' + code + ' phase=' + phase);
});

function hostOfAny(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

async function pickEmbedStream(ext, id, query) {
  setPhase('search ' + id);
  const sr = await ext.search(query, 1);
  if (!sr || !Array.isArray(sr) || sr.length === 0) {
    return { fail: 'search-empty', query };
  }
  const first = sr[0];
  setPhase('episodes ' + id);
  const eps = await ext.getEpisodes(first.id);
  if (!eps || !Array.isArray(eps) || eps.length === 0) {
    return { fail: 'episodes-empty', title: first.title };
  }
  const epIdx = Math.max(0, (parseInt(process.env.SAKUGA_PROBE_EPISODE, 10) || 1) - 1);
  const ep = eps[Math.min(epIdx, eps.length - 1)];
  setPhase('servers ' + id);
  const servers = await ext.getServers(ep.id);
  if (!servers || !Array.isArray(servers) || servers.length === 0) {
    return { fail: 'servers-empty', title: first.title, episode: ep.number };
  }
  const srvIdx = Math.max(0, parseInt(process.env.SAKUGA_PROBE_SERVER_INDEX, 10) || 0);
  const server = servers[Math.min(srvIdx, servers.length - 1)];
  setPhase('getstream ' + id);
  const stream = await ext.getStream(server.id);
  if (!stream || stream.error) {
    return {
      fail: 'getstream',
      message: stream && stream.message,
      title: first.title,
      episode: ep.number,
      server: server.name
    };
  }
  return {
    title: first.title,
    episode: ep.number,
    server: server.name,
    stream
  };
}

async function captureEmbed({ url, timeoutMs, adblock, logger, referer, label, keepWindow = false }) {
  const res = {
    status: 'timeout',
    capturedMs: null,
    clicksUsed: 0,
    popupsBlocked: 0,
    downloadsBlocked: 0,
    schemeBlocked: 0,
    permissionsDenied: 0,
    challenge: false,
    challengeText: null,
    renderGone: null,
    requests: [],
    candidates: []
  };
  // Known-good window sequence for AMD GPUs on Linux (Mesa radv) (fix,
  // see core/embed-probe.ts): GPU warmup sleep, showInactive before load
  // (a window that is never shown may stop producing compositor frames),
  // about:blank first, every loadURL bounded.
  setPhase('capture: gpu warmup');
  await sleep(2500);
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 720,
    webPreferences: {
      partition: 'sakuga-resolver',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  const wc = win.webContents;
  wc.setAudioMuted(true);
  wc.on('render-process-gone', (_e, ...args) => {
    res.renderGone = JSON.stringify(args);
  });
  const hpOf = (u) => P.hostPath(u) || { host: '?', path: '?' };
  wc.on('did-finish-load', () => {
    const h = hpOf(wc.getURL());
    log(`did-finish-load ${h.host}${h.path}`);
  });
  wc.on('did-fail-load', (_e, code, desc, url) => {
    const h = hpOf(url);
    log(`did-fail-load code=${code} desc=${desc} ${h.host}${h.path}`);
  });
  const ses = session.fromPartition('sakuga-resolver');
  win.showInactive();
  const requests = res.requests;
  const reqIndex = new Map();
  const candidates = res.candidates;
  const candIndex = new Map();

  const noteRequest = (d) => {
    const hp = P.hostPath(d.url);
    if (!hp) return undefined;
    const key = hp.host + '|' + hp.path;
    let e = reqIndex.get(key);
    if (!e) {
      e = {
        host: hp.host,
        path: hp.path,
        method: d.method,
        resourceType: d.resourceType,
        tMs: Date.now() - t0
      };
      reqIndex.set(key, e);
      requests.push(e);
      if (requests.length <= 100) {
        log(`req ${d.method} ${e.host}${e.path} type=${d.resourceType} t=${e.tMs}ms`);
      }
    }
    return e;
  };
  const noteCandidate = (entry, url, kind) => {
    if (!kind || !entry) return;
    let c = candIndex.get(url);
    if (!c) {
      c = {
        host: entry.host,
        path: entry.path,
        kind,
        url, // full url stays internal; stripped before the result is written
        headers: {},
        seenMs: Date.now() - t0
      };
      candIndex.set(url, c);
      candidates.push(c);
    } else {
      c.kind = kind;
    }
  };

  // Register BEFORE the adblock handler so this one sees every request
  // (the dispatcher stops consulting later handlers once one cancels).
  const logHandler = {
    name: 'resolver-log',
    beforeRequest: (d) => {
      const e = noteRequest(d);
      noteCandidate(e, d.url, P.classifyCandidate(d.url));
      return undefined;
    },
    beforeSendHeaders: (d) => {
      // Note: header VALUES are never stored on request log entries
      // (privacy). Candidates keep their own selected-header copy.
      const c = candIndex.get(d.url);
      if (c) c.headers = P.selectForwardHeaders(d.requestHeaders);
      return undefined;
    },
    onHeadersReceived: (d) => {
      const e = noteRequest(d);
      const rh = d.responseHeaders || {};
      const ct = rh['content-type'] ? rh['content-type'][0] : undefined;
      if (e) {
        e.status = d.statusCode;
        e.contentType = ct;
        noteCandidate(e, d.url, P.classifyCandidate(d.url, ct) ?? P.classifyCandidate(d.url));
      }
      return undefined;
    }
  };
  adblock.hooks.register(logHandler);

  // The source's getStream returns the headers the embed page expects
  // (e.g. Referer). Apply them to the top-level document request so the
  // page loads the same way it does when embedded by the source site.
  const embedHp = P.hostPath(url);
  if (embedHp && referer) {
    adblock.hooks.register({
      name: 'resolver-referer',
      beforeSendHeaders: (d) => {
        if (d.resourceType !== 'document') return undefined;
        const hp = P.hostPath(d.url);
        if (!hp || hp.host !== embedHp.host) return undefined;
        return { requestHeaders: { Referer: referer } };
      }
    });
  }

  // Guards: popups, downloads, non-http(s) navigations, permissions.
  // (Top-level http(s) navigation is allowed — the player may redirect
  // between its own hosts; that is the "top-navigation" kind the app guard
  // denies for the app window, which does not apply here.)
  wc.setWindowOpenHandler(() => {
    res.popupsBlocked += 1;
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, u) => {
    if (!/^https?:/i.test(u)) {
      e.preventDefault();
      res.schemeBlocked += 1;
    }
  });
  wc.on('will-download', (e) => {
    e.preventDefault();
    res.downloadsBlocked += 1;
  });
  ses.setPermissionRequestHandler((_c, permission, cb) => {
    if (permission !== 'fullscreen') res.permissionsDenied += 1;
    cb(permission === 'fullscreen');
  });

  let t0 = Date.now();
  let playlistSeenAt = null;
  let lastClickAt = 0;
  let lastChallengeCheck = 0;
  let done = false;

  const doClick = () => {
    wc.sendInputEvent({ type: 'mouseDown', x: 640, y: 360, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: 640, y: 360, button: 'left', clickCount: 1 });
    res.clicksUsed += 1;
    lastClickAt = Date.now();
  };

  try {
    setPhase('capture: load about:blank');
    await withTimeout(wc.loadURL('about:blank'), 15000, 'loadURL about:blank');
    t0 = Date.now();
    setPhase('capture: load embed');
    // The embed page is normally loaded inside an iframe on the source site,
    // so the document request carries that site's Referer. Some hosts
    // (megaplay.buzz) serve an error page instead of the player when the
    // document request has no Referer — pass it at the navigation level.
    await withTimeout(
      wc.loadURL(url, referer ? { httpReferrer: referer } : undefined),
      30000,
      'loadURL embed'
    );
    const deadline = t0 + timeoutMs;
    while (Date.now() < deadline && !done) {
      await sleep(250);
      if (Date.now() - lastChallengeCheck > 1000) {
        lastChallengeCheck = Date.now();
        let text = '';
        try {
          text = await withTimeout(
            wc.executeJavaScript(
              '(function(){ try { return (document.title || "") + "\\n" + (document.body ? document.body.innerText.slice(0, 400) : ""); } catch (e) { return ""; } })()'
            ),
            5000,
            'challenge check'
          );
        } catch {
          /* navigating */
        }
        if (P.isChallengeText(text)) {
          res.challenge = true;
          res.status = 'challenge';
          res.challengeText = text.slice(0, 200);
          done = true;
          break;
        }
      }
      const firstHls = candidates.find((c) => c.kind === 'hls');
      if (firstHls) {
        if (playlistSeenAt === null) {
          playlistSeenAt = Date.now();
          res.capturedMs = firstHls.seenMs;
        } else if (Date.now() - playlistSeenAt >= 2000) {
          res.status = 'captured';
          break;
        }
      } else {
        // No playlist yet: click strategy from 4 s on (3 clicks, 1.5 s apart).
        const elapsed = Date.now() - t0;
        if (elapsed >= 4000 && res.clicksUsed < MAX_CLICKS && Date.now() - lastClickAt >= 1500) {
          doClick();
        }
      }
      if (!res.challenge && res.status !== 'captured' && Date.now() >= deadline) {
        break;
      }
    }
    if (!res.challenge && res.status !== 'captured') res.status = 'timeout';
    if (res.capturedMs === null && playlistSeenAt !== null) res.capturedMs = firstSeenMs();
    if (res.status === 'timeout' || res.status === 'error') {
      try {
        const dom = await withTimeout(
          wc.executeJavaScript(`(function(){
            try {
              const v = document.querySelectorAll('video');
              const p = document.querySelector('[class*="player" i]');
              return {
                title: document.title || '',
                body: document.body ? document.body.innerText.slice(0, 500) : '',
                videos: v.length,
                videoState: v.length ? (v[0].readyState + '/' + v[0].error) : null,
                iframes: document.querySelectorAll('iframe').length,
                canvases: document.querySelectorAll('canvas').length,
                scripts: document.scripts.length,
                playerCls: p ? String(p.className).slice(0, 200) : null
              };
            } catch (e) { return { err: String(e) }; }
          })()`),
          5000,
          'dom dump'
        );
        res.dom = dom;
        log('dom: ' + JSON.stringify(dom).slice(0, 400));
      } catch (e) {
        res.dom = { err: e instanceof Error ? e.message : String(e) };
      }
    }
  } catch (e) {
    res.status = 'error';
    res.error = e instanceof Error ? e.message : String(e);
  } finally {
    try {
      const topo = await wc.executeJavaScript(
        `(() => {
          const hostPath = (u) => { try { const x = new URL(u); return x.host + x.pathname; } catch { return ''; } };
          const out = { videoCount: document.querySelectorAll('video').length, iframes: [] };
          document.querySelectorAll('iframe').forEach((f) => { const h = hostPath(f.src || ''); if (h) out.iframes.push(h); });
          return out;
        })()`,
        true
      );
      res.frames = topo;
    } catch (e) {
      res.frames = { error: e instanceof Error ? e.message : String(e) };
    }
    try {
      const shotDir = path.join(DATA_DIR, 'shots');
      mkdirSync(shotDir, { recursive: true });
      const img = await wc.capturePage();
      if (img && !img.isEmpty()) {
        const f = path.join(shotDir, `shot-${label || 'x'}.png`);
        writeFileSync(f, img.toPNG());
        log('screenshot ' + path.basename(f));
      }
    } catch {
      /* capture failed */
    }
    if (keepWindow) {
      // Keep the window (and the partition's live network service) around so
      // the verification fetches run in the exact same live session.
      res.window = win;
    } else {
      try {
        await wc.loadURL('about:blank');
      } catch {
        /* already gone */
      }
      try {
        win.destroy();
      } catch {
        /* already gone */
      }
    }
    adblock.hooks.registered().includes('resolver-log') &&
      adblock.hooks.unregister &&
      adblock.hooks.unregister('resolver-log');
  }
  return res;

  function firstSeenMs() {
    const hls = candidates.filter((c) => c.kind === 'hls');
    return hls.length ? Math.min(...hls.map((c) => c.seenMs)) : null;
  }
}

// Structural characterization of a fetched body. We deliberately do NOT decode
// or decode-and-print anything: the gate only needs to know whether the
// captured "playlist" is an ordinary m3u8 or a transformed blob that the
// player's own JS turns into a playlist in-browser.
function analyzeBody(buf) {
  const out = {};
  out.bytes = buf ? buf.length : 0;
  if (!buf || buf.length === 0) return out;
  const t = buf.toString('utf8');
  out.newlines = (t.match(/\n/g) || []).length;
  const s = t.trim();
  out.b64ish = s.length > 64 && s.length % 4 === 0 && /^[A-Za-z0-9+/=]+$/.test(s);
  if (out.b64ish) {
    const d = Buffer.from(s, 'base64');
    out.decodedBytes = d.length;
    out.decodedMagic = d.subarray(0, 8).toString('hex');
    out.isGzip = d.length > 2 && d[0] === 0x1f && d[1] === 0x8b;
    out.isZlib = d.length > 1 && d[0] === 0x78 && (d[1] === 0x9c || d[1] === 0x01 || d[1] === 0xda);
    let pr = 0;
    for (let i = 0; i < d.length; i++) {
      const b = d[i];
      if ((b >= 32 && b < 127) || b === 10) pr++;
    }
    out.decodedPrintable = Math.round((pr / d.length) * 1000) / 1000;
  }
  return out;
}

function summarizeBody(buf) {
  const t = buf ? buf.toString('utf8') : '';
  if (!t) return null;
  const first = t.split('\n').find((l) => l.trim().length > 0) || '';
  return {
    m3u: t.trimStart().startsWith('#EXTM3U'),
    isMaster: t.includes('#EXT-X-STREAM-INF'),
    lines: t.split('\n').length,
    firstLine: first.replace(/\?.*$/, '').trim().slice(0, 120),
    challenge: P.isChallengeText(t.slice(0, 4000))
  };
}

// Fetch from INSIDE the live player page: the exact network path, cookies,
// CORS context and headers the player's own XHRs use. The browser itself sets
// Origin/Referer/UA (forbidden header names), so we pass no headers for
// playlists and only Range for the segment probe.
async function pageFetch(wc, url, headers) {
  const wcx = wc && typeof wc.executeJavaScript === 'function' ? wc : wc && wc.webContents;
  const js = `(async () => {
    try {
      const opts = { credentials: 'include', redirect: 'follow' };
      ${headers ? 'opts.headers = ' + JSON.stringify(headers) + ';' : ''}
      const r = await fetch(${JSON.stringify(url)}, opts);
      const buf = new Uint8Array(await r.arrayBuffer());
      let bin = '';
      const CH = 0x8000;
      for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode.apply(null, buf.subarray(i, i + CH));
      const hdrs = {};
      try {
        for (const [k, v] of r.headers.entries()) hdrs[k.toLowerCase()] = v;
      } catch (e) {}
      return {
        status: r.status,
        contentType: hdrs['content-type'] || '',
        contentEncoding: hdrs['content-encoding'] || '',
        server: hdrs['server'] || '',
        cors: !!hdrs['access-control-allow-origin'],
        finalUrl: r.url,
        b64: btoa(bin)
      };
    } catch (e) {
      return { error: String(e) };
    }
  })()`;
  try {
    return await wcx.executeJavaScript(js, true);
  } catch (e) {
    return { error: 'executeJavaScript: ' + (e instanceof Error ? e.message : String(e)) };
  }
}

async function verifyCapture(source, win) {
  const ses = session.fromPartition('sakuga-resolver');
  const cap = source.captured;
  const verify = { candidates: [] };
  source.verify = verify;
  const hls = cap.candidates.filter((c) => c.kind === 'hls').slice(0, 3);
  if (hls.length === 0) return verify;

  // Frame topology (host+path only) + per-frame fetch probe on the first
  // candidate: tells us which origin context the server actually accepts.
  const frames = [];
  try {
    const walk = (f, d) => {
      if (!f) return;
      const hp = P.hostPath(f.url || '');
      frames.push({ frame: f, host: hp ? hp.host : '', path: hp ? hp.path : '', d });
      if (d < 3) for (const c of f.children || []) walk(c, d + 1);
    };
    walk(win.webContents.mainFrame, 0);
  } catch (e) {
    verify.framesError = e instanceof Error ? e.message : String(e);
  }
  verify.frames = frames.map(({ host, path, d }) => ({ host, path, d }));
  verify.frameProbe = [];
  for (const fr of frames.slice(0, 4)) {
    const pg = await pageFetch(fr.frame, hls[0].url, null);
    verify.frameProbe.push({
      frame: fr.host + fr.path,
      status: pg && pg.error ? 'error: ' + pg.error : pg ? pg.status : undefined,
      bytes: pg && !pg.error && pg.b64 ? Buffer.from(pg.b64, 'base64').length : undefined
    });
  }

  // Plain Node fetch, no session at all (the "without session" arm).
  const plain = async (url, headers) => {
    const out = {};
    try {
      const r = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(20000) });
      const buf = Buffer.from(await r.arrayBuffer());
      const hp0 = P.hostPath(url);
      const hp1 = P.hostPath(r.url || url);
      out.status = r.status;
      out.host = hp0 ? hp0.host : '';
      out.path = hp0 ? hp0.path : '';
      out.contentType = r.headers.get('content-type') || '';
      out.finalPath = hp1 ? hp1.path : '';
      out.redirected = hp1 ? hp1.host !== out.host || hp1.path !== out.path : false;
      out.body = summarizeBody(buf);
      out._text = buf.toString('utf8');
      out.blob = analyzeBody(buf);
    } catch (e) {
      out.status = 'error: ' + (e instanceof Error ? e.message : String(e));
    }
    return out;
  };

  const raws = [];
  for (const c of hls) {
    const rec = { host: c.host, path: c.path };
    // Arm 1: the player's own network path (in-page fetch, same window).
    const pg = win ? await pageFetch(win, c.url, null) : { error: 'no window' };
    if (pg.error) {
      rec.withSession = { host: c.host, path: c.path, error: pg.error };
    } else {
      const buf = Buffer.from(pg.b64 || '', 'base64');
      const hp0 = P.hostPath(c.url);
      const hp1 = P.hostPath(pg.finalUrl || c.url);
      rec.withSession = {
        host: hp0 ? hp0.host : '',
        path: hp0 ? hp0.path : '',
        status: pg.status,
        contentType: pg.contentType,
        contentEncoding: pg.contentEncoding || undefined,
        server: pg.server || undefined,
        cors: pg.cors || undefined,
        finalPath: hp1 ? hp1.path : '',
        redirected: hp1 ? hp1.host !== (hp0 ? hp0.host : '') || hp1.path !== (hp0 ? hp0.path : '') : false,
        body: summarizeBody(buf),
        blob: analyzeBody(buf)
      };
      rec._buf = buf;
      rec._text = buf.toString('utf8');
    }
    // Arm 2: same-session fetch from the main process (reference only; on
    // Electron 44 this path misbehaves with net::ERR_FAILED in some cases).
    try {
      const r = await ses.fetch(c.url, { headers: c.headers, credentials: 'include', signal: AbortSignal.timeout(20000) });
      const t = await r.text();
      rec.sesFetch = { status: r.status, bytes: t.length, m3u: t.trimStart().startsWith('#EXTM3U') };
    } catch (e) {
      rec.sesFetch = { status: 'error: ' + (e instanceof Error ? e.message : String(e)) };
    }
    // Arm 3: no session at all.
    rec.withoutSession = await plain(c.url, c.headers);
    raws.push({ c, rec });
    verify.candidates.push(rec);
    delete rec._buf;
  }

  const isM3u = (o) => !!(o && o.body && o.body.m3u);
  const idx = raws.findIndex(({ rec }) => isM3u(rec.withSession) || isM3u(rec.withoutSession));
  if (idx >= 0) {
    const { c: pc, rec } = raws[idx];
    verify.chosen = { host: pc.host, path: pc.path, via: isM3u(rec.withSession) ? 'session' : 'plain' };
    // Deep check only makes sense for an ordinary (untransformed) playlist.
    const deep = { variant: null, key: null, segment: null };
    verify.deep = deep;
    let mediaUrl = pc.url;
    let mediaText = isM3u(rec.withSession) ? rec._text : (rec.withoutSession._text || '');
    if (P.isMasterPlaylist(mediaText || '')) {
      const vline = P.firstUriLine(mediaText || '');
      if (vline) {
        const variantUrl = P.resolveUri(pc.url, vline);
        const vw = win ? await pageFetch(win, variantUrl, null) : null;
        const vwo = await plain(variantUrl, pc.headers);
        const vhp = P.hostPath(variantUrl);
        deep.variant = {
          host: vhp ? vhp.host : '',
          path: vhp ? vhp.path : '',
          withSession: vw && vw.error ? { error: vw.error } : vw ? { status: vw.status, bytes: Buffer.from(vw.b64 || '', 'base64').length } : { error: 'no window' },
          withoutSession: { status: vwo.status }
        };
      }
    }
    const keyRef = P.keyUri(mediaText || '');
    if (keyRef) {
      const keyUrl = P.resolveUri(mediaUrl, keyRef);
      const khp = P.hostPath(keyUrl);
      const kw = win ? await pageFetch(win, keyUrl, { Range: 'bytes=0-255' }) : null;
      const kwo = await plain(keyUrl, pc.headers);
      deep.key = {
        host: khp ? khp.host : '',
        path: khp ? khp.path : '',
        withSession: kw && kw.error ? { error: kw.error } : kw ? { status: kw.status, bytes: Buffer.from(kw.b64 || '', 'base64').length } : { error: 'no window' },
        withoutSession: { status: kwo.status, bytes: kwo.blob ? kwo.blob.bytes : 0 }
      };
    }
    const segRef = P.firstUriLine(mediaText || '');
    if (segRef && !segRef.startsWith('#')) {
      const segUrl = P.resolveUri(mediaUrl, segRef);
      const shp = P.hostPath(segUrl);
      const sw = win ? await pageFetch(win, segUrl, { Range: 'bytes=0-1023' }) : null;
      const swo = await plain(segUrl, pc.headers);
      deep.segment = {
        host: shp ? shp.host : '',
        path: shp ? shp.path : '',
        withSession: sw && sw.error ? { error: sw.error } : sw ? { status: sw.status, bytes: Buffer.from(sw.b64 || '', 'base64').length } : { error: 'no window' },
        withoutSession: { status: swo.status, bytes: swo.blob ? swo.blob.bytes : 0 }
      };
    }
  }

  for (const { rec } of raws) delete rec._text;
  for (const { rec } of raws) if (rec.withoutSession) delete rec.withoutSession._text;

  // Segment probe: the player was observed requesting segment files (disguised
  // .png/.webm extensions). Fetch the first observed one in-page with a Range
  // and characterize the bytes (TS sync vs transformed blob).
  const segReq = (cap.requests || []).find(
    (r) => r.host && r.path && /seg-\d+-f\d+-v\d+-a\d+\.(png|webp|jpg|jpeg|gif|mp4|ts|m4s|webm)$/.test(r.path)
  );
  if (segReq) {
    const segUrl = 'https://' + segReq.host + segReq.path;
    const pg = win ? await pageFetch(win, segUrl, { Range: 'bytes=0-1879' }) : null;
    verify.segmentProbe = {
      host: segReq.host,
      path: segReq.path,
      withSession: pg && pg.error
        ? { error: pg.error }
        : pg
        ? {
            status: pg.status,
            contentType: pg.contentType || undefined,
            bytes: Buffer.from(pg.b64 || '', 'base64').length,
            magic: Buffer.from(pg.b64 || '', 'base64').subarray(0, 16).toString('hex'),
            tsSync: (() => { const b = Buffer.from(pg.b64 || '', 'base64'); let n = 0; for (let i = 0; i + 188 <= b.length; i += 188) if (b[i] === 0x47) n++; return n; })(),
            blob: analyzeBody(Buffer.from(pg.b64 || '', 'base64'))
          }
        : { error: pg && pg.error ? pg.error : 'no window' }
    };
  }
  return verify;
}
async function run() {
  const result = {
    startedAt: new Date().toISOString(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    sources: []
  };
  const logger = {
    info: (c, m, f) => log(`[adblock] ${m} ${f ? JSON.stringify(f) : ''}`),
    warn: (c, m, f) => log(`[adblock-warn] ${m} ${f ? JSON.stringify(f) : ''}`),
    debug: () => {}
  };
  const adblock = new Adblock({
    dataDir: DATA_DIR,
    appOrigin: null,
    logger,
    customRules: '',
    exemptHosts: []
  });
  setPhase('adblock load');
  await adblock.registerAndLoad();
  setPhase('adblock loaded');

  const ses = session.fromPartition('sakuga-resolver');
  adblock.hooks.attach(ses);

  const srcSel = (process.env.SAKUGA_PROBE_SOURCES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const plan = [
    { id: 'anikoto', query: process.env.SAKUGA_PROBE_ANIKOTO_QUERY || 'naruto' },
    { id: 'reanime', query: process.env.SAKUGA_PROBE_REANIME_QUERY || 'one piece' }
  ].filter((p) => srcSel.length === 0 || srcSel.includes(p.id));
  for (const p of plan) {
    setPhase('source ' + p.id);
    const src = { extension: p.id, query: process.env.SAKUGA_PROBE_QUERY || p.query };
    result.sources.push(src);
    let ext;
    try {
      ext = require(path.join(root, 'extensions', p.id, 'index.js'));
    } catch (e) {
      src.fail = 'extension-load: ' + (e instanceof Error ? e.message : String(e));
      continue;
    }
    try {
      const picked = await pickEmbedStream(ext, p.id, src.query);
      if (picked.fail) {
        src.fail = picked.fail;
        for (const k of ['message', 'title', 'episode', 'server']) if (picked[k]) src[k] = picked[k];
        continue;
      }
      src.title = picked.title;
      src.episode = picked.episode;
      src.server = picked.server;
      src.streamType = picked.stream.type;
      src.streamHeaders = Object.keys((picked.stream && picked.stream.headers) || {});
      const hp = P.hostPath(picked.stream.url);
      src.embed = hp ? { host: hp.host, path: hp.path } : null;
      if (picked.stream.type !== 'embed') {
        src.captured = { status: 'not-embed' };
        continue;
      }
      log(`capture start: ${src.extension} ${src.embed ? src.embed.host + src.embed.path : '?'}`);
      setPhase('capture ' + p.id);
      // The player's own requests pass through adblock (as in production);
      // the verification fetches below exempt the captured hosts so the
      // adblock rule evaluation (referrer-dependent) cannot mask the
      // session-cookie question.
      const cap = await captureEmbed({
        url: picked.stream.url,
        timeoutMs: TIMEOUT_MS,
        adblock,
        logger,
        label: p.id,
        keepWindow: true,
        referer: (picked.stream.headers && (picked.stream.headers.Referer || picked.stream.headers.referer)) || undefined
      });
      src.captured = cap;
      const win = cap.window || null;
      delete cap.window;
      log(
        `capture done: ${src.extension} status=${cap.status} candidates=${cap.candidates.length} clicks=${cap.clicksUsed} popups=${cap.popupsBlocked}`
      );
      if (cap.status === 'captured') {
        setPhase('verify ' + p.id);
        const hosts = [...new Set(cap.candidates.map((c) => c.host))];
        adblock.setExemptHosts(hosts);
        try {
          await verifyCapture(src, win);
        } catch (e) {
          src.verify = { error: e instanceof Error ? e.message : String(e) };
        }
        adblock.setExemptHosts([]);
      }
      if (win) {
        try {
          await win.webContents.loadURL('about:blank');
        } catch {
          /* already gone */
        }
        try {
          win.destroy();
        } catch {
          /* already gone */
        }
      }
      // Strip candidate internals (full URLs, header values) only AFTER verify
      // has used them; the result file keeps host+path and header names only.
      cap.candidates = cap.candidates.map((c) => ({
        host: c.host,
        path: c.path,
        kind: c.kind,
        status: undefined,
        contentType: undefined,
        seenMs: c.seenMs,
        headers: Object.keys(c.headers)
      }));
      for (const c of cap.candidates) {
        const e = cap.requests.find((r) => r.host === c.host && r.path === c.path);
        if (e) {
          c.status = e.status;
          c.contentType = e.contentType;
        }
      }
    } catch (e) {
      src.fail = src.fail || 'probe: ' + (e instanceof Error ? e.message : String(e));
    }
  }

  setPhase('write result');
  writeFileSync(OUT, JSON.stringify(result, null, 2));
  log('result written to ' + path.basename(OUT));
  app.quit();
}

app.whenReady().then(() => {
  setPhase('ready');
  run().catch((e) => {
    console.error('probe failed:', e);
    try {
      writeFileSync(
        OUT,
        JSON.stringify(
          { error: 'run failed: ' + (e instanceof Error ? e.message : String(e)), phase },
          null,
          2
        )
      );
    } catch {
      /* ignore */
    }
    app.exit(1);
  });
});
