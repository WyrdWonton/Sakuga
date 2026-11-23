/**
 * Per-extension rolling call stats, read by the Diagnostics
 * page, the report generator, and the source-health UI.
 * Pure module: no electron, no IO.
 */
import type { HealthLevel, SourceHealth } from '../../shared/extension-api';

export interface ExtensionStats {
  calls: number;
  errors: number;
  /** Average ms per call (0 when there are no calls yet). */
  avgMs: number;
  lastError: string | null;
  lastErrorAt: string | null;
  lastSuccessAt: string | null;
  /** Outcomes of the last HEALTH_WINDOW calls, oldest first. */
  recent: boolean[];
}

interface Accumulator {
  calls: number;
  errors: number;
  totalMs: number;
  lastError: string | null;
  lastErrorAt: string | null;
  lastSuccessAt: string | null;
  recent: boolean[];
}

/** How many recent calls the health classifier looks at. */
export const HEALTH_WINDOW = 20;

const DAY_MS = 24 * 60 * 60 * 1000;

const acc = new Map<string, Accumulator>();

function getAcc(id: string): Accumulator {
  let a = acc.get(id);
  if (!a) {
    a = {
      calls: 0,
      errors: 0,
      totalMs: 0,
      lastError: null,
      lastErrorAt: null,
      lastSuccessAt: null,
      recent: []
    };
    acc.set(id, a);
  }
  return a;
}

/** Record one extension method call. `errorText` is used when ok=false. */
export function recordExtensionCall(
  id: string,
  method: string,
  ms: number,
  ok: boolean,
  errorText?: string
): void {
  const a = getAcc(id);
  a.calls += 1;
  a.totalMs += ms;
  a.recent.push(ok);
  if (a.recent.length > HEALTH_WINDOW) a.recent.shift();
  if (ok) {
    a.lastSuccessAt = new Date().toISOString();
  } else {
    a.errors += 1;
    a.lastError = (errorText ?? `${method} failed`).slice(0, 500);
    a.lastErrorAt = new Date().toISOString();
  }
}

/**
 * Pure health classifier: gray without any calls; red when
 * fewer than half of the recent calls succeeded or there was no success in
 * the last 24 hours; green at 90%+ success; yellow in between.
 */
export function classifySourceHealth(
  recent: readonly boolean[],
  lastSuccessAt: string | null,
  nowMs: number
): HealthLevel {
  if (recent.length === 0) return 'gray';
  const okCount = recent.reduce((n, ok) => (ok ? n + 1 : n), 0);
  const rate = okCount / recent.length;
  if (rate < 0.5) return 'red';
  if (lastSuccessAt === null) return 'red';
  const last = Date.parse(lastSuccessAt);
  if (!Number.isFinite(last) || nowMs - last > DAY_MS) return 'red';
  if (rate >= 0.9) return 'green';
  return 'yellow';
}

export function extensionStats(): Record<string, ExtensionStats> {
  const out: Record<string, ExtensionStats> = {};
  for (const [id, a] of acc) {
    out[id] = {
      calls: a.calls,
      errors: a.errors,
      avgMs: a.calls > 0 ? Math.round(a.totalMs / a.calls) : 0,
      lastError: a.lastError,
      lastErrorAt: a.lastErrorAt,
      lastSuccessAt: a.lastSuccessAt,
      recent: [...a.recent]
    };
  }
  return out;
}

/** Health per extension id for the UI. */
export function sourceHealthReport(
  nowMs: number = Date.now()
): Record<string, SourceHealth> {
  const out: Record<string, SourceHealth> = {};
  for (const [id, a] of acc) {
    const okCount = a.recent.reduce((n, ok) => (ok ? n + 1 : n), 0);
    out[id] = {
      status: classifySourceHealth(a.recent, a.lastSuccessAt, nowMs),
      calls: a.calls,
      successRate:
        a.recent.length > 0
          ? Math.round((okCount / a.recent.length) * 100) / 100
          : null,
      avgMs: a.calls > 0 ? Math.round(a.totalMs / a.calls) : 0,
      lastSuccessAt: a.lastSuccessAt,
      lastError: a.lastError,
      lastErrorAt: a.lastErrorAt
    };
  }
  return out;
}

export function resetExtensionStats(): void {
  acc.clear();
}
