/**
 * LIVE test: the AnimeHeaven CDN's `Sec-Fetch-Site` quirk, and the app's
 * per-host `mediaHeaders()` rule that fixes it. Requires internet; the Electron
 * half additionally needs a display (DISPLAY) and a built dist/.
 *
 * The pair of claims that matters, and how each is proven:
 *
 *  A. the CDN really does reject the header. Node `fetch` can send `Sec-Fetch-*`
 *     (browsers cannot — they own those headers), so the same freshly resolved
 *     url is requested three ways: without them, with `cross-site`, and with
 *     `same-site`. That is the control: with it, the app's request shape is
 *     proven to be the failing one.
 *  B. the production path fixes it inside the app: the stream url comes from the
 *     real extension through the real IPC resolver, is loaded in the real
 *     renderer by a real `<video>`, and answers `206` — while Chromium stamps
 *     `Sec-Fetch-Site: cross-site` on that renderer request exactly as it does
 *     when the player fails. A. + B. together are the A/B: the only difference
 *     is the app's hook.
 *  C. the rule is not global: the running app logs the rule set it applied (that
 *     log line exists for users, not for tests - a source changing request
 *     headers belongs in the app log), and the live test reads it back: exactly
 *     the declared host family, and nothing else. Requests to every other host
 *     keep the headers Chromium sends; `tests/live/embed-real.live.ts` is what
 *     exercises those other hosts through the same dispatcher.
 *
 * It never asserts exact result counts (the site adds episodes constantly).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, writeFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const nodeRequire = createRequire(__filename);
const ext = nodeRequire('../../extensions/animeheaven/index.js');

const root = path.resolve(__dirname, '..', '..');
const hasDisplay = !!process.env.DISPLAY;

/** resolve a fresh stream url (tokens rotate, so nothing may be cached) */
async function freshStream(): Promise<{ url: string; headers: Record<string, string>; pageUrl: string }> {
  const hits = await ext.search('overlord', 1);
  assert.equal(hits.error, undefined, hits.message);
  const hit = hits.find((h: any) => h.title === 'Overlord');
  assert.ok(hit, 'Overlord must be findable on the live site');
  const eps = await ext.getEpisodes(hit.id);
  assert.equal(eps.error, undefined, eps.message);
  const ep = eps[0];
  const servers = await ext.getServers(ep.id);
  assert.equal(servers.error, undefined, servers.message);
  const st = await ext.getStream(servers[0].id);
  assert.equal(st.error, undefined, st.message);
  assert.match(st.url, /^https:\/\/[a-z0-9-]+\.animeheaven\.me\/.+\.mp4/);
  return st;
}

async function head(url: string, headers: Record<string, string>) {
  const r = await fetch(url, { headers: { Range: 'bytes=0-1023', ...headers } });
  const body = r.status >= 400 ? (await r.text()).slice(0, 120) : '';
  return {
    status: r.status,
    type: r.headers.get('content-type'),
    range: r.headers.get('content-range'),
    body: body.replace(/\s+/g, ' ').trim().slice(0, 80)
  };
}

