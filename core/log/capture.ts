/**
 * Main-process capture hooks. No electron imports here so the
 * functions are unit-testable; electron objects are injected.
 */
import type { Logger } from './logger';

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** process-level hooks: uncaughtException + unhandledRejection. */
export function installProcessHooks(log: Logger): void {
  process.on('uncaughtException', (err: unknown) => {
    log.error('main', `uncaught exception: ${errText(err)}`, {
      stack: err instanceof Error ? err.stack : undefined
    });
  });
  process.on('unhandledRejection', (reason: unknown) => {
    const r = reason instanceof Error ? reason : new Error(String(reason));
    log.error('main', `unhandled rejection: ${r.message}`, {
      stack: r.stack
    });
  });
}

/** Minimal app surface (electron `app` satisfies this). */
export interface AppLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

/** Electron app-level crash hooks: renderer/child process gone. */
export function installAppHooks(log: Logger, app: AppLike): void {
  app.on('render-process-gone', (e: unknown, details: unknown) => {
    const d = (details ?? {}) as Record<string, unknown>;
    log.error('main', 'render process gone', {
      status: d.status,
      reason: d.reason,
      exitCode: d.exitCode
    });
  });
  app.on('child-process-gone', (e: unknown, details: unknown) => {
    const d = (details ?? {}) as Record<string, unknown>;
    log.error('main', 'child process gone', {
      type: d.type,
      reason: d.reason,
      exitCode: d.exitCode
    });
  });
}

/** Minimal webContents surface. */
export interface WebContentsLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

/** Log window load failures for one window. */
export function watchWindowLoad(log: Logger, wc: WebContentsLike): void {
  wc.on(
    'did-fail-load',
    (_e: unknown, code: unknown, desc: unknown, url: unknown, isMainFrame?: unknown) => {
      log.error('main', `window load failed (${String(code)} ${String(desc)})`, {
        url: String(url ?? ''),
        isMainFrame
      });
    }
  );
}
