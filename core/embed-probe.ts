/**
 * embed probe.
 *
 * Runs only when SAKUGA_EMBED_PROBE_OUT is set (probe mode of
 * scripts/run-mobile.mjs; SAKUGA_EMBED_PROBE_URL is the embed URL).
 *
 * The remote player iframe is solid black on the phone but works on desktop,
 * so this probe isolates the cause. It opens a hidden 390x844 DSR3 phone
 * window (iPhone UA) in its own partition and loads the embed across six
 * variants that each change exactly one factor:
 *
 *   A top-level    : loadURL(embed) directly — no iframe, no parent policy.
 *                    The top document IS the embed, so its DOM (the exact
 *                    .decryption-content sub-error) is readable.
 *   B sandboxed    : http parent + Referrer-Policy: no-referrer (mirrors
 *                    core/remote/server.ts) + sandbox=REMOTE_EMBED_SANDBOX.
 *                    This is the phone repro.
 *   C plain        : same http parent, no sandbox attribute.
 *   D referrer     : http parent + Referrer-Policy: strict-origin-when-
 *                    cross-origin + sandbox (referrer-presence factor).
 *   E file-parent  : file:// parent page, no sandbox (desktop-origin control).
 *   F desktop-ua   : the C page but with a desktop UA (UA factor).
 *
 * For every variant it records: top-level window.isSecureContext; every
 * execution context (CDP Runtime.executionContextCreated + Runtime.evaluate
 * with the contextId, which reaches INTO cross-origin iframes): href,
 * isSecureContext, .decryption-content text, video element state; all
 * requests to the embed host (CDP Network — the /api/m3u8/<token> status
 * lands here); and a CDP screenshot.
 *
 * Result JSON -> SAKUGA_EMBED_PROBE_OUT, then the app quits.
 */
import { app, BrowserWindow } from 'electron';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { REMOTE_EMBED_SANDBOX } from '../shared/protection-level';
import type { Logger } from './log/logger';

export interface EmbedProbeOptions {
  /** Result JSON path (the SAKUGA_EMBED_PROBE_OUT env var). */
  out: string;
  /** The embed URL to load (SAKUGA_EMBED_PROBE_URL). */
  url: string;
  logger: Logger;
}

interface VideoState {
  rs: number;
  err: number | null;
  src: string;
}
/** One execution context's state (top document or a cross-origin iframe). */
interface CtxResult {
  href: string;
  sec: boolean;
  title: string | null;
  dec: string | null;
  video: VideoState | null;
  bodyLen: number;
}
interface HostReq {
  url: string;
  status: number | null;
  ct: string | null;
  xfo: string | null;
  csp: string | null;
  /** cf-mitigated (Cloudflare challenge marker, if any). */
  cf: string | null;
  /** Location header (redirect target, if any). */
  loc: string | null;
}
/** Page.frame* lifecycle events for the variant (iframe navigation trace). */
interface FrameEvt {
  ev: string;
  fid: string | null;
  url?: string;
  err?: string;
  reason?: string;
}
/** The iframe's initial navigation response body (what document did it get?). */
interface FirstDoc {
  ct: string | null;
  len: number;
  head: string;
  markers: string[];
}
interface VariantResult {
  variant: string;
  label: string;
  url: string;
  top: { sec: boolean; href: string } | null;
  contexts: CtxResult[];
  hostRequests: HostReq[];
  frames: FrameEvt[];
  consoleMsgs: string[];
  failures: { url: string; err: string; blocked: string }[];
  /** Did the initial navigation receive Network.loadingFinished? */
  navFinished: boolean | null;
  /** Full response headers of the initial navigation. */
  navHeaders: Record<string, string> | null;
  firstDoc: FirstDoc | null;
  shot: string | null;
  errors: string[];
}
export interface EmbedProbeResult {
  ok: boolean;
  embed: string;
  host: string;
  variants: VariantResult[];
  errors: string[];
  screenshots: string[];
}

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

/** Time given to the player to decrypt and start the video. */
const SETTLE_MS = 10000;

/** State probe evaluated in every execution context (see CTX_PROBE note). */
const CTX_PROBE = `(() => {
  const dec = document.querySelector('.decryption-content');
  const v = document.querySelector('video');
  return {
    href: location.href.slice(0, 300),
    sec: window.isSecureContext,
    title: document.title || null,
    dec: dec ? (dec.textContent || '').trim().slice(0, 500) : null,
    video: v ? { rs: v.readyState, err: v.error ? v.error.code : null, src: (v.currentSrc || v.src || '').slice(0, 160) } : null,
    bodyLen: document.body && document.body.innerText ? document.body.innerText.length : 0
  };
})()`;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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

