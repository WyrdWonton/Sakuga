/**
 * Headless mobile test driver.
 *
 * Runs only when SAKUGA_MOBILE_TEST_OUT is set (scripts/run-mobile.mjs).
 * Mirrors the core/embed-test.ts pattern: it executes in the main process
 * of the REAL app, so it uses the app's actual IPC handler map, database,
 * extension loader and cover cache:
 *
 *   1. Seeds a small library in the temp data dir (mock source) so
 *      Library / Detail / Play have content.
 *   2. Starts the real remote server (RemoteServer + RemoteAuthService +
 *      createRemoteApi) in 'local' mode on an ephemeral 127.0.0.1 port.
 *   3. Opens a HIDDEN BrowserWindow whose main-world preload
 *      (mobile-test-preload.ts) wraps fetch before the remote bridge
 *      captures it, with phone device emulation (390x844, DSR 3, iPhone
 *      UA, CDP touch emulation) in its own session partition.
 *   4. The window first lands on the pairing page (401); it is paired
 *      with a generated 6-digit code through the real /api/pair endpoint,
 *      exactly like a real phone.
 *   5. Walks every page and tab at 360x740, 390x844, 430x932 and
 * 820x1180, in normal and standalone-emulated modes,
 *      asserting per
 *      page: no console errors/warnings, no horizontal overflow, tab bar
 *      visible and not overlapping content, primary buttons >= 44px, no
 *      denied channel invocations, plus the eight automatic layout detectors (D1-D7 layout, D8 WCAG text contrast)
 *. Screenshots at 390x844 (both modes) go to tmp/mobile-shots/.
 *
 * The result JSON is written to SAKUGA_MOBILE_TEST_OUT and the app quits.
 *
 * SAKUGA_CARDS_PROBE=1 prints the layout measurements (33/34) as 'CARDS {...}'
 * JSON lines on stdout. It measures only: no assertion, and no detector changes.
 */
import { app, BrowserWindow } from 'electron';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { seedMobileLibrary } from './dev/mobile-seed';
import { getHandlerMap } from './ipc-registry';
import type { Logger } from './log/logger';
import { createRemoteApi, type RemoteApiDeps } from './remote/api';
import { REMOTE_COOKIE, RemoteAuthService } from './remote/auth';
import { RemoteServer } from './remote/server';
import { StreamProxy } from './remote/proxy';
import type { FetchStreamHandle } from './net/fetcher';
import {
  OVERLAP_MIN_AREA_PX2,
  OVERLAP_MIN_FRACTION,
  lineRectsCollide
} from '../shared/layout-geometry';

export interface MobileTestOptions {
  /** Result JSON path (the SAKUGA_MOBILE_TEST_OUT env var). */
  out: string;
  /** Built renderer (dist/renderer) served by the test remote server. */
  rendererDir: string;
  logger: Logger;
  /** The app's cover cache, so GET /cover/* behaves like production. */
  covers?: RemoteApiDeps['covers'];
  /** the manga image cache (reader pages and manga covers on the phone). */
  mangaCache?: RemoteApiDeps['mangaCache'];
  // resolver session wiring for the test remote API, so the
  // phone's resolved streams are served through the capture session exactly
  // like the app's real remote access server (main.ts).
  sessionFetchImpl?: (
    partition: string,
    url: string,
    opts: { headers: Record<string, string>; timeoutMs: number }
  ) => Promise<FetchStreamHandle>;
  resolverSessionFor?: (url: string) => string | null;
  /** Run the ad-free resolver phase (mock-embed-ok / mock-embed-fail). */
  resolverPhase?: boolean;
}

interface BtnProbe {
  c: string;
  h: number;
}
interface Probe {
  innerWidth: number;
  innerHeight: number;
  dpr: number;
  scrollW: number;
  isPhone: boolean;
  remote: boolean;
  hash: string;
  tabbar: { top: number; bottom: number; h: number } | null;
  contentPadBottom: string | null;
  maxBottom: number;
  worst: string | null;
  sheetOpen: boolean;
  btns: BtnProbe[];
  denied: { u: string; e: string; ch: string }[];
  failed: { u: string; e: string; ch: string }[];
  callCount: number;
}
export interface MobilePageResult {
  id: string;
  ok: boolean;
  failures: string[];
  shot: string | null;
  shotPx?: { width: number; height: number };
  inner?: { w: number; h: number; dpr: number };
  scrollW?: number;
  isPhone?: boolean;
  remote?: boolean;
  tabbar?: { top: number; bottom: number; h: number } | null;
  maxBottom?: number;
  btns?: BtnProbe[];
  denied?: { u: string; e: string; ch: string }[];
  failed?: { u: string; e: string; ch: string }[];
  callCount?: number;
  /** failures from the seven automatic layout detectors. */
  detectorFailures?: string[];
  /** how many elements the layout checks measured (-1 = not run). */
  cardsChecks?: number;
  /** how many elements the Search section's checks measured (-1 = not run). */
  searchbarChecks?: number;
  /** how many elements the row-fill and panel checks measured (-1 = not run). */
  rowfillChecks?: number;
  consoleErrors: string[];
}
/** one library harness case result. */
export interface MobileLibCaseResult {
  id: string;
  ok: boolean;
  failures: string[];
  /** Short evidence (column counts, card tops, ...). */
  detail: string;
}
export interface MobileSizeResult {
  label: string;
  /** presentation mode walked (label also carries it). */
  mode: Mode;
  width: number;
  height: number;
  pages: MobilePageResult[];
  tabs: MobilePageResult[];
  /** library harness cases (seeded data, per size x mode). */
  libraryCases?: MobileLibCaseResult[];
  /** detail page harness cases (full + none entries). */
  detailCases?: MobileLibCaseResult[];
  playerCases?: MobileLibCaseResult[];
  /** settings harness cases (height, groups, labels). */
  settingsCases?: MobileLibCaseResult[];
}
export interface MobileTestResult {
  ok: boolean;
  port: number;
  pairingPageSeen: boolean;
  paired: boolean;
  pairingPhaseConsole: string[];
  sizes: MobileSizeResult[];
  errors: string[];
  screenshots: string[];
  /**
 * mirrors SAKUGA_MOBILE_TEST_STRICT. When true the
   * launcher exits non-zero on page/tab (detector) failures.
   */
  strict: boolean;
  /**
 * which theme this walk ran in (SAKUGA_MOBILE_THEME,
   * seeded into the scratch data dir by scripts/run-mobile.mjs before boot,
   * so the whole run paints in that theme the way a saved setting does).
   */
  theme?: string;
  /** ad-free resolver phase (mock-embed-ok / -fail). */
  resolver?: MobileResolverResult | null;
}

export interface MobileResolverResult {
  /** The "Ad-free" chip was visible with a <video> (resolved hls rendered). */
  okChip: boolean;
  /** The fallback iframe (player page) was shown for the challenge fixture. */
  okIframe: boolean;
  /** The issued stream: url should be a /proxy/ path, type hls, resolved true. */
  issued: { url: string; type?: unknown; resolved?: unknown } | null;
  /** Status of GETting the issued master playlist through the proxy. */
  masterStatus: number;
  /** Status of GETting the child (media) playlist through the proxy. */
  mediaStatus: number;
  /** Status of GETting the key through the proxy. */
  keyStatus: number;
  /** Status of GETting a segment through the proxy. */
  segStatus: number;
  /** Status of GETting a tampered-signature proxy URL (expected 403). */
  tamperedStatus: number;
  failures: string[];
  /** Console messages (error/warning) captured during the phase. */
  console: string[];
}

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const SIZES_ALL = [
  { label: '360x740', w: 360, h: 740 },
  { label: '390x844', w: 390, h: 844 },
  { label: '430x932', w: 430, h: 932 },
  { label: '820x1180', w: 820, h: 1180 }
] as const;

/**
 * Debug-only narrowing: `SAKUGA_MOBILE_ONLY_SIZES=390x844` walks
 * one size instead of four, so a case under development takes ~40s rather
 * than ~4min. The default is every size; nothing about the assertions changes.
 */
const only = (process.env.SAKUGA_MOBILE_ONLY_SIZES || '')
  .split(',')
  .map((x) => x.trim())
  .filter(Boolean);
const SIZES = only.length
  ? SIZES_ALL.filter((s) => only.includes(s.label))
  : SIZES_ALL;
if (only.length && SIZES.length !== only.length) {
  throw new Error(
    `SAKUGA_MOBILE_ONLY_SIZES matched nothing: ${only.join(',')} (known: ` +
      SIZES_ALL.map((s) => s.label).join(', ') +
      `)`
  );
}

const CARDS_PROBE = process.env.SAKUGA_CARDS_PROBE === '1';
const CARDS_MEASURE = `(() => {
  const out = { width: innerWidth, height: innerHeight };
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return {
      top: Math.round(r.top),
      left: Math.round(r.left),
      w: Math.round(r.width),
      h: Math.round(r.height),
      clientW: el.clientWidth,
      scrollW: el.scrollWidth,
      // Same three conditions as the D3 detector, so a number in the log means
      // what D3 would mean. The old version added a 1px waiver and called a
      // horizontally scrollable row "clipped" (the phone bookshelf row has
      // scrollW 344 vs clientW 164 because you can scroll it), which made the
      // probe log look like a defect D3 never reported. No backticks in this
      // comment: it lives inside a template literal.
      clipped:
        el.scrollWidth > el.clientWidth &&
        st.overflowX === 'hidden' &&
        st.textOverflow !== 'ellipsis',
      display: st.display,
      text: (el.textContent || '').trim().slice(0, 40)
    };
  };
  const list = (sel, n) =>
    Array.prototype.slice.call(document.querySelectorAll(sel), 0, n);
  out.bookshelfBtns = list('.lib-bookshelf-btn', 3).map(rectOf);
  out.cardActions = list('.lib-card-actions > *', 6).map((el) => ({
    cls: typeof el.className === 'string' ? el.className : '',
    w: Math.round(el.getBoundingClientRect().width),
    h: Math.round(el.getBoundingClientRect().height)
  }));
  out.rows = {
    band: rectOf(document.querySelector('.lib-filters')),
    status: rectOf(document.querySelector('.lib-status-row')),
    tag: rectOf(document.querySelector('.lib-tag-row')),
    shelf: rectOf(document.querySelector('.lib-bookshelves'))
  };
  out.chips = list(
    '.lib-status-row .chip, .lib-tag-row .chip, .lib-filters .chip',
    20
  ).map((c) => {
    const r = c.getBoundingClientRect();
    return {
      text: (c.textContent || '').trim(),
      row: c.closest('.lib-status-row')
        ? 'status'
        : c.closest('.lib-tag-row')
          ? 'tag'
          : 'other',
      top: Math.round(r.top),
      left: Math.round(r.left),
      w: Math.round(r.width)
    };
  });
  const scroller = document.querySelector('.content');
  const save = list('.settings button', 40).filter((b) =>
    /save/i.test(b.textContent || '')
  )[0];
  if (save && scroller) {
    const r = save.getBoundingClientRect();
    const sp = scroller.getBoundingClientRect();
    out.save = {
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      scrollportTop: Math.round(sp.top),
      scrollportBottom: Math.round(sp.bottom),
      onScreen: r.top >= sp.top - 1 && r.bottom <= sp.bottom + 1,
      pxAboveScrollportTop: Math.round(sp.top - r.bottom),
      inSaveBar: !!save.closest('.settings-savebar'),
      scrollTop: Math.round(scroller.scrollTop),
      scrollMax: Math.round(scroller.scrollHeight - scroller.clientHeight)
    };
    const under = document.elementFromPoint(
      Math.round(sp.left + sp.width / 2),
      Math.round(sp.bottom - 12)
    );
    out.elementAtScrollportBottom = under
      ? (typeof under.className === 'string' ? under.className : '') +
        '|' +
        under.tagName
      : null;
  }
  return JSON.stringify(out);
})()`;

/**
 * the two presentation modes walked at every size.
 * 'standalone' emulates the iPhone home-screen app: the test class the CSS
 * keys on plus explicit safe-area variables (notch / home indicator).
 */
const MODES = ['normal', 'standalone'] as const;
type Mode = (typeof MODES)[number];

/** drop the standalone emulation (browser-tab mode). */
const SET_MODE_NORMAL = `(() => {
  document.body.classList.remove('standalone-test');
  const r = document.documentElement;
  r.style.removeProperty('--safe-top');
  r.style.removeProperty('--safe-bottom');
  r.style.removeProperty('--safe-left');
  r.style.removeProperty('--safe-right');
  return 1;
})()`;

/** emulate the standalone (home-screen) safe areas. */
const SET_MODE_STANDALONE = `(() => {
  document.body.classList.add('standalone-test');
  const r = document.documentElement;
  r.style.setProperty('--safe-top', '47px');
  r.style.setProperty('--safe-bottom', '34px');
  r.style.setProperty('--safe-left', '0px');
  r.style.setProperty('--safe-right', '0px');
  return 1;
})()`;

const PAGES = [
  { id: 'browse', hash: '#/browse' },
  { id: 'library', hash: '#/library' },
  { id: 'discover', hash: '#/discover' },
  { id: 'mal', hash: '#/mal' },
  { id: 'extensions', hash: '#/extensions' },
  { id: 'settings', hash: '#/settings' },
  { id: 'diagnostics', hash: '#/diagnostics' },
  { id: 'help', hash: '#/help' },
  // a title page is walked like every other page. The id is a
  // real AniList media id (a title page is addressed by one, R2); whether AniList
  // answers or not, the page must render its own state and stay inside the phone.
  { id: 'title', hash: '#/title/9253' },
  { id: 'detail', hash: '#/detail/mock/frieren' },
  { id: 'play', hash: '#/play/mock/frieren/frieren:e4/mock-mp4' },
  // manga mode's pages and the reader, on the live MangaDex source
  // (a real title and chapter; the walk must render whatever answers).
  { id: 'manga-browse', hash: '#/browse', media: 'manga' },
  { id: 'manga-library', hash: '#/library', media: 'manga' },
  { id: 'manga-discover', hash: '#/discover', media: 'manga' },
  // the anime title page in manga mode (Chapters, Where to read)
  { id: 'manga-title', hash: '#/title/118586', media: 'manga' },
  { id: 'manga-page', hash: '#/manga/mangadex/dc07afaa-643a-4bf4-a9d0-b21ecc101736', media: 'manga' },
  { id: 'reader', hash: '#/read/mangadex/dc07afaa-643a-4bf4-a9d0-b21ecc101736/5a9d1282-9b6b-4853-b18e-396d54f0fc52?page=0', media: 'manga' }
] as const;

/**
 * the seven automatic layout detectors plus D8 text contrast. Runs in the phone window's main
 * world at the TOP of the page and returns { failures, counts }. Every
 * failure carries the element description and its rectangle, by design.
 * Rule from the design: never weaken a detector to make a test pass.
 */
export const DETECTORS = `(() => {
  const doc = document;
  const body = doc.body;
  const root = doc.documentElement;
  const failures = [];
  const counts = { d1: 0, d2: 0, d3: 0, d4: 0, d5: 0, d6: 0, d7: 0, d8: 0 };
  const W = window.innerWidth;
  const H = window.innerHeight;
  const css = (el) => {
    try { return getComputedStyle(el); } catch (e) { return null; }
  };
  const cls = (el) =>
    typeof el.className === 'string'
      ? el.className
      : el.className && el.className.baseVal
        ? el.className.baseVal
        : '';
  const desc = (el) => {
    const r = el.getBoundingClientRect();
    return (
      el.tagName.toLowerCase() +
      (cls(el) ? '.' + cls(el).split(/\\\\s+/).filter(Boolean).slice(0, 3).join('.') : '') +
      (el.id ? '#' + el.id : '') +
      ' rect(' + Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.right) + ',' + Math.round(r.bottom) + ')'
    );
  };
  const visible = (el) => {
    const s = css(el);
    if (!s || s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const intersects = (r) => r.left < W && r.right > 0 && r.top < H && r.bottom > 0;
  const directText = (el) => {
    let t = '';
    for (const n of el.childNodes) if (n.nodeType === 3) t += n.textContent;
    return t.trim();
  };
  const interactive = (el) =>
    el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'INPUT' ||
    el.tagName === 'SELECT' || el.getAttribute('role') === 'button';
  const inHScroller = (el) => {
    let a = el.parentElement;
    while (a && a !== doc) {
      const s = css(a);
      if (s && (s.overflowX === 'auto' || s.overflowX === 'scroll')) return true;
      a = a.parentElement;
    }
    return false;
  };
  const hasOverlayAncestor = (el) => {
    let a = el;
    while (a && a !== body) {
      const s = css(a);
      if (s && (s.position === 'fixed' || s.position === 'absolute')) return true;
      a = a.parentElement;
    }
    return false;
  };
  const all = Array.from(body.querySelectorAll('*')).filter(
    (el) => el.tagName !== 'SCRIPT' && el.tagName !== 'STYLE' && el.tagName !== 'NOSCRIPT'
  );
  const shown = all.filter((el) => el.tagName !== 'VIDEO' && visible(el));

  // D1 — no horizontal page scroll (document + the #content scroller).
  if (root.scrollWidth > W) {
    counts.d1++;
    failures.push('d1: document scrollWidth ' + root.scrollWidth + ' > innerWidth ' + W);
  }
  const content = doc.querySelector('#content');
  if (content && content.scrollWidth > content.clientWidth + 1) {
    counts.d1++;
    failures.push('d1: #content scrollWidth ' + content.scrollWidth + ' > clientWidth ' + content.clientWidth);
  }

  // D2 — no visible element extends past the viewport edges by more than 1px.
  // Horizontal edges: every element. Vertical edges: overlays only (fixed or
  // absolute-positioned) — in-flow content legitimately continues past the
  // fold below. Excluded: elements inside horizontal scrollers and fixed
  // decorative backgrounds. Reports the DEEPEST offender (the specific
  // element, not its ancestors).
  for (const el of shown) {
    if (counts.d2 >= 10) break;
    const s = css(el);
    if (s.position === 'fixed' &&
        (el.getAttribute('aria-hidden') === 'true' || /bg|background|scrim|vignette|grad/i.test(cls(el)))) continue;
    if (inHScroller(el)) continue;
    const r = el.getBoundingClientRect();
    if (!intersects(r)) continue;
    const overlay = hasOverlayAncestor(el);
    const past = (edge) =>
      edge === 'left' ? r.left < -1 :
      edge === 'right' ? r.right > W + 1 :
      edge === 'top' ? r.top < -1 : r.bottom > H + 1;
    const edges = overlay ? ['left', 'right', 'top', 'bottom'] : ['left', 'right'];
    for (const edge of edges) {
      if (!past(edge)) continue;
      const deeper = Array.from(el.children).some((c) => {
        const cr = c.getBoundingClientRect();
        return cr.width > 0 && cr.height > 0 && intersects(cr) && past(edge);
      });
      if (deeper) break; // a child is the real offender
      counts.d2++;
      failures.push('d2: ' + desc(el) + ' extends past viewport ' + edge + ' (' + W + 'x' + H + ')');
      break;
    }
    if (counts.d2 >= 10) break;
  }

  // D3 — no squeezed or clipped text.
  let d3n = 0;
  for (const el of shown) {
    if (d3n >= 16) break;
    const t = directText(el);
    if (t.length <= 3) continue;
    const s = css(el);
    // Squeezed: the rendered text (widest line, via Range.getClientRects)
    // is narrower than 3 characters at this font size — catches the
    // "Ep / 1 / -" vertical wrap.
    try {
      const range = doc.createRange();
      range.selectNodeContents(el);
      const rects = range.getClientRects();
      let lineW = 0;
      for (const rc of rects) lineW = Math.max(lineW, rc.width);
      if (lineW > 0) {
        const fs = parseFloat(s.fontSize) || 16;
        if (lineW < fs * 1.65) {
          d3n++;
          counts.d3++;
          failures.push('d3: squeezed text "' + t.slice(0, 28) + '" ' + desc(el) + ' line ' + Math.round(lineW) + ' < ' + Math.round(fs * 1.65));
        }
      }
    } catch (e) { /* detached node */ }
    // Clipped: content hidden by overflow-x:hidden without ellipsis.
    if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 &&
        s.overflowX === 'hidden' && s.textOverflow !== 'ellipsis') {
      d3n++;
      counts.d3++;
      failures.push('d3: clipped text in ' + desc(el) + ' scrollWidth ' + el.scrollWidth + ' > clientWidth ' + el.clientWidth);
    }
  }

  // D4 — interactive elements >= 40px in their smaller dimension (inline
  // text links inside paragraphs are exempt).
  let d4n = 0;
  for (const el of shown) {
    if (d4n >= 10) break;
    if (!interactive(el)) continue;
    const s = css(el);
    if (el.tagName === 'A' && s.display === 'inline' && el.closest('p, li, td, th')) continue;
    const r = el.getBoundingClientRect();
    if (Math.min(r.width, r.height) < 40) {
      d4n++;
      counts.d4++;
      failures.push('d4: ' + desc(el) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' (min 40px)');
    }
  }

  // D5 — no two visible sibling text/button elements paint over each other
  // (catches loading text under a button).
  //
  // the comparison is per LINE FRAGMENT (Range.getClientRects)
  // instead of each element's union bounding box. A union box spans every line
  // an inline element touches, so a <code> holding a long URL that breaks
  // mid-word looks like it covers the line above it. Measured on the Help page
  // at 900px: the warning's <strong> and <code> reported a 5662px^2 "overlap"
  // while their worst line-fragment overlap was 0 — nothing a reader can see.
  // Thresholds are UNCHANGED (30% of the smaller fragment, 25px^2); the
  // predicate is spliced from shared/layout-geometry.ts so the unit test
  // (tests/layout-geometry.test.ts) and the self-test below exercise exactly
  // what runs in the page. The self-test fails the harness if the rewrite ever
  // stops catching a real collision.
  const lineRectsCollide = ${lineRectsCollide.toString()};
  const d5frags = (el) => {
    const r = el.getBoundingClientRect();
    const box = [{ left: r.left, top: r.top, right: r.right, bottom: r.bottom }];
    const s = css(el);
    // Only truly inline content wraps across lines; inline-block and blocks
    // have one real border box each.
    if (!s || s.display !== 'inline') return box;
    const doc = el.ownerDocument;
    if (!doc || !doc.createRange) return box;
    const rg = doc.createRange();
    rg.selectNodeContents(el);
    const rects = Array.from(rg.getClientRects()).filter((q) => q.width > 0 && q.height > 0);
    if (!rects.length) return box;
    return rects.map((q) => ({ left: q.left, top: q.top, right: q.right, bottom: q.bottom }));
  };
  let d5n = 0;
  for (const parent of shown) {
    if (d5n >= 8) break;
    const kids = Array.from(parent.children).filter((k) => {
      if (!visible(k) || k.tagName === 'VIDEO') return false;
      return directText(k).length > 0 || interactive(k);
    });
    if (kids.length < 2) continue;
    const frags = kids.map((k) => d5frags(k));
    for (let i = 0; i < kids.length && d5n < 8; i++) {
      for (let j = i + 1; j < kids.length && d5n < 8; j++) {
        const hit = lineRectsCollide(frags[i], frags[j], ${OVERLAP_MIN_FRACTION}, ${OVERLAP_MIN_AREA_PX2});
        if (!hit) continue;
        d5n++;
        counts.d5++;
        failures.push(
          'd5: siblings overlap: ' + desc(kids[i]) + ' over ' + desc(kids[j]) + ' in ' + desc(parent) +
            ' (' + Math.round(hit.area) + 'px^2, ' + Math.round(hit.fraction * 100) + '% of the smaller line fragment)'
        );
      }
    }
  }
  // D5 self-test: the fragment-level rewrite must still catch a real overlap.
  // Rectangles are numbers, so no DOM is involved; the inline pair below is the
  // measured Help-page case that the old union-box comparison flagged wrongly.
  const canaryReal = [
    [{ left: 40, top: 100, right: 240, bottom: 140 }],
    [{ left: 150, top: 98, right: 350, bottom: 138 }]
  ];
  const canaryInline = [
    [{ left: 249, top: 13429, right: 547, bottom: 13448 }],
    [
      { left: 557, top: 13431, right: 759, bottom: 13448 },
      { left: 249, top: 13453, right: 399, bottom: 13470 }
    ]
  ];
  if (!lineRectsCollide(canaryReal[0], canaryReal[1], ${OVERLAP_MIN_FRACTION}, ${OVERLAP_MIN_AREA_PX2})) {
    counts.d5++;
    failures.push('d5: detector self-test FAILED — a real 100x40 overlap was not flagged');
  }
  if (lineRectsCollide(canaryInline[0], canaryInline[1], ${OVERLAP_MIN_FRACTION}, ${OVERLAP_MIN_AREA_PX2})) {
    counts.d5++;
    failures.push('d5: detector self-test FAILED — a wrapped inline fragment was flagged as an overlap');
  }

  // D6 — header band (standalone-emulated only): every header control fully
  // inside [--safe-top, --safe-top + 48px]; no interactive element in the
  // status-bar band (0..--safe-top).
  if (body.classList.contains('standalone-test')) {
    const safeTop = parseFloat((css(root).getPropertyValue('--safe-top') || '0px')) || 0;
    // the reader is full screen; its own bar is the header there and
    // is held to the same band rules as the app's top bar.
    const topbar = body.dataset.route === 'read' ? doc.querySelector('.rd-bar') : doc.querySelector('.topbar');
    if (topbar && visible(topbar)) {
      const controls = Array.from(topbar.querySelectorAll('*')).filter(visible);
      let d6n = 0;
      for (const el of controls) {
        if (d6n >= 5) break;
        const r = el.getBoundingClientRect();
        if (r.top >= safeTop - 1 && r.bottom <= safeTop + 48 + 1) continue;
        const deeper = Array.from(el.children).some((c) => {
          const cr = c.getBoundingClientRect();
          return cr.width > 0 && cr.height > 0 &&
            (cr.top < safeTop - 1 || cr.bottom > safeTop + 48 + 1);
        });
        if (deeper) continue;
        d6n++;
        counts.d6++;
        failures.push('d6: header control outside [' + safeTop + ',' + (safeTop + 48) + ']: ' + desc(el));
      }
      for (const el of controls) {
        if (!interactive(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.top < safeTop) {
          d6n++;
          counts.d6++;
          failures.push('d6: interactive element in status-bar band (top ' + Math.round(r.top) + ' < ' + safeTop + '): ' + desc(el));
          break;
        }
      }
    } else {
      counts.d6++;
      failures.push('d6: no visible .topbar in standalone mode');
    }
  }

  // D7 — tab labels end within --safe-bottom/2 + 12px of the viewport bottom.
  const tabbar = doc.querySelector('nav.tabbar');
  if (tabbar && css(tabbar).display !== 'none') {
    const safeBottom = parseFloat((css(root).getPropertyValue('--safe-bottom') || '0px')) || 0;
    const threshold = safeBottom / 2 + 12;
    let labelBottom = 0;
    let worst = null;
    for (const item of tabbar.querySelectorAll('.tab-item')) {
      if (!visible(item)) continue;
      for (const sp of Array.from(item.querySelectorAll('span')).filter(visible)) {
        const r = sp.getBoundingClientRect();
        if (r.bottom > labelBottom) { labelBottom = r.bottom; worst = sp; }
      }
    }
    if (labelBottom > 0) {
      const gap = H - labelBottom;
      if (gap > threshold) {
        counts.d7++;
        failures.push('d7: tab labels end ' + Math.round(gap) + 'px above viewport bottom (max ' + Math.round(threshold) + 'px): ' + desc(worst));
      }
    } else {
      counts.d7++;
      failures.push('d7: no visible tab labels found');
    }
  }

  // D8 — text contrast. WCAG 2.2 ratios: 4.5:1 for normal
  // text, 3:1 for large text (>= 24px, or >= 18.66px bold). getComputedStyle
  // resolves color-mix()/var() into rgb triples, and the background is
  // rebuilt by compositing every semi-transparent ancestor over the nearest
  // opaque one, with inherited opacity applied — i.e. the pair the user
  // actually sees, not a guess from the stylesheet. Elements sitting on an
  // image or gradient (cover art, scrims, the player stage) are NOT
  // measurable this way and are skipped, not excused by ratio.
  try {
    const parseC = (s) => {
      if (!s || s.indexOf('rgb') !== 0) return null;
      const open = s.indexOf('(');
      if (open < 0) return null;
      const close = s.indexOf(')', open);
      const inner = close > open ? s.slice(open + 1, close) : s.slice(open + 1);
      const n = inner.split(/[^0-9.]+/).filter(Boolean).map(Number);
      if (n.length < 3) return null;
      return { r: n[0], g: n[1], b: n[2], a: n.length > 3 ? n[3] : 1 };
    };
    const overC = (fg, bg) => {
      const a = fg.a;
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
        a: bg.a * (1 - a) + a
      };
    };
    const linC = (v) => {
      v = v / 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    const lumC = (c) => 0.2126 * linC(c.r) + 0.7152 * linC(c.g) + 0.0722 * linC(c.b);
    const ratioC = (x, y) => {
      const a = lumC(x), b = lumC(y);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const bgStack = (el) => {
      const layers = [];
      for (let n = el; n && n !== root; n = n.parentElement) {
        const s = css(n);
        if (!s) break;
        const bi = s.backgroundImage;
        if (bi && bi !== 'none' && (bi.indexOf('gradient') >= 0 || bi.indexOf('url(') >= 0)) {
          return null; // image/gradient layer: not measurable
        }
        const c = parseC(s.backgroundColor);
        if (c && c.a > 0) {
          layers.push(c);
          if (c.a >= 1) break;
        }
      }
      let acc = { r: 255, g: 255, b: 255, a: 1 };
      for (let i = layers.length - 1; i >= 0; i--) acc = overC(layers[i], acc);
      return acc;
    };
    const opacityChain = (el) => {
      let o = 1;
      for (let n = el; n && n !== root; n = n.parentElement) {
        const s = css(n);
        if (!s) break;
        const v = parseFloat(s.opacity);
        if (!isNaN(v)) o *= v;
        if (o <= 0) break;
      }
      return o;
    };
    const onMedia = (el) => {
      for (let n = el; n && n !== body; n = n.parentElement) {
        const c = cls(n);
        if (n.tagName === 'VIDEO' || c.indexOf('player-stage') >= 0 || c.indexOf('cover-img') >= 0) return true;
      }
      return false;
    };
    const contrastSeen = {};
    let contrastChecked = 0;
    let contrastReported = 0;
    let contrastUnmeasurable = 0;
    for (const el of shown) {
      const t = directText(el);
      if (!t) continue;
      if (onMedia(el)) { contrastUnmeasurable++; continue }
      const s = css(el);
      const fgC = parseC(s.color);
      const bgC = bgStack(el);
      if (!fgC || !bgC) { contrastUnmeasurable++; continue }
      const op = opacityChain(el);
      if (op <= 0.05) continue;
      const fg = overC({ r: fgC.r, g: fgC.g, b: fgC.b, a: fgC.a * op }, bgC);
      if (fg.a < 1) { contrastUnmeasurable++; continue }
      const px = parseFloat(s.fontSize) || 16;
      const w = parseInt(s.fontWeight, 10) || 400;
      const large = px >= 24 || (px >= 18.66 && w >= 700);
      const min = large ? 3 : 4.5;
      const cr = ratioC(fg, bgC);
      contrastChecked++;
      if (cr >= min) continue;
      const key = cls(el) + '|' + s.color + '|' + s.backgroundColor + '|' + px + '|' + op;
      if (contrastSeen[key]) continue;
      contrastSeen[key] = 1;
      contrastReported++;
      if (contrastReported > 12) continue;
      counts.d8++;
      failures.push(
        'd8: contrast ' + cr.toFixed(2) + ':1 < ' + min + ' on ' + desc(el) +
          ' color=' + s.color + ' opacity=' + op.toFixed(2) + ' bg=rgb(' +
          Math.round(bgC.r) + ',' + Math.round(bgC.g) + ',' + Math.round(bgC.b) + ')' +
          ' text=' + JSON.stringify(t.slice(0, 28))
      );
    }
    counts.d8checked = contrastChecked;
    counts.d8unmeasurable = contrastUnmeasurable;
  } catch (e) {
    failures.push('d8: contrast detector crashed: ' + (e && e.message ? e.message : String(e)));
  }

  if (failures.length > 60) failures.length = 60;
  return { failures: failures, counts: counts };
})()`;

