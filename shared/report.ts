/**
 * Report generator. Pure function: given the environment
 * snapshot, network check results, log entries and playback sessions it
 * produces ONE Markdown report string. No I/O, no Electron, no DOM, so it
 * runs in the renderer page, in main, and in node tests.
 *
 * Secrets: settings arrive already masked by the main process
 * (maskSettings) and log lines pass through the logger's
 * redaction before they are stored, so a Client ID or token
 * never reaches this module's input. The `redact` option (default ON)
 * additionally hides file paths and the user name from the output.
 *
 * Size: hard cap of 200 KB (REPORT_CAP_BYTES). The log tail shrinks first
 * (oldest lines dropped); only if the report is still over the cap is it
 * hard-cut with a truncation note.
 */
import type { EnvSnapshot, NetworkCheckResult } from './diagnostics';
import type { LogEntry, LogLevel } from './log';

export interface ReportSessionEvent {
  t: number;
  kind: string;
  detail?: string;
}

/** Structurally compatible with PlaybackSession in ui/playback-trace.ts. */
export interface ReportSession {
  startedAt: string;
  sourceId: string;
  animeId: string;
  episodeId: string;
  serverId: string | null;
  streamType: 'hls' | 'mp4' | 'embed' | null;
  events: ReportSessionEvent[];
  ended: boolean;
}

/**
 * Data for the report's "Protection" section. Hostnames only —
 * never full URLs with query strings.
 */
export interface ProtectionReportData {
  settings: {
    blockAdsInEmbeds: boolean;
    blockEmbedPopups: boolean;
    embedProtectionLevel: string;
    clearEmbedStorageOnExit: boolean;
    customFilterRulesChars: number;
    protectionOffSites: string[];
  };
  adblock: {
    ready: boolean;
    source: string;
    lists: number;
    lastUpdated: number | null;
    ruleCount: number;
    sessionBlocked: number;
    allTimeBlocked: number;
  } | null;
  guard: {
    counters: Record<string, number>;
    events: Array<{ kind: string; host: string }>;
  } | null;
}

export interface ReportInput {
  env: EnvSnapshot;
  checks: NetworkCheckResult[] | null;
  logs: LogEntry[];
  sessions: ReportSession[];
  /** Protection settings, list status, counters. */
  protection?: ProtectionReportData | null;
}

export interface ReportOptions {
  /** Redact file paths and user name (spec default: ON). */
  redact?: boolean;
}

/** Hard size cap for the generated report, in bytes. */
export const REPORT_CAP_BYTES = 200 * 1024;

export const LOG_TAIL_LIMIT = 200;
export const ERROR_GROUP_LIMIT = 30;
export const SESSION_LIMIT = 5;
export const PROTECTION_EVENT_LIMIT = 20;

const TRUNCATION_NOTE = '\n[report truncated to 200 KB]';

/**
 * File-path patterns. POSIX paths only when rooted at a directory that
 * plausibly holds user files, so URL paths like /v4/seasons/now are left
 * alone. Windows drive paths match any shape after the drive letter.
 */
const POSIX_PATH_RE =
  /(?:\/(?:home|Users|var|tmp|opt|srv|mnt|media|run|data|root|etc|app)\b)(?:\/[\w.@+~-]+)+/g;