/** Parent page hosting the embed iframe (variants B/C/D/F). */
function probeHtml(embed: string, sandboxed: boolean): string {
  const sb = sandboxed ? ` sandbox="${REMOTE_EMBED_SANDBOX}"` : '';
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<style>html,body{margin:0;padding:0;background:#000;width:100%;height:100%}' +
    'iframe{display:block;width:100%;height:100vh}</style></head><body>' +
    `<iframe id="f"${sb} allow="autoplay; fullscreen; picture-in-picture; encrypted-media" src="${embed}"></iframe>` +
    '</body></html>'
  );
}

/** Loopback http server for the probe parent pages (mirrors the app's Referrer-Policy headers). */
function startPageServer(embed: string): Promise<{ port: number; server: http.Server }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const html = (sandboxed: boolean): string => probeHtml(embed, sandboxed);
      const send = (sandboxed: boolean, policy: string): void => {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Referrer-Policy': policy
        });
        res.end(html(sandboxed));
      };
      if (req.url === '/p') send(true, 'no-referrer');
      else if (req.url === '/c') send(false, 'no-referrer');
      else if (req.url === '/d') send(true, 'strict-origin-when-cross-origin');
      else {
        res.writeHead(404);
        res.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ port, server });
    });
    server.on('error', reject);
  });
}