/** / run the eight detectors in-page (bounded, never throws). */
async function runDetectors(wc: Electron.WebContents): Promise<string[]> {
  try {
    const det = (await evT(wc, DETECTORS)) as { failures?: string[] } | null;
    return det && Array.isArray(det.failures) ? det.failures.slice(0, 60) : [];
  } catch (e) {
    return ['detectors crashed: ' + (e instanceof Error ? e.message : String(e))];
  }
}

/**
 * Card, filter and save-bar layout assertions for the strict phone harness,
 * in their own page script, separate from the D1-D8 detector template above
 * (a detector is never weakened or edited to make a run pass).
 *
 * CARDS_MATH is pure math — numbers and rectangles in, booleans out. It is
 * spliced into the page script below and ALSO evaluated as text by
 * tests/cards-phone-checks.test.ts, which feeds it the measurements the pre-fix
 * runs produced (a 22px squeezed control, 87px of text in a 21px box, chips 40
 * px apart, a Save button 5 099 px above the scrollport) and requires every
 * predicate to catch its own defect. `cardsCanaries()` is that list, in the
 * product too: a check that measures nothing looks exactly like a clean run.
 *
 * Self-contained by construction: the spliced
 * body references nothing outside these two strings, so it cannot silently
 * break when this module is bundled.
 */
const CARDS_MATH = `
  // CARDS_MATH-BEGIN
  const sameLine = (a, b) =>
    Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 12;
  const hGap = (a, b) => b.left - a.right;
  // Strict, like the D3 clipped-text detector it mirrors: one pixel of text
  // outside its box is one pixel the user cannot read.
  const clippedText = (scrollW, clientW) => scrollW > clientW;
  const squeezed = (w) => w < 26;
  // getBoundingClientRect is reliable to about a tenth of a CSS pixel, so the
  // tolerance here is half a pixel, not a whole one: the control hung
  // 1px past the card that clipped it, and a 1px tolerance would have missed it.
  const outsideBox = (r, box) =>
    r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.bottom > box.bottom + 0.5;
  const insidePort = (r, port) => r.top >= port.top - 0.5 && r.bottom <= port.bottom + 0.5;
  const cardsCanaries = () => {
    // Each pair below is a state a real window was measured in. The first
    // argument of each pair must be reported, the second must not.
    const missed = [];
    const R = (l, t, rr, b) => ({
      left: l, top: t, right: rr, bottom: b, width: rr - l, height: b - t
    });
    // "Dropped" and "Favorites" sat on separate rows, 40px apart.
    if (sameLine(R(0, 0, 62, 30), R(70, 40, 140, 70)))
      missed.push('sameLine accepted chips 40px apart (a known regression)');
    if (!sameLine(R(0, 0, 62, 30), R(70, 2, 130, 32)))
      missed.push('sameLine rejected two chips that do share a line');
    // at maximum scroll the Save button sat 5099px above the scrollport.
    if (insidePort(R(120, -5083, 240, -5043), R(0, 56, 800, 700)))
      missed.push('insidePort accepted a control 5000px above the scrollport (a known regression)');
    if (!insidePort(R(120, 640, 240, 684), R(0, 56, 800, 700)))
      missed.push('insidePort rejected a control that is inside the scrollport');
    // the bookshelf label was cut to 21px of an 87px content box.
    if (!clippedText(87, 21)) missed.push('clippedText missed 66px of cut text (a known regression)');
    if (!clippedText(35, 34)) missed.push('clippedText missed 1px of cut text (D3 counts that too)');
    if (clippedText(100, 100)) missed.push('clippedText flagged text that fits exactly');
    // the Remove button was squeezed to 22px and its right edge sat 1px
    // past the card border, where overflow:hidden cut it.
    if (!squeezed(22)) missed.push('squeezed missed a 22px control (a known regression)');
    if (squeezed(34)) missed.push('squeezed flagged a 34px control, which is the designed size');
    if (!outsideBox(R(256, 300, 407, 334), R(256, 0, 406, 400)))
      missed.push('outsideBox missed a 1px overhang (a known regression)');
    if (outsideBox(R(256, 300, 405, 334), R(256, 0, 406, 400)))
      missed.push('outsideBox flagged a control that is inside the card');
    return missed;
  };
  // CARDS_MATH-END
`;

/**
 * CARDS_CHECKS runs at the top of each page pass, on the pages it needs.
 * Read-only: it never clicks, never writes settings, never leaves the page
 * scrolled (the walk's own cases cover interaction and persistence — see the
 * 'settings-save-bar' and 'filters-chips' cases).
 */
const CARDS_CHECKS = `(async () => {
  ${CARDS_MATH}
  const doc = document;
  // Which page this pass is on. runCardsChecks substitutes the real id, so the
  // card checks never run on Settings and the save-bar checks never run on
  // Library (which would report "no save bar" for a page that has no settings).
  const page = '@@CARDS_PAGE@@';
  const failures = [];
  const counts = { v1: 0, v2: 0, v3: 0 };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clsOf = (el) =>
    typeof el.className === 'string' ? el.className : '';
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const descOf = (el) =>
    !el
      ? 'none'
      : el.tagName.toLowerCase() +
        (clsOf(el) ? '.' + clsOf(el).split(' ').filter(Boolean).slice(0, 3).join('.') : '') +
        ' (' + Math.round(el.getBoundingClientRect().left) + ',' + Math.round(el.getBoundingClientRect().top) +
        ' ' + Math.round(el.getBoundingClientRect().width) + 'x' + Math.round(el.getBoundingClientRect().height) + ')';
  const visible = (el) => {
    let s = null;
    try { s = getComputedStyle(el); } catch (e) { return false; }
    if (!s || s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  for (const m of cardsCanaries()) failures.push('cards canary: ' + m);

  if (page === 'library') {
  // ---- v1: / the controls of a card (or a list row) keep
  // their size, keep their text, and stay inside the card that clips them.
  let hosts = Array.from(doc.querySelectorAll('.lib-card')).filter(visible);
  if (!hosts.length) hosts = Array.from(doc.querySelectorAll('.lib-row')).filter(visible);
  if (!hosts.length) {
    failures.push('cards v1: no visible library card or row to measure — the check measured nothing');
  }
  for (const host of hosts) {
    const box = boxOf(host);
    for (const btn of host.querySelectorAll('button')) {
      if (!visible(btn)) continue;
      const r = boxOf(btn);
      if (r.width < 1 || r.height < 1) continue;
      counts.v1++;
      const text = (btn.textContent || '').trim();
      const bcs = getComputedStyle(btn);
      // The app's own definition of cut text, straight from D3: content wider
      // than its box, hidden, and NOT signalled with an ellipsis. A button
      // that reads "Contin…" at 360px is truncated honestly; a button whose
      // glyphs stop mid-letter is not.
      const cut =
        text && bcs.overflowX === 'hidden' && bcs.textOverflow !== 'ellipsis' &&
        clippedText(btn.scrollWidth, btn.clientWidth);
      if (cut)
        failures.push(
          'cards v1: card control has its own text cut off ' + descOf(btn) +
            ' content ' + btn.scrollWidth + 'px in a ' + btn.clientWidth + 'px box, text ' +
            JSON.stringify(text.slice(0, 24))
        );
      if (squeezed(r.width))
        failures.push('cards v1: card control squeezed to ' + Math.round(r.width) + 'px wide ' + descOf(btn));
      if (outsideBox(r, box))
        failures.push(
          'cards v1: card control painted outside its card ' + descOf(btn) +
            ' (card ' + Math.round(box.left) + '..' + Math.round(box.right) +
            ' / ' + Math.round(box.top) + '..' + Math.round(box.bottom) + ')'
        );
    }
  }

  // ---- v2: on the phone the chip band is deliberately replaced by
  // the Filters sheet, so the contract is: the control that opens it is
  // visible, tappable and says what it does. If a page ever shows the band
  // itself, the desktop band rule applies here too.
  const filtersBtn = doc.querySelector('.lib-filters-btn');
  counts.v2++;
  if (!filtersBtn) {
    failures.push('cards v2: the phone library has no Filters control at all');
  } else if (!visible(filtersBtn)) {
    failures.push('cards v2: the Filters control exists but is not visible ' + descOf(filtersBtn));
  } else {
    const r = boxOf(filtersBtn);
    if (r.width < 40 || r.height < 40)
      failures.push('cards v2: the Filters control is too small to tap ' + Math.round(r.width) + 'x' + Math.round(r.height));
    const name = ((filtersBtn.getAttribute('aria-label') || '') + ' ' + (filtersBtn.textContent || '')).toLowerCase();
    if (name.indexOf('filter') < 0)
      failures.push('cards v2: the Filters control does not say what it does: ' + JSON.stringify(name.trim().slice(0, 40)));
  }
  const band = doc.querySelector('.lib-filters');
  if (band && visible(band)) {
    const statusRow = band.querySelector('.lib-status-row');
    const tagRow = band.querySelector('.lib-tag-row');
    const last = (row) => {
      const chips = Array.from(row.querySelectorAll('.chip')).filter(visible);
      return chips.length ? chips[chips.length - 1] : null;
    };
    const first = (row) => {
      const chips = Array.from(row.querySelectorAll('.chip')).filter(visible);
      return chips.length ? chips[0] : null;
    };
    if (statusRow && tagRow) {
      const a = last(statusRow);
      const b = first(tagRow);
      if (a && b) {
        if (!sameLine(boxOf(a), boxOf(b)))
          failures.push(
            'cards v2: the last status chip and the first tag chip are on different rows ' +
              descOf(a) + ' vs ' + descOf(b)
          );
        const g = hGap(boxOf(a), boxOf(b));
        if (g > 26)
          failures.push('cards v2: ' + Math.round(g) + 'px between the status and tag chip groups');
      }
    }
  }

  } // page === 'library'

  if (page === 'settings') {
  // ---- v3: the Save control is reachable where the user is
  // standing: at top, middle and maximum scroll of the settings scroller.
  const bar = doc.querySelector('.settings-savebar');
  if (!bar) {
    failures.push('cards v3: settings has no save bar in the DOM');
  } else {
    const scroller = doc.querySelector('#content') || doc.scrollingElement;
    const btn = bar.querySelector('button');
    if (!scroller) failures.push('cards v3: no settings scroller to measure against');
    else if (!btn) failures.push('cards v3: the save bar holds no button');
    else {
      const port = boxOf(scroller);
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const was = scroller.scrollTop;
      const stops = [
        { at: 'top', y: 0 },
        { at: 'middle', y: Math.round(max / 2) },
        { at: 'bottom', y: max }
      ];
      for (const stop of stops) {
        scroller.scrollTop = stop.y;
        await sleep(120);
        const got = scroller.scrollTop;
        if (Math.abs(got - stop.y) > 4) {
          failures.push('cards v3: the settings scroller would not move (' + stop.at +
            ': asked ' + stop.y + ', got ' + Math.round(got) + ') — nothing was measured there');
          continue;
        }
        counts.v3++;
        const r = boxOf(btn);
        if (!insidePort(r, port))
          failures.push(
            'cards v3: at ' + stop.at + ' scroll the Save button is outside the scrollport: button ' +
              Math.round(r.top) + '..' + Math.round(r.bottom) + ', scrollport ' +
              Math.round(port.top) + '..' + Math.round(port.bottom)
          );
        if (r.width < 40 || r.height < 40)
          failures.push('cards v3: at ' + stop.at + ' the Save button is too small to tap ' +
            Math.round(r.width) + 'x' + Math.round(r.height));
        const hit = doc.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
        if (!hit || !(hit === btn || btn.contains(hit)))
          failures.push('cards v3: at ' + stop.at + ' something is on top of the Save button: ' + descOf(hit));
        if (stop.at === 'bottom') {
          const secs = Array.from(doc.querySelectorAll('.settings-section')).filter(visible);
          if (secs.length) {
            const lastBox = boxOf(secs[secs.length - 1]);
            const barBox = boxOf(bar);
            if (lastBox.bottom > barBox.top + 0.5)
              failures.push('cards v3: at maximum scroll the last settings group sits under the save bar: group bottom ' +
                Math.round(lastBox.bottom) + ', bar top ' + Math.round(barBox.top));
          }
        }
      }
      scroller.scrollTop = was;
    }
  }
  } // page === 'settings'

  if (failures.length > 40) failures.length = 40;
  return { failures: failures, counts: counts };
})()`;

/* ------------------------------------------------------------------ *
 * the Search section's states, in this walk's own windows.
 *
 * The phone's bar has no seat to travel to — mobile.css pins it to the top of
 * the scroll container (that is why the phone never loses the search bar while
 * scrolling) and ui/views/browse.ts writes no seat while the phone layout is
 * active. So the phone's measurements are a different question than the
 * desktop gate's: the bar must stay put in BOTH states while the content under
 * it changes, the section's controls must meet the phone's tap minimum, and
 * Esc must bring the Feed back. SEARCHBAR_MATH is pure math (numbers and
 * rectangles in, booleans out — the rule: the spliced body below
 * references nothing outside these two strings), and it carries its own
 * canaries so a loosened helper cannot pass quietly.
 * ------------------------------------------------------------------ */
const SEARCHBAR_MATH = `
  // SEARCHBAR_MATH-BEGIN
  const samePlace = (a, b) =>
    Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5;
  const insidePort = (r, port) =>
    r.top >= port.top - 0.5 && r.bottom <= port.bottom + 0.5 &&
    r.left >= port.left - 0.5 && r.right <= port.right + 0.5;
  /** Horizontal containment only: a page that scrolls puts its lower rows
   *  below the window by design, so a phone's rule about the content column
 * is a rule about the column's sides. */
  const hInside = (r, port) =>
    r.left >= port.left - 0.5 && r.right <= port.right + 0.5;
  const ratioOf = (b) => (b.h ? b.w / b.h : -1);
  const coverOk = (b) => b.w >= 60 && Math.abs(ratioOf(b) - 2 / 3) <= 0.01;
  /** The phone's tap minimum, on both surfaces of the box. */
  const tapOk = (b, min) => b.w >= min && b.h >= min;
  /** A box whose text is wider than it shows, and that says nothing about it. */
  const textClipped = (b) => b.sw > b.cw + 1 && b.ox === 'hidden' && b.te !== 'ellipsis';
  const searchbarCanaries = () => {
    // Each pair is a state a real window was measured in: the first argument
    // must be reported, the second must not.
    const missed = [];
    const R = (t, l) => ({ left: l, top: t, right: l + 40, bottom: t + 40, w: 40, h: 40 });
    if (!samePlace(R(56, 8), R(56, 8)))
      missed.push('samePlace rejected a bar that did not move (the phones own state)');
    if (samePlace(R(56, 8), R(96, 8)))
      missed.push('samePlace accepted a bar 40px lower (a desktop seat on a phone)');
    if (samePlace(R(56, 8), R(56, 48)))
      missed.push('samePlace accepted a bar 40px to the right (the bar in the sidebar)');
    if (insidePort(R(760, 8), { top: 0, bottom: 740, left: 0, right: 360 }))
      missed.push('insidePort accepted a bar below the window (an off-screen search bar)');
    if (!insidePort(R(56, 8), { top: 0, bottom: 740, left: 0, right: 360 }))
      missed.push('insidePort rejected a bar that is in view');
    if (hInside({ left: 300, right: 520 }, { left: 8, right: 390 }))
      missed.push('hInside accepted a row wider than the content column');
    if (!hInside({ left: 8, right: 388 }, { left: 8, right: 390 }))
      missed.push('hInside rejected a row that is inside the column');
    if (coverOk({ w: 100, h: 175 }))
      missed.push('coverOk missed a cover 25px taller than the card ratio (a stretched card)');
    if (!coverOk({ w: 100, h: 150 }))
      missed.push('coverOk rejected a cover that is on the card ratio');
    if (coverOk({ w: 40, h: 27 }))
      missed.push('coverOk accepted a cover too small to be a card');
    if (tapOk({ w: 24, h: 24 }, 40))
      missed.push('tapOk passed a 24px priority button (the phone tap minimum loosened)');
    if (!tapOk({ w: 40, h: 40 }, 40))
      missed.push('tapOk rejected a control that meets the minimum');
    if (textClipped({ sw: 100, cw: 200, ox: 'visible', te: 'clip' }))
      missed.push('textClipped blamed an element that can show all of its text');
    if (!textClipped({ sw: 300, cw: 200, ox: 'hidden', te: 'clip' }))
      missed.push('textClipped missed a control wider than its box');
    return missed;
  };
  // SEARCHBAR_MATH-END
`;

const SEARCHBAR_CHECKS = `(async () => {
  ${SEARCHBAR_MATH}
  const doc = document;
  const failures = [];
  const counts = { s1: 0, s2: 0, s3: 0 };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = async (fn, ms) => {
    const t0 = Date.now();
    for (;;) {
      let done = false;
      try { done = fn(); } catch (e) { done = false; }
      if (done === true) return true;
      if (Date.now() - t0 > ms) return false;
      await sleep(50);
    }
  };
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
  };
  const visible = (el) => !!el && el !== document.documentElement && !el.hidden &&
    (() => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })();
  const qa = (s) => Array.from(doc.querySelectorAll(s));

  for (const m of searchbarCanaries()) failures.push('searchbar canary: ' + m);

  const row = doc.querySelector('.search-row');
  if (!visible(row)) {
    failures.push('searchbar s1: Browse has no visible .search-row — the Search section is not on the page');
    return { failures: failures, counts: counts };
  }
  // A phone's bar keeps its own sticky place: the page must not have written a
  // seat for it, and the sheet's transform: none must still be what renders.
  if (String(row.style.transform || '') !== '')
    failures.push('searchbar s1: the page wrote a seat for a phone bar: ' + String(row.style.transform));
  if (getComputedStyle(row).transform !== 'none')
    failures.push('searchbar s1: the bar is translated on a phone: ' + getComputedStyle(row).transform);
  const port = {
    top: 0, left: 0,
    right: window.innerWidth > 0 ? window.innerWidth : window.innerWidth,
    bottom: window.innerHeight > 0 ? window.innerHeight : 0
  };
  const restBox = boxOf(row);
  counts.s1 += 1;
  if (!insidePort(restBox, port))
    failures.push('searchbar s1: the search bar is off the window at rest: ' + JSON.stringify(restBox));
  const feedEls = ['.latest', '.cw', '.season-section'];
  const feedSeen = feedEls.filter((s) => visible(doc.querySelector(s)));
  if (feedSeen.length === 0)
    failures.push('searchbar s1: no Feed row is showing to compare states against');

  // ---- engage the section (the control being touched) ----
  row.dispatchEvent(new Event('click', { bubbles: true }));
  // Engaging the section is the answer arriving (the panel and the grid are
  // the same state change), so the wait accepts either signal; the panel
  // itself is then required to be showing, measured after the answer settled
  // rather than while it is still on its way.
  const engaged = await wait(
    () => visible(doc.querySelector('.search-panel')) || qa('.browse-grid .anime-card').length >= 1,
    5000
  );
  await sleep(400);
  const upBox = boxOf(row);
  counts.s1 += 1;
  if (!engaged) failures.push('searchbar s2: clicking the search bar did not open the Search section');
  if (!visible(doc.querySelector('.search-panel')))
    failures.push('searchbar s2: the Search panel is not showing while the section is up');
  if (!samePlace(restBox, upBox))
    failures.push('searchbar s2: the bar moved while the section engaged: ' + JSON.stringify(restBox) + ' -> ' + JSON.stringify(upBox));
  if (!insidePort(upBox, port))
    failures.push('searchbar s2: the bar is off the window while the section is up: ' + JSON.stringify(upBox));
  for (const s of feedEls) {
    if (visible(doc.querySelector(s)))
      failures.push('searchbar s2: a Feed row is still above the search grid: ' + s);
  }
  // The section's grid is the provider's answer, so the check waits for the
  // first card rather than reading a slow answer as an empty grid. The whole
  // script stays inside the walk's 15s page-eval budget: 5s engage + 3s for
  // cards + 1.5s for Esc + the fixed sleeps.
  const filled = await wait(() => qa('.browse-grid .anime-card').length >= 1, 3000);
  const cards = qa('.browse-grid .anime-card');
  counts.s3 += cards.length;
  if (!engaged || cards.length === 0)
    failures.push('searchbar s2: the Search section showed no titles: 0 cards (filled=' + filled + ')');
  const covers = qa('.browse-grid .card-cover').slice(0, 6).map((c) => boxOf(c));
  counts.s3 += covers.length;
  for (const c of covers) if (!coverOk(c)) failures.push('searchbar s3: a search card cover breaks the card ratio: ' + JSON.stringify(c));
  const controls = new Set();
  for (const sel of ['.search-panel .search-chip', '.search-panel .search-toggle', '.search-panel #browse-btn', '.search-panel input', '.search-panel select', '.search-row input', '.search-row #browse-btn']) {
    for (const el of qa(sel)) if (visible(el)) controls.add(el);
  }
  counts.s2 += controls.size;
  if (controls.size < 2) failures.push('searchbar s3: the Search section has fewer than 2 controls to measure');
  for (const el of controls) {
    const r = boxOf(el);
    if (r.w < 40 || r.h < 40) failures.push('searchbar s3: a search control is too small to tap: ' + Math.round(r.w) + 'x' + Math.round(r.h));
  }

  // ---- Esc returns ----
  row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const back = await wait(() => !visible(doc.querySelector('.search-panel')), 1500);
  await sleep(250);
  const backBox = boxOf(row);
  counts.s1 += 1;
  if (!back) failures.push('searchbar s2: Esc did not close the Search section');
  if (!samePlace(restBox, backBox))
    failures.push('searchbar s2: the bar moved over the section round trip: ' + JSON.stringify(restBox) + ' -> ' + JSON.stringify(backBox));
  const feedBack = feedEls.filter((s) => visible(doc.querySelector(s)));
  if (feedBack.length === 0)
    failures.push('searchbar s2: Esc left the section but no Feed row came back');

  // ---- 2h: the phone half of the section's instant fallback ----
  // ui/mobile-ui.ts's focusBrowseSearch focuses this very input (the Ctrl+K
  // path and the long-press result), and ui/views/browse.ts listens for that
  // focus — the phone's way of opening the section. On a phone the state
  // change has no motion at all (ui/mobile.css): the section is already the
  // instant fallback the desktop reaches through html.reduce-motion, and this
  // measures that no second animation path exists.
  if (getComputedStyle(row).transitionProperty !== 'none')
    failures.push('searchbar s3: a phone section state change would be animated: ' + getComputedStyle(row).transitionProperty);
  const input = doc.querySelector('#browse-input');
  if (!input)
    failures.push('searchbar s3: the search input is gone - the phone has no path to the section');
  // 2h, the phone half of the reduce-motion rule: on a phone the state change
  // has no motion at all, so it is already the instant fallback the desktop
  // reaches through html.reduce-motion. Two transitions would be a second
  // animation path a phone could quietly take.
  if (getComputedStyle(row).transitionDuration !== '0s')
    failures.push('searchbar s3: a phone section state change would be animated: ' + getComputedStyle(row).transitionDuration);
  return { failures: failures, counts: counts };
})()`;

