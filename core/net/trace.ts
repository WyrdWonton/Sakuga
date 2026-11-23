/**
 * Main-process network request logging.
 * The logger is injected once at startup; until then (and in unit
 * tests) logHttp is a no-op so callers stay dependency-free.
 */
import type { Logger } from '../log/logger';

let log: Logger | null = null;

export function setNetLogger(l: Logger): void {
  log = l;
}

export interface NetLogFields {
  method: string;
  url: string;
  status?: number;
  ms: number;
  bytes?: number;
  failure?: string;
  /** Extra structured fields (cacheHit, retry, rateLimitWaitMs, ...). */
  extra?: Record<string, unknown>;
}

/**
 * Log one HTTP request: method, host, path with redacted query, status,
 * duration, bytes and failure reason. 4xx/5xx and failures are warnings/
 * errors; everything else is debug (cheap, filtered by minLevel).
 */
export function logHttp(opts: NetLogFields): void {
  if (!log) return;
  let host = '';
  let path = '';
  try {
    const u = new URL(opts.url);
    host = u.host;
    path = u.pathname + (u.search ? log.redactText(u.search) : '');
  } catch {
    // Keep empty host/path; the message below still carries the URL.
  }
  const fields: Record<string, unknown> = {
    method: opts.method,
    host,
    path,
    status: opts.status ?? null,
    ms: opts.ms
  };
  if (opts.bytes !== undefined) fields.bytes = opts.bytes;
  for (const [k, v] of Object.entries(opts.extra ?? {})) fields[k] = v;
  const base = `http ${opts.method} ${host}${path}`;
  if (opts.failure) {
    log.error('net', `${base} failed: ${opts.failure}`, fields);
  } else if (opts.status !== undefined && opts.status >= 400) {
    log.warn('net', `${base} -> ${opts.status} (${opts.ms} ms)`, fields);
  } else {
    log.debug('net', `${base} -> ${opts.status ?? '?'} (${opts.ms} ms)`, fields);
  }
}
