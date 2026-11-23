#!/usr/bin/env node
/**
 * desktop layout gate — the "cel & pencil" UI at real window sizes.
 *
 *   npm run test:layout          (builds first)
 *   node scripts/layout-check.mjs [--themes dark,light] [--sizes 1366x768,...]
 *
 * Launches the BUILT app (temp data dir, mock source, saved window size, the
 * theme written explicitly) and asserts, per window × theme:
 *
 *  F1  every Browse feed row has ZERO placeholder tiles once it settles and
 *      its first child is a real card whose <img> points at the cover cache
 * (the first 12 tiles stayed "loading" for ever);
 *  N1  the timeline nav fits inside the top bar and the window;
 *  N2  the playhead sits under the active nav item (±2 px, both edges);
 *  O1  no horizontal overflow of the document or the content pane on
 *      Browse, Library, Discover, Settings and a title page;
 *  T1  title page: the cover box is left of the facts column and does not
 * intersect it (the title used to be drawn over the cover);
 *  T2  title page: episode cells are at least 36 px in both directions;
 *  C1  the shipped contrast detector (D8, core/mobile-test.ts) and the
 *      overflow detector (D1) report nothing on each page — the same code the
 *      strict phone walk runs, not a copy;
 *  A1  at rest (3 s after the page settles) no CSS animation is running in two
 * samples 600 ms apart (a one-shot fade landing at the instant is not "at rest")
 *      except on loading placeholders (the resource budget: nothing loops).
 *
 * The mock title page used is AniList 16498 (the fixture the earlier gates
 * use); its provider data may be unavailable offline, in which case T1/T2
 * say so instead of passing silently.
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';


// the scratch data folders this run makes are removed when it ends
// (they were left behind and filled /tmp, which is RAM on this machine).
const __scratchDirs = new Set();
process.on('exit', () => {
  for (const d of __scratchDirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* already gone */
    }
  }
});

const require = createRequire(import.meta.url);
const root = process.cwd();
const electron = require('electron');

const ALL_SIZES = [
  { w: 1024, h: 768 },
  { w: 1366, h: 768 },
  { w: 1920, h: 1080 }
];
let SIZES = ALL_SIZES;
let themes = ['dark', 'light'];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--themes') themes = (argv[++i] || '').split(',').filter(Boolean);
  else if (argv[i] === '--sizes') {
    const want = (argv[++i] || '').split(',');
    SIZES = ALL_SIZES.filter((s) => want.includes(`${s.w}x${s.h}`));
  } else {
    console.error('usage: node scripts/layout-check.mjs [--themes dark,light] [--sizes WxH,...]');
    process.exit(2);
  }
}

const SHIPPED = require(path.join(root, 'dist', 'core', 'mobile-test.js'));
const DETECTOR_SRC = SHIPPED.DETECTORS;
if (typeof DETECTOR_SRC !== 'string' || DETECTOR_SRC.length < 1000) {
  throw new Error('core/mobile-test.ts no longer exports the D1-D8 detector template');
}

const HELPERS = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (s, r) => (r || document).querySelector(s);
  const qa = (s, r) => [...(r || document).querySelectorAll(s)];
  const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const wait = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(100); } return false; };
  const overflow = () => {
    const c = q('#content');
    return {
      doc: document.documentElement.scrollWidth - window.innerWidth,
      content: c ? c.scrollWidth - c.clientWidth : 0
    };
  };
  const nav = () => {
    const bar = box(q('.topbar'));
    const items = qa('#nav .nav-item').map(box);
    const active = q('#nav .nav-item.active');
    const ph = q('#nav .tl-playhead');
    const qs = q('.quick-search');
    const qb = qs && getComputedStyle(qs).visibility !== 'hidden' ? box(qs) : null;
    return {
      inside: items.every((i) => i.l >= bar.l - 0.5 && i.r <= Math.min(bar.r, window.innerWidth) + 0.5 && i.t >= bar.t - 0.5 && i.b <= bar.b + 0.5),
      // no nav item may sit under the quick search (it hid "Settings" at 1024)
      clearOfSearch: !qb || items.every((i) => i.r <= qb.l + 0.5 || i.l >= qb.r - 0.5),
      count: items.length,
      active: active ? box(active) : null,
      playhead: ph ? box(ph) : null,
      playheadOn: !!q('#nav.has-playhead')
    };
  };
  const det = () => {
    const d = ${DETECTOR_SRC};
    const f = (d && d.failures) || [];
    return { d1: f.filter((x) => x.startsWith('d1:')), d8: f.filter((x) => x.startsWith('d8:')), counts: d && d.counts };
  };
  // an animation counts as "at rest" only if it is running in two
  // samples 600 ms apart on the same element. A one-shot entrance (a cover's
  // 160 ms fade-in that finishes loading at the sampling instant) cannot be in
  // both; anything that loops or never ends still is.
  const runningNow = () => (document.getAnimations ? document.getAnimations() : [])
    .filter((a) => a.playState === 'running')
    .map((a) => ({ a, t: a.effect && a.effect.target }));
  const nameOf = (t) => t ? (t.className && t.className.baseVal !== undefined ? t.className.baseVal : String(t.className || t.tagName)) : '?';
  const looping = async () => {
    const first = runningNow();
    await sleep(600);
    const second = runningNow();
    return second
      .filter((x) => first.some((y) => y.a === x.a || (y.t && y.t === x.t && y.a.animationName && y.a.animationName === x.a.animationName)))
      .map((x) => nameOf(x.t))
      .filter((c) => !/skeleton|sk-line|sk-cover|resolving-spin/.test(c));
  };