/* ------------------------------------------------------------------ *
 * the Feed row's own fill rule and the Search
 * panel's uniform parts, at the phone windows. ROWFILL_MATH is pure math
 * again (row geometry, grid cells, dropdown options in, booleans out —
 * the rule), with canaries for the same reason: a loosened
 * slots count would make every under-filled row look correct.
 * ------------------------------------------------------------------ */
export const ROWFILL_MATH = `
  // ROWFILL_MATH-BEGIN
  /** The row's own measure: how many cards of THIS row's own card width
   *  (plus the row's own column gap) fit in THIS row's width. Zero on
   *  a degenerate row (no card, no width): the caller then demands
   *  nothing of it. */
  const slotsFor = (rowW, cardW, gap) =>
    cardW + gap > 0 && rowW > 0 ? Math.ceil(rowW / (cardW + gap)) : 0;
  /** A row is honest when it holds its measured slots, or when its
   *  "Show more" is hidden — the app hides that control only when the
   *  provider said the feed ends. Under-filled AND offering more is
 * the state. */
  const rowHonest = (cards, slots, moreHidden) => cards >= slots || moreHidden;
  /** A grid of equal cells: the widest and narrowest child differ by at
   *  most 1.5px. Below two children the rule is vacuous (one cell has
   *  nothing to compare against). */
  const cellsEven = (ws) => {
    if (ws.length < 2) return true;
    let lo = ws[0];
    let hi = ws[0];
    for (const w of ws) {
      if (w < lo) lo = w;
      if (w > hi) hi = w;
    }
    return hi - lo <= 1.5;
  };
  /** A dropdown answers the Any-question first (the app's Season/Year
   *  selects already read this way). */
  const firstAny = (labels) =>
    labels.length >= 2 && (labels[0] || '').toLowerCase().substring(0, 4) === 'any ';
  /** One index cell of the letter row: a single A–Z letter or '#'. */
  const letterOk = (s) =>
    s.length === 1 && (s === '#' || (s >= 'A' && s <= 'Z'));
  /** The panel belongs between the bar it follows and the grid the
   *  section shows (the flow order the DOM already puts it in). */
  const panelSeat = (rowBottom, panelTop, panelBottom, gridTop) =>
    panelTop >= rowBottom - 0.5 && panelBottom <= gridTop + 0.5;
  const rowfillCanaries = () => {
    const missed = [];
    if (slotsFor(700, 177, 10) !== 4)
      missed.push('slotsFor miscounted a 700px row of 177px cards (measured: 4 slots)');
    if (slotsFor(300, 177, 10) !== 2)
      missed.push('slotsFor miscounted a phone row (measured: 2 slots)');
    if (slotsFor(300, 0, 0) !== 0)
      missed.push('slotsFor invented slots for a row with no card to measure');
    if (rowHonest(3, 4, false))
      missed.push('rowHonest let a row of 3 cards face 4 slots with Show more standing (a known regression)');
    if (!rowHonest(2, 4, true))
      missed.push('rowHonest rejected an under-filled row the provider said ends');
    if (!cellsEven([100, 100.4, 99]))
      missed.push('cellsEven split cells a sub-pixel apart (rounding is not a mismatch)');
    if (cellsEven([100, 60]))
      missed.push('cellsEven passed columns 40px apart (the grid was not uniform)');
    if (firstAny(['TV', 'MOVIE']))
      missed.push('firstAny read a bare value list as answering the Any question first');
    if (!firstAny(['Any format', 'TV']))
      missed.push('firstAny rejected the dropdown that offers Any first');
    if (!letterOk('A'))
      missed.push('letterOk rejected a letter');
    if (!letterOk('#'))
      missed.push('letterOk rejected the # group every index needs');
    if (letterOk('a'))
      missed.push('letterOk let a lower-case letter into the index');
    if (letterOk('#X'))
      missed.push('letterOk accepted two characters as one index cell');
    if (!panelSeat(100, 100, 200, 200))
      missed.push('panelSeat rejected the panel the page flow puts after the bar');
    if (panelSeat(100, 90, 200, 200))
      missed.push('panelSeat accepted a panel over the search bar');
    return missed;
  };
  // ROWFILL_MATH-END
`;

const ROWFILL_CHECKS = `(async () => {
  ${SEARCHBAR_MATH}
  ${ROWFILL_MATH}
  const doc = document;
  const failures = [];
  const counts = { f1: 0, p1: 0, p2: 0, p3: 0, c1: 0 };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = async (fn, ms) => {
    const t0 = Date.now();
    for (;;) {
      let done = false;
      try { done = fn(); } catch (e) { done = false; }
      if (done === true) return true;
      if (Date.now() - t0 > ms) return false;
      await sleep(50);
    }
  };
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
  };
  const visible = (el) => !!el && el !== document.documentElement && !el.hidden &&
    (() => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })();
  const qa = (s, r) => Array.from((r || doc).querySelectorAll(s));

  for (const m of rowfillCanaries()) failures.push('rowfill canary: ' + m);

  // ---- f1: every visible Feed row holds its own measured slots, or its
  //      Show more is hidden (the provider said the feed ends). The mock
  //      source is the deterministic one: its row has no escape clause.
  const rowEls = qa('.latest-row').filter((r) => visible(r));
  const mockTitle = 'Naruto: Shippuden';
  if (rowEls.length === 0)
    failures.push('rowfill f1: no Feed row was visible — the row-fill rule measured nothing');
  let mockRows = 0;
  for (const row of rowEls) {
    const cards = qa('.anime-card', row).filter((c) => visible(c));
    if (cards.length === 0) continue; // an empty row: the banner above says why (the offline path)
    const rb = boxOf(row);
    const cb = boxOf(cards[0]);
    const gapRaw = parseFloat(getComputedStyle(row).columnGap || '0');
    const gap = Number.isFinite(gapRaw) ? gapRaw : 0;
    const slots = slotsFor(rb.w, cb.w, gap);
    if (slots === 0) continue; // unmeasurable: same degenerate state the app's own measure refuses
    const sec = row.closest('.latest-section');
    const btns = sec ? qa('.latest-btn', sec) : [];
    const more = btns.find((b) => (b.textContent || '').trim() === 'Show more');
    const moreHidden = !more || !visible(more);
    counts.f1 += 1;
    const titles = qa('.card-title', row).map((t) => (t.textContent || '').trim());
    const isMock = titles.indexOf(mockTitle) >= 0;
    if (isMock) {
      mockRows += 1;
      if (cards.length < slots)
        failures.push('rowfill f1: the mock row of ' + slots + ' measured slots holds ' + cards.length + ' cards (the fixture has 4 pages)');
    } else if (!rowHonest(cards.length, slots, moreHidden)) {
      failures.push('rowfill f1: a row of ' + slots + ' measured slots holds ' + cards.length + ' cards and still offers Show more');
    }
  }
  if (mockRows === 0)
    failures.push('rowfill f1: no mock row reached the check — the deterministic half of the row rule never ran');

  // ---- p1: the panel belongs between the search bar and the grid, in the
  //      open state, and directly below the bar — nothing visible may sit
  //      between them (the Feed's hidden sections share the page, so the
  //      DOM sibling chain is walked for visibility, not for order).
  const bar = doc.querySelector('.search-row');
  if (!visible(bar)) {
    failures.push('rowfill p1: Browse has no visible .search-row — the section was never reached');
    return { failures: failures, counts: counts };
  }
  bar.dispatchEvent(new Event('click', { bubbles: true }));
  const engaged = await wait(() => visible(doc.querySelector('.search-panel')), 4000);
  await sleep(300);
  let starved = false;
  if (!engaged) starved = true; // opening the section asks the provider for its default grid; a refusal is the provider's own, not the page's — the runner retries once after the cooling interval
  if (!engaged) failures.push('rowfill p1: clicking the search bar did not open the Search section');
  const panelHome = doc.querySelector('.search-panel');
  const belowBar = (() => {
    if (!panelHome) return false;
    let el = bar.nextElementSibling;
    while (el !== null && el !== panelHome) {
      if (el instanceof HTMLElement && visible(el)) return false;
      el = el.nextElementSibling;
    }
    return el === null ? false : true;
  })();
  if (!belowBar)
    failures.push('rowfill p1: something visible sits between the search bar and the panel');
  const panel = panelHome;
  const grid = doc.querySelector('.browse-grid');
  if (engaged && visible(panel) && visible(grid)) {
    counts.p1 += 1;
    if (!panelSeat(boxOf(bar).bottom, boxOf(panel).top, boxOf(panel).bottom, boxOf(grid).top))
      failures.push('rowfill p1: the panel is not between the search bar and the grid: ' + JSON.stringify([boxOf(bar).bottom, boxOf(panel).top, boxOf(panel).bottom, boxOf(grid).top]));
  } else if (engaged) {
    failures.push('rowfill p1: the section opened without one of panel/grid showing');
  }

  // ---- p2: the panel's dropdowns answer the Any-question first; the
  //      Tags group is a component, not a text box.
  const selFor = (label) => qa('select').find((s) => s.getAttribute('aria-label') === label);
  const opts = (s) => Array.from(s.options).map((o) => o);
  for (const pair of [['Format', 'Any format'], ['Airing status', 'Any airing status']]) {
    const sel = selFor(pair[0]);
    if (!sel || !visible(sel)) {
      failures.push('rowfill p2: ' + pair[0] + ' has no dropdown on the panel');
      continue;
    }
    const labels = opts(sel).map((o) => (o.textContent || '').trim());
    const values = opts(sel).map((o) => o.value);
    counts.p2 += 1;
    if (labels.indexOf(pair[1]) !== 0)
      failures.push('rowfill p2: ' + pair[0] + ' does not offer ' + pair[1] + ' first: ' + JSON.stringify(labels.slice(0, 3)));
    for (const v of values.slice(1))
      if (v === '') failures.push('rowfill p2: ' + pair[0] + ' has a second option with no value behind it');
  }
  for (const [label, first] of [['Year', 'Any year'], ['Season', 'Any season']]) {
    const sel = selFor(label);
    if (!sel || !visible(sel)) {
      failures.push('rowfill p2: the ' + label + ' dropdown is gone — those must not change');
      continue;
    }
    counts.p2 += 1;
    if ((Array.from(sel.options)[0].textContent || '').trim() !== first)
      failures.push('rowfill p2: the ' + label + " dropdown's first option is not " + first);
  }
  const sortSel = selFor('Sort the grid by');
  if (!sortSel || Array.from(sortSel.options).length < 2) failures.push('rowfill p2: the Sort dropdown is gone or lost options');
  const tagBtn = qa('button').find((b) => (b.textContent || '').trim() === 'Tags' && visible(b));
  const tagGroup = tagBtn ? tagBtn.closest('.search-group') : null;
  if (!tagGroup) failures.push('rowfill p2: the Tags group is gone');
  if (tagGroup) {
    counts.p2 += 1;
    const inputs = qa('input', tagGroup);
    if (inputs.length !== 0)
      failures.push('rowfill p2: the closed Tags group hides ' + inputs.length + ' text box(es) — a control inside a closed pop is not a control the phone can reach');
  }

  // ---- p3: both pops open as grids of equal cells and fit the column;
  //      the tag pop is a letter index, and one letter's chips are equal
  //      cells too. Then the section goes back with Esc (the walk's page
  //      stays where it started; searchbar asserts the round trip itself).
  const content = doc.querySelector('#content') || doc.querySelector('.content');
  const genreBtn = qa('button').find((b) => (b.textContent || '').trim() === 'Genres' && visible(b));
  const tagPop = doc.querySelector('.search-tag-pop');
  if (!tagBtn || !tagPop) failures.push('rowfill p3: the Tags component is not on the page');
  if (tagBtn && tagPop && visible(tagBtn)) {
    tagBtn.dispatchEvent(new Event('click', { bubbles: true }));
    const opened = await wait(() => visible(tagPop), 2000);
    if (!opened) failures.push('rowfill p3: the Tags toggle did not open its pop');
    await sleep(300);
    if (opened && visible(tagPop)) {
      counts.p3 += 1;
      if (getComputedStyle(tagPop).display !== 'grid')
        failures.push('rowfill p3: the Tags pop is not a grid: ' + getComputedStyle(tagPop).display);
      if (content) {
        const cb = boxOf(content);
        const pb = boxOf(tagPop);
        if (!hInside(pb, { left: cb.left, right: cb.right }))
          failures.push('rowfill p3: the Tags pop is wider than the content column: ' + JSON.stringify(pb));
      }
      // the scrollable grid supersedes the letter index: no letter cells may exist any
      // more, and the pop's own grid must hold the WHOLE provider list —
      // reaching a tag is scrolling or typing, never a letter question. The
      // old shape (one letter's chips) fails every rule below.
      const letters = qa('.search-tag-letter', tagPop);
      if (letters.length > 0)
        failures.push('rowfill p3: the Tags pop still carries a letter index (' + letters.length + ' cells) — the scrollable grid replaced it with one scrollable grid');
      const grid = tagPop.querySelector('.search-tag-grid');
      const line = tagPop.querySelector('.search-tag-filter');
      const noteText = () => {
        const n = tagPop.querySelector('.search-note');
        return n ? (n.textContent || '') : '';
      };
      if (!grid) failures.push('rowfill p3: the Tags pop has no tag grid — the pop must hold the provider\u2019s whole list');
      if (!line) failures.push('rowfill p3: the Tags pop has no filter line');
      if (qa('input', tagPop).length !== 1) failures.push('rowfill p3: the open Tags pop holds ' + qa('input', tagPop).length + ' inputs (the filter line is the only one)');
      if (grid && visible(grid)) {
        counts.p3 += 1;
        if (getComputedStyle(grid).display !== 'grid')
          failures.push('rowfill p3: the tag grid is not a grid: ' + getComputedStyle(grid).display);
        const chips = qa('.search-chip', grid);
        // a provider that refused the tag list is the provider's own "no",
        // not the page's: the same one-retry-after-the-cooling-interval
        // policy the checks use. Whenever the provider DID answer,
        // every rule below asserts.
        if (chips.length === 0 && noteText().indexOf('Anime data is unavailable') === 0) {
          starved = true;
          failures.push('rowfill p3 (provider refused the tag list \u2014 printed, not asserted): ' + noteText().slice(0, 120));
        } else {
        if (chips.length === 0) failures.push('rowfill p3: the tag grid is empty with the filter line blank');
        const chipWs = chips.map((c) => boxOf(c).w);
        if (!cellsEven(chipWs))
          failures.push('rowfill p3: tag chip cells are not equal: ' + JSON.stringify(chipWs.map((w) => Math.round(w))));
        const statedMatch = noteText().match(/[0-9]+/);
        if (!statedMatch) failures.push('rowfill p3: the Tags pop does not state how many tags the provider has');
        else if (Number(statedMatch[0]) !== chips.length)
          failures.push('rowfill p3: the pop states ' + Number(statedMatch[0]) + ' tags and the grid holds ' + chips.length);
        const cs = getComputedStyle(grid);
        // the design asks for a scrollbar the phone can SEE and grab: the grid
        // reserves and paints its own right-hand track (ui/app.css gives it a
        // solid border-right in a surface colour with box-sizing: border-box),
        // and the browser's bar scrolls inside it. A browser may paint an
        // overlay bar that reserves no layout, so the painted track — its
        // width, and that it is NOT the field behind it — is what is measured.
        const trackWidth = parseFloat(cs.borderRightWidth || '0');
        const trackColor = cs.borderRightColor || '';
        const fieldColor = getComputedStyle(tagPop).backgroundColor || '';
        if (content) {
          const cb2 = boxOf(content);
          if (!hInside(boxOf(grid), { left: cb2.left, right: cb2.right }))
            failures.push('rowfill p3: the tag grid is wider than the content column (the page would scroll sideways): ' + JSON.stringify(boxOf(grid)));
        }
        const viewTop = boxOf(grid).top + parseFloat(cs.borderTopWidth || '0');
        const viewBottom = viewTop + grid.clientHeight;
        const below = chips.filter((c) => boxOf(c).top >= viewBottom);
        // a page of tags must not fit the phone's bounded pop: if it did,
        // the pop is not bounded and the page grows long instead.
        if (chips.length >= 20 && below.length === 0)
          failures.push('rowfill p3: ' + chips.length + ' tags fit the pop without a fold — the bounded grid is what keeps the page short');
        // the design asks for a visible scrollbar: the bar exists when the
        // provider's list does not fit the bounded pop (the real case — the
        // pop holds the provider's whole list). A list that DOES fit has
        // nothing to scroll, and the rule there is the stronger one: nothing
        // of it is cut off. Both cases state something; neither is skipped.
        // The track is a visible control at the right edge of the grid: a
        // grab width, painted in a colour the field behind it is not.
        if (!(trackWidth >= 8))
          failures.push('rowfill p3: the tag grid carries no right-hand track (' + trackWidth + 'px of gutter)');
        else if (trackColor === '' || trackColor === 'transparent' || trackColor === fieldColor)
          failures.push('rowfill p3: the tag grid\u2019s track is the same colour as the field behind it (' + trackColor + ') \u2014 an invisible gutter is not a scrollbar');
        /* The list is the provider's whole list, so it does not fit the
           bounded pop: reaching a tag is a scroll down that track. A list
           that DOES fit has nothing to scroll, and the rule there is the
           stronger one — nothing of it is cut off. Both cases state
           something; neither is skipped. */
        const overflowY = grid.scrollHeight - grid.clientHeight;
        if (overflowY > 1) {
          if (below.length === 0)
            failures.push('rowfill p3: the grid scrolls (' + overflowY + 'px) but no tag sits below the fold — the fold is what a scroll is for');
        } else if (below.length > 0) {
          failures.push('rowfill p3: ' + below.length + ' of ' + chips.length + ' tags are inside the box yet cut off, with no scroll to reach them');
        }
        if (below.length > 0) {
          grid.scrollTop = grid.scrollHeight;
          await sleep(250);
          const reached = below.some((c) => {
            const t = boxOf(c).top;
            return t >= viewTop && t < viewBottom;
          });
          if (!reached) failures.push('rowfill p3: scrolling the grid in did not reach a tag that was below the fold');
        }
        const picked = chips[0];
        const pickedWord = picked ? (picked.textContent || '').trim() : '';
        if (picked) {
          picked.dispatchEvent(new Event('click', { bubbles: true }));
          await sleep(150);
          if (!qa('.search-chip', grid).some((c) => c.classList.contains('active') && (c.textContent || '').trim() === pickedWord))
            failures.push('rowfill p3: picking a tag left it unselected');
        }
        if (line && chips.length >= 3) {
          const frag = pickedWord.length > 6 ? pickedWord.slice(2, 5) : pickedWord.slice(0, 3);
          line.value = frag;
          line.dispatchEvent(new Event('input', { bubbles: true }));
          await sleep(400);
          const got = qa('.search-chip', grid).map((c) => (c.textContent || '').trim());
          if (got.length === 0) failures.push('rowfill p3: the filter line hid every tag for a fragment one of them contains');
          if (got.some((t) => t.toLowerCase().indexOf(frag.toLowerCase()) < 0))
            failures.push('rowfill p3: the filter line left ' + got.length + ' chips, some of them not matching "' + frag + '"');
          line.value = 'qqxjvzq';
          line.dispatchEvent(new Event('input', { bubbles: true }));
          await sleep(400);
          if (qa('.search-chip', grid).length !== 0) failures.push('rowfill p3: an impossible filter value still drew chips');
          if (!/No tag/.test(noteText())) failures.push('rowfill p3: an impossible filter value said nothing about matching no tag');
          // back to the whole list, scroll, and the pick must still be there
          line.value = '';
          line.dispatchEvent(new Event('input', { bubbles: true }));
          await sleep(400);
          grid.scrollTop = grid.scrollHeight;
          await sleep(250);
          if (!qa('.search-chip', grid).some((c) => c.classList.contains('active') && (c.textContent || '').trim() === pickedWord))
            failures.push('rowfill p3: the picked tag was lost across the filter line and a scroll');
        }
        }
      }
    }
  }
  if (genreBtn && visible(genreBtn)) {
    genreBtn.dispatchEvent(new Event('click', { bubbles: true }));
    const gpOwner = genreBtn.closest('.search-group') || doc;
    const gp = await wait(() => {
      const pop = qa('.search-pop', gpOwner).find((p) => visible(p));
      return !!pop && getComputedStyle(pop).display === 'grid';
    }, 1500);
    if (!gp) failures.push('rowfill p3: the Genres pop did not open as a grid');
    const pop = qa('.search-pop', gpOwner).find((p) => visible(p));
    if (pop) {
      counts.p3 += 1;
      await wait(() => qa('.search-chip', pop).length > 0, 2000);
      const chipWs = qa('.search-chip', pop).filter((c) => visible(c)).map((c) => boxOf(c).w);
      if (chipWs.length === 0) failures.push('rowfill p3: the Genres pop shows no chips to measure');
      if (!cellsEven(chipWs)) failures.push('rowfill p3: genre chip cells are not equal');
    }
  }
  bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const back = await wait(() => !visible(doc.querySelector('.search-panel')), 1500);
  await sleep(200);
  if (!back) failures.push('rowfill p1: Esc did not close the Search section (the walk cannot leave the page in the open state)');
  // ---- c1: the phone's first paint asked for the row's
  //      covers as one burst as well; none of them may be answered "not
  //      started yet" — the blank tiles the user reported. The app's own log
  //      is the record of that answer (the Diagnostics page's channel).
  try {
    const logRows = await window.sakuga.diagnosticsLogs(2000);
    let queued = 0;
    for (const row of logRows) {
      if (String((row && row.message) || '').indexOf('still queued past its bound') >= 0) queued += 1;
    }
    counts.c1 += 1;
    if (queued !== 0) failures.push('rowfill c1: ' + queued + ' first-paint covers were answered "not started yet" (blank tiles at the phone windows)');
  } catch (e) {
    failures.push('rowfill c1: the log channel refused the count: ' + (e instanceof Error ? e.message : String(e)));
  }

  return { failures: failures, counts: counts, starved: starved };
})()`;

/* ------------------------------------------------------------------ *
 * the source controls, measured on the page that owns them
 * now. The phone asked for this twice before: its Settings page kept the
 * source block detached (the extension rows it fed are desktop-only), so the
 * phone never showed the four controls and the walk's detectors never saw
 * them. Now they are on the Sources & Extensions page on every device, so the
 * page must show each control exactly once inside the content column, the
 * controls must meet the phone's tap minimum, no text may be clipped, and
 * Settings must show none of them — one place per control is the acceptance
 * for measured rather than asserted from source.
 * ------------------------------------------------------------------ */