test('live A: the CDN rejects Sec-Fetch-Site: cross-site and accepts the same url without it', async () => {
  const st = await freshStream();

  const control = await head(st.url, { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'video' });
  assert.equal(
    control.status,
    400,
    'the control must fail: with the header Chromium sends from a file:// page, the CDN answers 400'
  );
  assert.match(String(control.type), /text\/html/, 'the 400 body is an html error page, not a video');
  assert.equal(control.range, null, 'the 400 carries no content-range');

  const fixed = await head(st.url, {});
  assert.equal(fixed.status, 206, 'the same url answers 206 without that header');
  assert.match(String(fixed.type), /^video\//);
  assert.match(String(fixed.range), /^bytes 0-1023\/\d+$/, 'and it is a real seekable range response');

  // it is specifically `cross-site` that is rejected, not the header's presence
  const sameSite = await head(st.url, { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Dest': 'video' });
  assert.equal(sameSite.status, 206);
  const destOnly = await head(st.url, { 'Sec-Fetch-Dest': 'video' });
  assert.equal(destOnly.status, 206);

  // and the extension's own header bundle is not what breaks it: it carries no
  // Sec-Fetch-* header at all
  const withExtHeaders = await head(st.url, st.headers || {});
  assert.equal(withExtHeaders.status, 206);
  assert.ok(
    !Object.keys(st.headers || {}).some((k) => k.toLowerCase().startsWith('sec-fetch-')),
    'the extension must not try to set a Sec-Fetch-* header (web content cannot own those)'
  );
});

test('live A2: the rule the shipped extension declares is the one that covers the live host', async () => {
  const st = await freshStream();
  const host = new URL(st.url).hostname;
  const rules = (ext as any).mediaHeaders();
  assert.equal(rules.length, 1);
  assert.equal(rules[0].host, '*.animeheaven.me');
  assert.deepEqual(rules[0].remove, ['sec-fetch-site']);
  // the host that actually served the url must be covered by that pattern
  assert.ok(host.endsWith('.animeheaven.me'), `unexpected media host ${host}`);
});

// ---------------------------------------------------------------------------
// B + C: the app itself. Needs a display (the renderer has to actually play).
// ---------------------------------------------------------------------------

const APP_EVAL = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { steps: [] };
  const step = (name, value) => { out.steps.push(name); out[name] = value; };
  try {
    const exts = await window.sakuga.listExtensions();
    const ah = exts.find((e) => e.id === 'animeheaven');
    step('extension', ah ? { id: ah.id, version: ah.version, enabled: ah.enabled } : null);
    if (!ah || !ah.enabled) { out.aborted = 'animeheaven extension is not enabled'; return JSON.stringify(out); }

    // the bridge method's name changed with the channel's
    // meaning ('browse:search' is AniList titles now); the cross-source rows
    // this test wants come from 'sources:search'. The assertion is unchanged.
    const hits = await window.sakuga.searchCross({ query: 'overlord', page: 1, extensionIds: ['animeheaven'] });
    const list = (hits.byExtension && hits.byExtension.animeheaven) || [];
    out.searchErrors = hits.errors || null;
    const hit = list.find((h) => h.title === 'Overlord');
    step('show', hit ? { id: hit.id, title: hit.title } : null);
    if (!hit) { out.aborted = 'Overlord not found'; return JSON.stringify(out); }

    const eps = await window.sakuga.getEpisodes('animeheaven', hit.id);
    const epList = Array.isArray(eps) ? eps : eps.episodes || [];
    step('episodeCount', epList.length);
    const ep = epList[0];
    const servers = await window.sakuga.getServers('animeheaven', ep.id);
    const srvList = Array.isArray(servers) ? servers : servers.servers || [];
    const server = srvList.find((s) => !s.adult && !s.nsfw) || srvList[0];
    step('server', server ? { id: server.id, name: server.name, kind: server.kind } : null);

    const st = await window.sakuga.getStream('animeheaven', server.id);
    step('stream', {
      urlHost: (function () { try { return new URL(st.url).hostname; } catch { return null; } })(),
      quality: st.quality,
      kind: st.kind,
      headerNames: Object.keys(st.headers || {}).sort()
    });
    if (!st || !st.url) { out.aborted = 'no stream url'; return JSON.stringify(out); }

    // 1. a renderer fetch: Chromium stamps Sec-Fetch-Site: cross-site here (the
    //    page is file://), so this request is shaped exactly like the failing
    //    player request.
    let fr = null, fErr = '';
    try {
      const res = await fetch(st.url, { headers: { Range: 'bytes=0-1023' } });
      fr = {
        status: res.status,
        type: res.headers.get('content-type'),
        range: res.headers.get('content-range'),
        bytes: (await res.arrayBuffer()).byteLength
      };
    } catch (e) { fErr = String((e && e.message) || e); }
    step('pageFetch', fr); step('pageFetchError', fErr);

    // 2. the player itself: a real <video> in the renderer.
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    const events = [];
    await new Promise((resolve) => {
      const done = () => resolve(null);
      const t = setTimeout(done, 45000);
      v.addEventListener('loadeddata', () => { events.push('loadeddata'); clearTimeout(t); done(); });
      v.addEventListener('error', () => {
        events.push('error');
        out.videoError = v.error ? { code: v.error.code, message: v.error.message } : null;
        clearTimeout(t); done();
      });
      v.src = st.url;
      document.body.appendChild(v);
      v.play().catch(() => {});
    });
    await sleep(600);
    step('videoEvents', events);
    step('video', {
      readyState: v.readyState,
      networkState: v.networkState,
      width: v.videoWidth,
      height: v.videoHeight,
      duration: Number(v.duration),
      currentTime: Number(v.currentTime)
    });
    v.pause();
    v.remove();

  } catch (e) {
    out.error = String((e && (e.stack || e.message)) || e);
  }
  return JSON.stringify(out);
})()`;

test('live B+C: in the app the stream answers 206 and plays; only declared hosts are touched', async (t) => {
  if (!hasDisplay) {
    t.skip('no DISPLAY: the renderer half needs a display (run with the layout gates)');
    return;
  }
  const electron = nodeRequire('electron');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sakuga-bug31-'));
  writeFileSync(
    path.join(dir, 'window-state.json'),
    JSON.stringify({ bounds: { x: 0, y: 0, width: 1280, height: 800 }, maximized: false })
  );
  const evalOut = path.join(dir, 'eval.json');
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    SAKUGA_DATA_DIR: dir,
    SAKUGA_INITIAL_HASH: '#/browse',
    SAKUGA_ENABLE_MOCK: '1',
    SAKUGA_EVAL: APP_EVAL,
    SAKUGA_EVAL_OUT: evalOut
  };
  delete env.SAKUGA_DEV;
  delete env.SAKUGA_DEV_URL;
  const r = spawnSync(electron, ['.'], { cwd: root, env, encoding: 'utf8', timeout: 180_000 });
  if (!existsSync(evalOut)) {
    console.error((r.stdout || '') + (r.stderr || ''));
    assert.fail('the app did not produce eval output (did it start at all?)');
  }
  const res = JSON.parse(readFileSync(evalOut, 'utf8'));
  const logEntries = readLogEntries(dir);

  console.log('bug31 app run:', JSON.stringify(res).slice(0, 1200));
  assert.equal(res.error, undefined, res.error);
  assert.equal(res.aborted, undefined, res.aborted);
  assert.equal(res.extension?.enabled, true, 'the shipped extension must be enabled');
  assert.ok(res.stream?.urlHost?.endsWith('.animeheaven.me'), `media host: ${res.stream?.urlHost}`);
  assert.ok(
    (res.stream?.headerNames || []).every((n: string) => !n.toLowerCase().startsWith('sec-fetch-')),
    `resolver headers: ${JSON.stringify(res.stream?.headerNames)}`
  );

  // B: the renderer request that Chromium stamps cross-site now gets the video
  assert.ok(res.pageFetch, `renderer fetch failed: ${res.pageFetchError}`);
  assert.equal(res.pageFetch.status, 206, 'renderer fetch must answer 206 (the header rule regressed)');
  assert.match(String(res.pageFetch.type), /^video\//);
  assert.equal(res.pageFetch.bytes, 1024);

  // ...and the player actually has a decodable stream
  assert.ok(res.video.readyState >= 3, `readyState=${res.video.readyState} events=${JSON.stringify(res.videoEvents)} error=${JSON.stringify(res.videoError || null)}`);
  assert.ok(res.video.width > 0 && res.video.height > 0, 'the video has real dimensions');
  assert.ok(res.video.duration > 60, `duration=${res.video.duration}`);
  assert.equal(res.videoError, undefined, 'no media error');

  // C: what the app says it applied - exactly the declared host family.
  const applied = logEntries.filter(
    (e) => e.component === 'media-headers' && /media header rule\(s\) active/.test(e.message)
  );
  assert.equal(applied.length, 1, `expected one rule-set log entry, got ${JSON.stringify(applied)}`);
  const rules = (applied[0].fields as any)?.rules;
  assert.ok(Array.isArray(rules), `rule log has no list: ${JSON.stringify(applied[0])}`);
  assert.equal(rules.length, 1, `only the shipped rule may be active: ${JSON.stringify(rules)}`);
  assert.match(rules[0], /^\*\.animeheaven\.me -sec-fetch-site \(from animeheaven@\d+\.\d+\.\d+\)$/, rules[0]);
  // nothing blanket-ish crept in
  assert.ok(
    !logEntries.some((e) => e.component === 'media-headers' && /\*\.[*]?\)|\"\*\"/.test(JSON.stringify(e.fields || {}))),
    'a rule matching everything must never be applied'
  );
  assert.ok(
    !logEntries.some((e) => e.component === 'media-headers' && e.level === 'error'),
    `media-headers logged an error: ${JSON.stringify(logEntries.filter((e) => e.level === 'error'))}`
  );
});

/** The app writes JSON-lines logs under <dataDir>/logs; read them back. */
function readLogEntries(dir: string): Array<{ level: string; component: string; message: string; fields?: unknown }> {
  const logDir = path.join(dir, 'logs');
  if (!existsSync(logDir)) return [];
  const out: any[] = [];
  for (const name of readdirSync(logDir)) {
    if (!name.endsWith('.log')) continue;
    for (const line of readFileSync(path.join(logDir, name), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        /* a partial line at flush time: skip it */
      }
    }
  }
  return out;
}
