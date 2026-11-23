/**
 * Renderer error capture: forwards window errors, unhandled
 * rejections and console.warn/error calls to the main-process logger
 * through the (rate-limited) window.sakuga.log bridge.
 */
interface LogApi {
  log(
    level: 'error' | 'warn',
    component: string,
    message: string,
    fields?: Record<string, unknown>
  ): void;
}

function fmtConsole(args: unknown[]): string {
  const parts = args.map((a) => {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.stack ?? a.message;
    try {
      return JSON.stringify(a);
    } catch {
      return String(a);
    }
  });
  const s = parts.join(' ');
  return s.length > 2000 ? s.slice(0, 2000) + '…' : s;
}

export function installRendererLogCapture(api: LogApi): void {
  window.addEventListener('error', (e: ErrorEvent) => {
    api.log(
      'error',
      'ui',
      `${e.message} (${e.filename || 'unknown'}:${e.lineno}:${e.colno})`,
      {
        filename: e.filename ?? null,
        line: e.lineno ?? null,
        column: e.colno ?? null
      }
    );
  });
  window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
    e.preventDefault(); // handled here; suppress the default console output
    const reason = e.reason;
    api.log(
      'error',
      'ui',
      `unhandled rejection: ${
        reason instanceof Error ? reason.message : String(reason)
      }`,
      { stack: reason instanceof Error ? reason.stack : undefined }
    );
  });
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  console.error = (...args: unknown[]): void => {
    origError(...args);
    api.log('error', 'ui', fmtConsole(args));
  };
  console.warn = (...args: unknown[]): void => {
    origWarn(...args);
    api.log('warn', 'ui', fmtConsole(args));
  };
}