const SEARCHBAR_SOURCE_CHECKS = `(async () => {
  ${SEARCHBAR_MATH}
  const doc = document;
  const failures = [];
  const counts = { s1: 0, s2: 0, s3: 0 };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = async (fn, ms) => {
    const t0 = Date.now();
    for (;;) {
      let done = false;
      try { done = fn(); } catch (e) { done = false; }
      if (done === true) return true;
      if (Date.now() - t0 > ms) return false;
      await sleep(50);
    }
  };
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
  };
  const visible = (el) => !!el && el !== document.documentElement && !el.hidden &&
    (() => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })();
  const qa = (s, r) => Array.from((r || doc).querySelectorAll(s));
  const descOf = (el) => el.tagName + '.' + (typeof el.className === 'string' ? el.className : '');

  for (const m of searchbarCanaries()) failures.push('searchbar canary: ' + m);

  // Default source and Source order are the Sources list itself
  // (one row per source with its order buttons and Default mark).
  const want = ['server name order', 'sub / dub preference'];
  const heading = () => {
    const h = doc.querySelector('.lib-title');
    return h ? (h.textContent || '').trim() : '';
  };
  const pageCount = (name) =>
    qa(".setting-label-block[data-control='" + name + "']").length;
  const rowFor = (name) =>
    qa('.setting-row').find((r) => {
      const b = r.querySelector('.setting-label-block');
      return b && (b.dataset.control || '') === name;
    });

  const page = doc.querySelector('.ext-page');
  const content = doc.querySelector('#content') || doc.querySelector('.content');
  if (!visible(page) || !visible(content) || !doc.querySelector('.lib-title')) {
    failures.push('searchbar src: the Sources & Extensions page is not showing — nothing was measured');
    return { failures: failures, counts: counts };
  }
  if (heading() !== 'Sources')
    failures.push('searchbar src: the page does not say what it owns: ' + heading());
  const srcLists = qa(".src-list[data-control='your sources']");
  if (srcLists.length !== 1) failures.push('sources: the Sources list appears ' + srcLists.length + ' times');
  else if (qa('.src-row', srcLists[0]).length === 0) failures.push('sources: the Sources list has no rows');
  else if (qa('.src-row .prio-btn', srcLists[0]).length === 0) failures.push('sources: the Sources list has no order buttons');

  const contentBox = boxOf(content);
  for (const name of want) {
    const row = rowFor(name);
    if (!row) {
      failures.push('searchbar src s1: ' + name + ' has no home on this page');
      continue;
    }
    counts.s1++;
    if (pageCount(name) !== 1)
      failures.push('searchbar src s1: ' + name + ' appears ' + pageCount(name) + ' times on this page');
    if (!hInside(boxOf(row), contentBox))
      failures.push('searchbar src s1: ' + name + ' is painted outside the content column');
    for (const el of [row, ...qa('*', row)]) {
      const r2 = el.getBoundingClientRect();
      if (r2.width <= 0) continue;
      const st = getComputedStyle(el);
      if (textClipped({ sw: el.scrollWidth, cw: el.clientWidth, ox: st.overflowX, te: st.textOverflow }))
        failures.push('searchbar src s1: clipped text in ' + descOf(el) + ' of the control ' + name);
    }
  }

  // s3: the phone's tap minimum, on the parts of the controls a finger hits.
  const touchable = [
    ...qa('.prio-btn'),
    ...qa('input[type="radio"]'),
    ...qa('select'),
    ...qa('button.sh-test')
  ];
  for (const el of touchable) {
    if (!visible(el)) continue;
    counts.s3++;
    if (!tapOk(boxOf(el), 40))
      failures.push('searchbar src s3: ' + descOf(el) + ' is too small to tap on a phone');
  }
  // the canary: a control under the minimum has to be found by that loop
  const canary = doc.createElement('button');
  canary.className = 'prio-btn';
  canary.style.width = '20px';
  canary.style.height = '20px';
  // the app gives this button a 40px minimum on a phone, so the canary has
  // to defeat it to render the size the rule is about
  canary.style.minWidth = '0px';
  canary.style.maxWidth = '20px';
  canary.style.minHeight = '0px';
  canary.style.maxHeight = '20px';
  page.appendChild(canary);
  const canarySeen = tapOk(boxOf(canary), 40) ? 0 : 1;
  canary.remove();
  if (canarySeen !== 1)
    failures.push('searchbar src canary: a 20px button was not seen as too small to tap');

  // s2: Settings shows none of them, and the old address lands here.
  location.hash = '#/settings';
  const onSettings = await wait(() => visible(doc.querySelector('.settings-body')), 6000);
  if (!onSettings) {
    failures.push('searchbar src s2: a jump to Settings did not land');
  } else {
    counts.s2++;
    for (const name of want) {
      if (pageCount(name) !== 0)
        failures.push('searchbar src s2: Settings shows ' + name + ' — the control has two homes');
    }
    for (const sec of qa('.settings-section')) {
      const id = sec.dataset.section || '';
      if (id === 'sources' || id === 'extensions')
        failures.push('searchbar src s2: Settings still builds a ' + id + ' section');
    }
  }
  location.hash = '#/settings/sources';
  const backHere = await wait(() => visible(doc.querySelector('.ext-page')) && heading() === 'Sources', 6000);
  if (!backHere) {
    failures.push('searchbar src s2: #/settings/sources did not land on this page');
  } else {
    counts.s2++;
    for (const name of want) {
      if (pageCount(name) !== 1)
        failures.push('searchbar src s2: the moved address shows ' + name + ' ' + pageCount(name) + ' times');
    }
  }
  // the walk leaves its page alone: come back to the page it was on
  location.hash = '#/extensions';
  await wait(() => visible(doc.querySelector('.ext-page')) && heading() === 'Sources', 6000);
  await sleep(200);
  return { failures: failures, counts: counts };
})()`;

/**
 * (phone half): the Export page's own checks. Two things are
 * acceptance on a phone: the page offers BOTH lists with their own
 * names (a page that names one is not an export page), and "what AniList
 * would write" is the write - the rows the page lists are exactly the rows
 * the bridge would send, same names, same count. The library seeded for the
 * walk has no AniList links, so all its
 * rows must appear as NOT written: that is a real comparison, and a page that
 * stayed silent about them would fail it.
 */
/**
 * (the phone half): a phone card's play control is
 * its action sheet, so the sheet gains the entry the desktop gained -
 * 'Start from an episode' for a title the user has not started - and every
 * entry answers. The control inside the table is a title that WAS started:
 * its entry keeps saying Continue and keeps resuming. Rows are matched to
 * the app's own list through the bridge, so "started" is read from the same
 * ledger the decision uses rather than guessed from what the row draws.
 */
const SEARCHBAR_LIBRARY_CHECKS = `(async () => {
  ${SEARCHBAR_MATH}
  const doc = document;
  const failures = [];
  const counts = { l1: 0, l2: 0, l3: 0, l4: 0 };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = async (fn, ms) => {
    const t0 = Date.now();
    for (;;) {
      let done = false;
      try { done = fn(); } catch (e) { done = false; }
      if (done === true) return true;
      if (Date.now() - t0 > ms) return false;
      await sleep(50);
    }
  };
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
  };
  const visible = (el) => !!el && el !== document.documentElement && !el.hidden &&
    (() => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })();
  const qa = (s, r) => Array.from((r || doc).querySelectorAll(s));

  for (const m of searchbarCanaries()) failures.push('searchbar canary: ' + m);

  const page = doc.querySelector('.library') || doc.querySelector('.lib-grid') || doc.querySelector('.lib-controls');
  const rows = () => [
    ...qa('.lib-row'),
    ...qa('.lib-card')
  ].filter((el) => visible(el));
  const dotsOf = (row) =>
    row.querySelector('.lib-phone-dots') || row.querySelector('.lib-card-dots');
  if (!visible(page) || rows().length === 0) {
    failures.push('searchbar lib: no phone library rows here, nothing was measured');
    return { failures: failures, counts: counts };
  }

  // What the app says each entry is: started means a last episode exists in
  // the ledger the decision reads.
  let ledger = null;
  try {
    if (window.sakuga && window.sakuga.listLibrary) ledger = await window.sakuga.listLibrary(null);
  } catch (e) {
    failures.push('searchbar lib: the ledger could not be read (' + String(e) + ')');
  }
  const startedOf = (row) => {
    if (!ledger) return null;
    const t = (row.querySelector('.lib-row-title') || row.querySelector('.lib-card-title') || row.querySelector('.lib-title'));
    const name = t ? (t.textContent || '').trim() : '';
    for (const e of ledger) {
      if (e && typeof e.title === 'string' && (e.title || '').trim() === name) {
        return !!e.lastEpisodeId;
      }
    }
    return null;
  };

  let startedRows = 0;
  let notStartedRows = 0;
  const limit = Math.min(4, rows().length);
  for (let i = 0; i < limit; i++) {
    const row = rows()[i];
    if (!visible(row)) continue;
    const play = row.querySelector('.lib-play');
    if (!visible(play)) {
      failures.push('searchbar lib l1: row ' + i + ' has no play control at all');
      continue;
    }
    counts.l1++;
    const name = play.getAttribute('title') || (play.textContent || '').trim();
    if (!name) failures.push('searchbar lib l1: row ' + i + ' has a play control with no name');
    const pb = boxOf(play);
    if (!tapOk(pb, 40)) {
      failures.push('searchbar lib l3: row ' + i + ' has a play control under the tap floor (' + Math.round(pb.w) + 'x' + Math.round(pb.h) + 'px)');
    }
    const content = doc.querySelector('#content') || doc.querySelector('.content');
    if (content) {
      const cb = boxOf(content);
      if (!hInside(pb, cb)) failures.push('searchbar lib l3: row ' + i + ' play control sits outside the content column');
    }
    if (doc.documentElement.scrollWidth > window.innerWidth + 1) {
      failures.push('searchbar lib l3: the page scrolls sideways (' + doc.documentElement.scrollWidth + ' of ' + window.innerWidth + ')');
    }
    const isStarted = startedOf(row);
    if (isStarted === true) startedRows++;
    if (isStarted === false) notStartedRows++;
    if (isStarted === true && name !== 'Continue') {
      failures.push('searchbar lib l1: a started row offers ' + JSON.stringify(name) + ' instead of continuing');
    }
    if (isStarted === false && name === 'Continue') {
      failures.push('searchbar lib l1: a row with no last episode offers to continue (nothing was started)');
    }
    const before = location.hash;
    try {
      play.click();
    } catch (e) {
      failures.push('searchbar lib l2: the play control throws when pressed (row ' + i + ': ' + String(e) + ')');
    }
    await sleep(350);
    if (location.hash === before) {
      failures.push('searchbar lib l2: the play control answered nothing (row ' + i + ')');
    } else {
      counts.l2++;
      const target = location.hash;
      if (isStarted === true && target.indexOf('#/play/') !== 0) {
        failures.push('searchbar lib l2: a started row no longer resumes (' + target + ')');
      }
      if (isStarted === false && target.indexOf('#/play/') === 0) {
        failures.push('searchbar lib l2: a row with no last episode resumed something it never started (' + target + ')');
      }
    }
    location.hash = '#/library';
    if (!await wait(() => rows().length > 0, 6000)) {
      failures.push('searchbar lib: the page did not come back after the sheet, so the rest was not measured');
      break;
    }
  }
  if (startedRows === 0) {
    failures.push('searchbar lib: no started row was reached, so resuming was never measured (the control inside the table)');
  }
  if (notStartedRows === 0) {
    failures.push('searchbar lib: no not-started row was reached, so the new capability was never measured');
  }

  // l4 - the action sheet gains the same entry. Each card's dots button is
  // a child of that card's row, so the sheet is measured for the same row
  // the ledger was read for.
  let sheetCards = 0;
  let sheetStarted = 0;
  let sheetNotStarted = 0;
  for (let i = 0; i < limit; i++) {
    const row = rows()[i];
    const dot = dotsOf(row);
    if (!visible(row) || !visible(dot)) continue;
    const rowState = startedOf(row);
    try {
      dot.click();
    } catch (e) {
      failures.push('searchbar lib l4: the card action sheet could not be opened (row ' + i + ': ' + String(e) + ')');
      continue;
    }
    if (!await wait(() => {
      const s = qa('.sheet');
      return s.length > 0 && visible(s[s.length - 1]);
    }, 4000)) {
      failures.push('searchbar lib l4: the card action sheet never opened (row ' + i + ')');
      continue;
    }
    counts.l4++;
    sheetCards++;
    if (rowState === true) sheetStarted++;
    if (rowState === false) sheetNotStarted++;
    const sheets = qa('.sheet');
    const sheet = sheets[sheets.length - 1];
    const actions = qa('.sheet-action', sheet);
    const labels = actions.map((b) => (b.textContent || '').trim());
    let playEntry = null;
    let playCount = 0;
    for (const b of actions) {
      const t = (b.textContent || '').trim();
      if (t === 'Continue' || t === 'Start from an episode') {
        playCount++;
        playEntry = b;
      }
    }
    if (playCount !== 1) {
      failures.push('searchbar lib l4: the sheet has ' + playCount + ' play entries out of one (' + JSON.stringify(labels) + ')');
      // Leave the page alone: close what is open before moving on.
      if (actions.length > 0) actions[0].click();
    } else {
      const bb = boxOf(playEntry);
      if (!tapOk(bb, 40)) {
        failures.push('searchbar lib l4: the sheet entry is under the tap floor (' + Math.round(bb.w) + 'x' + Math.round(bb.h) + 'px, row ' + i + ')');
      }
      const t2 = (playEntry.textContent || '').trim();
      if (rowState === true && t2 !== 'Continue') {
        failures.push('searchbar lib l4: a started card offers to start a title it has already started');
      }
      if (rowState === false && t2 === 'Continue') {
        failures.push('searchbar lib l4: a card with nothing started offers only to continue');
      }
      const beforeSheet = location.hash;
      try {
        playEntry.click();
      } catch (e) {
        failures.push('searchbar lib l4: the sheet entry throws when pressed (row ' + i + ': ' + String(e) + ')');
      }
      await sleep(350);
      if (location.hash === beforeSheet) {
        failures.push('searchbar lib l4: the sheet entry answered nothing (row ' + i + ')');
      } else {
        counts.l2++;
        const target2 = location.hash;
        if (rowState === true && target2.indexOf('#/play/') !== 0) {
          failures.push('searchbar lib l4: a started card no longer resumes (' + target2 + ')');
        }
        if (rowState === false && target2.indexOf('#/play/') === 0) {
          failures.push('searchbar lib l4: a card with nothing started resumed it (' + target2 + ')');
        }
      }
    }
    if (doc.documentElement.scrollWidth > window.innerWidth + 1) {
      failures.push('searchbar lib l4: the opened sheet makes the page scroll sideways');
    }
    location.hash = '#/library';
    if (!await wait(() => rows().length > 0, 6000)) {
      failures.push('searchbar lib: the page did not come back after the sheet, so the rest was not measured');
      break;
    }
  }
  if (sheetCards === 0) {
    failures.push('searchbar lib l4: no card offered its action sheet, so the sheet was never measured');
  }

  location.hash = '#/library';
  await wait(() => visible(doc.querySelector('.library')) || rows().length > 0, 6000);
  return { failures: failures, counts: counts };
})()`;

const SEARCHBAR_EXPORT_CHECKS = `(async () => {
  ${SEARCHBAR_MATH}
  const doc = document;
  const failures = [];
  const counts = { s1: 0, s2: 0, s3: 0 };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = async (fn, ms) => {
    const t0 = Date.now();
    for (;;) {
      let done = false;
      try { done = fn(); } catch (e) { done = false; }
      if (done === true) return true;
      if (Date.now() - t0 > ms) return false;
      await sleep(50);
    }
  };
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
  };
  const visible = (el) => !!el && el !== document.documentElement && !el.hidden &&
    (() => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })();
  const qa = (s, r) => Array.from((r || doc).querySelectorAll(s));

  for (const m of searchbarCanaries()) failures.push('searchbar canary: ' + m);

  // s1 - the page and both destinations, named once each.
  const page = doc.querySelector('.export-page');
  if (!visible(page)) {
    failures.push('searchbar exp s1: no Export page here, nothing was measured');
  } else {
    counts.s1++;
    const own = doc.querySelector('.export-page .lib-title');
    const ownText = own ? (own.textContent || '').trim() : '';
    if (ownText !== 'Export') {
      failures.push('searchbar exp s1: the page is not named for what it does (' + JSON.stringify(ownText) + ')');
    }
    const inside = (name) => {
      let n = 0;
      for (const h of qa('.export-page h1, .export-page h2, .export-page h3')) {
        if ((h.textContent || '').trim() === name) n++;
      }
      return n;
    };
    for (const name of ['MyAnimeList', 'AniList']) {
      if (inside(name) !== 1) {
        failures.push('searchbar exp s1: a destination is named ' + inside(name) + ' times (' + name + ')');
      }
    }
    if (inside('Export') !== 1) {
      failures.push('searchbar exp s1: the page names itself ' + inside('Export') + ' times');
    }
  }

  // s2 - the summary the page shows IS the write the bridge would make.
  const rows = () => {
    const out = [];
    for (const li of qa('.export-anilist .anilist-preview-rows > li')) {
      const t = (li.textContent || '').trim();
      const cut = t.indexOf(' \u2014 ');
      out.push({ name: cut > 0 ? t.slice(0, cut) : t, skipped: t.indexOf('not written:') >= 0 });
    }
    return out;
  };
  // The page loads its own summary; wait for the rows rather than clicking.
  const before = rows();
  let plan = null;
  try {
    if (window.sakuga && window.sakuga.anilistPlan) {
      plan = await window.sakuga.anilistPlan();
    }
  } catch (e) {
    failures.push('searchbar exp s2: the write plan could not be read (' + (e instanceof Error ? e.message : String(e)) + ')');
  }
  if (!plan) {
    failures.push('searchbar exp s2: no plan, so the summary was never compared');
  } else {
    counts.s2++;
    const wantSkip = [];
    for (const s of (plan.skipped || [])) wantSkip.push(String(s.title));
    const wantWrite = [];
    for (const w of (plan.writes || [])) wantWrite.push(String(w.title));
    const have = rows();
    const haveSkip = [];
    const haveWrite = [];
    for (const r of have) {
      if (r.skipped) haveSkip.push(r.name);
      else haveWrite.push(r.name);
    }
    const same = (a, b) => {
      const x = a.slice().sort();
      const y = b.slice().sort();
      return x.length === y.length && x.every((k, i) => k === y[i]);
    };
    if (!same(wantSkip, haveSkip) || !same(wantWrite, haveWrite)) {
      failures.push(
        'searchbar exp s2: the summary is not the write (' +
          wantSkip.length + '/' + haveSkip.length + ' skipped, ' +
          wantWrite.length + '/' + haveWrite.length + ' written; ' +
          'missing: ' + wantSkip.filter((k) => haveSkip.indexOf(k) < 0).slice(0, 3).join(', ') +
          (before.length === 0 ? ' - the page showed no rows before the read' : '') +
          ')'
      );
    }
  }

  // s3 - the section fits where the phone's content column is, and its
  // controls are tappable, with no clipped summary row.
  const sec = doc.querySelector('.export-anilist');
  if (!visible(sec)) {
    failures.push('searchbar exp s3: no AniList section to measure');
  } else {
    counts.s3++;
    const b = boxOf(sec);
    const vw = window.innerWidth;
    if (b.left < -0.5 || b.right > vw + 0.5) {
      failures.push('searchbar exp s3: the AniList section is outside the viewport (' + Math.round(b.left) + '..' + Math.round(b.right) + ' of ' + vw + ')');
    }
    if (doc.documentElement.scrollWidth > vw + 1) {
      failures.push('searchbar exp s3: the page scrolls sideways (' + doc.documentElement.scrollWidth + ' > ' + vw + ')');
    }
    let taps = 0;
    for (const btn of qa('.export-anilist .btn')) {
      const r = boxOf(btn);
      if (r.h < 44) {
        failures.push('searchbar exp s3: an AniList control is under the tap minimum (' + Math.round(r.h) + 'px, text ' + JSON.stringify((btn.textContent || '').trim()) + ')');
      } else {
        taps++;
      }
    }
    if (taps < 3) {
      failures.push('searchbar exp s3: only ' + taps + ' of the three AniList controls were measured');
    }
    for (const li of qa('.export-anilist .anilist-preview-rows > li')) {
      const r = boxOf(li);
      if (r.bottom > b.bottom + 2) {
        failures.push('searchbar exp s3: a summary row is outside its section');
      }
      if ((li.textContent || '').trim().length < 4) {
        failures.push('searchbar exp s3: a summary row is empty or clipped');
      }
    }
  }

  // the walk leaves its page alone: come back to the page it was on
  location.hash = '#/export';
  await wait(() => visible(doc.querySelector('.export-page')), 6000);
  return { failures: failures, counts: counts };
})()`;

/**
 * run the in-page assertions for the page the
 * walk is on — the Search section's on Browse, the source controls' on the
 * Extensions page — and nothing anywhere else (the same "measured" rule the
 * checks use: a count of what was looked at, so a renamed class
 * cannot read as a clean pass). Each script leaves its page exactly as it
 * came, which the script itself asserts.
 */
async function runSearchbarChecks(
  wc: Electron.WebContents,
  pageId: string
): Promise<{ failures: string[]; measured: number }> {
  const script =
    pageId === 'browse'
      ? SEARCHBAR_CHECKS
      : pageId === 'library'
        ? SEARCHBAR_LIBRARY_CHECKS
        : pageId === 'extensions'
          ? SEARCHBAR_SOURCE_CHECKS
          : pageId === 'export' || pageId === 'mal'
            ? SEARCHBAR_EXPORT_CHECKS
            : '';
  if (!script) return { failures: [], measured: -1 };
  const runOnce = async (): Promise<{ failures: string[]; measured: number }> => {
    try {
      const r = (await evT(wc, script)) as
        | { failures?: string[]; counts?: Record<string, number> }
        | null;
      if (!r || !Array.isArray(r.failures))
        return { failures: ['searchbar checks returned nothing — nothing was measured'], measured: 0 };
      const c = r.counts || {};
      // Every count the in-page script reports, whatever it named its sections:
      // a check that stops running reports 0, and 0 is what the runner prints.
      let measured = 0;
      for (const key of Object.keys(c)) measured += Number(c[key] || 0);
      return { failures: r.failures.slice(0, 40), measured };
    } catch (e) {
      return {
        failures: ['searchbar checks crashed: ' + (e instanceof Error ? e.message : String(e))],
        measured: 0
      };
    }
  };
  const first = await runOnce();
  // The walk runs the provider's whole minute of live probes on the app's
  // real throttle; opening the section asks the provider, and the answer
  // can land inside a throttle freeze (measured: the walk fails only
  // inside stamps=20 stalls). Same policy as the layout gate's
  // STARVED_WAIT and the runner: wait out the provider's
  // cooling interval and run the checks once more — only a second
  // refusal inside the full window counts as a failure, and every
  // assertion inside the script is unchanged.
  const starved =
    pageId === 'browse' &&
    first.failures.some((f) => f.includes('searchbar s2: clicking the search bar did not open'));
  if (!starved) return first;
  await sleep(23_000);
  return await runOnce();
}

/**
 * the row-fill rule and the Search panel's uniform
 * parts ride along with the section checks on the Browse page —
 * their own canaries, `rowfill` prefixes, and the same measured-count rule
 * (a check that stopped running reports 0 and reads as 0).
 */
async function runRowfillChecks(
  wc: Electron.WebContents
): Promise<{ failures: string[]; measured: number }> {
  const runOnce = async (): Promise<{ failures: string[]; measured: number; starved: boolean }> => {
    const r = (await evT(wc, ROWFILL_CHECKS)) as
      | { failures?: string[]; counts?: Record<string, number>; starved?: boolean }
      | null;
    if (!r || !Array.isArray(r.failures))
      return { failures: ['rowfill checks returned nothing — nothing was measured'], measured: 0, starved: false };
    const c = r.counts || {};
    let measured = 0;
    for (const key of Object.keys(c)) measured += Number(c[key] || 0);
    return { failures: r.failures.slice(0, 40), measured, starved: r.starved === true };
  };
  try {
    let r = await runOnce();
    if (r.starved) {
      // Opening the section asks the provider for its default grid; a
      // refusal is the provider's own, not the page's. One retry after the
      // cooling interval (the same policy the layout gate uses); a
      // second refusal is a real failure.
      await sleep(23_000);
      r = await runOnce();
    }
    return { failures: r.failures, measured: r.measured };
  } catch (e) {
    return {
      failures: ['rowfill checks crashed: ' + (e instanceof Error ? e.message : String(e))],
      measured: 0
    };
  }
}

/**
 * run the assertions in-page (bounded, never throws).
 * `measured` is how many elements the checks actually looked at: the runner
 * reports it per page so a check that silently stopped running (wrong page id,
 * renamed class) cannot be mistaken for a clean pass.
 */
async function runCardsChecks(
  wc: Electron.WebContents,
  pageId: string
): Promise<{ failures: string[]; measured: number }> {
  if (pageId !== 'library' && pageId !== 'settings') return { failures: [], measured: -1 };
  try {
    const r = (await evT(wc, CARDS_CHECKS.replace("'@@CARDS_PAGE@@'", JSON.stringify(pageId)))) as
      | { failures?: string[]; counts?: Record<string, number> }
      | null;
    if (!r || !Array.isArray(r.failures))
      return { failures: ['cards checks returned nothing — nothing was measured'], measured: 0 };
    const c = r.counts || {};
    const measured = (c.v1 || 0) + (c.v2 || 0) + (c.v3 || 0);
    return { failures: r.failures.slice(0, 40), measured };
  } catch (e) {
    return {
      failures: ['cards checks crashed: ' + (e instanceof Error ? e.message : String(e))],
      measured: 0
    };
  }
}

