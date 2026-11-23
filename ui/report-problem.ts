/**
 * "Report a problem". Tiny bridge between the error states
 * (player error panel / failed streams, Browse rows, Library) and the
 * diagnostics page, plus the copy-ready bug report builder.
 *
 * reportProblem() records which episode's session should be preselected
 * (when the caller knows it) and navigates to #/diagnostics. The
 * diagnostics page consumes the request via takeRequestedSession().
 */
import { recentSessions, type PlaybackSession } from './playback-trace';
import {
  fmtLogLine,
  groupErrors,
  redactPathsAndUser,
  selectLogTail,
  userNameFromDataDir
} from '../shared/report';
import type { EnvSnapshot } from '../shared/diagnostics';
import type { LogEntry } from '../shared/log';

let requested: string | null = null;

export function sessionKey(sourceId: string, animeId: string, episodeId: string): string {
  return `${sourceId}/${animeId}/${episodeId}`;
}

/**
 * Open Diagnostics. With all three ids, that episode's session is
 * preselected; without them (Browse/Library error states) the page still
 * opens with the "Copy bug report" button available.
 */
export function reportProblem(sourceId?: string, animeId?: string, episodeId?: string): void {
  requested =
    sourceId && animeId && episodeId ? sessionKey(sourceId, animeId, episodeId) : null;
  location.hash = '#/diagnostics';
}

/** Consumed once by the diagnostics page; returns the key or null. */
export function takeRequestedSession(): string | null {
  const k = requested;
  requested = null;
  return k;
}

export function findSession(
  sourceId: string,
  animeId: string,
  episodeId: string
): PlaybackSession | null {
  const key = sessionKey(sourceId, animeId, episodeId);
  return (
    recentSessions().find(
      (s) => `${s.sourceId}/${s.animeId}/${s.episodeId}` === key
    ) ?? null
  );
}

/** Ghost button for error states; no ids = no session preselection. */
export function reportProblemButton(
  sourceId?: string,
  animeId?: string,
  episodeId?: string
): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = 'btn-ghost report-problem-btn';
  b.textContent = 'Report a problem';
  b.addEventListener('click', () => reportProblem(sourceId, animeId, episodeId));
  return b;
}

/**
 * Copy-ready bug report: fill-in template headings followed by a redacted
 * excerpt — environment summary, the selected session's timeline, the
 * last 10 distinct errors, and the last 100 log lines. Redaction is
 * always on here (spec 10i: "all redacted").
 */
export function buildBugReport(
  env: EnvSnapshot,
  logs: LogEntry[],
  session: PlaybackSession | null
): string {
  const user = userNameFromDataDir(env.dataDir.path);
  const red = (s: string): string => redactPathsAndUser(s, user);
  const lines: string[] = [];
  lines.push(`# Sakuga bug report`);
  lines.push(``);
  lines.push(`## What I did (fill in)`);
  lines.push(``);
  lines.push(`## What I expected (fill in)`);
  lines.push(``);
  lines.push(`## What happened (fill in)`);
  lines.push(``);
  lines.push(`## Excerpt (auto-generated, redacted)`);
  lines.push(``);
  lines.push(`### Environment`);
  lines.push(
    `- App: ${env.app.name} ${env.app.version} (Electron ${env.app.electron} / Chromium ${env.app.chrome} / Node ${env.app.node})`
  );
  lines.push(`- OS: ${env.os.type} ${env.os.release} (${env.os.arch})`);
  lines.push(`- Data dir: ${red(env.dataDir.path)}`);
  lines.push(``);
  if (session) {
    lines.push(
      `### Playback session — ${session.sourceId}/${session.animeId}/${session.episodeId} (${session.startedAt})`
    );
    for (const ev of session.events) {
      lines.push(`- ${ev.t} ms ${ev.kind}${ev.detail ? ` — ${red(ev.detail)}` : ''}`);
    }
  } else {
    lines.push(`### Playback session`);
    lines.push(`- none recorded`);
  }
  lines.push(``);
  lines.push(`### Last 10 errors`);
  const groups = groupErrors(logs).slice(0, 10);
  if (!groups.length) lines.push(`- none`);
  for (const g of groups) lines.push(`- [${g.level}] ${red(g.message)} x${g.count} (last ${g.last})`);
  lines.push(``);
  lines.push(`### Last 100 log lines`);
  for (const e of selectLogTail(logs, 100)) lines.push(red(fmtLogLine(e)));
  lines.push(``);
  return lines.join('\n');
}
