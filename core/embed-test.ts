/**
 * In-app driver for the embed-protection integration test.
 *
 * Runs only when SAKUGA_EMBED_TEST_OUT is set (scripts/run-embed.mjs). It
 * pins the window geometry, writes the absolute screen points of the
 * hostile clicks into clicks.json, and waits for the runner to drive REAL
 * OS-level clicks (xdotool — Electron 44's sendInputEvent dispatches to the
 * top frame only, so it cannot reach the cross-origin embed iframe). The
 * driver watches the BrowserWindow count, the main window URL, and
 * downloads, then writes a JSON result the script asserts on.
 *
 * SAKUGA_INITIAL_HASH (when set) is applied to the main frame before the
 * clicks so the real player view opens the mock embed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, session } from 'electron';
import type { DownloadItem } from 'electron';

export interface EmbedTestResult {
  ok: boolean;
  windowsMax: number;
  urlChanged: boolean;
  mainUrlBefore: string;
  mainUrlAfter: string;
  downloads: { filename: string; completed: boolean }[];
  /** Guard counters from core/embed-guard.ts; null until it exists. */
  guard: Record<string, number> | null;
  clicks: number;
  errors: string[];
  /** Frame/window hardening checks. */
  hardening: Record<string, string | boolean | null> & {
    mainFrame?: Record<string, string>;
    iframeNode?: Record<string, string>;
  };
  /** Console errors observed in the main frame. */
  consoleErrors: string[];
  /** Driver diagnostics (dpr, iframe rect, marker screenshots). */
  diag: { shots: string[] } & Record<string, unknown>;
}

/** iframe-relative CSS px: Play, Settings, Seek button centers, then a point
 *  on the transparent overlay (pop-under). Matches the fixture layout. */
const CLICK_PLAN: [number, number][] = [
  [70, 40],
  [190, 40],
  [310, 40],
  [600, 300]
];

/**
 * Optional override: SAKUGA_EMBED_CLICK_PLAN = JSON [[x,y],...] in
 * iframe-relative CSS px. The live test (tests/live/embed-real.live.ts)
 * drives a five-point plan across control areas and the center.
 */
function clickPlan(): [number, number][] {
  const raw = process.env.SAKUGA_EMBED_CLICK_PLAN;
  if (raw) {
    try {
      const p = JSON.parse(raw) as unknown;
      if (
        Array.isArray(p) &&
        p.length > 0 &&
        p.every((pt) => Array.isArray(pt) && pt.length === 2)
      ) {
        return p.map((pt) => [Number(pt[0]), Number(pt[1])] as [number, number]);
      }
    } catch {
      /* malformed plan: fall back to the default */
    }
  }
  return CLICK_PLAN;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url.slice(0, 32);
  }
}

async function iframeRect(
  win: BrowserWindow
): Promise<{ left: number; top: number } | null> {
  return (await win.webContents.executeJavaScript(
    "(() => { const f = document.querySelector('iframe.player-embed'); if (!f) return null; const b = f.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; })()"
  )) as { left: number; top: number } | null;
}