/** In-page layout probe (runs in the hidden window's main world). */
const PROBE = `(() => {
  const doc = document;
  const body = doc.body;
  const root = doc.documentElement;
  const content = doc.querySelector('#content');
  const tabbar = doc.querySelector('nav.tabbar');
  const sheet = doc.querySelector('.sheet-backdrop');
  const cls = (el) =>
    typeof el.className === 'string'
      ? el.className
      : el.className && el.className.baseVal
        ? el.className.baseVal
        : '';
  const WANT = ['btn-primary', 'btn-ghost', 'latest-btn', 'server-btn', 'tab-item'];
  const btns = Array.from(body.querySelectorAll('button'))
    .map((b) => ({ c: cls(b), r: b.getBoundingClientRect() }))
    .filter((x) => x.r.width > 0 && x.c && x.c.split(/\\s+/).some((w) => WANT.indexOf(w) !== -1))
    .map((x) => ({ c: x.c.split(/\\s+/).filter(Boolean).join('.'), h: Math.round(x.r.height) }));
  // Lowest visible point of real content (for the "tab bar does not
  // overlap content" check). Fixed-position overlays and the video
  // surface are not "content" in that sense.
  // Lowest visible point of real content (for the "tab bar does not
  // overlap content" check). Fixed-position overlays and the video
  // surface are not "content" in that sense. Elements are only counted
  // if they are not clipped away by an intermediate scroll container
  // (e.g. the 44vh .episode-list inside #content): their boxes can
  // extend past the viewport bounds while being fully hidden.
  let maxBottom = 0;
  let worstEl = null;
  if (content) {
    const visibleBottom = (el, r) => {
      let bottom = r.bottom;
      let a = el.parentElement;
      while (a && a !== content) {
        let oy = 'visible';
        try {
          oy = getComputedStyle(a).overflowY;
        } catch (e) {
          oy = 'visible';
        }
        if (oy === 'auto' || oy === 'scroll' || oy === 'hidden') {
          const ar = a.getBoundingClientRect();
          if (r.top >= ar.bottom || r.bottom <= ar.top) return null; // fully clipped
          if (bottom > ar.bottom) bottom = ar.bottom;
        }
        a = a.parentElement;
      }
      return bottom;
    };
    content.querySelectorAll('*').forEach((el) => {
      if (el.tagName === 'VIDEO') return;
      let pos = 'static';
      try {
        pos = getComputedStyle(el).position;
      } catch (e) {
        return;
      }
      if (pos === 'fixed') return;
      const r = el.getBoundingClientRect();
      if (r.height <= 0 || r.top >= window.innerHeight) return;
      const vb = visibleBottom(el, r);
      if (vb === null) return;
      if (vb > maxBottom) {
        maxBottom = vb;
        worstEl = el;
      }
    });
  }
  const tr = tabbar ? tabbar.getBoundingClientRect() : null;
  // Scope the call log to THIS page: the driver sets window.__mobileTestMark
  // (the calls-array length) before navigating here, so a slow invoke that
  // only resolves later can't be double-counted on every later page.
  const allCalls = window.__mobileTestCalls || [];
  const calls = allCalls.slice(window.__mobileTestMark || 0);
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    dpr: window.devicePixelRatio,
    scrollW: root.scrollWidth,
    isPhone: body.classList.contains('is-phone'),
    remote: window.sakugaRemote === true,
    hash: location.hash,
    tabbar: tr
      ? { top: Math.round(tr.top), bottom: Math.round(tr.bottom), h: Math.round(tr.height) }
      : null,
    contentPadBottom: content ? getComputedStyle(content).paddingBottom : null,
    maxBottom: Math.round(maxBottom),
    worst: worstEl
      ? (() => {
          const chain = [];
          let el = worstEl;
          while (el && el !== content) {
            const r = el.getBoundingClientRect();
            chain.push(
              (el.tagName.toLowerCase() +
                (cls(el) ? '.' + cls(el).split(/\\s+/).filter(Boolean).join('.') : '') +
                '@' +
                Math.round(r.bottom)).slice(0, 90)
            );
            el = el.parentElement;
          }
          return chain.join(' < ');
        })()
      : null,
    sheetOpen: !!sheet,
    btns: btns.slice(0, 40),
    denied: calls
      .filter((c) => c.denied)
      .map((c) => ({ u: c.url, e: c.error || '', ch: c.ch || '' })),
    failed: calls
      .filter((c) => c.failed)
      .map((c) => ({ u: c.url, e: c.error || '', ch: c.ch || '' })),
    callCount: calls.length
  };
})()`;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Scrolls the #content scroller to the bottom, re-pinning until
 *  scrollHeight is stable (views load data asynchronously and the layout
 *  can keep growing after the initial settle; a pinned scroll would then
 *  leave the viewport mid-document). */
const SCROLL_TO_BOTTOM = `(async () => {
  const c = document.querySelector('#content');
  if (!c) return 0;
  let last = -1;
  let stable = 0;
  for (let i = 0; i < 25; i++) {
    c.scrollTop = c.scrollHeight;
    await new Promise((r) => setTimeout(r, 200));
    if (c.scrollHeight === last && ++stable >= 3) break;
    last = c.scrollHeight;
  }
  c.scrollTop = c.scrollHeight;
  return c.scrollHeight;
})()`;

const SCROLL_TO_TOP = `(function(){ var c = document.querySelector('#content'); if (c) c.scrollTop = 0; window.scrollTo(0, 0); })()`;

/** PNG IHDR dimensions (width @16, height @20, big-endian) for shotPx. */
function pngSize(buf: Buffer): { width: number; height: number } | undefined {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  return undefined;
}

async function ev(wc: Electron.WebContents, code: string): Promise<unknown> {
  const w = wc as unknown as {
    executeJavaScript(code: string, opts: { awaitPromise: boolean }): Promise<unknown>;
  };
  return w.executeJavaScript(code, { awaitPromise: true });
}

/**
 * Hard timeout wrapper: a hung renderer, navigation or capture must never
 * stall the driver (the first harness runs deadlocked on awaits that never
 * settled — every await in the walk is raced against a bound now).
 */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(what + ' timed out after ' + ms + ' ms')), ms);
    t.unref?.();
    void p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

/** executeJavaScript with a 15s bound (pages render in <1s; 15s = stuck). */
async function evT(wc: Electron.WebContents, code: string): Promise<unknown> {
  return withTimeout(ev(wc, code), 15000, 'executeJavaScript');
}

async function waitFor(fn: () => Promise<unknown>, ms: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if ((await fn()) === true) return true;
    } catch {
      /* page mid-navigation; keep waiting */
    }
    await sleep(200);
  }
  return false;
}

/** POST /api/pair with a JSON body (plain node http; no fetch in scope). */
function postPair(port: number, body: object): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/pair',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data)
        }
      },
      (res) => {
        let buf = '';
        res.on('data', (c) => {
          buf += c;
        });
        res.on('end', () => {
          let json: unknown = null;
          try {
            json = JSON.parse(buf);
          } catch {
            /* non-JSON */
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function checkProbe(
  p: Probe,
  opts: { expectInner?: { w: number; h: number }; expectSheet?: boolean; fullScreen?: boolean }
): string[] {
  const f: string[] = [];
  if (opts.expectInner) {
    if (p.innerWidth !== opts.expectInner.w || p.innerHeight !== opts.expectInner.h) {
      f.push(
        `viewport ${p.innerWidth}x${p.innerHeight}, expected ` +
          `${opts.expectInner.w}x${opts.expectInner.h}`
      );
    }
    if (p.dpr !== 3) f.push(`devicePixelRatio ${p.dpr}, expected 3`);
  }
  if (p.isPhone !== true) f.push('body.is-phone not set');
  if (p.remote !== true) f.push('window.sakugaRemote not set');
  if (p.scrollW > p.innerWidth + 1) {
    f.push(`horizontal overflow: scrollWidth ${p.scrollW} > ${p.innerWidth}`);
  }
  if (opts.fullScreen) {
    // the reader takes the whole screen - the tab bar must be gone,
    // not merely covered (the reader bar's own band rules run in D6).
    if (p.tabbar && p.tabbar.h > 0) f.push('the reader should hide the tab bar');
  } else if (!p.tabbar || p.tabbar.h <= 0) {
    f.push('tab bar missing or hidden');
  } else {
    if (p.tabbar.top < 0) f.push(`tab bar above viewport (top ${p.tabbar.top})`);
    if (p.tabbar.bottom > p.innerHeight + 1) {
      f.push(`tab bar below viewport (bottom ${p.tabbar.bottom})`);
    }
    if (p.maxBottom > p.tabbar.top + 2) {
      f.push(
        `content overlaps tab bar (maxBottom ${p.maxBottom} > ${p.tabbar.top}` +
          (p.worst ? `; worst: ${p.worst}` : '') +
          ')'
      );
    }
  }
  for (const b of p.btns) {
    if (b.h < 44) f.push(`button too small: .${b.c} = ${b.h}px (<44)`);
  }
  if (p.denied.length > 0) {
    f.push('denied channel invocations: ' + JSON.stringify(p.denied));
  }
  if (opts.expectSheet && p.sheetOpen !== true) f.push('action sheet did not open');
  return f;
}

/**
 * Seed the temp library with realistic mock-source data:
 * the reusable 14-entry fixture in tests/fixtures/mobile-seed.ts (long/short
 * titles, resume positions, "new episode" counts, statuses, scores, tags,
 * favorites, two bookshelves, one stale entry, history, recent searches).
 */
function seedLibrary(): void {
  seedMobileLibrary();
}

function applyEmulation(wc: Electron.WebContents, w: number, h: number): void {
  wc.enableDeviceEmulation({
    screenPosition: 'mobile',
    screenSize: { width: w, height: h },
    viewPosition: { x: 0, y: 0 },
    deviceScaleFactor: 3,
    viewSize: { width: w, height: h },
    scale: 1
  });
}

/** in-page state of the play view's resolver outcome. */
interface ResolverPageState {
  chip: boolean;
  video: boolean;
  iframe: boolean;
  stream: { url: string; type?: unknown; resolved?: unknown } | null;
  hash: string;
  player: boolean;
  playerError: string;
  resolving: boolean;
  calls: { ch: string; status: number; denied: boolean; failed: boolean; error: string }[];
}

/**
 * Runs in the phone window's main world: the Ad-free chip, the native video
 * and the embed fallback iframe (ui/views/player.ts selectors), plus the
 * last issued stream recorded by the preload (window.__mobileTestStreams).
 * Also carries diagnostics (route, error panel, resolving overlay, the last
 * invoke calls) so a failing phase is readable from the result JSON.
 */
const RESOLVER_PROBE = `(() => {
  const chip = document.querySelector('span.adfree-chip');
  const vid = document.querySelector('video.player-video');
  const fr = document.querySelector('iframe.player-embed');
  const err = document.querySelector('.player-error');
  const streams = window.__mobileTestStreams || [];
  const s = streams.length ? streams[streams.length - 1] : null;
  const allCalls = window.__mobileTestCalls || [];
  const proxyHits = (window.__mobileTestProxy || []).slice(-10);
  const content = document.getElementById('content');
  return {
    proxy: proxyHits.map((h) => h.u + ' -> ' + h.s + (h.b ? ' :: ' + h.b.replace(/\\s+/g, ' ').slice(0, 200) : '')),
    canPlayHls: window.__mobileTestCanPlayHls,
    bodyClass: document.body.className,
    title: document.title,
    dom: content ? content.innerHTML.replace(/\\s+/g, ' ').slice(0, 2000) : 'NO #content',
    chip: !!chip && chip.hidden === false,
    video: !!vid,
    iframe: !!fr,
    stream: s && typeof s.url === 'string'
      ? { url: s.url, type: s.type, resolved: s.resolved }
      : null,
    hash: location.hash,
    player: !!document.querySelector('.player'),
    playerError: err ? (err.textContent || '').trim().slice(0, 200) : '',
    resolving: !!document.querySelector('.player-resolving'),
    calls: allCalls.slice(-3).map((c) => ({
      ch: c.ch || '',
      status: c.status || 0,
      denied: !!c.denied,
      failed: !!c.failed,
      error: (c.error || '').slice(0, 200)
    }))
  };
})()`;

/** Bare /proxy/<id>/<sig> lines of a rewritten playlist (skips comments). */
function proxyTokens(body: string): string[] {
  return body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\/proxy\/[a-f0-9]+\/[a-f0-9]+$/.test(l));
}

/** The EXT-X-KEY URI of a rewritten media playlist. */
function keyUri(body: string): string | null {
  const m = body.match(/URI="([^"]+)"/);
  return m ? m[1] : null;
}

/** Flip the last hex bit of the signature (the 3b/3d tamper pattern). */
function tamperedPath(p: string): string {
  const parts = p.split('/');
  const id = parts[2];
  const sig = parts.slice(3).join('/');
  const flipped = sig.slice(0, sig.length - 1) + (sig.endsWith('0') ? '1' : '0');
  return '/proxy/' + id + '/' + flipped;
}

/** Plain HTTP GET through the test remote server. */
function httpGet(
  base: string,
  p: string,
  cookie?: string
): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL(base + p);
    } catch {
      resolve({ status: 0, body: Buffer.alloc(0) });
      return;
    }
    const req = http.get(
      {
        host: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: 'GET',
        headers: cookie ? { cookie: cookie } : undefined
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => {
          chunks.push(c);
        });
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) })
        );
      }
    );
    req.on('error', () => resolve({ status: 0, body: Buffer.alloc(0) }));
    req.setTimeout(15000, () => {
      req.destroy();
      resolve({ status: 0, body: Buffer.alloc(0) });
    });
  });
}

/**
 * GET the issued chain through the proxy exactly like the
 * phone's player would: master playlist -> media playlist -> key -> segment,
 * plus one tampered-signature URL (expected 403).
 */
async function fetchIssuedChain(
  base: string,
  masterUrl: string,
  cookie: string,
  out: MobileResolverResult
): Promise<void> {
  const failures = out.failures;
  const master = await httpGet(base, masterUrl, cookie);
  out.masterStatus = master.status;
  if (master.status !== 200) {
    failures.push('master playlist: http ' + master.status + ', expected 200');
    return;
  }
  const tokens = proxyTokens(master.body.toString('utf8'));
  if (tokens.length === 0) {
    failures.push('master playlist: no /proxy/ child URI');
    return;
  }
  const media = await httpGet(base, tokens[0], cookie);
  out.mediaStatus = media.status;
  if (media.status !== 200) {
    failures.push('media playlist: http ' + media.status + ', expected 200');
    return;
  }
  const mtext = media.body.toString('utf8');
  const key = keyUri(mtext);
  const segs = proxyTokens(mtext);
  if (key === null) {
    failures.push('media playlist: no EXT-X-KEY URI');
  } else {
    const k = await httpGet(base, key, cookie);
    out.keyStatus = k.status;
    if (k.status !== 200 || k.body.length !== 16) {
      failures.push(
        'key: http ' + k.status + ' len ' + k.body.length + ', expected 200/16'
      );
    }
  }
  if (segs.length === 0) {
    failures.push('media playlist: no /proxy/ segment URI');
    return;
  }
  const seg = await httpGet(base, segs[0], cookie);
  out.segStatus = seg.status;
  if (seg.status !== 200) {
    failures.push(
      'segment: http ' + seg.status + ', expected 200'
    );
  } else {
    // Byte-exact against the fixture's own seg1 payload (the fixture
    // defines the truth; no magic size constants).
    let seg1: Buffer | null = null;
    try {
      seg1 = Buffer.from(
        fs.readFileSync(
          path.resolve(
            process.cwd(),
            'tests/fixtures/resolver/segments/seg00.b64'
          ),
          'utf8'
        ),
        'base64'
      );
    } catch {
      /* fixture file missing: keep the status check only */
    }
    if (seg1 !== null && !seg.body.equals(seg1)) {
      failures.push(
        'segment: len ' + seg.body.length + ' does not match fixture seg1 (' + seg1.length + ')'
      );
    }
  }
  out.tamperedStatus = (await httpGet(base, tamperedPath(segs[0]), cookie)).status;
  if (out.tamperedStatus !== 403) {
    failures.push('tampered signature: http ' + out.tamperedStatus + ', expected 403');
  }
}

/**
 * the ad-free resolver phase (phone side of the capture).
 * The phone window plays the mock-embed-ok episode: with embedResolver
 * 'auto' and a remote client, the desktop driver resolves the embed in its
 * hidden locked-down window, captures the fixture's HLS, and the test proxy
 * serves it through the capture session. Then the challenge fixture must
 * fall back to the embed iframe.
 */
async function runResolverPhase(
  wc: Electron.WebContents,
  base: string,
  takeConsole: () => string[],
  remoteCookie: string
): Promise<MobileResolverResult> {
  const failures: string[] = [];
  const out: MobileResolverResult = {
    okChip: false,
    okIframe: false,
    issued: null,
    masterStatus: 0,
    mediaStatus: 0,
    keyStatus: 0,
    segStatus: 0,
    tamperedStatus: 0,
    failures,
    console: []
  };

  const state = async (): Promise<ResolverPageState | null> => {
    try {
      return (await evT(wc, RESOLVER_PROBE)) as ResolverPageState;
    } catch {
      return null; // mid-navigation
    }
  };

  // 1. mock-embed-ok: the issued stream must be a /proxy/ hls stream and
  // the play view must render it (Ad-free chip + <video>).
  await evT(wc, 'window.__mobileTestStreams = [];').catch(() => undefined);
  await evT(wc, 'location.hash = "#/play/mock/frieren/frieren:e4/mock-embed-ok"');
  const okSeen = await waitFor(
    async () => {
      const s = await state();
      return (
        s !== null &&
        s.chip &&
        s.video &&
        s.stream !== null &&
        s.stream.url.startsWith('/proxy/') &&
        s.stream.type === 'hls' &&
        s.stream.resolved === true
      );
    },
    60000
  );
  if (!okSeen) {
    const st = await state();
    failures.push(
      'ok page: Ad-free chip + <video> + /proxy/ hls stream never appeared (60s)'
    );
    if (st) failures.push('ok page state: ' + JSON.stringify(st));
  } else {
    out.okChip = true;
  }
  // 2. Verify the issued chain through the proxy (master -> media -> key ->
  // segment + tampered signature) whenever a /proxy/ stream was issued,
  // independently of whether the chip render was caught by a probe tick.
  const seen = await state();
  const issued =
    seen !== null &&
    seen.stream !== null &&
    typeof seen.stream.url === 'string' &&
    seen.stream.url.startsWith('/proxy/')
      ? seen.stream
      : null;
  if (issued === null) {
    if (out.okChip) {
      failures.push('ok page: the issued stream vanished right after the wait');
    }
  } else {
    out.issued = issued;
    await fetchIssuedChain(base, issued.url, remoteCookie, out);
  }

  // 3. mock-embed-fail: the driver hits the challenge page and gives up;
  // the play view must fall back to the embed iframe (chip stays hidden).
  await evT(wc, 'location.hash = "#/play/mock/frieren/frieren:e4/mock-embed-fail"');
  const fbSeen = await waitFor(
    async () => {
      const s = await state();
      return s !== null && s.iframe === true;
    },
    60000
  );
  if (!fbSeen) {
    const st = await state();
    failures.push('fail page: embed iframe fallback never appeared (60s)');
    if (st) failures.push('fail page state: ' + JSON.stringify(st));
  } else {
    out.okIframe = true;
  }
  out.console = takeConsole();
  return out;
}

/**
 * library harness cases, run per size x mode with the seeded library. All view changes go through
 * the real Filters & sort sheet UI (the phone's only view controls).
 * Failures here are EVIDENCE like the page/tab detector failures: the
 * launcher gates them on SAKUGA_MOBILE_TEST_STRICT (Step 5 flip point).
 */
const LIB_DIAG = `(() => {
  const out = { grid: false, cls: '', cols: 0, cardTops: [], cardsAbove: 0, cardsTotal: 0, chrome: [], W: window.innerWidth, H: window.innerHeight };
  const g = document.querySelector('.lib-grid, .lib-list');
  if (g) {
    out.grid = true;
    out.cls = g.className;
    out.cols = (getComputedStyle(g).gridTemplateColumns || '').split(/\\s+/).filter(Boolean).length;
    const tops = {};
    for (const c of g.querySelectorAll('.lib-card')) {
      const r = c.getBoundingClientRect();
      out.cardsTotal++;
      if (r.top < out.H) out.cardsAbove++;
      tops[Math.round(r.top)] = 1;
    }
    out.cardTops = Object.keys(tops).map(Number).sort((a, b) => a - b);
  }
  const top = document.querySelector('.topbar');
  if (top) out.chrome.push('topbar-bottom=' + Math.round(top.getBoundingClientRect().bottom));
  const lib = document.querySelector('.library');
  if (lib) {
    for (const ch of Array.from(lib.children)) {
      if (getComputedStyle(ch).display === 'none') continue;
      const r = ch.getBoundingClientRect();
      out.chrome.push(ch.className.split(/\\s+/)[0] + ':' + Math.round(r.top) + '-' + Math.round(r.bottom));
    }
  }
  return out;
})()`;

const LIB_LIST_ROWS = `(() => {
  const W = window.innerWidth, H = window.innerHeight;
  // Only rows fully on screen are "displayed"; rows below the fold do not
  // count (their controls are off-screen by definition, not clipped).
  const rows = Array.from(document.querySelectorAll('.lib-row')).filter(
    (r) => {
      const b = r.getBoundingClientRect();
      return b.top >= 0 && b.bottom <= H;
    }
  );
  const out = { rows: rows.length, bad: [] };
  for (const r of rows) {
    for (const sel of ['.lib-phone-play', '.lib-phone-dots']) {
      const b = r.querySelector(sel);
      if (!b) { out.bad.push(sel + ':missing'); continue; }
      const br = b.getBoundingClientRect();
      if (br.left < 0 || br.right > W || br.top < 0 || br.bottom > H) {
        out.bad.push(sel + ' rect(' + Math.round(br.left) + ',' + Math.round(br.top) + ',' + Math.round(br.right) + ',' + Math.round(br.bottom) + ')');
      }
    }
  }
  return out;
})()`;

