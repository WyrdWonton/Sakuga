/**
 * Embedded player protection.
 *
 * Installed once from core/main.ts (installEmbedGuard) and applied to every
 * webContents via app.on('web-contents-created').
 *
 * Policy:
 * - window.open / target=_blank: always denied (kind `popup`).
 * - Top-frame navigation away from the app's own page: denied
 *   (kind `top-navigation`).
 * - Any navigation to a non-http(s) scheme (intent:, magnet:, mailto:,
 *   javascript:, data:, file:, ...): denied (kind `scheme`).
 * - Ordinary http(s) navigation inside the embed iframe itself: allowed
 *   (players redirect between their own hosts).
 * - Web downloads: always cancelled (kind `download`).
 * - Permissions: denied except `fullscreen` (kind `permission`).
 *
 * Every block is counted per kind, the last 50 events are kept in memory, an
 * `embed:blocked` {kind, host} IPC event is sent to the renderer, and the
 * stats are exposed over the `embed:guard:stats` IPC and via
 * getGuardStats() for the test driver.
 *
 * The pure decision functions (classifyScheme, describeHost,
 * isAllowedNavigation) are unit tested in tests/embed-guard.test.ts. The
 * module must stay importable from plain Node (the electron values are only
 * used inside installEmbedGuard), which the tests rely on.
 */
import { ipcMain } from 'electron';
import type { App, WebContents, Session } from 'electron';
import { emitEvent } from './events';

export type GuardKind = 'popup' | 'top-navigation' | 'scheme' | 'download' | 'permission';

export interface GuardEvent {
  kind: GuardKind;
  host: string;
  ts: number;
}

export interface GuardStats {
  counters: Record<GuardKind, number>;
  events: GuardEvent[];
}

/** Minimal logger surface the guard needs (component first). */
export interface GuardLogger {
  warn(component: string, message: string, fields?: Record<string, unknown>): void;
  debug(component: string, message: string, fields?: Record<string, unknown>): void;
}

export interface NavContext {
  /** True when the navigation targets the webContents' main (top) frame. */
  isMainFrame: boolean;
  /** URL of the app's own page (the main frame's load URL). '' = unknown. */
  appUrl: string;
  /** True for window.open / target=_blank requests. */
  fromWindowOpen?: boolean;
}

export type NavDecision =
  | { allow: true }
  | { allow: false; kind: 'popup' | 'top-navigation' | 'scheme'; host: string };

const MAX_EVENTS = 50;

function emptyCounters(): Record<GuardKind, number> {
  return { popup: 0, 'top-navigation': 0, scheme: 0, download: 0, permission: 0 };
}

let counters: Record<GuardKind, number> = emptyCounters();
let events: GuardEvent[] = [];

function record(kind: GuardKind, host: string): void {
  counters[kind] += 1;
  events.push({ kind, host, ts: Date.now() });
  if (events.length > MAX_EVENTS) events.shift();
}

/** Snapshot of the counters and the last 50 blocked events. */
export function getGuardStats(): GuardStats {
  return { counters: { ...counters }, events: events.slice() };
}

/** Reset counters and events (fresh process per run; kept for testability). */
export function resetGuardStats(): void {
  counters = emptyCounters();
  events = [];
}

/** Lowercased URL scheme ('http', 'magnet', 'javascript', ...) or 'invalid'. */
export function classifyScheme(url: string): string {
  try {
    return new URL(url).protocol.replace(/:$/, '').toLowerCase();
  } catch {
    return 'invalid';
  }
}

/** Lowercased hostname ('' for schemes without a host) or 'invalid'. */
export function describeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return 'invalid';
  }
}

function samePage(a: string, b: string): boolean {
  let ua: URL;
  let ub: URL;
  try {
    ua = new URL(a);
    ub = new URL(b);
  } catch {
    return false;
  }
  return ua.origin === ub.origin && ua.pathname === ub.pathname;
}

/**
 * Decide whether a navigation is allowed.
 * Precedence: scheme check first (a window.open to magnet: is `scheme`,
 * not `popup`), then window-open, then top-frame.
 */
export function isAllowedNavigation(url: string, ctx: NavContext): NavDecision {
  const scheme = classifyScheme(url);
  const host = describeHost(url);
  // The top frame may always (re)load the app's own page — in production
  // that is a file: URL, so this check precedes the scheme check.
  if (ctx.isMainFrame && ctx.appUrl && samePage(url, ctx.appUrl)) {
    return { allow: true };
  }
  if (scheme !== 'http' && scheme !== 'https') {
    return { allow: false, kind: 'scheme', host };
  }
  if (ctx.fromWindowOpen) {
    return { allow: false, kind: 'popup', host };
  }
  if (ctx.isMainFrame) {
    return { allow: false, kind: 'top-navigation', host };
  }
  return { allow: true };
}

let installed = false;
let notifyWc: WebContents | null = null;
const hookedSessions = new Set<Session>();

/**
 * Install the guard. Must be called before the first window is created.
 * The ipcMain handler for `embed:guard:stats` is registered here.
 */