`;

const PAGE_EVAL = (route) => `(async () => {
  try {
${HELPERS}
  const out = { route: ${JSON.stringify(route)} };
  await wait(() => q('#content > *'), 8000);
  if (${JSON.stringify(route)} === 'browse') {
    await wait(() => {
      const rows = qa('.latest-row');
      return rows.length > 0 && rows.every((r) => r.querySelector(':scope > .anime-card') || r.closest('.latest-section').querySelector('.latest-error:not([hidden])'));
    }, 30000);
    await sleep(1500);
    out.rows = qa('.latest-section').filter((s) => s.querySelector('.latest-row')).map((s) => {
      const row = s.querySelector('.latest-row');
      const first = row.firstElementChild;
      const img = first ? first.querySelector('img') : null;
      return {
        name: (s.querySelector('.latest-name') || {}).textContent || '?',
        skeletons: row.querySelectorAll(':scope > .skeleton').length,
        cards: row.querySelectorAll(':scope > .anime-card').length,
        firstIsCard: !!first && first.classList.contains('anime-card'),
        firstSrc: img ? (img.getAttribute('src') || '') : '',
        firstPlaceholder: !!(first && first.querySelector('.card-cover.no-cover')),
        error: !!s.querySelector('.latest-error:not([hidden])'),
        rowRight: row.getBoundingClientRect().right
      };
    });
    out.winW = window.innerWidth;
  }
  if (${JSON.stringify(route)}.startsWith('title/')) {
    await wait(() => q('.detail-header .detail-title') || q('.detail-header .error-text, .detail-header .empty-text'), 25000);
    await wait(() => q('.ep-sheet .ep-cell') || q('.detail-episodes .browse-status'), 8000);
    const cover = q('.detail-header > .detail-cover');
    const main = q('.detail-header > .detail-main');
    out.title = cover && main && q('.detail-header .detail-title') ? { cover: box(cover), main: box(main) } : null;
    out.cells = qa('.ep-sheet .ep-cell').slice(0, 30).map(box);
  }
  await sleep(3000);
  out.nav = nav();
  out.overflow = overflow();
  out.det = det();
  out.looping = await looping();
  return JSON.stringify(out);
  } catch (e) { return JSON.stringify({ err: String(e && e.stack || e) }); }
})()`;

function boot({ size, theme, hash, evalJs }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sakuga-layout-'));
__scratchDirs.add(dir);
  writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ themeMode: theme, restoreLastPage: false }));
  writeFileSync(
    path.join(dir, 'window-state.json'),
    JSON.stringify({ bounds: { x: 0, y: 0, width: size.w, height: size.h }, maximized: false })
  );
  const evalOut = path.join(dir, 'eval.json');
  const shot = path.join(shotDir, `${hash.replace(/[^a-z0-9]+/gi, '-')}-${size.w}x${size.h}-${theme}.png`);
  const env = {
    ...process.env,
    DISPLAY: process.env.DISPLAY || ':0',
    SAKUGA_DATA_DIR: dir,
    SAKUGA_INITIAL_HASH: hash,
    SAKUGA_ENABLE_MOCK: '1',
    SAKUGA_EVAL: evalJs,
    SAKUGA_EVAL_OUT: evalOut,
    SAKUGA_SCREENSHOT: shot
  };
  delete env.SAKUGA_DEV;
  delete env.SAKUGA_DEV_URL;
  spawnSync(electron, ['.'], { cwd: root, env, encoding: 'utf8', timeout: 180_000 });
  if (!existsSync(evalOut)) return { err: `no eval output (${hash} ${size.w}x${size.h} ${theme})` };
  const raw = readFileSync(evalOut, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    return { err: 'eval output is not JSON: ' + raw.slice(0, 200) };
  }
}

const shotDir = path.join(os.tmpdir(), 'sakuga-layout-shots');
mkdirSync(shotDir, { recursive: true });
const fails = [];
let oks = 0;
const note = (ok, msg) => {
  if (ok) oks++;
  else fails.push(msg);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
};

const ROUTES = ['browse', 'library', 'discover', 'settings', 'title/16498'];
for (const size of SIZES) {
  for (const theme of themes) {
    for (const route of ROUTES) {
      const tag = `${size.w}x${size.h} ${theme} #/${route}`;
      const r = boot({ size, theme, hash: `#/${route}`, evalJs: PAGE_EVAL(route) });
      if (r.err) {
        note(false, `${tag}: ${r.err.split('\n')[0]}`);
        continue;
      }
      if (route === 'browse') {
        note(Array.isArray(r.rows) && r.rows.length > 0, `${tag} F1: feed rows present (${(r.rows || []).length})`);
        // F2: browsing pages fill the window — the first
        // row reaches within 80 px of the window's right edge
        const firstRow = (r.rows || [])[0];
        if (firstRow) note(firstRow.rowRight >= r.winW - 80, `${tag} F2: the feed fills the window (row right ${Math.round(firstRow.rowRight)} of ${r.winW})`);
        for (const row of r.rows || []) {
          if (row.error) {
            console.log(`   note ${tag}: ${row.name} answered with its error state (a live site), not judged`);
            continue;
          }
          note(row.skeletons === 0, `${tag} F1 ${row.name}: no placeholder tiles left (${row.skeletons})`);
          // a real card whose cover either loaded through the cache or was
          // answered "no such cover upstream" (the placeholder); a skeleton
          // tile is neither (the mock fixture carries dead cover URLs)
          note(
            row.firstIsCard && (row.firstSrc.startsWith('covercache://') || row.firstPlaceholder),
            `${tag} F1 ${row.name}: card 1 is a real card (${row.firstSrc.slice(0, 14) || (row.firstPlaceholder ? 'placeholder: no cover upstream' : 'none')})`
          );
        }
      }
      if (route.startsWith('title/')) {
        if (r.title) {
          const c = r.title.cover;
          const m = r.title.main;
          note(c.r <= m.l + 0.5, `${tag} T1: cover (right ${Math.round(c.r)}) is left of the facts column (left ${Math.round(m.l)})`);
          note(c.w >= 120 && c.h >= 180, `${tag} T1: cover is a real column (${Math.round(c.w)}x${Math.round(c.h)})`);
          const cells = r.cells || [];
          if (cells.length) note(cells.every((x) => x.w >= 36 && x.h >= 36), `${tag} T2: ${cells.length} episode cells are >= 36 px`);
          else console.log(`   note ${tag}: the provider stated no episode count, T2 not measurable`);
        } else {
          console.log(`   note ${tag}: the provider did not answer for the title page; T1/T2 not measurable`);
        }
      }
      note(r.nav && r.nav.count >= 5 && r.nav.inside && r.nav.clearOfSearch, `${tag} N1: ${r.nav ? r.nav.count : 0} nav items inside the top bar and clear of the search box (${r.nav && r.nav.clearOfSearch ? 'clear' : 'OVERLAP'})`);
      if (r.nav && r.nav.active && r.nav.playhead) {
        const a = r.nav.active;
        const p = r.nav.playhead;
        note(r.nav.playheadOn && Math.abs(a.l - p.l) <= 2 && Math.abs(a.r - p.r) <= 2, `${tag} N2: playhead under the active item (Δl ${Math.round(p.l - a.l)}, Δr ${Math.round(p.r - a.r)})`);
      } else {
        note(false, `${tag} N2: no active item / playhead measured`);
      }
      note(r.overflow && r.overflow.doc <= 1 && r.overflow.content <= 1, `${tag} O1: no horizontal overflow (doc ${r.overflow?.doc}, content ${r.overflow?.content})`);
      note(r.det && r.det.d1.length === 0, `${tag} C1 D1: ${r.det ? r.det.d1.slice(0, 2).join(' | ') || 'clean' : 'no measurement'}`);
      note(r.det && r.det.d8.length === 0, `${tag} C1 D8: ${r.det ? r.det.d8.slice(0, 2).join(' | ') || 'clean' : 'no measurement'}`);
      note(Array.isArray(r.looping) && r.looping.length === 0, `${tag} A1: nothing animates at rest (${(r.looping || []).slice(0, 3).join(', ') || 'none'})`);
    }
  }
}

console.log(`\nscreenshots: ${shotDir}`);
if (fails.length) {
  console.log(`\n${fails.length} FAILS (${oks} ok)`);
  for (const f of fails) console.log('  - ' + f);
  process.exit(1);
}
console.log(`\nPASS layout gate: ${SIZES.length} windows x ${themes.length} themes x ${ROUTES.length} pages, ${oks} ok`);