async function runLibraryCases(
  wc: Electron.WebContents,
  size: { label: string; w: number; h: number },
  mode: Mode
): Promise<MobileLibCaseResult[]> {
  const cases: MobileLibCaseResult[] = [];
  const expected = (s: 'small' | 'medium' | 'large'): number =>
    size.w < 600
      ? { small: 3, medium: 2, large: 1 }[s]
      : { small: 5, medium: 4, large: 3 }[s];
  const setSize = (v: string): string =>
    `(() => {
      const s = document.querySelector('.lib-phone-filters');
      if (!s) return 'no-sheet';
      const sels = Array.from(s.querySelectorAll('select.setting-select'));
      if (sels.length < 2) return 'no-selects';
      const g = sels[1];
      if (g.value !== ${JSON.stringify(v)}) {
        g.value = ${JSON.stringify(v)};
        g.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return g.value;
    })()`;
  const setView = (v: 'List' | 'Grid'): string =>
    `(() => {
      const s = document.querySelector('.lib-phone-filters');
      if (!s) return 'no-sheet';
      const o = Array.from(s.querySelectorAll('.seg-opt')).find(
        (x) => x.textContent.trim() === ${JSON.stringify(v)}
      );
      if (!o) return 'no-opt';
      o.click();
      return 'ok';
    })()`;
  const openSheet = async (): Promise<boolean> => {
    await evT(wc, `(() => { const b = document.querySelector('.lib-filters-btn'); if (b) b.click(); return 1; })()`);
    return await waitFor(() => evT(wc, '!!document.querySelector(".sheet .lib-phone-filters")'), 4000);
  };
  const closeSheet = async (): Promise<boolean> => {
    await evT(
      wc,
      `(() => { const b = Array.from(document.querySelectorAll('.sheet-actions .btn-primary')).find((x) => x.textContent.trim() === 'Done'); if (b) b.click(); return 1; })()`
    );
    return await waitFor(() => evT(wc, '!document.querySelector(".sheet-backdrop")'), 4000);
  };
  const readLib = async (): Promise<{
    grid: boolean;
    cls: string;
    cols: number;
    cardTops: number[];
    cardsAbove: number;
    cardsTotal: number;
    chrome: string[];
    W: number;
    H: number;
  }> => (await evT(wc, LIB_DIAG)) as never;
  // Open the sheet, apply the switch(es), close it, and wait until the
  // rendered grid carries the expected class token; retry once if a late
  // re-render clobbered the change.
  const classToken = (tok: string): string =>
    `(() => { const g = document.querySelector('.lib-grid, .lib-list'); return g ? g.className.split(/\\s+/).indexOf(${JSON.stringify(tok)}) >= 0 : false; })()`;
  const applyCycle = async (
    tok: string,
    mode: 'List' | 'Grid',
    gs: string | null
  ): Promise<boolean> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!(await openSheet())) return false;
      await evT(wc, setView(mode));
      if (gs) await evT(wc, setSize(gs));
      await closeSheet();
      if (await waitFor(() => evT(wc, classToken(tok)), 4000)) return true;
    }
    return false;
  };

  // Setup: the walk left us on the 'more' tab; go to the library.
  await evT(wc, 'location.hash = "#/library";');
  const rendered = await waitFor(
    () => evT(wc, '!!document.querySelector(".lib-grid, .lib-list")'),
    5000
  );
  if (!rendered) {
    return [{ id: 'setup', ok: false, failures: ['library view never rendered'], detail: '' }];
  }
  // The view applies the persisted phone viewMode/gridSize only AFTER its
  // async data load (the grid element exists before that); wait for entries
  // to render so case switches are not clobbered by the initial re-render.
  const settled = await waitFor(
    () =>
      evT(
        wc,
        '!!(document.querySelector(".lib-grid .lib-card") || document.querySelector(".lib-list .lib-row"))'
      ),
    6000
  );
  if (!settled) {
    return [{ id: 'setup', ok: false, failures: ['library data never rendered'], detail: '' }];
  }
  const dataDir = process.env.SAKUGA_DATA_DIR || '';
  const readDesktopView = (): { viewMode: string | null; gridSize: string | null } => {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
      return {
        viewMode: s && s.libraryView && s.libraryView.viewMode,
        gridSize: s && s.libraryView && s.libraryView.gridSize
      };
    } catch {
      return { viewMode: null, gridSize: null };
    }
  };
  const base = readDesktopView();
  const hashBefore = (await evT(wc, 'location.hash')) as string;
  await evT(wc, 'window.__libCaseMark = 1;');

  // Case: column counts match the table (small/medium/large), through the
  // sheet; ends on medium so the first-screen case measures the design size.
  const colsCase: MobileLibCaseResult = { id: 'cols', ok: true, failures: [], detail: '' };
  const colsSeq: number[] = [];
  for (const gs of ['small', 'large', 'medium'] as const) {
    if (!(await applyCycle('grid-' + gs, 'Grid', gs))) {
      colsCase.failures.push(gs + ': grid/' + gs + ' switch did not take effect');
      continue;
    }
    await sleep(250);
    const d = await readLib();
    colsSeq.push(d.cols);
    if (d.cols !== expected(gs))
      colsCase.failures.push(gs + ': ' + d.cols + ' columns, expected ' + expected(gs) + ' at ' + size.label);
    else colsCase.detail += gs + '=' + d.cols + ' ';
  }
  colsCase.ok = colsCase.failures.length === 0;
  cases.push(colsCase);

  // Case: first 390x844 screen shows >= 6 titles in the medium grid.
  // Count = cards whose top is above the fold (partially visible).
  if (size.label === '390x844') {
    const d = await readLib();
    const visible = d.cardsAbove;
    const fsCase: MobileLibCaseResult = {
      id: 'first-screen',
      ok: visible >= 6,
      failures:
        visible >= 6
          ? []
          : ['first screen shows ' + visible + ' titles in medium grid, spec requires >= 6 (row tops: ' + d.cardTops.join(',') + ')'],
      detail: visible + '/' + d.cardsTotal + ' cards, tops=' + d.cardTops.join(',') + ' chrome=[' + d.chrome.join(' ') + ']'
    };
    cases.push(fsCase);
  }

  // Case: list rows keep Play and "..." fully visible.
  if (!(await applyCycle('lib-list', 'List', null))) {
    cases.push({ id: 'list', ok: false, failures: ['list switch did not take effect'], detail: '' });
  } else {
    await sleep(250);
    const lr = (await evT(wc, LIB_LIST_ROWS)) as { rows: number; bad: string[] };
    const failures: string[] = [];
    if (!lr || lr.rows < 1) failures.push('no fully-visible list rows measured');
    if (lr && lr.bad.length) failures.push('list controls out of viewport: ' + lr.bad.join(' '));
    cases.push({
      id: 'list',
      ok: failures.length === 0,
      failures,
      detail: (lr ? lr.rows : 0) + ' rows checked'
    });
  }

  // Case: switching size in the sheet changes the grid immediately, without
  // a reload (hash + JS context marker survive the whole case run).
  const hashNow = (await evT(wc, 'location.hash')) as string;
  const mark = (await evT(wc, 'window.__libCaseMark')) as number | undefined;
  const distinct = new Set(colsSeq).size;
  const immCase: MobileLibCaseResult = {
    id: 'immediate',
    ok: distinct >= 2 && hashNow === hashBefore && mark === 1,
    failures: [],
    detail: 'cols seq=[' + colsSeq.join(',') + '] hash ' + hashBefore + '->' + hashNow + ' mark=' + String(mark)
  };
  if (distinct < 2) immCase.failures.push('column count never changed between sheet switches (seq=' + colsSeq.join(',') + ')');
  if (hashNow !== hashBefore) immCase.failures.push('hash changed (' + hashBefore + ' -> ' + hashNow + ')');
  if (mark !== 1) immCase.failures.push('JS context lost (page reloaded)');
  immCase.ok = immCase.failures.length === 0;
  cases.push(immCase);

  // Case: the desktop libraryView setting is unchanged after phone changes.
  const after = readDesktopView();
  const dvCase: MobileLibCaseResult = {
    id: 'desktop-view',
    ok:
      (base.viewMode ?? 'grid') === (after.viewMode ?? 'grid') &&
      (base.gridSize ?? 'medium') === (after.gridSize ?? 'medium'),
    failures: [],
    detail: 'libraryView ' + JSON.stringify(base) + ' -> ' + JSON.stringify(after)
  };
  if (dvCase.ok !== true)
    dvCase.failures.push('desktop libraryView changed: ' + JSON.stringify(base) + ' -> ' + JSON.stringify(after));
  dvCase.ok = dvCase.failures.length === 0;
  cases.push(dvCase);

  // Restore the default phone view (grid/medium) so the next combo's walk
  // starts from the same state this combo did (the persisted phone view
  // carries across sizes; the list case left it on list).
  const restoreOk = await applyCycle('grid-medium', 'Grid', 'medium');
  cases.push({
    id: 'restore',
    ok: restoreOk,
    failures: restoreOk ? [] : ['could not restore grid/medium after the cases'],
    detail: 'view restored to grid/medium'
  });

  // the unified chip band is desktop-only — on the
  // phone the same filters live behind the "Filters & sort" sheet. So the
  // phone contract is: the sheet opens, the status chips and the tag chips
  // inside it are visible usable controls, nothing has to be scrolled
  // sideways to reach them, and picking a status chip really changes the
  // grid. A chip that only looks pressable is not a filter.
  const chipCase: MobileLibCaseResult = { id: 'filters-chips', ok: false, failures: [], detail: '' };
  const gridCount = (): Promise<unknown> =>
    evT(
      wc,
      `(() => {
        let n = 0;
        for (const el of document.querySelectorAll('.lib-card, .lib-row')) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) n++;
        }
        return n;
      })()`
    );
  const SHEET_DIAG = `(() => {
    const s = document.querySelector('.sheet .lib-phone-filters');
    if (!s) return JSON.stringify({ missing: true });
    const rows = Array.from(s.querySelectorAll('.chip-row')).map((row) => {
      const lab = row.previousElementSibling;
      const chips = Array.from(row.querySelectorAll('.chip')).map((c) => {
        const r = c.getBoundingClientRect();
        const cs = getComputedStyle(c);
        return {
          t: (c.textContent || '').trim(),
          w: Math.round(r.width),
          h: Math.round(r.height),
          vis: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0,
          active: c.classList.contains('active')
        };
      });
      return {
        label: lab ? (lab.textContent || '').trim() : '',
        overflowX: row.scrollWidth > row.clientWidth + 1,
        rowW: row.clientWidth,
        rowScrollW: row.scrollWidth,
        chips
      };
    });
    return JSON.stringify({ rows });
  })()`;
  const statusChipAct = (on: boolean) =>
    evT(
      wc,
      `(() => {
        const s = document.querySelector('.sheet .lib-phone-filters');
        for (const row of s ? Array.from(s.querySelectorAll('.chip-row')) : []) {
          const lab = row.previousElementSibling;
          if (!lab || (lab.textContent || '').trim() !== 'Status') continue;
          const c = Array.from(row.querySelectorAll('.chip')).find(
            (x) => (x.textContent || '').trim() === 'Watching'
          );
          if (!c) return 'no-chip';
          if (${JSON.stringify(on)} === c.classList.contains('active')) return 'already';
          c.click();
          return 'clicked';
        }
        return 'no-row';
      })()`
    );
  const countBefore = Number((await gridCount()) || 0);
  if (!(await openSheet())) {
    chipCase.failures.push('the Filters sheet never opened');
  } else {
    const sheet = JSON.parse((await evT(wc, SHEET_DIAG)) as string) as {
      missing?: boolean;
      rows?: {
        label: string;
        overflowX: boolean;
        rowW: number;
        rowScrollW: number;
        chips: { t: string; w: number; h: number; vis: boolean; active: boolean }[];
      }[];
    };
    if (sheet.missing) {
      chipCase.failures.push('the sheet opened but holds no filter panel');
    } else {
      const byLabel = (label: string) => (sheet.rows || []).find((r) => r.label === label);
      const unusable = (row: NonNullable<ReturnType<typeof byLabel>>, what: string): void => {
        if (!row) return;
        const bad = row.chips.filter((c) => !c.vis || c.w < 40 || c.h < 40);
        if (bad.length)
          chipCase.failures.push(`${what} chips that are not usable: ` + JSON.stringify(bad));
        if (row.overflowX)
          chipCase.failures.push(
            `the ${what} chip row scrolls sideways (${row.rowScrollW}px in ${row.rowW}px) — a chip would be cut off`
          );
      };
      const minChip = (row?: { chips: { w: number; h: number }[] }) =>
        row && row.chips.length
          ? `${Math.min(...row.chips.map((c) => c.h))}x${Math.min(...row.chips.map((c) => c.w))}`
          : 'none';
      const statusRow = byLabel('Status');
      if (!statusRow) chipCase.failures.push('the Filters sheet has no Status group');
      else {
        const want = ['Watching', 'Plan to Watch', 'Completed', 'On Hold', 'Dropped'];
        const names = statusRow.chips.map((c) => c.t);
        const gone = want.filter((w) => names.indexOf(w) < 0);
        if (gone.length) chipCase.failures.push('the Status group is missing: ' + gone.join(', '));
        unusable(statusRow, 'Status');
      }
      const tagRow = byLabel('Tags');
      if (!tagRow)
        chipCase.failures.push('the Filters sheet has no Tags group, although the seed library has tags');
      else {
        if (tagRow.chips.length < 3)
          chipCase.failures.push(`the Tags group holds ${tagRow.chips.length} chips, expected the seeded tags`);
        unusable(tagRow, 'Tag');
      }
      // Badge chips default to on (that is what the seed's badges are); the
      // filter groups are Status, Favorites and Tags.
      const leftActive = (sheet.rows || [])
        .filter((r) => r.label === 'Status' || r.label === 'Tags' || r.label === 'Favorites')
        .flatMap((r) => r.chips)
        .filter((c) => c.active).length;
      if (leftActive > 0)
        chipCase.failures.push(
          `a previous case left ${leftActive} filter chip(s) active — this case needs the unfiltered library`
        );
      if (countBefore === 0) chipCase.failures.push('the library grid is empty — nothing was measured');

      if (chipCase.failures.length === 0) {
        const onRes = await statusChipAct(true);
        if (onRes !== 'clicked') chipCase.failures.push('the Watching status chip could not be pressed: ' + onRes);
        else {
          await sleep(450);
          const countFiltered = Number((await gridCount()) || 0);
          if (countFiltered >= countBefore)
            chipCase.failures.push(
              `choosing status Watching did not filter the grid: ${countBefore} cards before, ${countFiltered} after`
            );
          const offRes = await statusChipAct(false);
          if (offRes !== 'clicked') chipCase.failures.push('the Watching status chip could not be released: ' + offRes);
          else {
            await sleep(450);
            const countAfter = Number((await gridCount()) || 0);
            if (countAfter !== countBefore)
              chipCase.failures.push(
                `releasing the status filter did not bring the library back: ${countBefore} -> ${countFiltered} -> ${countAfter}`
              );
            chipCase.detail = `chips: status=${
              statusRow ? statusRow.chips.length : 0
            } tag=${tagRow ? tagRow.chips.length : 0}` +
            // The chip size rides in the log: was 25px tall in here, and
            // this line is the evidence that the sheet's chips are 40 now.
            ` chip status=${minChip(statusRow)} tag=${minChip(tagRow)}` +
            `; Watching filters ${countBefore} -> ${countFiltered} -> ${countAfter}`;
          }
        }
      } else {
        chipCase.detail = `status chips=${statusRow ? statusRow.chips.length : 0} tag chips=${
          tagRow ? tagRow.chips.length : 0
        }`;
      }
    }
    // The sheet is open right now, which is the only moment its controls
    // exist on screen: run the harness's own detector set over it, so D4's
    // 40px rule, D5's overlap rule and D8's contrast rule see the filter
    // panel instead of only the page behind it.
    const sheetDetFailures = await runDetectors(wc);
    chipCase.failures.push(...sheetDetFailures);

    if (!(await closeSheet())) chipCase.failures.push('the Filters sheet did not close on Done');
  }
  chipCase.ok = chipCase.failures.length === 0;
  cases.push(chipCase);

  return cases;
}

/**
 * detail page harness cases, run per size x mode.
 * Two entries: mock/frieren (full data: score, dates, tag, resume, known
 * count) and mock/violet-evergarden (none: catalog id seeded with an empty
 * library row, so details + 12 episodes still render). Checks: all seven
 * detectors pass; the Finished field is fully inside the viewport (panel
 * expanded); the gap between Continue and the first episode is >= 12px
 * (full entry); the entry-details panel collapses and expands.
 */
// player harness cases — the loaded mp4/hls streams and
// the resolving state, at every walk size/mode combo.
async function runPlayerCases(
  wc: Electron.WebContents,
  _size: { label: string; w: number; h: number },
  _mode: Mode
): Promise<MobileLibCaseResult[]> {
  const out: MobileLibCaseResult[] = [];
  const nav = (path: string) =>
    evT(wc, `(() => { location.hash = ${JSON.stringify(path)}; return 1; })()`);
  const barReady = (server: string) =>
    evT(
      wc,
      `(() => {
        if (!location.hash.includes(${JSON.stringify(server)})) return false;
        return !!document.querySelector('.player .player-bar');
      })()`
    );
  const barInside =
    `(() => {
      const bad = [];
      for (const el of document.querySelectorAll('.player-bar button, .player-bar input')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
          bad.push((el.className || el.tagName) + ' ' + Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.right) + ',' + Math.round(r.bottom));
      }
      return bad;
    })()`;
  const streamCase = async (id: string, server: string, kind: string) => {
    const c: MobileLibCaseResult = { id, ok: false, failures: [], detail: '' };
    await nav('#/library');
    await sleep(300);
    await nav('#/play/mock/frieren/frieren:e4/' + server);
    if (!(await waitFor(() => barReady(server), 10000))) {
      c.failures.push('player did not render for ' + server);
    } else {
      await sleep(400);
      for (const f of await runDetectors(wc)) c.failures.push(f);
      const bad = (await evT(wc, barInside)) as string[];
      for (const b of bad) c.failures.push('bar control outside viewport: ' + b);
      c.detail = kind + ' stream: detectors + every bar control inside viewport';
    }
    c.ok = c.failures.length === 0;
    return c;
  };
  out.push(await streamCase('player-mp4', 'mock-mp4', 'mp4'));
  out.push(await streamCase('player-hls', 'mock-hls', 'hls'));
  const c3: MobileLibCaseResult = { id: 'player-resolving', ok: false, failures: [], detail: '' };
  const probe =
    `(() => {
      const ov = document.querySelector('.player .player-resolving');
      if (!ov) return null;
      const r = ov.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      const busy = document.querySelector('.player .player-busy');
      const br = busy ? busy.getBoundingClientRect() : null;
      const busyVisible = !!(br && br.width > 0 && br.height > 0);
      const skip = document.querySelector('.player .resolving-skip-phone');
      const sr = skip ? skip.getBoundingClientRect() : null;
      const skipIn = !!(sr && sr.width >= 40 && sr.left >= -1 && sr.top >= -1 && sr.right <= innerWidth + 1 && sr.bottom <= innerHeight + 1);
      const tEl = ov.querySelector('span, div');
      const tr = tEl ? tEl.getBoundingClientRect() : null;
      let overlap = false;
      if (tr && sr && sr.width > 0) overlap = tr.left < sr.right && tr.right > sr.left && tr.top < sr.bottom && tr.bottom > sr.top;
      return { busyVisible, skipIn, overlap };
    })()`;
  let saw = false;
  for (let attempt = 0; attempt < 2 && !saw; attempt++) {
    await nav('#/library');
    await sleep(300);
    await nav('#/play/mock/frieren/frieren:e4/mock-embed-ok');
    const t0 = Date.now();
    while (Date.now() - t0 < 5000) {
      const s: any = await evT(wc, probe);
      if (s) {
        saw = true;
        if (s.busyVisible) c3.failures.push('generic busy text visible alongside the resolving overlay (expected exactly one overlay)');
        if (!s.skipIn) c3.failures.push('skip button hidden or outside the viewport (min 40px)');
        if (s.overlap) c3.failures.push('resolving text overlaps the skip button');
        c3.detail = 'one overlay in stage, no overlap, skip below the controls';
        break;
      }
      await sleep(15);
    }
  }
  if (!saw) c3.failures.push('resolving overlay never observed while the fixture stream resolved');
  c3.ok = c3.failures.length === 0;
  out.push(c3);
  return out;
}

async function runDetailCases(
  wc: Electron.WebContents,
  _size: { label: string; w: number; h: number },
  _mode: Mode
): Promise<MobileLibCaseResult[]> {
  const cases: MobileLibCaseResult[] = [];
  const nav = (path: string) =>
    evT(wc, `(() => { location.hash = ${JSON.stringify(path)}; return 1; })()`);
  const rendered = (path: string, title: string) =>
    evT(
      wc,
      `(() => {
        if (!location.hash.includes(${JSON.stringify(path)})) return false;
        const d = document.querySelector('.detail');
        if (!d) return false;
        const t = d.querySelector('.detail-title');
        if (!t || t.textContent.indexOf(${JSON.stringify(title)}) < 0) return false;
        const rows = d.querySelectorAll('.episode-list .episode-btn');
        return rows.length >= 1;
      })()`
    );
  const settle = async (path: string, title: string, fresh: boolean): Promise<boolean> => {
    if (fresh) {
      // Force a true re-render: navigating to the same hash is a no-op, so
      // leave the page first (the panel case needs the default collapsed
      // state, which only a fresh render gives).
      await nav('#/library');
      await sleep(400);
    }
    await nav(path);
    if (await waitFor(() => rendered(path, title), 8000)) return true;
    // The walk runs the provider's whole minute of live probes on the
    // app's real throttle; a page switch can land inside a throttle
    // freeze, and the render arrives after the bound. Same policy as the
    // layout gate's STARVED_WAIT: wait out the provider's
    // cooling interval, let the render arrive, and only call it a
    // failure when the second window also refuses. What is asserted
    // about the rendered page is unchanged.
    //
    // Measured on the run that tripped this bound (the app log of that
    // temporary data dir): the PREVIOUS page's detail view leaves three
    // more AniList-capped calls in flight when the walk navigates
    // (`mal:relations` 4577ms, `mal:recommendations` 5438ms, `mal:relations`
    // 3801ms), and the render lands 0.5s outside the one-cooling-interval
    // window. A detail page's own render is not the only work in the queue
    // here, so the window is the house bound for waiting out such a chain —
    // the 55s the settings remote test already uses for an AniList wait.
    const late = await waitFor(() => rendered(path, title), 55_000);
    return late;
  };

  const layoutCase = async (
    id: string,
    path: string,
    title: string,
    wantContinue: boolean
  ): Promise<MobileLibCaseResult> => {
    const c: MobileLibCaseResult = { id: id, ok: false, failures: [], detail: '' };
    if (!(await settle(path, title, false))) {
      c.failures.push('detail page did not render for ' + path);
      return c;
    }
    await sleep(300);
    for (const f of await runDetectors(wc)) c.failures.push(f);
    // Finished field: expand the phone panel, scroll the field into view,
    // then require its rect to be fully inside the viewport.
    const opened = await evT(
      wc,
      `(() => {
        const root = document.querySelector('.entry-details.ed-phone');
        if (!root) return 'no-panel';
        const sum = root.querySelector('.ed-summary');
        if (!sum) return 'no-summary';
        if (!root.classList.contains('ed-open')) sum.click();
        const dates = root.querySelectorAll('.ed-grid .ed-date');
        const fin = dates[dates.length - 1];
        if (!fin) return 'no-finished';
        fin.scrollIntoView({ block: 'center' });
        return 'ok';
      })()`
    );
    if (opened !== 'ok') {
      c.failures.push('finished field: ' + opened);
    } else {
      await sleep(250);
      const f = (await evT(
        wc,
        `(() => {
          const root = document.querySelector('.entry-details.ed-phone');
          const dates = root ? root.querySelectorAll('.ed-grid .ed-date') : [];
          const fin = dates[dates.length - 1];
          if (!fin) return null;
          const r = fin.getBoundingClientRect();
          return {
            l: Math.round(r.left),
            t: Math.round(r.top),
            r: Math.round(r.right),
            b: Math.round(r.bottom),
            w: window.innerWidth,
            h: window.innerHeight
          };
        })()`
      )) as
        | { l: number; t: number; r: number; b: number; w: number; h: number }
        | null;
      if (!f) {
        c.failures.push('finished field: gone after expand');
      } else if (f.l < 0 || f.t < 0 || f.r > f.w || f.b > f.h) {
        c.failures.push('finished field outside viewport: ' + JSON.stringify(f));
      } else {
        c.detail =
          'finished ' + f.l + ',' + f.t + '-' + f.r + ',' + f.b + ' in ' + f.w + 'x' + f.h;
      }
      if (wantContinue) {
        const g = (await evT(
          wc,
          `(() => {
            const cont = document.querySelector('.detail .continue-btn');
            const first = document.querySelector('.detail .episode-list .episode-btn');
            if (!cont || !first) return null;
            return Math.round(
              first.getBoundingClientRect().top - cont.getBoundingClientRect().bottom
            );
          })()`
        )) as number | null;
        if (g === null) {
          c.failures.push('continue/first episode missing');
        } else if (g < 12) {
          c.failures.push('continue->first episode gap ' + g + 'px < 12px');
        } else {
          c.detail += '; gap ' + g + 'px';
        }
      }
    }
    c.ok = c.failures.length === 0;
    return c;
  };

  const panelCase = async (
    id: string,
    path: string,
    title: string
  ): Promise<MobileLibCaseResult> => {
    const c: MobileLibCaseResult = { id: id, ok: false, failures: [], detail: '' };
    if (!(await settle(path, title, true))) {
      c.failures.push('detail page did not render for ' + path);
      return c;
    }
    await sleep(300);
    const p = (await evT(
      wc,
      `(() => {
        const root = document.querySelector('.entry-details.ed-phone');
        if (!root) return { step: 'no-panel' };
        const body = root.querySelector('.ed-body');
        const sum = root.querySelector('.ed-summary');
        if (!body || !sum) return { step: 'no-body-or-summary' };
        const visible = () => body.getBoundingClientRect().height > 0;
        const start = { open: root.classList.contains('ed-open'), visible: visible() };
        sum.click();
        const open = { open: root.classList.contains('ed-open'), visible: visible() };
        sum.click();
        const close = { open: root.classList.contains('ed-open'), visible: visible() };
        return { start, open, close };
      })()`
    )) as
      | { step: string }
      | {
          start: { open: boolean; visible: boolean };
          open: { open: boolean; visible: boolean };
          close: { open: boolean; visible: boolean };
        };
    if ('step' in p) {
      c.failures.push(p.step);
    } else {
      c.detail =
        'default collapsed=' + (!p.start.open && !p.start.visible) +
        ', expand=' + (p.open.open && p.open.visible) +
        ', re-collapse=' + (!p.close.open && !p.close.visible);
      if (p.start.open || p.start.visible)
        c.failures.push('panel not collapsed by default: ' + JSON.stringify(p.start));
      if (!p.open.open || !p.open.visible)
        c.failures.push('panel did not expand: ' + JSON.stringify(p.open));
      if (p.close.open || p.close.visible)
        c.failures.push('panel did not re-collapse: ' + JSON.stringify(p.close));
    }
    c.ok = c.failures.length === 0;
    return c;
  };

  /*
 * server labels are the widest text a detail page shows, and a
   * real site names servers things like "AllToCloud MVF" or
   * "JMSX_HDFullQualityMirror" - a single word no browser can hyphenate. The
   * mock carries exactly those names (AH_LABEL_FIXTURE_SERVERS), so this case
   * measures them at phone widths instead of trusting that they fit.
   *
   * A label is acceptable when it is fully shown, when it wraps to a second
   * line, or when it is truncated WITH an ellipsis (the user can tell text is
   * missing). It is a failure when the text is cut off with no ellipsis, when
   * a chip escapes the viewport, or when the row itself scrolls sideways.
   */
  const serverLabelsCase = async (path: string, title: string): Promise<MobileLibCaseResult> => {
    const c: MobileLibCaseResult = { id: 'server-sheet-labels', ok: false, failures: [], detail: '' };
    if (!(await settle(path, title, true))) {
      c.failures.push('detail page did not render for ' + path);
      return c;
    }
    // The phone shows servers as an action sheet (the inline server row is
    // display:none on phones), so tap an episode and measure the sheet items.
    await evT(
      wc,
      `(() => {
        const b = document.querySelector('.episode-list .episode-btn');
        if (b) b.click();
        return 1;
      })()`
    );
    const sheetUp = await waitFor(
      async () =>
        (await evT(wc, `(() => document.querySelectorAll('.sheet-action').length > 0)()`)) === true,
      8000
    );
    if (!sheetUp) {
      c.failures.push('tapping an episode did not open the server sheet');
      return c;
    }
    const m = JSON.parse(
      (await evT(
        wc,
        `(() => {
        try {
          const want = ['CDN CW', 'SUB | 1080p', 'AllToCloud MVF', 'JMSX_HDFullQualityMirror'];
          const btns = Array.from(document.querySelectorAll('.sheet-action'));
          const names = btns.map((b) => (b.textContent || '').trim());
          const missing = want.filter((w) => names.indexOf(w) < 0);
          if (missing.length) {
            return JSON.stringify({
              err: 'server label fixture vanished: ' + missing.join(', ') + ' (have: ' + names.join(' | ') + ')'
            });
          }
          const bad = [];
          const seen = [];
          for (const b of btns) {
            const lab = b.querySelector('span:not(.sheet-action-icon)') || b;
            const r = lab.getBoundingClientRect();
            const cs = getComputedStyle(lab);
            const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
            const fits = lab.scrollWidth <= lab.clientWidth + 1;
            const wrapped = r.height >= line * 1.8;
            const clamped =
              (cs.textOverflow || '').indexOf('ellipsis') >= 0 ||
              (cs.getPropertyValue('-webkit-line-clamp') || 'none') !== 'none';
            const vw = window.innerWidth;
            const inside = r.left >= -0.5 && r.right <= vw + 0.5;
            const row = b.closest('.sheet-content') || b.closest('.sheet');
            const rowOk = !row || row.scrollWidth <= row.clientWidth + 1;
            const name = (lab.textContent || '').trim();
            seen.push(name + (fits ? '=' : wrapped ? '~' : clamped ? '...' : '!'));
            if (!inside) bad.push(name + ': chip outside the viewport (' + Math.round(r.left) + '..' + Math.round(r.right) + ' of ' + vw + ')');
            else if (!fits && !wrapped && !clamped)
              bad.push(name + ': cut off with no ellipsis (scrollW=' + lab.scrollWidth + ' clientW=' + lab.clientWidth + ', h=' + Math.round(r.height) + ' vs line ' + Math.round(line) + ')');
            else if (!fits && clamped && r.width < 40) bad.push(name + ': ellipsized to an unreadable ' + Math.round(r.width) + 'px');
            if (!rowOk) bad.push(name + ': the sheet scrolls sideways (scrollW=' + row.scrollWidth + ' clientW=' + row.clientWidth + ')');
          }
          return JSON.stringify({ seen: seen.join(' '), bad: bad });
        } catch (e) {
          return JSON.stringify({ err: 'server label case: ' + (e && e.message ? e.message : e) });
        }
        })()`
      )) as string
    ) as { err?: string; seen?: string; bad?: string[] };
    await closeSheetByBackdrop(wc);
    await sleep(400);
    if (m.err) {
      c.failures.push(m.err);
      return c;
    }
    c.detail = m.seen + ' (' + (m.bad || []).length + ' problems';
    c.ok = (m.bad || []).length === 0;
    return c;
  };

  const ENTRIES: [string, string, boolean][] = [
    ['/detail/mock/frieren', 'Sousou no Frieren', true],
    ['/detail/mock/violet-evergarden', 'Violet Evergarden', false]
  ];
  for (const [path, title, wantContinue] of ENTRIES) {
    const prefix = path.indexOf('violet') >= 0 ? 'detail-none' : 'detail-full';
    cases.push(await layoutCase(prefix + '-layout', path, title, wantContinue));
    cases.push(await panelCase(prefix + '-panel', path, title));
    if (prefix === 'detail-full') cases.push(await serverLabelsCase(path, title));
  }
  return cases;
}