const WIN_PATH_RE = /[A-Za-z]:(?:\\[^\\/:*?"<>|\r\n]+)+/g;

/** Best-effort user name from the data dir path (first home segment). */
export function userNameFromDataDir(path: string): string | null {
  const m =
    /(?:^|\/)home\/([^\/]+)/.exec(path) ??
    /(?:^|\/)Users\/([^\/\\]+)/.exec(path) ??
    /\\Users\\([^\\]+)/i.exec(path);
  return m && m[1] ? m[1] : null;
}

export function redactPathsAndUser(text: string, user: string | null): string {
  let out = text.replace(WIN_PATH_RE, '[PATH]').replace(POSIX_PATH_RE, '[PATH]');
  if (user) out = out.split(user).join('[USER]');
  return out;
}

export interface ErrorGroup {
  level: LogLevel;
  message: string;
  count: number;
  last: string;
}

/** warn+error entries grouped by message, newest group first, capped. */
export function groupErrors(logs: LogEntry[]): ErrorGroup[] {
  const map = new Map<string, { count: number; last: string; level: LogLevel }>();
  for (const e of logs) {
    if (e.level !== 'error' && e.level !== 'warn') continue;
    const g = map.get(e.message) ?? { count: 0, last: e.ts, level: e.level };
    g.count += 1;
    if (e.ts >= g.last) {
      g.last = e.ts;
      g.level = e.level;
    }
    map.set(e.message, g);
  }
  return [...map.entries()]
    .map(([message, g]) => ({ message, count: g.count, last: g.last, level: g.level }))
    .sort((a, b) => (a.last < b.last ? 1 : -1))
    .slice(0, ERROR_GROUP_LIMIT);
}

/**
 * Pick the last `limit` log lines, warn/error prioritized: all recent
 * warn/error entries come first, the remaining slots go to the newest
 * other entries. Result is sorted by timestamp ascending.
 */
export function selectLogTail(logs: LogEntry[], limit: number): LogEntry[] {
  const important = logs.filter((l) => l.level === 'warn' || l.level === 'error');
  const rest = logs.filter((l) => l.level !== 'warn' && l.level !== 'error');
  const imp = important.slice(-limit);
  const room = limit - imp.length;
  const picked = room > 0 ? [...imp, ...rest.slice(-room)] : imp;
  return picked.sort((a, b) => (a.ts < b.ts ? -1 : 1));
}

function fmtBytes(n: number | null): string {
  if (n === null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function fmtLogLine(e: LogEntry): string {
  const fields = e.fields ? ' ' + JSON.stringify(e.fields) : '';
  return `${e.ts} [${e.level}] (${e.component}) ${e.message}${fields}`;
}

/**
 * Lines for the "Protection" section: settings in effect, filter
 * list status, counters and the last 20 blocked events (kind + host only).
 */
export function renderProtectionLines(p: ProtectionReportData): string[] {
  const L: string[] = [];
  L.push(`## Protection`);
  L.push(`### Settings in effect`);
  L.push(`- block ads in embeds: ${p.settings.blockAdsInEmbeds ? 'on' : 'off'}`);
  L.push(`- block popups from embeds: ${p.settings.blockEmbedPopups ? 'on' : 'off'}`);
  L.push(`- protection level: ${p.settings.embedProtectionLevel}`);
  L.push(`- clear embed storage on exit: ${p.settings.clearEmbedStorageOnExit ? 'on' : 'off'}`);
  L.push(
    `- custom filter rules: ${
      p.settings.customFilterRulesChars > 0
        ? `set (${p.settings.customFilterRulesChars} chars)`
        : 'none'
    }`
  );
  L.push(
    `- protection off for: ${
      p.settings.protectionOffSites.length ? p.settings.protectionOffSites.join(', ') : 'none'
    }`
  );
  L.push(`### Filter lists`);
  if (p.adblock) {
    L.push(
      `- ${p.adblock.ready ? 'ready' : 'not ready'} (source: ${p.adblock.source}) — ${p.adblock.lists} list(s), ${p.adblock.ruleCount} rule(s)` +
        (p.adblock.lastUpdated
          ? `, last updated ${new Date(p.adblock.lastUpdated).toISOString()}`
          : ', never updated')
    );
  } else {
    L.push(`- not available`);
  }
  L.push(`### Counters`);
  L.push(
    p.guard
      ? `- guard blocked (session): ${
          Object.entries(p.guard.counters)
            .map(([k, n]) => `${k}=${n}`)
            .join(', ') || 'none'
        }`
      : `- guard: not available`
  );
  if (p.adblock) {
    L.push(
      `- ads blocked: ${p.adblock.sessionBlocked} this session / ${p.adblock.allTimeBlocked} all time`
    );
  }
  L.push(`### Last blocked events (${PROTECTION_EVENT_LIMIT})`);
  const evs = p.guard ? p.guard.events.slice(-PROTECTION_EVENT_LIMIT) : [];
  if (!evs.length) L.push(`- none`);
  for (const e of evs) L.push(`- ${e.kind} ${e.host}`);
  return L;
}

export function buildReport(input: ReportInput, opts: ReportOptions = {}): string {
  const redact = opts.redact ?? true;
  const { env, checks, logs, sessions } = input;
  const user = redact ? userNameFromDataDir(env.dataDir.path) : null;
  const R = (s: string): string => (redact ? redactPathsAndUser(s, user) : s);

  const lines: string[] = [];
  lines.push(`# ${env.app.name} report`);
  lines.push(``);
  lines.push(
    `- App: ${env.app.name} ${env.app.version} (Electron ${env.app.electron} / Chromium ${env.app.chrome} / Node ${env.app.node} / V8 ${env.app.v8})`
  );
  lines.push(`- Date: ${new Date().toISOString()}`);
  lines.push(
    `- Redaction: ${redact ? 'file paths and user name redacted' : 'off (paths and user name are included as-is)'}`
  );
  lines.push(``);

  const groups = groupErrors(logs);
  const badExt = env.extensions.filter((x) => x.errors > 0).length;
  lines.push(`## Health`);
  lines.push(`- recent distinct errors/warnings: ${groups.length}`);
  lines.push(`- extensions with errors: ${badExt}`);
  lines.push(
    `- network checks: ${
      checks ? `${checks.filter((c) => c.ok).length} of ${checks.length} ok` : 'not run yet'
    }`
  );
  lines.push(``);

  lines.push(`## Environment`);
  lines.push(
    R(
      `- OS: ${env.os.type} ${env.os.release} (${env.os.arch})${env.os.locale ? `, ${env.os.locale}` : ''}`
    )
  );
  lines.push(`- CPU: ${env.cpu.model} — ${env.cpu.cores} cores`);
  lines.push(`- RAM: ${fmtBytes(env.memory.totalBytes)} total / ${fmtBytes(env.memory.freeBytes)} free`);
  if (env.gpu) {
    lines.push(`- GPU: ${Object.entries(env.gpu.info).map(([k, v]) => `${k}=${v}`).join(', ') || 'n/a'}`);
  }
  if (env.displays.length) {
    lines.push(`- Displays: ${env.displays.map((d) => `${d.width}x${d.height} @${d.scaleFactor}x`).join('; ')}`);
  }
  lines.push(R(`- Data dir: ${env.dataDir.path}`));
  const db = env.dataDir.db;
  if (db) {
    lines.push(`- DB: schema v${db.schemaVersion}, ${db.migrationBackups} migration backup(s)`);
    lines.push(`- DB rows: ${Object.entries(db.rowCount).map(([t, n]) => `${t}=${n}`).join(', ')}`);
  }
  lines.push(
    `- Sizes: database ${fmtBytes(env.dataDir.sizes.database)}, logs ${fmtBytes(env.dataDir.sizes.logs)}, cache ${fmtBytes(env.dataDir.sizes.cache)}, extensions ${fmtBytes(env.dataDir.sizes.extensions)}`
  );
  if (env.startup) {
    lines.push(`- Startup (ms): ${Object.entries(env.startup).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  }
  if (env.envVarNames.length) lines.push(`- SAKUGA_* env vars: ${env.envVarNames.join(', ')}`);
  lines.push(``);

  lines.push(`## Extensions`);
  if (!env.extensions.length) {
    lines.push(`- none registered`);
  } else {
    for (const x of env.extensions) {
      lines.push(
        `- ${x.id} (v${x.version ?? '?'}, ${x.source}, ${x.enabled ? 'enabled' : 'disabled'}, ${x.loaded ? 'loaded' : 'not loaded'}): ${x.calls} calls, ${x.errors} errors, avg ${x.avgMs} ms${x.loadError ? `, load error: ${R(x.loadError)}` : ''}${x.lastError ? `, last error: ${R(x.lastError)}` : ''}`
      );
    }
  }
  lines.push(``);

  lines.push(`## Network checks`);
  if (!checks) {
    lines.push(`- not run yet`);
  } else {
    for (const c of checks) {
      const detail = c.ok
        ? c.count !== undefined
          ? `, ${c.count} result(s)`
          : c.status !== undefined
            ? `, HTTP ${c.status}`
            : ''
        : `, ${R(c.error ?? 'failed')}`;
      lines.push(`- ${c.name}: ${c.ok ? 'ok' : 'FAIL'} (${c.ms} ms)${detail}`);
    }
  }
  lines.push(``);

  lines.push(`## Settings`);
  for (const [k, v] of Object.entries(env.settings)) {
    lines.push(`- ${k}: ${typeof v === 'string' ? R(v) : JSON.stringify(v)}`);
  }
  lines.push(``);

  const prot = input.protection ?? null;
  if (prot) {
    for (const line of renderProtectionLines(prot)) lines.push(R(line));
    lines.push(``);
  }

  lines.push(`## Recent errors (last ${ERROR_GROUP_LIMIT} distinct)`);
  if (!groups.length) lines.push(`- none`);
  for (const g of groups) lines.push(`- [${g.level}] ${R(g.message)} x${g.count} (last ${g.last})`);
  lines.push(``);

  lines.push(`## Playback sessions (last ${SESSION_LIMIT})`);
  const sess = sessions.slice(-SESSION_LIMIT);
  if (!sess.length) {
    lines.push(`- none`);
  }
  for (const s of sess) {
    lines.push(
      `### ${s.startedAt} — ${s.sourceId}/${s.animeId}/${s.episodeId}${s.serverId ? ` (server ${s.serverId})` : ''}${s.streamType ? ` (${s.streamType})` : ''}${s.ended ? '' : ' (still active)'}`
    );
    for (const ev of s.events) lines.push(`- ${ev.t} ms ${ev.kind}${ev.detail ? ` — ${R(ev.detail)}` : ''}`);
    lines.push(``);
  }

  const head = lines.join('\n');
  const tailHeader = `## Log tail (last ${LOG_TAIL_LIMIT}, warn/error prioritized)`;
  const tailLines = selectLogTail(logs, LOG_TAIL_LIMIT).map((e) => R(fmtLogLine(e)));
  let included = tailLines;
  for (;;) {
    const out = `${head}\n${tailHeader}\n${included.join('\n')}\n`;
    if (out.length <= REPORT_CAP_BYTES || included.length === 0) break;
    included = included.slice(1); // drop the oldest line
  }
  let out = `${head}\n${tailHeader}\n${included.join('\n')}\n`;
  if (out.length > REPORT_CAP_BYTES) {
    out = out.slice(0, Math.max(0, REPORT_CAP_BYTES - TRUNCATION_NOTE.length)) + TRUNCATION_NOTE;
  }
  return out;
}