export interface EmbedGuardOptions {
  /**
   * Step 1d: when it returns false, popup and top-navigation blocks from
   * embedded players are lifted. Scheme, download, and permission blocks
   * are ALWAYS on and never lift.
   */
  popupBlockEnabled?: () => boolean;
}

/**
 * True when a blocked navigation is allowed anyway because the user lifted
 * popup/redirect blocking in Settings or the host is in the
 * per-site "protection off" list. Scheme/download/permission
 * blocks never lift. Pure — unit tested.
 */
export function isLifted(
  d: NavDecision,
  popupEnabled: boolean,
  hostExempt: boolean
): boolean {
  return (
    !d.allow &&
    (d.kind === 'popup' || d.kind === 'top-navigation') &&
    (!popupEnabled || hostExempt)
  );
}

/**
 * True when `host` equals an exempted host or is one of its subdomains.
 * Pure — unit tested.
 */
export function hostIsExempt(host: string, exempt: Set<string>): boolean {
  for (const h of exempt) {
    if (host === h || host.endsWith('.' + h)) return true;
  }
  return false;
}

/** Per-site "protection off" hosts. */
let exemptHosts = new Set<string>();

export function setGuardExemptHosts(hosts: string[]): void {
  exemptHosts = new Set(
    hosts.map((h) => h.trim().toLowerCase()).filter(Boolean)
  );
}

/** Snapshot of the per-site "protection off" hosts. */
export function getGuardExemptHosts(): string[] {
  return [...exemptHosts];
}

export function installEmbedGuard(
  appArg: App,
  logger: GuardLogger,
  opts: EmbedGuardOptions = {}
): void {
  if (installed) return;
  installed = true;
  const popupBlock = opts.popupBlockEnabled ?? (() => true);
  appArg.on('web-contents-created', (_e, contents) => {
    attachGuard(contents, logger, popupBlock);
  });
  ipcMain.handle('embed:guard:stats', () => getGuardStats());
}

function attachGuard(
  contents: WebContents,
  logger: GuardLogger,
  popupBlock: () => boolean
): void {
  if (!notifyWc) notifyWc = contents;
  let appUrl = '';
  contents.on('did-finish-load', () => {
    if (!appUrl) appUrl = contents.getURL();
  });

  const lifted = (d: NavDecision): boolean =>
    d.allow
      ? false
      : isLifted(d, popupBlock(), hostIsExempt(d.host, exemptHosts));

  const block = (kind: GuardKind, host: string, target: WebContents): void => {
    record(kind, host);
    if (!target.isDestroyed()) {
      emitEvent('embed:blocked', { kind, host });
    }
    logger.warn('embed-guard', 'blocked ' + kind, { host });
  };

  contents.setWindowOpenHandler((details) => {
    const decision = isAllowedNavigation(details.url, {
      isMainFrame: false,
      appUrl,
      fromWindowOpen: true
    });
    if (!decision.allow) {
      if (lifted(decision)) return { action: 'allow' };
      block(decision.kind, decision.host, contents);
    }
    return { action: 'deny' };
  });

  // Main-frame navigations fire BOTH will-navigate and will-frame-navigate
  // (isMainFrame true) on Electron 44 — handle the main frame here only, so
  // each navigation is counted once.
  contents.on('will-navigate', (details) => {
    if (!details.isMainFrame) return;
    const decision = isAllowedNavigation(details.url, {
      isMainFrame: true,
      appUrl: appUrl || contents.getURL()
    });
    if (!decision.allow && !lifted(decision)) {
      details.preventDefault();
      block(decision.kind, decision.host, contents);
    }
  });

  contents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) return; // main frame: handled by will-navigate
    const decision = isAllowedNavigation(details.url, {
      isMainFrame: false,
      appUrl
    });
    if (!decision.allow && !lifted(decision)) {
      details.preventDefault();
      block(decision.kind, decision.host, contents);
    }
  });

  contents.on('will-redirect', (details) => {
    const decision = isAllowedNavigation(details.url, {
      isMainFrame: details.isMainFrame,
      appUrl: appUrl || contents.getURL()
    });
    if (!decision.allow && !lifted(decision)) {
      details.preventDefault();
      block(decision.kind, decision.host, contents);
    }
  });

  // Session-level hooks (downloads, permissions) are shared by every
  // webContents on the session — attach once per session.
  const session = contents.session;
  if (!hookedSessions.has(session)) {
    hookedSessions.add(session);
    session.on('will-download', (_e, item) => {
      const host = describeHost(item.getURL());
      if (notifyWc && !notifyWc.isDestroyed()) {
        emitEvent('embed:blocked', { kind: 'download', host });
      }
      record('download', host);
      logger.warn('embed-guard', 'blocked download', { host });
      item.cancel();
    });
    session.setPermissionRequestHandler((_wc, permission, callback) => {
      if (permission === 'fullscreen') {
        callback(true);
        return;
      }
      record('permission', permission);
      logger.warn('embed-guard', 'denied permission', { permission });
      callback(false);
    });
    session.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');
  }
}