/** labels must not wrap past 4 lines (spec: at 360; the
 *  walk runs it on every page at every size — the threshold is relative to
 *  each element's own line-height, so it is width-independent). */
const LABEL_LINES_CHECK = `(() => {
  const out = [];
  const sels = 'button, summary, [role="button"], .setting-label, .setting-hint, .lib-card-title, .lib-card-meta, .mal-check, .diag-toggle-label, .section-title, .lib-row-title';
  for (const el of Array.from(document.querySelectorAll(sels))) {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const direct = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent)
      .join('')
      .trim();
    if (!direct) continue;
    const lh = s.lineHeight === 'normal'
      ? parseFloat(s.fontSize) * 1.2
      : parseFloat(s.lineHeight);
    if (r.height > 4 * lh + 1) {
      out.push(
        'label wraps >4 lines: ' + el.tagName.toLowerCase() +
        '.' + (el.className || '').toString().split(/\\s+/).filter(Boolean).slice(0, 2).join('.') +
        ' ' + Math.round(r.width) + 'x' + Math.round(r.height) +
        ' "' + direct.slice(0, 24) + '"'
      );
    }
  }
  return out;
})()`;

/** settings harness cases — collapsed height budget,
 *  every group opens and closes, label wrap check (all sizes; the design's
 *  360 case is covered since the walk visits 360x740 too). */
/**
 * Dismisses an open bottom sheet the way a person does: a real `pointerdown`
 * on the backdrop. The sheet component closes on pointerdown, not on click, so
 * a bare `.click()` leaves it open - and a leaked sheet then sits on top of
 * every case that follows at that size (measured: a detail server sheet was
 * still covering the Settings page).
 */
async function closeSheetByBackdrop(wc: Electron.WebContents): Promise<boolean> {
  await evT(
    wc,
    `(() => {
      const bd = document.querySelector('.sheet-backdrop');
      if (!bd) return 0;
      bd.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      return 1;
    })()`
  );
  return waitFor(() => evT(wc, '!document.querySelector(".sheet-backdrop")'), 4000);
}

async function runSettingsCases(
  wc: Electron.WebContents,
  size: { label: string; w: number; h: number },
  mode: Mode
): Promise<MobileLibCaseResult[]> {
  const cases: MobileLibCaseResult[] = [];
  await evT(wc, 'location.hash = "#/settings"');
  const ready = await waitFor(
    () => evT(wc, 'location.hash === "#/settings" && !!document.querySelector(".settings-section")'),
    6000
  );
  if (!ready) {
    return [
      { id: 'settings-nav', ok: false, failures: ['could not reach #/settings'], detail: '' }
    ];
  }
  await sleep(400);

  // Collapse every group first.
  await evT(
    wc,
    `(() => {
      document.querySelectorAll('.settings-section .section-title').forEach((t) => {
        const s = t.parentElement;
        if (s && !s.classList.contains('collapsed')) t.click();
      });
      return 1;
    })()`
  );
  await sleep(300);

  const m = JSON.parse(
    (await evT(
      wc,
      `(() => {
        const sc = document.querySelector('#content');
        const doc = document.scrollingElement;
        return JSON.stringify({
          content: sc ? sc.scrollHeight : 0,
          doc: doc ? doc.scrollHeight : 0,
          h: window.innerHeight
        });
      })()`
    )) as string
  ) as { content: number; doc: number; h: number };
  const hgt = Math.max(m.content, m.doc);
  const limit = 2.2 * size.h;
  const hCase: MobileLibCaseResult = {
    id: 'settings-height',
    ok: hgt <= limit,
    failures:
      hgt <= limit
        ? []
        : [`collapsed settings ${hgt}px > 2.2 screens (${Math.round(limit)}px) at ${size.label}`],
    detail: `${hgt}px vs limit ${Math.round(limit)}px`
  };
  cases.push(hCase);

  // --- Settings has to be savable from where the
  // user actually is. Pre-fix the phone had NO Save control at all: the button
  // lived in the view's `.lib-head` row, and that class is `display:none` on
  // the phone because it is also the Library head row (measured in 3a: the
  // selector matched nothing in the rendered DOM at 390x844 and 412x915).
  // The desktop variant of the same bug was a button 5079-7834px above the
  // scrollport at maximum scroll. The bar has to be on screen at the bottom of
  // the page, clear of the tab bar, big enough to tap, and it has to write.
  const saveCase: MobileLibCaseResult = {
    id: 'settings-save-bar',
    ok: false,
    failures: [],
    detail: ''
  };
  // Any sheet left open by the detail cases is a full-screen modal; dismiss it
  // first, or the measurement describes a page the user would never see.
  saveCase.detail = `sheetDismissed=${await closeSheetByBackdrop(wc)} `;
  const sv = JSON.parse(
    (await withTimeout(
      ev(
        wc,
        `((async () => {
      try {
        const out = {};
        const sc = document.querySelector('#content') || document.scrollingElement;
        if (sc) sc.scrollTop = sc.scrollHeight;
        await new Promise((r) => setTimeout(r, 250));
        const bar = document.querySelector('.settings-savebar');
        const btn = bar ? bar.querySelector('.btn-primary') : null;
        out.barFound = !!bar;
        out.inBar = !!btn;
        if (!bar || !btn) return JSON.stringify(out);
        const barCs = getComputedStyle(bar);
        const barR = bar.getBoundingClientRect();
        const btnR = btn.getBoundingClientRect();
        const sp = sc.getBoundingClientRect();
        out.barPos = barCs.position;
        out.barH = Math.round(barR.height);
        out.token = Number.parseFloat(getComputedStyle(document.body).getPropertyValue('--settings-savebar-h')) || null;
        out.btnW = Math.round(btnR.width);
        out.btnH = Math.round(btnR.height);
        out.btnVisible = btnR.width > 0 && btnR.height > 0 && barCs.display !== 'none' && barCs.visibility !== 'hidden';
        out.onScreen = btnR.top >= sp.top - 0.5 && btnR.bottom <= sp.bottom + 0.5;
        // nothing (tab bar, sheet, banner) may sit on top of the control
        const hit = document.elementFromPoint(
          Math.round(btnR.left + btnR.width / 2),
          Math.round(btnR.top + btnR.height / 2)
        );
        out.hitIsBtn = !!hit && (hit === btn || btn.contains(hit));
        out.hitDesc = hit ? hit.tagName + '.' + (typeof hit.className === 'string' ? hit.className : '') + '|' + (hit.textContent || '').trim().slice(0, 20) : 'none';
        const tab = document.querySelector('.tabbar');
        out.tabClearsBar = !tab || tab.getBoundingClientRect().top >= barR.bottom - 0.5;
        // the last group must not hide behind a bar that reserves no space
        const secs = Array.from(document.querySelectorAll('.settings-section'));
        out.lastBottom = secs.length ? Math.round(secs[secs.length - 1].getBoundingClientRect().bottom) : null;
        out.barTop = Math.round(barR.top);
        out.clearOfBar = secs.length ? out.lastBottom <= out.barTop + 0.5 : false;
        out.atBottom = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2;

        // does pressing Save (here: Ctrl+S, the keyboard path) write anything?
        let box = null;
        for (const row of Array.from(document.querySelectorAll('.setting-row-check'))) {
          if ((row.textContent || '').indexOf('Restore last page on launch') >= 0) {
            box = row.querySelector('input');
            break;
          }
        }
        out.editFound = !!box;
        if (!box) return JSON.stringify(out);
        // Edit only once the stored settings are in the form: until then Save
        // is off and the load would overwrite the edit (as for a person).
        const tLoad = Date.now();
        for (let w = 0; w < 100 && btn.disabled === true; w++) {
          await new Promise((r) => setTimeout(r, 100));
        }
        out.loadWaitMs = Date.now() - tLoad;
        if (out.loadWaitMs > 1500) {
          // what the page's few connections were busy with while it waited
          out.inflight = typeof window.__mobileTestInflight === 'function' ? String(window.__mobileTestInflight()).slice(0, 500) : 'n/a';
        }
        { const tg = Date.now(); await window.sakuga.getSettings(); out.getMs = Date.now() - tg; }
        box.click();
        await new Promise((r) => setTimeout(r, 150));
        const statusEl = bar.querySelector('.settings-savebar-status');
        out.dirtyText = (statusEl ? statusEl.textContent || '' : '').trim();
        // The app absorbs a save pressed while a write is already in flight
        // ("Ctrl/Cmd+S pressed twice during a slow write must be one write,
        // not two" - the button carries that state as its disabled property).
        // The walk presses save in more than one place, so a press here can land
        // inside that window; waiting for the write to finish is the app's
        // own contract, and the assertion below is unchanged (the press must
        // write and say so). What it does change is that the check stops
        // racing the app's guard - measured as a run where the bar stayed on
        // "Unsaved changes" with no toast, in one window of one theme.
        out.guardWaited = btn.disabled === true;
        for (let guard = 0; guard < 20 && btn.disabled === true; guard++) {
          await new Promise((r) => setTimeout(r, 250));
        }
        out.writeFinished = btn.disabled === false;
        // Only a toast raised by this press counts: one left by an earlier
        // save in the walk is still up for 4 s and once read as this press's
        // answer while the write itself was still in flight. And the answer
        // is read when the write has finished (the button is disabled for
        // exactly that long), not after a fixed delay that a slow disk or a
        // busy main process can outlast.
        const clearToast = () => {
          const host = document.getElementById('sakuga-toast');
          if (host) host.innerHTML = '';
        };
        const settle = async () => {
          const t0 = Date.now();
          await new Promise((r) => setTimeout(r, 50));
          for (let w = 0; w < 100 && btn.disabled === true; w++) {
            await new Promise((r) => setTimeout(r, 100));
          }
          await new Promise((r) => setTimeout(r, 50));
          out.writeMs = Date.now() - t0;
        };
        // Every form control's value, so a failure names the control that
        // changed while the write was in flight.
        const formState = () => {
          const m = {};
          const all = document.querySelectorAll('.settings input, .settings select, .settings textarea');
          all.forEach((c, i) => {
            const key = (c.id || c.name || c.getAttribute('aria-label') || '') + '#' + i;
            m[key] = c.type === 'checkbox' || c.type === 'radio' ? String(c.checked) : String(c.value);
          });
          return m;
        };
        const formBefore = formState();
        clearToast();
        const ev = new KeyboardEvent('keydown', {
          key: 's',
          code: 'KeyS',
          ctrlKey: true,
          bubbles: true,
          cancelable: true
        });
        window.dispatchEvent(ev);
        out.prevented = ev.defaultPrevented;
        out.wanted = box.checked;
        await settle();
        const formAfter = formState();
        out.formChanged = Object.keys({ ...formBefore, ...formAfter })
          .filter((k) => formBefore[k] !== formAfter[k])
          .map((k) => k + ':' + JSON.stringify(formBefore[k]) + '->' + JSON.stringify(formAfter[k]))
          .join(' | ')
          .slice(0, 400);
        out.toast = (document.querySelector('#sakuga-toast .toast')?.textContent || '').trim();
        out.savedText = (statusEl ? statusEl.textContent || '' : '').trim();
        if (!out.toast && out.savedText === out.dirtyText) {
          // Starvation retry (the walk's own policy, same as the an earlier version
          // gate's STARVED_WAIT and the section runners): the press can
          // land while a save started elsewhere is still in flight (the
          // app's own contract absorbs it: the shortcut runs, the
          // button's disabled guard swallows the write), or while the
          // renderer sits inside the provider throttle's wait; the
          // status bar is still exactly what the edit made it say, so
          // nothing was written. After the cooling interval the very
          // same press must write and say so; a fresh event object is
          // dispatched because preventDefault stuck to the old one.
          // At most two extra presses; nothing asserted below changes.
          for (let attempt = 0; attempt < 2 && !out.toast && out.savedText === out.dirtyText; attempt++) {
            await new Promise((r) => setTimeout(r, 23000));
            clearToast();
            const evRetry = new KeyboardEvent('keydown', {
              key: 's',
              code: 'KeyS',
              ctrlKey: true,
              bubbles: true,
              cancelable: true
            });
            window.dispatchEvent(evRetry);
            if (evRetry.defaultPrevented) out.prevented = true;
            await settle();
            out.toast = (document.querySelector('#sakuga-toast .toast')?.textContent || '').trim();
            out.savedText = (statusEl ? statusEl.textContent || '' : '').trim();
          }
        }
        const s = await window.sakuga.getSettings();
        out.stored = s.restoreLastPage;
        // put the profile back exactly as it was
        box.click();
        await new Promise((r) => setTimeout(r, 100));
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true })
        );
        await new Promise((r) => setTimeout(r, 400));
        return JSON.stringify(out);
      } catch (e) {
        return JSON.stringify({ err: 'save-bar case: ' + (e && e.message ? e.message : e) });
      }
    })())`
      ),
        75_000,
        'executeJavaScript'
      )
    ) as string
  ) as {
    err?: string;
    barFound?: boolean;
    inBar?: boolean;
    barPos?: string;
    barH?: number;
    token?: number | null;
    btnW?: number;
    btnH?: number;
    btnVisible?: boolean;
    onScreen?: boolean;
    hitIsBtn?: boolean;
    hitDesc?: string;
    tabClearsBar?: boolean;
    lastBottom?: number | null;
    barTop?: number;
    clearOfBar?: boolean;
    atBottom?: boolean;
    editFound?: boolean;
    dirtyText?: string;
    prevented?: boolean;
    wanted?: boolean;
    toast?: string;
    savedText?: string;
    stored?: boolean;
    writeMs?: number;
    formChanged?: string;
    loadWaitMs?: number;
    getMs?: number;
    inflight?: string;
  };
  if (sv.err) {
    saveCase.failures.push(sv.err);
  } else {
    saveCase.detail +=
      `bar=${sv.barPos} h=${sv.barH} reserved=${sv.token} btn=${sv.btnW}x${sv.btnH} ` +
      `onScreen=${sv.onScreen} atBottom=${sv.atBottom} clearOfTabbar=${sv.tabClearsBar} ` +
      `lastGroupBottom=${sv.lastBottom} barTop=${sv.barTop} ctrlS=${sv.prevented} ` +
      `hit=${JSON.stringify(sv.hitDesc)} toast=${JSON.stringify(sv.toast)} ` +
      `status=${JSON.stringify(sv.savedText)} writeMs=${sv.writeMs} loadWaitMs=${sv.loadWaitMs} getMs=${sv.getMs} inflight=${JSON.stringify(sv.inflight ?? '')} formChanged=${JSON.stringify(sv.formChanged ?? '')}`;
    if (!sv.barFound) saveCase.failures.push('the Settings page has no save bar at all');
    if (!sv.inBar) saveCase.failures.push('the Save button is not inside the save bar');
    if (!sv.btnVisible) saveCase.failures.push('the Save button is not visible on the phone');
    if (!sv.atBottom) saveCase.failures.push('the page did not scroll to its end before measuring');
    if (!sv.onScreen) {
      saveCase.failures.push(
        `the Save button is outside the scrollport at maximum scroll (${sv.btnH}px bar at ${sv.barTop})`
      );
    }
    if (!sv.hitIsBtn) saveCase.failures.push('something is sitting on top of the Save button');
    if (!sv.tabClearsBar) saveCase.failures.push('the save bar overlaps the phone tab bar');
    if ((sv.btnH ?? 0) < 44 || (sv.btnW ?? 0) < 44) {
      saveCase.failures.push(`Save tap target ${sv.btnW}x${sv.btnH} is below 44px`);
    }
    if (typeof sv.token === 'number' && typeof sv.barH === 'number' && sv.barH > sv.token + 0.5) {
      saveCase.failures.push(
        `the bar is ${sv.barH}px tall but the page only reserves ${sv.token}px behind it`
      );
    }
    if (!sv.clearOfBar) {
      saveCase.failures.push(
        `the last settings group (${sv.lastBottom}px) hides behind the save bar (${sv.barTop}px)`
      );
    }
    if (!sv.editFound) saveCase.failures.push('no editable setting was found to test saving');
    if (sv.editFound && sv.dirtyText !== 'Unsaved changes') {
      saveCase.failures.push(
        `the bar did not report the edit (${JSON.stringify(sv.dirtyText)} after toggling a checkbox)`
      );
    }
    if (!sv.prevented) saveCase.failures.push('Ctrl/Cmd+S was not handled (the browser save dialog would open)');
    if (sv.toast !== 'Saved.') saveCase.failures.push(`Ctrl/Cmd+S produced toast ${JSON.stringify(sv.toast)}`);
    if (sv.editFound && sv.stored !== sv.wanted) {
      saveCase.failures.push(
        `the setting read back as ${sv.stored} after saving (the form held ${sv.wanted})`
      );
    }
    if (!/^Saved \u00b7 \d{2}:\d{2}:\d{2}$/.test(sv.savedText || '')) {
      saveCase.failures.push(`the bar did not confirm the save (${JSON.stringify(sv.savedText)})`);
    }
  }
  saveCase.ok = saveCase.failures.length === 0;
  cases.push(saveCase);

  // Every group opens and closes (aria-expanded must toggle and return).
  const g = JSON.parse(
    (await evT(
      wc,
      `(() => {
        const out = [];
        for (const s of Array.from(document.querySelectorAll('.settings-section'))) {
          const t = s.querySelector('.section-title');
          const name = s.dataset.name || '?';
          if (!t) { out.push(name + ':no-title'); continue; }
          const before = t.getAttribute('aria-expanded');
          t.click();
          const mid = t.getAttribute('aria-expanded');
          t.click();
          const after = t.getAttribute('aria-expanded');
          out.push(name + ':' + before + '->' + mid + '->' + after);
        }
        return JSON.stringify(out);
      })()`
    )) as string
  ) as string[];
  const gCase: MobileLibCaseResult = {
    id: 'settings-groups',
    ok: true,
    failures: [],
    detail: g.length + ' groups'
  };
  for (const line of g) {
    const m2 = /^(.*):(.*)$/.exec(line);
    const name = m2 ? m2[1] : line;
    const parts = (m2 ? m2[2] : '').split('->');
    if (parts.length !== 3 || parts[1] === parts[0] || parts[2] !== parts[0]) {
      gCase.ok = false;
      gCase.failures.push(`group ${name} did not open/close: ${line}`);
    }
  }
  cases.push(gCase);

  // --- the new Theme setting is reachable and works ON the phone.
  // The two-pane desktop Settings must not change how a phone group opens,
  // and the theme choice is the one appearance control a phone needs (the
  // phone UI is a different surface, so a bad theme is very visible).
  const themeCase: MobileLibCaseResult = {
    id: 'settings-theme-select',
    ok: false,
    failures: [],
    detail: ''
  };
  const t = JSON.parse(
    (await evT(
      wc,
      `(() => {
      try {
        const app = Array.from(document.querySelectorAll('.settings-section')).find(
          (s) => s.dataset.section === 'appearance'
        );
        if (!app) return JSON.stringify({ err: 'no Appearance section on the phone' });
        if (app.classList.contains('collapsed')) {
          app.querySelector('.section-title').click();
        }
        // Locate the control the way a person does: the row labelled "Theme"
        // inside Appearance (no test-only ids in the product).
        const rows = Array.from(app.querySelectorAll('.setting-row'));
        const themed = rows.filter((r) => {
          const l = r.querySelector('.setting-label, .setting-title, label');
          return l && l.textContent.trim().toLowerCase() === 'theme';
        });
        if (themed.length !== 1) {
          return JSON.stringify({ err: 'expected exactly one Theme row in Appearance, found ' + themed.length });
        }
        const sel = themed[0].querySelector('select');
        if (!sel) return JSON.stringify({ err: 'the Theme row has no <select>' });
        const start = document.documentElement.dataset.theme || 'dark';
        const want = start === 'light' ? 'dark' : 'light';
        if (![...sel.options].some((o) => o.value === want)) {
          return JSON.stringify({ err: 'select has no ' + want + ' option' });
        }
        // same path a finger takes: pick, then blur so storeSetting commits
        sel.value = want;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        sel.blur();
        return JSON.stringify({
          start,
          want,
          painted: document.documentElement.dataset.theme || 'dark',
          value: sel.value
        });
      } catch (e) {
        return JSON.stringify({ err: 'theme case: ' + (e && e.message ? e.message : e) });
      }
      })()`
    )) as string
  ) as { err?: string; start?: string; want?: string; painted?: string; value?: string };
  if (t.err) {
    themeCase.failures.push(t.err);
  } else {
    themeCase.detail = `${t.start} -> ${t.painted} (select value ${t.value})`;
    if (t.painted !== t.want) {
      themeCase.failures.push(`theme select did not repaint: wanted ${t.want}, painted ${t.painted}`);
    }
    // put the walk's own theme back, or every later detector/screenshot is wrong
    const back = JSON.parse(
      (await evT(
        wc,
        `(() => {
          const app2 = Array.from(document.querySelectorAll('.settings-section')).find(
            (x) => x.dataset.section === 'appearance'
          );
          const row2 = app2
            ? Array.from(app2.querySelectorAll('.setting-row')).find((r) => {
                const l = r.querySelector('.setting-label, .setting-title, label');
                return l && l.textContent.trim().toLowerCase() === 'theme';
              })
            : null;
          const sel = row2 ? row2.querySelector('select') : null;
          if (!sel) return JSON.stringify({ err: 'select vanished' });
          sel.value = ${JSON.stringify(t.start ?? 'dark')};
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          sel.blur();
          return JSON.stringify({ painted: document.documentElement.dataset.theme || 'dark' });
        })()`
      )) as string
    ) as { err?: string; painted?: string };
    if (back.err || back.painted !== t.start) {
      themeCase.failures.push(`could not restore the walk's theme (${back.err ?? back.painted})`);
    }
    themeCase.ok = themeCase.failures.length === 0;
  }
  cases.push(themeCase);

  // --- a deep link from the phone (palette / external link) must
  // open THAT group and land on it, not just render the whole list.
  const deepCase: MobileLibCaseResult = {
    id: 'settings-deeplink-group',
    ok: false,
    failures: [],
    detail: ''
  };
  await evT(wc, 'location.hash = "#/settings/library"');
  // Where the target sits while the jump is still animating (~120ms) vs after
  // it settles. Recorded because the two differ by ~180px (a smooth scroll in
  // flight, not a wrong landing): the assertion is on the settled position, so
  // a mid-animation reading must never be mistaken for a failure.
  const early = JSON.parse(
    (await evT(
      wc,
      `(() => {
        const sec = Array.from(document.querySelectorAll('.settings-section')).find(
          (x) => x.dataset.section === 'library'
        );
        if (!sec) return JSON.stringify({ early: null });
        const sc = (function () {
          const c = document.querySelector('#content');
          if (c && c.scrollHeight > c.clientHeight) return c;
          return document.scrollingElement || document.documentElement;
        })();
        const boxTop = sc === document.scrollingElement || sc === document.documentElement
          ? 0
          : sc.getBoundingClientRect().top;
        return JSON.stringify({ early: Math.round(sec.getBoundingClientRect().top - boxTop) });
      })()`
    )) as string
  ) as { early: number | null };
  await sleep(600);
  const d = JSON.parse(
    (await evT(
      wc,
      `(() => {
      try {
        const sec = Array.from(document.querySelectorAll('.settings-section')).find(
          (s) => s.dataset.section === 'library'
        );
        if (!sec) return JSON.stringify({ err: 'section missing after #/settings/library' });
        const sc = (function () {
          const c = document.querySelector('#content');
          if (c && c.scrollHeight > c.clientHeight) return c;
          return document.scrollingElement || document.documentElement;
        })();
        const secTop = sec.getBoundingClientRect().top;
        const boxTop = sc === document.scrollingElement || sc === document.documentElement
          ? 0
          : sc.getBoundingClientRect().top;
        // Where scrollIntoView('start') can actually put the section: a short
        // list in a tall viewport cannot be scrolled to the top at all, and
        // that is physics, not a bug. idealTop is that limit, so the assertion
        // is "landed exactly where scrolling allows", never "landed on top".
        const docTop = sc.scrollTop + (secTop - boxTop);
        const maxScroll = sc.scrollHeight - sc.clientHeight;
        const idealTop = Math.max(0, docTop - maxScroll);
        const visible = secTop - boxTop >= -8 && secTop - boxTop < sc.clientHeight;
        const other = Array.from(document.querySelectorAll('.settings-section')).filter(
          (s) => s !== sec
        );
        const collapsedOthers = other.filter((s) => s.classList.contains('collapsed')).length;
        return JSON.stringify({
          collapsed: sec.classList.contains('collapsed'),
          expanded: (sec.querySelector('.section-title') || {}).getAttribute === undefined
            ? null
            : sec.querySelector('.section-title').getAttribute('aria-expanded'),
          distance: Math.round(secTop - boxTop),
          ideal: idealTop,
          visible,
          maxScroll,
          collapsedOthers,
          total: other.length,
          all: Array.from(document.querySelectorAll('.settings-section')).map(
            (x) => x.dataset.section + (x.classList.contains('collapsed') ? '-' : '+')
          ).join(','),
          navVisible: (() => {
            const nav = document.querySelector('.settings-nav');
            if (!nav) return false;
            const cs = getComputedStyle(nav);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            return nav.getBoundingClientRect().width > 0;
          })()
        });
      } catch (e) {
        return JSON.stringify({ err: 'deep-link case: ' + (e && e.message ? e.message : e) });
      }
      })()`
    )) as string
  ) as {
    err?: string;
    collapsed?: boolean;
    expanded?: string | null;
    distance?: number;
    ideal?: number;
    visible?: boolean;
    maxScroll?: number;
    collapsedOthers?: number;
    total?: number;
    all?: string;
    navVisible?: boolean;
  };
  if (d.err) {
    deepCase.failures.push(d.err);
  } else {
    deepCase.detail =
      `t+120ms ${early.early}px -> settled top offset ${d.distance}px (best possible ${Math.round(d.ideal ?? 0)}px, scroll max ${d.maxScroll}px), ` +
      `aria-expanded=${d.expanded}, visible=${d.visible}, ` +
      `${d.collapsedOthers}/${d.total} other groups collapsed, nav visible=${d.navVisible} [${d.all}]`;
    if (d.collapsed) deepCase.failures.push('deep-linked group stayed collapsed');
    if (d.expanded !== 'true') deepCase.failures.push(`deep-linked group aria-expanded=${d.expanded}`);
    if (!d.visible) {
      deepCase.failures.push(`deep-linked group is not on screen: ${d.distance}px below the top`);
    } else if (typeof d.distance === 'number' && Math.abs(d.distance - (d.ideal ?? 0)) > 24) {
      deepCase.failures.push(
        `deep-linked group did not land where scrolling allows: ${d.distance}px vs ideal ` +
          `${Math.round(d.ideal ?? 0)}px (scroll max ${d.maxScroll}px)`
      );
    }
    if (d.navVisible) {
      deepCase.failures.push('the desktop section list is visible on the phone (breaks the layout)');
    }
    deepCase.ok = deepCase.failures.length === 0;
  }
  cases.push(deepCase);

  // --- `#/settings?q=<term>` on the phone must open the group that
  // contains the match and put the match on screen (the phone has no palette,
  // but the same deep link is what an external link/notification produces).
  const qCase: MobileLibCaseResult = {
    id: 'settings-query-hit',
    ok: false,
    failures: [],
    detail: ''
  };
  await evT(wc, 'location.hash = ' + JSON.stringify('#/settings?q=subtitle'));
  await sleep(800);
  const q = JSON.parse(
    (await evT(
      wc,
      `(() => {
      try {
        const hits = Array.from(document.querySelectorAll('.control-hit'));
        if (!hits.length) {
          // why did the query path not mark anything? (evidence, not a guess)
          return JSON.stringify({
            err:
              'no .control-hit for ?q=subtitle — hash=' +
              location.hash +
              ' labelBlocks=' +
              document.querySelectorAll('.setting-label-block').length +
              ' match=' +
              document.querySelectorAll('.settings-match').length +
              ' nomatch=' +
              document.querySelectorAll('.settings-nomatch').length +
              ' sections=' +
              document.querySelectorAll('.settings-section').length +
              ' firstLabel=' +
              JSON.stringify(
                (document.querySelector('.setting-label-block') || {}).textContent || ''
              ).slice(0, 60)
          });
        }
        const host = hits[0].closest('.settings-section');
        if (!host) return JSON.stringify({ err: 'hit is not inside a section' });
        const r = hits[0].getBoundingClientRect();
        return JSON.stringify({
          hits: hits.length,
          section: host.dataset.section,
          collapsed: host.classList.contains('collapsed'),
          inViewport: r.top >= -4 && r.bottom <= window.innerHeight + 4,
          top: Math.round(r.top),
          h: window.innerHeight,
          collapsedCount: Array.from(document.querySelectorAll('.settings-section')).filter(
            (x) => x.classList.contains('collapsed')
          ).length
        });
      } catch (e) {
        return JSON.stringify({ err: 'query case: ' + (e && e.message ? e.message : e) });
      }
      })()`
    )) as string
  ) as {
    err?: string;
    hits?: number;
    section?: string;
    collapsed?: boolean;
    inViewport?: boolean;
    top?: number;
    h?: number;
    collapsedCount?: number;
  };
  if (q.err) {
    qCase.failures.push(q.err);
  } else {
    qCase.detail = `${q.hits} hits in ${q.section} (collapsed=${q.collapsed}, top=${q.top}/${q.h}, ${q.collapsedCount} groups collapsed)`;
    if (q.collapsed) qCase.failures.push('the group holding the match stayed collapsed');
    if (!q.inViewport) qCase.failures.push(`match not on screen (top=${q.top} of ${q.h})`);
    qCase.ok = qCase.failures.length === 0;
  }
  cases.push(qCase);

  // Back to the plain list so later detectors see the default state.
  await evT(wc, 'location.hash = "#/settings"');
  await sleep(400);

  return cases;
}