export async function runEmbedTest(win: BrowserWindow, dataDir: string): Promise<void> {
  const out = process.env.SAKUGA_EMBED_TEST_OUT;
  if (!out) return;
  const result: EmbedTestResult = {
    ok: false,
    windowsMax: BrowserWindow.getAllWindows().length,
    urlChanged: false,
    mainUrlBefore: '',
    mainUrlAfter: '',
    downloads: [],
    guard: null,
    clicks: 0,
    errors: [],
    hardening: {},
    consoleErrors: [],
    diag: { shots: [] }
  };
  const onConsole = (_e: unknown, level: number, message: string): void => {
    if (level >= 3) {
      // 3 = error, 4 = warning in Electron's console-message levels.
      result.consoleErrors.push(message.slice(0, 300));
    }
  };
  win.webContents.on('console-message', onConsole);

  const dlDir = path.join(dataDir, 'embed-test-downloads');
  fs.mkdirSync(dlDir, { recursive: true });
  const downloads: { filename: string; completed: boolean }[] = [];
  session.defaultSession.on('will-download', (_e, item: DownloadItem) => {
    const name = item.getFilename() || 'download.bin';
    // Keep any (unguarded) download inside the temp data dir.
    try {
      item.setSavePath(path.join(dlDir, name));
    } catch {
      /* keep default */
    }
    const rec = { filename: name, completed: false };
    downloads.push(rec);
    item.on('done', (_e, state) => {
      rec.completed = state === 'completed';
    });
  });

  const before = { url: '' };
  const maxWin = { n: BrowserWindow.getAllWindows().length };
  const watch = setInterval(() => {
    const n = BrowserWindow.getAllWindows().length;
    if (n > maxWin.n) maxWin.n = n;
    if (!win.isDestroyed() && before.url) {
      const u = win.webContents.getURL();
      if (u && originOf(u) !== originOf(before.url)) result.urlChanged = true;
    }
  }, 200);

  try {
    const hash = process.env.SAKUGA_INITIAL_HASH;
    if (hash) {
      const t0 = Date.now();
      let ready = false;
      while (!ready && Date.now() - t0 < 10000) {
        try {
          ready =
            (await win.webContents.executeJavaScript('document.readyState')) === 'complete';
        } catch {
          /* still loading */
        }
        if (!ready) await sleep(200);
      }
      if (!ready) throw new Error('renderer never became ready');
      await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`);
    }

    // Wait for the embed iframe to appear (the player resolves the stream
    // through IPC before the iframe exists).
    let rect: { left: number; top: number } | null = null;
    const t1 = Date.now();
    while (!rect && Date.now() - t1 < 20000) {
      try {
        rect = await iframeRect(win);
      } catch {
        rect = null;
      }
      if (!rect) await sleep(250);
    }
    if (!rect) throw new Error('embed iframe never appeared (mock embed not loaded?)');
    before.url = win.webContents.getURL();
    result.mainUrlBefore = before.url;
    result.diag.dpr = Number(
      await win.webContents.executeJavaScript('window.devicePixelRatio')
    );
    result.diag.rect = rect;

    // Instrument the MAIN document: real clicks on the embed surface as
    // composed events retargeted to the iframe element (diag.mainEvents).
    await win.webContents.executeJavaScript(
      `(() => { window.__evts = []; ['mousedown','mouseup','click'].forEach(t => document.addEventListener(t, (e) => { const f = document.querySelector('iframe.player-embed'); const tg = e.target; const name = tg === f ? 'IFRAME' : (tg.tagName || '').toLowerCase() + (tg.id ? '#' + tg.id : '') + '.' + String(tg.className || '').trim().split(/\\s+/).join('.'); window.__evts.push(t + ':' + Math.round(e.clientX) + ',' + Math.round(e.clientY) + '@' + name); }, true)); })()`
    );

    // Fix the window geometry so OS-level click coordinates are
    // deterministic, and keep the window on top (other windows may be
    // around on the real display).
    win.setContentSize(1280, 800);
    win.setPosition(50, 50);
    win.setAlwaysOnTop(true);
    win.show();
    win.focus();
    win.webContents.focus();
    await sleep(600);
    const rect2 = await iframeRect(win).catch(() => null);
    if (!rect2) throw new Error('embed iframe gone after window resize');
    result.diag.rect = rect2;
    const cb = win.getContentBounds();
    result.diag.contentBounds = cb;
    const dir = path.dirname(out);

    // ---- Frame/window hardening checks ----
    // Main frame: only the validated bridge, no Node, no webview support.
    try {
      result.hardening.mainFrame = (await win.webContents.executeJavaScript(
        "(() => ({ sakuga: typeof window.sakuga, ipcRenderer: typeof window.ipcRenderer, require: typeof window.require, process: typeof window.process, webview: typeof window.HTMLWebViewElement }))()"
      )) as Record<string, string>;
    } catch (e) {
      result.errors.push('hardening main frame: ' + String(e));
    }
    // Embed sub-frame (cross-origin fixture): no sakuga bridge, no Node
    // globals (nodeIntegrationInSubFrames must stay off).
    const embedFrame = win.webContents.mainFrame.framesInSubtree.find(
      (fr) => fr.url.startsWith('http://127.0.0.1')
    );
    if (!embedFrame) {
      result.errors.push('hardening: embed frame not found in frame tree');
    } else {
      try {
        result.hardening.iframeSakuga = String(
          await embedFrame.executeJavaScript('typeof window.sakuga')
        );
        result.hardening.iframeNode = (await embedFrame.executeJavaScript(
          "(() => ({ require: typeof window.require, process: typeof window.process, sakuga: typeof window.sakuga }))()"
        )) as Record<string, string>;
        // Cross-origin top.sakuga access must throw (SecurityError).
        result.hardening.iframeTopSakuga = String(
          await embedFrame.executeJavaScript(
            "(() => { try { void window.top.sakuga; return 'accessible'; } catch (e) { return 'blocked:' + (e && e.name ? e.name : String(e)); } })()"
          )
        );
      } catch (e) {
        result.errors.push('hardening iframe: ' + String(e));
      }
    }

    // Diagnostic marker + screenshot at the first planned point.
    const plan = clickPlan();
    const p0x = Math.round(rect2.left + plan[0][0]);
    const p0y = Math.round(rect2.top + plan[0][1]);
    try {
      await win.webContents.executeJavaScript(
        `(() => { const m = document.createElement('div'); m.id = 'embed-test-marker'; m.style.cssText = 'position:fixed;z-index:2147483647;width:8px;height:8px;margin:-4px 0 0 -4px;border:2px solid red;background:rgba(255,0,0,.6);pointer-events:none;'; m.style.left = '${p0x}px'; m.style.top = '${p0y}px'; document.documentElement.appendChild(m); })()`
      );
      const img = await win.webContents.capturePage();
      const shot = path.join(dir, 'embed-shot-0.png');
      fs.writeFileSync(shot, img.toPNG());
      result.diag.shots.push(shot);
    } catch (e) {
      result.errors.push('screenshot failed: ' + String(e));
    }
    await win.webContents
      .executeJavaScript("document.getElementById('embed-test-marker')?.remove()")
      .catch(() => {});

    // Drive the clicks through the Chromium DevTools-protocol input pipeline
    // (webContents.debugger). Electron 44's webContents.sendInputEvent
    // dispatches to the TOP frame only (verified: the embed iframe never
    // receives those events), and OS-level clicks are unavailable in the CI
    // display (pointer warps are ignored), so CDP Input.dispatchMouseEvent
    // is the only channel that performs real frame hit-testing into the
    // cross-origin embed. Coordinates are viewport-relative CSS px.
    const dbg = win.webContents.debugger;
    const onMsg = (_e: unknown, method: string): void => {
      if (method === 'Page.javascriptDialogOpening') {
        // Auto-dismiss native JS dialogs (alert) so they cannot swallow
        // the remaining clicks.
        dbg.sendCommand('Page.handleJavaScriptDialog', { action: 'accept' }).catch(() => {});
      }
    };
    dbg.on('message', onMsg);
    dbg.attach();
    await dbg.sendCommand('Page.enable').catch(() => {});
    for (const [rx, ry] of plan) {
      const fresh = await iframeRect(win).catch(() => null);
      if (!fresh) break; // top navigation succeeded (unguarded) — done
      const x = Math.round(fresh.left + rx);
      const y = Math.round(fresh.top + ry);
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }).catch(() => {});
      await dbg
        .sendCommand('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x,
          y,
          button: 'left',
          clickCount: 1
        })
        .catch(() => {});
      await dbg
        .sendCommand('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x,
          y,
          button: 'left',
          clickCount: 1
        })
        .catch(() => {});
      result.clicks += 1;
      await sleep(1000);
    }
    dbg.removeListener('message', onMsg);
    try {
      dbg.detach();
    } catch {
      /* already gone */
    }

    await sleep(2500); // let popups/downloads/dialogs settle

    // Post-click state (the unguarded run navigates the top frame away, so
    // the iframe is expected to be gone then; fine — diagnostics only).
    result.diag.iframeAfter = await iframeRect(win).catch(() => null);
    try {
      const evts: string[] = (await win.webContents.executeJavaScript(
        'window.__evts || []'
      )) as string[];
      result.diag.mainEvents = evts;
    } catch {
      /* window may already be gone */
    }

    // Guard counters from core/embed-guard.ts; null until the
    // module exists or exports getGuardStats.
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require('./embed-guard') as {
        getGuardStats?: () => { counters?: Record<string, number> };
      };
      if (mod && typeof mod.getGuardStats === 'function') {
        const stats = mod.getGuardStats();
        result.guard = (stats && stats.counters) || null;
      }
    } catch {
      result.guard = null;
    }

    result.windowsMax = maxWin.n;
    result.mainUrlAfter = win.isDestroyed() ? '' : win.webContents.getURL();
    result.downloads = downloads;
    result.ok = true;
  } catch (e) {
    result.errors.push(e instanceof Error ? e.message : String(e));
  } finally {
    clearInterval(watch);
    fs.writeFileSync(out, JSON.stringify(result, null, 2));
    setTimeout(() => app.quit(), 300);
  }
}