export async function runEmbedProbe(opts: EmbedProbeOptions): Promise<void> {
  const log = opts.logger;
  const errors: string[] = [];
  const screenshots: string[] = [];
  const result: EmbedProbeResult = {
    ok: false,
    embed: opts.url,
    host: '',
    variants: [],
    errors,
    screenshots
  };
  const shotDir = path.resolve(process.cwd(), 'tmp');
  let win: BrowserWindow | null = null;
  let pageServer: http.Server | null = null;
  try {
    const host = new URL(opts.url).host;
    result.host = host;
    fs.mkdirSync(shotDir, { recursive: true });
    // Variant E parent (file:// origin, the desktop control).
    const filePage = path.join(shotDir, 'bug11-probe-file.html');
    fs.writeFileSync(filePage, probeHtml(opts.url, false));

    const { port, server } = await startPageServer(opts.url);
    pageServer = server;
    const base = 'http://127.0.0.1:' + port;

    // env fix: on AMD GPUs on Linux (Mesa radv), creating a
    // second window while the compositor/GPU process is still warming up
    // (the probe window used to be created milliseconds after the main
    // window) SIGSEGV'd the main process before the first log flush.
    // Walk mode never hit it because its phone window is created after the
    // remote server starts (hundreds of ms later). Wait for the warmup,
    // then mirror the walk driver's exact order: window -> UA -> show ->
    // loadURL -> debugger attach -> CDP -> device emulation.
    await sleep(2500);
    win = new BrowserWindow({
      show: false,
      width: 390,
      height: 844,
      webPreferences: {
        contextIsolation: false,
        nodeIntegration: false,
        sandbox: false,
        partition: 'sakuga-embed-probe',
        backgroundThrottling: false
      }
    });
    const wc = win.webContents;
    wc.session.setUserAgent(IPHONE_UA);
    let rendererGone = false;
    wc.on('render-process-gone', (_e: unknown, details: unknown): void => {
      rendererGone = true;
      errors.push('render process gone: ' + JSON.stringify(details));
    });

    // Show the window on the display before load (walk driver pattern): a
    // window that is never shown may stop producing compositor frames.
    win.showInactive();

    // First navigation, THEN attach the debugger (mobile-test.ts pattern).
    await withTimeout(wc.loadURL('about:blank'), 15000, 'loadURL about:blank');
    wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('Page.enable');
    await wc.debugger.sendCommand('Runtime.enable');
    await wc.debugger.sendCommand('Network.enable');
    await wc.debugger.sendCommand('Log.enable');
    wc.enableDeviceEmulation({
      screenPosition: 'mobile',
      screenSize: { width: 390, height: 844 },
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 3,
      viewSize: { width: 390, height: 844 },
      scale: 1
    });

    // CDP event collection for the CURRENT variant (reset each iteration).
    let cur: {
      variant: string;
      ctxs: number[];
      reqs: Map<string, HostReq>;
      frames: FrameEvt[];
      consoleMsgs: string[];
      failures: { url: string; err: string; blocked: string }[];
      finishedIds: Set<string>;
      navHeaders: Record<string, string> | null;
      firstReqId: string | null;
      /** The document navigation body, captured immediately on
       * responseReceived (after the frame detaches the resource is
       * evicted and Network.getResponseBody fails). */
      navDoc: FirstDoc | null;
      navDocCaptured: boolean;
    } | null = null;
    wc.debugger.on(
      'message',
      (_e: unknown, method: string, params: unknown): void => {
        const p = params as Record<string, any>;
        const c = cur;
        if (!c) return;
        if (method === 'Runtime.executionContextCreated') {
          if (typeof p.context?.id === 'number') c.ctxs.push(p.context.id);
        } else if (method === 'Runtime.executionContextDestroyed') {
          if (typeof p.executionContextId === 'number') {
            c.ctxs = c.ctxs.filter((x) => x !== p.executionContextId);
          }
        } else if (
          method === 'Page.frameNavigated' ||
          method === 'Page.frameStartedLoading' ||
          method === 'Page.frameStoppedLoading' ||
          method === 'Page.frameDetached'
        ) {
          const f = p.frame as { id?: string; url?: string } | undefined;
          // frameStartedLoading/StoppedLoading/Detached carry `frameId`
          // (a bare string); only frameNavigated carries `frame: {id, url}`.
          const fidRaw =
            typeof p.frameId === 'string'
              ? p.frameId
              : typeof f?.id === 'string'
                ? f.id
                : null;
          c.frames.push({
            ev: method.replace('Page.', ''),
            fid: fidRaw ? fidRaw.slice(0, 40) : null,
            url: typeof f?.url === 'string' ? f.url.slice(0, 200) : undefined,
            err: typeof p.errorText === 'string' ? p.errorText : undefined,
            reason: typeof p.reason === 'string' ? p.reason : undefined
          });
        } else if (method === 'Network.requestWillBeSent') {
          const u: string = p.request?.url ?? '';
          if (u.includes(host)) {
            c.reqs.set(p.requestId, {
              url: u.slice(0, 300),
              status: null,
              ct: null,
              xfo: null,
              csp: null,
              cf: null,
              loc: null
            });
            if (c.firstReqId === null) c.firstReqId = String(p.requestId);
          }
        } else if (method === 'Network.responseReceived') {
          const prev = c.reqs.get(p.requestId);
          if (prev) {
            prev.status = typeof p.response?.status === 'number' ? p.response.status : null;
            prev.ct =
              typeof p.response?.mimeType === 'string' ? p.response.mimeType : null;
            const h = (p.response?.headers ?? {}) as Record<string, string>;
            const pick = (k: string): string | null => {
              for (const key of Object.keys(h)) {
                if (key.toLowerCase() === k) return h[key];
              }
              return null;
            };
            prev.xfo = pick('x-frame-options');
            prev.csp = pick('content-security-policy');
            prev.cf = pick('cf-mitigated');
            prev.loc = pick('location');
          }
          // The document navigation body must be fetched HERE: once the
          // frame detaches the resource is evicted and a later
          // Network.getResponseBody returns 'No resource with given
          // identifier found'.
          if (
            p.type === 'Document' &&
            !c.navDocCaptured &&
            (p.response?.url ?? '').includes(host)
          ) {
            c.navDocCaptured = true;
            c.navHeaders = (p.response?.headers ?? {}) as Record<string, string>;
            const rid = p.requestId;
            void (async () => {
              try {
                const body = (await wc.debugger.sendCommand('Network.getResponseBody', {
                  requestId: rid
                })) as { body?: string };
                const text: string = body && typeof body.body === 'string' ? body.body : '';
                const markers: string[] = [];
                for (const m of [
                  'challenge-platform',
                  'cf-chl',
                  'obfuscated_crypto_data',
                  'artplayer',
                  'decryption-content',
                  'Just a moment',
                  'Attention Required',
                  'cf-challenge',
                  'window._cf_chl'
                ]) {
                  if (text.includes(m)) markers.push(m);
                }
                c.navDoc = {
                  ct: (p.response?.mimeType ?? null) as string | null,
                  len: text.length,
                  head: text.slice(0, 300).replace(/\s+/g, ' '),
                  markers
                };
              } catch (e) {
                c.navDoc = null;
                c.failures.push({
                  url: 'navDoc getResponseBody',
                  err: e instanceof Error ? e.message : String(e),
                  blocked: ''
                });
              }
            })();
          }
        } else if (method === 'Network.loadingFinished') {
          if (c.reqs.has(p.requestId)) c.finishedIds.add(String(p.requestId));
        } else if (method === 'Network.loadingFailed') {
          const prev = c.reqs.get(p.requestId);
          c.failures.push({
            url: prev ? prev.url : (p.documentURL ?? '').slice(0, 300),
            err: p.errorText ?? '',
            blocked: p.blockedReason ?? ''
          });
        } else if (method === 'Runtime.consoleAPICalled') {
          const type: string = p.type ?? 'log';
          const args = (p.args ?? []) as { value?: unknown; description?: unknown; type?: string }[];
          const text = args
            .map((a) =>
              typeof a.value === 'string'
                ? a.value
                : typeof a.description === 'string'
                  ? a.description
                  : String(a.type ?? '')
            )
            .join(' ')
            .slice(0, 400);
          // Keep errors/warnings plus anything naming the likely block
          // reasons (frame refusal, CSP, insecure context, decryption).
          if (
            type === 'error' ||
            type === 'warning' ||
            /refus|denied|blocked|insecure|decrypt|m3u8|frame/i.test(text)
          ) {
            c.consoleMsgs.push(type + ': ' + text);
            if (c.consoleMsgs.length > 80) c.consoleMsgs.pop();
          }
        } else if (method === 'Log.entryAdded') {
          const ent = p.entry as { level?: string; text?: string } | undefined;
          const text = (ent?.text ?? '').slice(0, 400);
          if (
            ent?.level === 'error' ||
            /refus|denied|blocked|insecure|decrypt|m3u8|frame/i.test(text)
          ) {
            c.consoleMsgs.push('log:' + (ent?.level ?? '') + ' ' + text);
            if (c.consoleMsgs.length > 80) c.consoleMsgs.pop();
          }
        }
      }
    );

    const capture = async (): Promise<Buffer | null> => {
      try {
        const res = (await withTimeout(
          wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }),
          8000,
          'captureScreenshot'
        )) as { data?: unknown };
        const data = res && typeof res.data === 'string' ? Buffer.from(res.data, 'base64') : null;
        if (data && data.length > 24) return data;
        errors.push('screenshot failed: empty CDP response');
        return null;
      } catch (e) {
        errors.push('screenshot failed: ' + (e instanceof Error ? e.message : String(e)));
        return null;
      }
    };

    const variants: { id: string; label: string; page: string; ua: string; emulated?: boolean }[] = [
      { id: 'A-top', label: 'top-level load, no iframe (iPhone UA)', page: opts.url, ua: IPHONE_UA },
      {
        id: 'B-sandbox-noref',
        label: 'http parent, no-referrer, sandbox — the phone repro',
        page: base + '/p',
        ua: IPHONE_UA
      },
      {
        id: 'C-plain-noref',
        label: 'http parent, no-referrer, no sandbox',
        page: base + '/c',
        ua: IPHONE_UA
      },
      {
        id: 'D-sandbox-strict',
        label: 'http parent, strict-origin-when-cross-origin, sandbox',
        page: base + '/d',
        ua: IPHONE_UA
      },
      {
        id: 'E-file-parent',
        label: 'file:// parent, no sandbox (desktop-origin control)',
        page: 'file://' + filePage,
        ua: IPHONE_UA
      },
      {
        id: 'F-desktop-ua',
        label: 'http parent, no-referrer, no sandbox, desktop UA',
        page: base + '/c',
        ua: DESKTOP_UA
      },
      {
        id: 'G-noemu',
        label: 'http parent, no-referrer, sandbox, NO device emulation (emulation factor)',
        page: base + '/p',
        ua: IPHONE_UA,
        emulated: false
      }
    ];
    let emulated = true;

    for (const v of variants) {
      if (rendererGone) {
        errors.push(v.id + ': renderer process gone — aborting probe');
        break;
      }
      log.info('embed-probe', 'variant', { id: v.id });
      wc.session.setUserAgent(v.ua);
      const wantEmulated = v.emulated !== false;
      if (wantEmulated !== emulated) {
        try {
          if (wantEmulated) {
            wc.enableDeviceEmulation({
              screenPosition: 'mobile',
              screenSize: { width: 390, height: 844 },
              viewPosition: { x: 0, y: 0 },
              deviceScaleFactor: 3,
              viewSize: { width: 390, height: 844 },
              scale: 1
            });
          } else {
            await wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
          }
          emulated = wantEmulated;
        } catch (e) {
          errors.push(v.id + ' emulation toggle: ' + (e instanceof Error ? e.message : String(e)));
        }
      }
      cur = {
        variant: v.id,
        ctxs: [],
        reqs: new Map(),
        frames: [],
        consoleMsgs: [],
        failures: [],
        finishedIds: new Set(),
        navHeaders: null,
        firstReqId: null,
        navDoc: null,
        navDocCaptured: false
      };
      const vr: VariantResult = {
        variant: v.id,
        label: v.label,
        url: v.page,
        top: null,
        contexts: [],
        hostRequests: [],
        frames: [],
        consoleMsgs: [],
        failures: [],
        navFinished: null,
        navHeaders: null,
        firstDoc: null,
        shot: null,
        errors: []
      };
      try {
        await withTimeout(wc.loadURL(v.page), 20000, 'loadURL ' + v.id);
      } catch (e) {
        vr.errors.push('loadURL: ' + (e instanceof Error ? e.message : String(e)));
      }
      await sleep(SETTLE_MS); // player decrypts (token fetch + PBKDF2/AES) and starts the video
      try {
        vr.top = (await withTimeout(
          wc.executeJavaScript('({ sec: window.isSecureContext, href: location.href.slice(0, 200) })'),
          8000,
          'top eval ' + v.id
        )) as { sec: boolean; href: string };
      } catch (e) {
        vr.errors.push('top eval: ' + (e instanceof Error ? e.message : String(e)));
      }
      for (const id of cur.ctxs.slice()) {
        try {
          const res = (await withTimeout(
            wc.debugger.sendCommand('Runtime.evaluate', {
              expression: CTX_PROBE,
              contextId: id,
              returnByValue: true,
              awaitPromise: true
            }),
            8000,
            'Runtime.evaluate ctx ' + id
          )) as { result?: { value?: unknown } };
          const val = res?.result?.value as CtxResult | null;
          if (val && typeof val === 'object' && typeof val.href === 'string') {
            vr.contexts.push(val);
          }
        } catch {
          /* context went away mid-eval (navigation); skip */
        }
      }
      // What document did the initial navigation actually receive? (the
      // iframe's first response body — challenge page vs real player page).
      // Prefer the body captured on responseReceived: after the frame
      // detaches the resource is evicted and the late fetch fails.
      if (cur.navDoc) {
        vr.firstDoc = cur.navDoc;
      } else if (cur.firstReqId) {
        try {
          const body = (await withTimeout(
            wc.debugger.sendCommand('Network.getResponseBody', {
              requestId: cur.firstReqId
            }),
            8000,
            'getResponseBody ' + v.id
          )) as { body?: string; base64Encoded?: boolean };
          const text: string = body && typeof body.body === 'string' ? body.body : '';
          const markers: string[] = [];
          for (const m of [
            'challenge-platform',
            'cf-chl',
            'obfuscated_crypto_data',
            'artplayer',
            'decryption-content',
            'Just a moment',
            'Attention Required'
          ]) {
            if (text.includes(m)) markers.push(m);
          }
          const initReq = [...cur.reqs.values()][0];
          vr.firstDoc = {
            ct: initReq ? initReq.ct : null,
            len: text.length,
            head: text.slice(0, 300).replace(/\s+/g, ' '),
            markers
          };
        } catch (e) {
          vr.errors.push('firstDoc: ' + (e instanceof Error ? e.message : String(e)));
        }
      }
      vr.failures = cur.failures.slice(0, 20);
      vr.navFinished = cur.firstReqId ? cur.finishedIds.has(cur.firstReqId) : null;
      vr.navHeaders = cur.navHeaders;
      const img = await capture();
      if (img) {
        const p = path.join(shotDir, 'bug11-' + v.id + '.png');
        fs.writeFileSync(p, img);
        vr.shot = p;
        screenshots.push(p);
      }
      vr.frames = cur.frames.slice(0, 40);
      vr.consoleMsgs = cur.consoleMsgs.slice(0, 60);
      vr.hostRequests = [...cur.reqs.values()].slice(0, 80);
      result.variants.push(vr);
      await sleep(300);
    }
    result.ok = errors.length === 0;
  } catch (e) {
    errors.push('driver: ' + (e instanceof Error ? e.message : String(e)));
    result.ok = false;
  } finally {
    // Write the result FIRST: the launcher only needs the JSON.
    try {
      fs.writeFileSync(opts.out, JSON.stringify(result, null, 2));
    } catch (e) {
      log.error('embed-probe', 'failed to write result', {
        error: e instanceof Error ? e.message : String(e)
      });
    }
    log.info('embed-probe', 'done', { ok: result.ok, variants: result.variants.length });
    try {
      if (win && !win.isDestroyed()) win.destroy();
    } catch {
      /* ignore */
    }
    if (pageServer) {
      try {
        pageServer.closeAllConnections?.();
        pageServer.close();
      } catch {
        /* ignore */
      }
    }
    setTimeout(() => {
      app.quit();
    }, 300);
  }
}