export async function runMobileTest(opts: MobileTestOptions): Promise<void> {
  const log = opts.logger;
  const errors: string[] = [];
  const screenshots: string[] = [];
  const pairingPhaseConsole: string[] = [];
  // screenshots carry the theme in their name, because the
  // walk runs once per theme into the same tmp/ dir and a bare name would
  // silently overwrite one theme with the other.
  const shotTheme = process.env.SAKUGA_MOBILE_THEME === 'light' ? 'light' : 'dark';
  // Repo-root relative (the harness always runs from the repo root);
  // tmp/ is git-ignored by design.
  const shotDir = path.resolve(process.cwd(), 'tmp', 'mobile-shots');
  fs.mkdirSync(shotDir, { recursive: true });

  const result: MobileTestResult = {
    ok: false,
    port: 0,
    pairingPageSeen: false,
    paired: false,
    pairingPhaseConsole,
    sizes: [],
    errors,
    screenshots,
    strict: process.env.SAKUGA_MOBILE_TEST_STRICT !== '0',
    theme: shotTheme
  };

  let srv: RemoteServer | null = null;
  let rWin: BrowserWindow | null = null;
  try {
    seedLibrary();

    // 1. Real remote server, 'local' mode (loopback allowed), ephemeral port.
    // its proxy mirrors the app's real one (main.ts):
    // resolved streams are served through their capture session, so the
    // phone gets exactly what a real paired phone would. The fixture lives
    // on 127.0.0.1, so allowPrivateHosts (the SSRF check still applies to
    // every entry, including via-session ones).
    const resolverProxy = new StreamProxy({
      log,
      allowPrivateHosts: true,
      sessionFetchImpl: opts.sessionFetchImpl,
      resolverSessionFor: opts.resolverSessionFor
    });
    const service = new RemoteAuthService(log);
    const appInfo = { name: 'Sakuga', version: app.getVersion() };
    srv = new RemoteServer({
      rendererDir: opts.rendererDir,
      logger: log,
      settings: () => ({
        remoteEnabled: true,
        remoteMode: 'local',
        remotePort: 0,
        remoteKeepAwake: false,
        remoteExtraHosts: []
      }),
      appInfo,
      handlers: () => getHandlerMap(),
      auth: service,
      api: createRemoteApi({
        appInfo,
        handlers: () => getHandlerMap(),
        logger: log,
        covers: opts.covers,
        mangaCache: opts.mangaCache,
        proxy: resolverProxy
      })
    });
    await srv.start(0);
    const port = srv.currentStatus.port;
    if (port === 0) {
      throw new Error('remote server did not start: ' + (srv.currentStatus.error ?? 'unknown'));
    }
    result.port = port;
    const base = 'http://127.0.0.1:' + port;

    // 2. Hidden phone window: main-world preload (fetch logging) + its own
    //    partition so the desktop window is untouched.
    rWin = new BrowserWindow({
      show: false,
      width: SIZES[0].w,
      height: SIZES[0].h,
      webPreferences: {
        preload: path.join(__dirname, 'mobile-test-preload.js'),
        contextIsolation: false,
        nodeIntegration: false,
        sandbox: false,
        partition: 'sakuga-mobile-test',
        backgroundThrottling: false
      }
    });
    const wc = rWin.webContents;
    wc.session.setUserAgent(IPHONE_UA);

    const consoleMsgs: string[] = [];
    const onConsole = (_e: unknown, level: number, message: string): void => {
      if (level >= 3) {
        // 3 = error, 4 = warning in Electron's console-message levels.
        consoleMsgs.push((level >= 4 ? 'warning: ' : 'error: ') + message);
      }
    };
    wc.on('console-message', onConsole);
    let rendererGone = false;
    wc.on('render-process-gone', (_e: unknown, details: unknown): void => {
      rendererGone = true;
      consoleMsgs.push('render process gone: ' + JSON.stringify(details));
    });
    const clearConsole = (): void => {
      consoleMsgs.length = 0;
    };
    const takeConsole = (): string[] => {
      const c = consoleMsgs.slice();
      consoleMsgs.length = 0;
      return c;
    };

    // Screenshot via CDP (the debugger is attached above): wc.capturePage()
    // is flaky on Xvfb after the first frame (25/26 timeouts on the third
    // harness run), while Page.captureScreenshot works on hidden windows
    // and returns base64 PNG of the emulated viewport. Hard-bounded so a
    // stuck compositor can't stall the walk.
    async function capture(): Promise<Buffer | null> {
      try {
        const res = (await withTimeout(
          wc.debugger.sendCommand('Page.captureScreenshot', {
            format: 'png',
            captureBeyondViewport: false
          }),
          8000,
          'captureScreenshot'
        )) as { data?: unknown };
        const data =
          res && typeof res.data === 'string'
            ? Buffer.from(res.data, 'base64')
            : null;
        if (data && data.length > 24) return data;
        errors.push('screenshot failed: empty CDP response');
        return null;
      } catch (e) {
        errors.push('screenshot failed: ' + (e instanceof Error ? e.message : String(e)));
        return null;
      }
    }

    // Show the window on the virtual display before the walk: a window
    // that is never shown may stop producing compositor frames, which is
    // what made capturePage/captureScreenshot hang after the first frame.
    // On a headless host the harness runs under xvfb, so this is invisible.
    if (!rWin.isDestroyed()) rWin.showInactive();

    // 3. First visit: the remote bridge boots unauthenticated and the
    //    401 probe shows the pairing page.
    await withTimeout(wc.loadURL(base + '/'), 30000, 'loadURL');

    // Touch: CDP emulation so the page gets pointer:coarse + tap input.
    // Attach + send AFTER the first navigation has completed: per the
    // Electron docs a debugger sendCommand issued before the target has
    // navigated may not resolve until a later navigation, which is exactly
    // what deadlocked the driver on its first run. The timeout guard makes
    // it un-hangable either way (touch is an input nicety; the width-based
    // is-phone media query works without it).
    try {
      wc.debugger.attach('1.3');
      const touch = wc.debugger.sendCommand('Emulation.setTouchEmulationEnabled', {
        enabled: true,
        maxTouchPoints: 5
      });
      await Promise.race([
        touch.catch(() => undefined),
        new Promise<void>((r) => setTimeout(r, 3000))
      ]);
    } catch (e) {
      log.warn('mobile-test', 'touch emulation unavailable', {
        error: e instanceof Error ? e.message : String(e)
      });
    }

    result.pairingPageSeen = await waitFor(
      () => evT(wc, '!!document.querySelector(".pairing-page")'),
      15000
    );
    if (!result.pairingPageSeen) {
      errors.push('pairing page never appeared after first load');
    }

    // 4. Pair with a generated code (same endpoint/flow the phone UI uses)
    //    and hand the token to the window as the auth cookie.
    const pairing = service.createPairing();
    const pairRes = await postPair(port, { value: pairing.code, label: 'Mobile Test' });
    const paired = pairRes.json as { ok?: boolean; token?: string } | null;
    if (!paired || paired.ok !== true || typeof paired.token !== 'string') {
      throw new Error(
        'pairing failed: http ' + pairRes.status + ' ' + JSON.stringify(paired ?? null)
      );
    }
    result.paired = true;
    await wc.session.cookies.set({
      url: base,
      name: REMOTE_COOKIE,
      value: paired.token,
      path: '/'
    });
    pairingPhaseConsole.push(...takeConsole());

    // 5. Second visit: the app boots authenticated. The URL differs from
    // the first load (base + '/') only by the fragment, which is a
    // same-document navigation: it would NOT reload the pairing document
    // (whose #app was replaced by the pairing page, wiping #content).
    // Force a full reload so the app page really boots.
    await withTimeout(wc.loadURL(base + '/#/browse'), 30000, 'loadURL');
    const reloaded = new Promise<void>((resolve) => {
      wc.once('did-finish-load', () => resolve());
    });
    wc.reload();
    await withTimeout(reloaded, 30000, 'app boot reload');
    const booted = await waitFor(
      () =>
        evT(
          wc,
          'window.sakugaRemote === true && !!document.querySelector("nav.tabbar") && location.hash.indexOf("#/browse") === 0'
        ),
      20000
    );
    if (!booted) errors.push('app never booted after pairing');
    await sleep(800); // let the browse view finish its first data round

    // 6. Walk every page and tab at each size, in BOTH presentation modes
    //: 'normal' (browser tab) and 'standalone' (home-screen
    // app: body.standalone-test + explicit --safe-* variables).
    log.info('mobile-test', 'walk started', {
      pages: PAGES.length,
      sizes: SIZES.length,
      modes: MODES.length
    });
    const walkSizes = process.env.SAKUGA_MOBILE_TEST_RESOLVER_ONLY
      ? []
      : SIZES;
    for (const size of walkSizes) {
      applyEmulation(wc, size.w, size.h);
      rWin.setSize(size.w, size.h);
      await sleep(400);
      for (const mode of MODES) {
        const label = size.label + (mode === 'standalone' ? '-standalone' : '');
        log.info('mobile-test', 'mode', { label });
        await evT(wc, mode === 'standalone' ? SET_MODE_STANDALONE : SET_MODE_NORMAL);
        await sleep(300);
        const sizeResult: MobileSizeResult = {
          label,
          mode,
          width: size.w,
          height: size.h,
          pages: [],
          tabs: []
        };

      for (const page of PAGES) {
        if (rendererGone) {
          errors.push(label + ' ' + page.id + ': renderer process gone — aborting walk');
          break;
        }
        log.info('mobile-test', 'page', { size: label, page: page.id, hash: page.hash });
        clearConsole();
        await evT(wc, 'window.__mobileTestMark = (window.__mobileTestCalls || []).length;');
        // each page states its mode (Browse/Library/Discover have a
        // manga twin); the walk sets it the way the switch stores it.
        {
          const media = (page as { media?: string }).media === 'manga' ? 'manga' : 'anime';
          await evT(wc, `try { localStorage.setItem('sakuga.media-mode', ${JSON.stringify(media)}); document.body.dataset.mode = ${JSON.stringify(media)}; } catch (e) {} 1`);
        }
        await evT(wc, 'location.hash = ' + JSON.stringify(page.hash));
        await waitFor(() => evT(wc, 'location.hash === ' + JSON.stringify(page.hash)), 5000);
        await sleep(1200); // let the view render and cover requests settle

        // Optional card and save-bar measurements, printed
        // and never asserted here. The desktop gate is
        // scripts/layout-check.mjs.
        // With the flag off, this walk is identical to what it was.
        if (CARDS_PROBE && (page.id === 'library' || page.id === 'settings')) {
          const raw0 = (await evT(wc, CARDS_MEASURE)) as unknown;
          console.log(
            'CARDS ' +
              JSON.stringify({
                label,
                mode,
                theme: shotTheme,
                page: page.id,
                at: 'top',
                m: typeof raw0 === 'string' ? JSON.parse(raw0) : null
              })
          );
        }
        const consoleErrors = takeConsole();
        // The tab bar is fixed: at rest, long pages scroll under it by
        // design (the scroller is #content itself). The layout contract
        // (body.is-phone .content padding-bottom) is that content clears
        // the bar when scrolled to the end — so measure the overlap there,
        // then return to the top for the screenshot.
        await evT(wc, SCROLL_TO_BOTTOM);
        if (CARDS_PROBE && (page.id === 'library' || page.id === 'settings')) {
          const raw1 = (await evT(wc, CARDS_MEASURE)) as unknown;
          console.log(
            'CARDS ' +
              JSON.stringify({
                label,
                mode,
                theme: shotTheme,
                page: page.id,
                at: 'bottom',
                m: typeof raw1 === 'string' ? JSON.parse(raw1) : null
              })
          );
        }
        await evT(wc, SCROLL_TO_BOTTOM);
        const p = (await evT(wc, PROBE)) as Probe;
        await evT(wc, SCROLL_TO_TOP);
        await sleep(200);
        for (const m of consoleErrors) errors.push(label + ' ' + page.id + ' console: ' + m);
        const failures = checkProbe(p, { expectInner: { w: size.w, h: size.h }, fullScreen: page.id === 'reader' });
        failures.push(...(consoleErrors.length ? consoleErrors : []));
        const detectorFailures = await runDetectors(wc);
        // the card layout assertions ride along with the
        // detectors (their own script, their own canaries, `cards` prefixes in
        // the message) so a layout failure fails the strict run the same way.
        const cards = await runCardsChecks(wc, page.id);
        failures.push(...detectorFailures, ...cards.failures);
        detectorFailures.push(...cards.failures);
        // the Search section's states ride along with the
        // detectors on the Browse page (their own canaries, `searchbar` prefixes),
        // so a section that stopped moving fails the strict run the same way.
        const searchbar = await runSearchbarChecks(wc, page.id);
        failures.push(...searchbar.failures);
        // the Feed row's fill rule and the panel's
        // uniform parts run on the same page, right after the section
        // checks (their own canaries, `rowfill` prefixes).
        const rowfill = page.id === 'browse' ? await runRowfillChecks(wc) : { failures: [], measured: -1 };
        failures.push(...rowfill.failures);
        // label wrap budget (spec: no label >4 lines at 360).
        const labelFailures = (await evT(wc, LABEL_LINES_CHECK)) as string[];
        failures.push(...labelFailures);
        let shot: string | null = null;
        let shotPx: { width: number; height: number } | undefined;
        if (size.label === '390x844') {
          // Screenshots only at 390x844, normal AND standalone.
          const img = await capture();
          if (img) {
            shot = path.join(
              shotDir,
              `${page.id}-${size.label}${mode === 'standalone' ? '-standalone' : ''}-${shotTheme}.png`
            );
            fs.writeFileSync(shot, img);
            shotPx = pngSize(img);
            screenshots.push(shot);
          }
        }
        sizeResult.pages.push({
          id: page.id,
          cardsChecks: cards.measured >= 0 ? cards.measured : undefined,
          searchbarChecks: searchbar.measured >= 0 ? searchbar.measured : undefined,
          rowfillChecks: rowfill.measured >= 0 ? rowfill.measured : undefined,
          ok: failures.length === 0,
          failures,
          shot,
          shotPx,
          inner: { w: p.innerWidth, h: p.innerHeight, dpr: p.dpr },
          scrollW: p.scrollW,
          isPhone: p.isPhone,
          remote: p.remote,
          tabbar: p.tabbar,
          maxBottom: p.maxBottom,
          btns: p.btns,
          denied: p.denied,
          failed: p.failed,
          callCount: p.callCount,
          detectorFailures,
          consoleErrors
        });
      }
      // the anime checks below run in anime mode (the walk ended on manga pages).
      await evT(wc, "try { localStorage.setItem('sakuga.media-mode', 'anime'); document.body.dataset.mode = 'anime'; } catch (e) {} 1");

      // Tab bar pass: click every tab (the 'more' tab opens the action
      // sheet). Starts from wherever the walk left off; each click goes
      // through the real tab handler.
      for (const view of ['browse', 'library', 'discover', 'more']) {
        if (rendererGone) {
          errors.push(label + ' tab:' + view + ': renderer process gone — aborting walk');
          break;
        }
        log.info('mobile-test', 'tab', { size: label, tab: view });
        clearConsole();
        await evT(wc, 'window.__mobileTestMark = (window.__mobileTestCalls || []).length;');
        await evT(
          wc,
          '(function(){ var b = document.querySelector(".tab-item[data-view=\u0027' +
            view +
            '\u0027]"); if (b) b.click(); })()'
        );
        await sleep(700);
        const consoleErrors = takeConsole();
        // Same overlap contract as the page pass: measure at max scroll of
        // the #content scroller, then return to the top for the screenshot.
        await evT(wc, SCROLL_TO_BOTTOM);
        const p = (await evT(wc, PROBE)) as Probe;
        await evT(wc, SCROLL_TO_TOP);
        await sleep(200);
        const failures = checkProbe(p, {
          expectInner: { w: size.w, h: size.h },
          expectSheet: view === 'more'
        });
        failures.push(...(consoleErrors.length ? consoleErrors : []));
        const detectorFailures = await runDetectors(wc);
        const cards = await runCardsChecks(wc, view === 'more' ? '' : view);
        failures.push(...detectorFailures, ...cards.failures);
        detectorFailures.push(...cards.failures);
        const labelFailures = (await evT(wc, LABEL_LINES_CHECK)) as string[];
        failures.push(...labelFailures);
        if (consoleErrors.length) {
          for (const m of consoleErrors) {
            errors.push(label + ' tab:' + view + ' console: ' + m);
          }
        }
        let shot: string | null = null;
        let shotPx: { width: number; height: number } | undefined;
        if (size.label === '390x844') {
          const img = await capture();
          if (img) {
            shot = path.join(
              shotDir,
              `tab-${view}-${size.label}${mode === 'standalone' ? '-standalone' : ''}-${shotTheme}.png`
            );
            fs.writeFileSync(shot, img);
            shotPx = pngSize(img);
            screenshots.push(shot);
          }
        }
        sizeResult.tabs.push({
          id: 'tab:' + view,
          cardsChecks: cards.measured >= 0 ? cards.measured : undefined,
          ok: failures.length === 0,
          failures,
          shot,
          shotPx,
          inner: { w: p.innerWidth, h: p.innerHeight, dpr: p.dpr },
          scrollW: p.scrollW,
          isPhone: p.isPhone,
          remote: p.remote,
          tabbar: p.tabbar,
          maxBottom: p.maxBottom,
          btns: p.btns,
          denied: p.denied,
          failed: p.failed,
          callCount: p.callCount,
          detectorFailures,
          consoleErrors
        });
        // Close the action sheet (Esc) so the next tab starts clean.
        await evT(
          wc,
          'document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))'
        );
        await sleep(250);
      }

      // library harness cases (seeded data, per size x mode).
      try {
        sizeResult.libraryCases = await runLibraryCases(wc, size, mode);
      } catch (e) {
        sizeResult.libraryCases = [
          {
            id: 'crash',
            ok: false,
            failures: ['cases crashed: ' + (e instanceof Error ? e.message : String(e))],
            detail: ''
          }
        ];
      }

      // player harness cases (mp4/hls + resolving state).
      try {
        sizeResult.playerCases = await runPlayerCases(wc, size, mode);
      } catch (e) {
        sizeResult.playerCases = [
          {
            id: 'crash',
            ok: false,
            failures: ['cases crashed: ' + (e instanceof Error ? e.message : String(e))],
            detail: ''
          }
        ];
      }
      // detail harness cases (full-data + none entries).
      try {
        sizeResult.detailCases = await runDetailCases(wc, size, mode);
      } catch (e) {
        sizeResult.detailCases = [
          {
            id: 'crash',
            ok: false,
            failures: ['cases crashed: ' + (e instanceof Error ? e.message : String(e))],
            detail: ''
          }
        ];
      }

      // settings harness cases (height, groups open/close).
      try {
        sizeResult.settingsCases = await runSettingsCases(wc, size, mode);
      } catch (e) {
        sizeResult.settingsCases = [
          {
            id: 'crash',
            ok: false,
            failures: [
              'cases crashed: ' +
                (e instanceof Error ? e.message + ' | ' + (e.stack || '').split('\n').slice(0, 4).join(' / ') : String(e))
            ],
            detail: ''
          }
        ];
      }

      result.sizes.push(sizeResult);
      }
    }

    // 6b. the ad-free resolver phase. Only runs when the
    // harness started the fixture (SAKUGA_RESOLVER_EMBED[_FAIL] set, so the
    // mock-embed-ok / mock-embed-fail servers exist).
    // Debug-only: SAKUGA_MOBILE_SKIP_RESOLVER=1 skips the ~2min resolver
    // phase while iterating on page/settings cases. The runner (which owns
    // the assertion that a resolver result exists) skips with the same flag;
    // the default walk always runs it.
    if (opts.resolverPhase && process.env.SAKUGA_MOBILE_SKIP_RESOLVER !== '1') {
      log.info('mobile-test', 'resolver phase started');
      try {
        result.resolver = await runResolverPhase(
          wc,
          base,
          takeConsole,
          REMOTE_COOKIE + '=' + paired.token
        );
      } catch (e) {
        result.resolver = {
          okChip: false,
          okIframe: false,
          issued: null,
          masterStatus: 0,
          mediaStatus: 0,
          keyStatus: 0,
          segStatus: 0,
          tamperedStatus: 0,
          failures: [
            'phase crashed: ' + (e instanceof Error ? e.message : String(e))
          ],
          console: takeConsole()
        };
      }
    }

    let allOk = errors.length === 0;
    for (const s of result.sizes) {
      for (const p of [...s.pages, ...s.tabs]) {
        if (!p.ok) allOk = false;
      }
    }
    result.ok = allOk;
  } catch (e) {
    errors.push('driver: ' + (e instanceof Error ? e.message : String(e)));
    result.ok = false;
  } finally {
    // Write the result FIRST: even if window teardown hangs, the launcher
    // already has everything it needs to report.
    try {
      fs.writeFileSync(opts.out, JSON.stringify(result, null, 2));
    } catch (e) {
      log.error('mobile-test', 'failed to write result', {
        error: e instanceof Error ? e.message : String(e)
      });
    }
    log.info('mobile-test', 'done', { ok: result.ok, errors: errors.length });
    try {
      if (rWin && !rWin.isDestroyed()) rWin.destroy();
    } catch {
      /* ignore */
    }
    if (srv) {
      try {
        await srv.stop();
      } catch {
        /* ignore */
      }
    }
    setTimeout(() => {
      app.quit();
    }, 300);
  }
}
