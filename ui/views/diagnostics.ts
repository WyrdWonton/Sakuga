/**
 * Diagnostics view. Settings > Diagnostics.
 * Sections: summary health banner, System, App, Protection, Remote access,
 * Extensions
 * table, Network checks (button + last result), Recent errors (grouped,
 * expandable), Playback sessions (select -> timeline), Logs (live viewer with
 * filters, search, tail toggle, load-older, copy line). Actions: copy full
 * report, save report to file, open logs folder, clear logs.
 * The full report generator is replaced/extended by.
 */
import type { EnvSnapshot, NetworkCheckResult } from '../../shared/diagnostics';
import type { LogEntry } from '../../shared/log';
import { collectRendererCapabilities } from '../diagnostics-capabilities';
import { recentSessions, type PlaybackSession } from '../playback-trace';
import { buildReport, type ProtectionReportData } from '../../shared/report';
import { buildBugReport, takeRequestedSession } from '../report-problem';
import { isRemote, managedNote } from '../remote/capabilities';
import { isPhone } from '../mobile-ui';

let lastChecks: NetworkCheckResult[] | null = null;

function el(tag: string, className?: string, text?: string): HTMLElement {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function stateBox(kind: 'loading' | 'empty' | 'error', text: string): HTMLElement {
  return el('p', `diag-state diag-state-${kind}`, text);
}

function fmtBytes(n: number | null): string {
  if (n === null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function section(title: string, body: HTMLElement): HTMLElement {
  const s = el('section', 'diag-section');
  s.appendChild(el('h2', 'diag-title', title));
  s.appendChild(body);
  return s;
}

function checkTable(checks: NetworkCheckResult[]): HTMLElement {
  const table = el('table', 'diag-table');
  const thead = el('thead');
  const hr = el('tr');
  for (const h of ['Name', 'Status', 'Time', 'Result / error']) hr.appendChild(el('th', '', h));
  thead.appendChild(hr);
  table.appendChild(thead);
  const tbody = el('tbody');
  for (const c of checks) {
    const tr = el('tr');
    // Providers are labelled in full ("AniList (default provider)"), sources
    // keep their id. A row that says only `mal` next to `anilist` reads like
    // two spellings of the same thing.
    tr.appendChild(el('td', '', c.label ?? c.name));
    tr.appendChild(el('td', c.ok ? 'diag-ok' : 'diag-bad', c.ok ? 'ok' : 'fail'));
    tr.appendChild(el('td', '', `${c.ms} ms`));
    const base = c.ok
      ? c.count !== undefined
        ? `${c.count} result(s)`
        : `HTTP ${c.status ?? '—'}`
      : (c.error ?? 'failed');
    // The breaker is app behaviour, not provider behaviour, so it is stated
    // separately: the endpoint may answer while we still refuse to call it.
    const breaker =
      typeof c.breakerDownUntil === 'number' && c.breakerDownUntil > Date.now()
        ? ` — app is skipping this provider for another ${Math.ceil(
            (c.breakerDownUntil - Date.now()) / 1000
          )}s`
        : '';
    tr.appendChild(el('td', '', base + breaker));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

function groupErrors(logs: LogEntry[]): Array<{ message: string; count: number; last: string; entry: LogEntry }> {
  const map = new Map<string, { count: number; last: string; entry: LogEntry }>();
  for (const e of logs) {
    if (e.level !== 'error' && e.level !== 'warn') continue;
    const g = map.get(e.message) ?? { count: 0, last: e.ts, entry: e };
    g.count += 1;
    if (e.ts >= g.last) {
      g.last = e.ts;
      g.entry = e;
    }
    map.set(e.message, g);
  }
  return [...map.entries()]
    .map(([message, g]) => ({ message, count: g.count, last: g.last, entry: g.entry }))
    .sort((a, b) => (a.last < b.last ? 1 : -1))
    .slice(0, 50);
}

function fmtLogLine(e: LogEntry): string {
  const fields = e.fields ? ' ' + JSON.stringify(e.fields) : '';
  return `${e.ts} [${e.level}] (${e.component}) ${e.message}${fields}`;
}

export function diagnosticsView(root: HTMLElement): HTMLElement {
  const wrap = el('div', 'diagnostics');
  root.appendChild(wrap);
  let destroyed = false;
  let logTimer: number | null = null;
  // log polling pauses while the document is hidden and
  // backs off from 2 s to 10 s while the visible tail is unchanged.
  let logPollMs = 2000;
  function logSignature(): string {
    return logs.length + ':' + (logs.length ? logs[logs.length - 1].ts : '');
  }
  function scheduleLogPoll(): void {
    if (destroyed) return;
    if (logTimer !== null) window.clearTimeout(logTimer);
    logTimer = window.setTimeout(() => {
      logTimer = null;
      if (destroyed) return;
      void (async () => {
        if (document.visibilityState === 'visible') {
          const before = logSignature();
          await fetchLogs();
          if (!destroyed) {
            logPollMs =
              logSignature() === before ? Math.min(logPollMs * 2, 10000) : 2000;
          }
        }
        scheduleLogPoll();
      })();
    }, logPollMs);
  }
  let snap: EnvSnapshot | null = null;
  let logs: LogEntry[] = [];
  let logCount = 500;
  let levelFilter = 'all';
  let componentFilter = '';
  let search = '';
  let tail = true;
  let redactOn = true;
  let selectedSession: PlaybackSession | null = null;
  let requestedKey: string | null = null;
  let protData: ProtectionReportData | null = null;

  const head = el('div', 'lib-head');
  head.appendChild(el('h1', 'lib-title', 'Diagnostics'));
  wrap.appendChild(head);

  const actions = el('div', 'diag-actions');
  wrap.appendChild(actions);
  const actionState = el('p', 'small lib-status');
  wrap.appendChild(actionState);

  const summary = el('div', 'diag-summary');
  wrap.appendChild(summary);
  const sysBody = el('div', 'diag-body');
  wrap.appendChild(section('System', sysBody));
  const appBody = el('div', 'diag-body');
  wrap.appendChild(section('App', appBody));
  const protBody = el('div', 'diag-body');
  wrap.appendChild(section('Protection', protBody));
  const remoteBody = el('div', 'diag-body');
  wrap.appendChild(section('Remote access', remoteBody));
  const extBody = el('div', 'diag-body');
  wrap.appendChild(section('Extensions', extBody));
  const netBody = el('div', 'diag-body');
  wrap.appendChild(section('Network checks', netBody));
  const errBody = el('div', 'diag-body');
  wrap.appendChild(section('Recent errors', errBody));
  const sessBody = el('div', 'diag-body');
  wrap.appendChild(section('Playback sessions', sessBody));
  const logBody = el('div', 'diag-body');
  wrap.appendChild(section('Logs', logBody));

  const logBox = el('div', 'diag-logbox');
  logBody.appendChild(logBox);
  const logControls = el('div', 'diag-logcontrols');
  logBody.appendChild(logControls);

  function renderSummary(): void {
    summary.innerHTML = '';
    if (!snap) return;
    const groups = groupErrors(logs);
    const badExt = snap.extensions.filter((x) => x.errors > 0).length;
    const netOk = lastChecks ? lastChecks.filter((c) => c.ok).length : null;
    const netTotal = lastChecks ? lastChecks.length : null;
    let level = 'ok';
    let text = 'All systems healthy.';
    if (groups.length > 0 || badExt > 0) {
      level = 'warn';
      text = `Needs attention: ${groups.length} distinct recent error(s), ${badExt} extension(s) with errors.`;
    }
    if (lastChecks && netOk !== null && netTotal !== null && netOk < netTotal) {
      level = 'bad';
      text = `Network problems: ${netTotal - netOk} of ${netTotal} checks failing.`;
    }
    const banner = el('div', `diag-banner diag-banner-${level}`, text);
    summary.appendChild(banner);
  }

  function renderSystem(): void {
    sysBody.innerHTML = '';
    if (!snap) return;
    const caps = collectRendererCapabilities();
    const rows: Array<[string, string]> = [
      ['OS', `${snap.os.type} ${snap.os.release} (${snap.os.arch})${snap.os.locale ? `, ${snap.os.locale}` : ''}`],
      ['CPU', `${snap.cpu.model} — ${snap.cpu.cores} cores`],
      ['RAM', `${fmtBytes(snap.memory.totalBytes)} total / ${fmtBytes(snap.memory.freeBytes)} free`],
      ['GPU', snap.gpu ? Object.entries(snap.gpu.info).map(([k, v]) => `${k}=${v}`).join(', ') || 'n/a' : 'unavailable'],
      ['Displays', snap.displays.map((d) => `${d.width}x${d.height} @${d.scaleFactor}x`).join('; ') || 'n/a'],
      ['MediaSource', caps.mediaSource
        ? Object.entries(caps.mediaSource).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none'
        : 'unsupported'],
      ['Native HLS', String(caps.nativeHls)],
      ['Picture-in-picture', String(caps.pictureInPicture)],
      ['Threads', String(caps.hardwareConcurrency)],
      ['Online', caps.onLine === null ? 'unknown' : String(caps.onLine)]
    ];
    if (isRemote()) {
      // a screenshot of Diagnostics on the phone must
      // settle embed behavior - secure context, effective referrer policy,
      // and the effective remote embed mode (default + per-server overrides).
      rows.push(['Secure context', String(window.isSecureContext)]);
      const refPol =
        (document as unknown as { referrerPolicy?: string }).referrerPolicy ?? '';
      rows.push(['Referrer policy', refPol || 'browser default']);
    }
    const table = el('table', 'diag-table');
    for (const [k, v] of rows) {
      const tr = el('tr');
      tr.appendChild(el('td', 'diag-key', k));
      tr.appendChild(el('td', '', v));
      table.appendChild(tr);
    }
    if (isRemote()) {
      const tr = el('tr');
      tr.appendChild(el('td', 'diag-key', 'Remote embed mode'));
      const modeTd = el('td', '', 'sandboxed (default)');
      tr.appendChild(modeTd);
      table.appendChild(tr);
      void window.sakuga
        .serverProtectionRemoteList()
        .then((rem) => {
          const off = rem.filter((r) => r.level !== 'sandboxed');
          modeTd.textContent =
            off.length === 0
              ? 'sandboxed (all servers)'
              : 'sandboxed, without sandbox: ' +
                off.map((r) => `${r.serverKey} (${r.level})`).join(', ');
        })
        .catch(() => {
          modeTd.textContent = 'sandboxed (default)';
        });
    }
    sysBody.appendChild(table);
  }

  function renderApp(): void {
    appBody.innerHTML = '';
    if (!snap) return;
    const rows: Array<[string, string]> = [
      ['App', `${snap.app.name} ${snap.app.version}`],
      ['Electron / Chromium / Node', `${snap.app.electron} / ${snap.app.chrome} / ${snap.app.node} (V8 ${snap.app.v8})`],
      ['Data dir', snap.dataDir.path],
      ['Database', fmtBytes(snap.dataDir.sizes.database)],
      ['Logs / cache / extensions', `${fmtBytes(snap.dataDir.sizes.logs)} / ${fmtBytes(snap.dataDir.sizes.cache)} / ${fmtBytes(snap.dataDir.sizes.extensions)}`],
      ['DB schema', snap.dataDir.db ? `v${snap.dataDir.db.schemaVersion}, ${snap.dataDir.db.migrationBackups} backup(s)` : 'unknown'],
      ['Table rows', snap.dataDir.db ? Object.entries(snap.dataDir.db.rowCount).map(([t, n]) => `${t}=${n}`).join(', ') : 'unknown'],
      ['Startup (ms)', snap.startup
        ? Object.entries(snap.startup).map(([k, v]) => `${k}=${v}`).join(', ')
        : 'not recorded yet'],
      ['SAKUGA_* env vars', snap.envVarNames.join(', ') || 'none']
    ];
    const table = el('table', 'diag-table');
    for (const [k, v] of rows) {
      const tr = el('tr');
      tr.appendChild(el('td', 'diag-key', k));
      tr.appendChild(el('td', '', v));
      table.appendChild(tr);
    }
    appBody.appendChild(table);
  }

  function renderRemote(): void {
    remoteBody.innerHTML = '';
    if (!snap) return;
    const r = snap.remote;
    if (!r) {
      remoteBody.appendChild(stateBox('empty', 'Remote diagnostics are not available.'));
      return;
    }
    const rows: Array<[string, string]> = [
      ['Enabled', r.enabled ? 'on' : 'off'],
      ['Mode', r.mode],
      ['Port', r.running ? r.port + ' (listening)' : r.port + ' (not running)'],
      ['Listening addresses', r.addresses.length ? r.addresses.join(', ') : 'n/a'],
      ['Connected devices', String(r.deviceCount)],
      ['Proxy', r.proxy.issued + ' issued, ' + r.proxy.served + ' served, ' + r.proxy.failed + ' failed, ' + r.proxy.active + ' active'],
      ['Last error', r.lastError ?? 'none']
    ];
    const table = el('table', 'diag-table');
    for (const [k, v] of rows) {
      const tr = el('tr');
      tr.appendChild(el('td', 'diag-key', k));
      tr.appendChild(el('td', '', v));
      table.appendChild(tr);
    }
    remoteBody.appendChild(table);
    if (r.devices.length) {
      const dlist = el('div', 'diag-protection-events');
      dlist.appendChild(el('p', 'diag-small', 'Paired devices'));
      for (const d of r.devices) {
        dlist.appendChild(el('div', 'diag-protection-event', d.label + (d.lastSeenAt ? ', last seen ' + new Date(d.lastSeenAt).toLocaleString() : '')));
      }
      remoteBody.appendChild(dlist);
    }
    if (r.rejections.length) {
      const rlist = el('div', 'diag-protection-events');
      rlist.appendChild(el('p', 'diag-small', 'Recent rejected requests (addresses masked)'));
      for (const x of r.rejections) {
        rlist.appendChild(el('div', 'diag-protection-event', new Date(x.at).toLocaleString() + ' — ' + x.reason + ' — ' + x.address));
      }
      remoteBody.appendChild(rlist);
    }

    // the connection self-test (same six checks as the Settings
    // button), because this panel is what gets screenshotted into a bug
    // report - it has to answer "is the server broken, or did the request
    // never get here?" without anyone running commands.
    if (r.selftest) {
      const box = el('div', 'diag-protection-events');
      box.appendChild(
        el('p', 'diag-small', 'Connection self-test — ' + new Date(r.selftest.at).toLocaleString())
      );
      for (const c of r.selftest.checks) {
        const line = el(
          'div',
          'diag-protection-event',
          (c.skipped ? '- ' : c.ok ? 'ok  ' : 'XX  ') + c.detail
        );
        box.appendChild(line);
      }
      for (const u of r.selftest.urls) {
        box.appendChild(el('div', 'diag-protection-event', u.label + ': ' + u.url));
      }
      remoteBody.appendChild(box);
    }
  }

  function renderExtensions(): void {
    extBody.innerHTML = '';
    if (!snap) return;
    if (!snap.extensions.length) {
      extBody.appendChild(stateBox('empty', 'No extensions registered.'));
      return;
    }
    const table = el('table', 'diag-table');
    const hr = el('tr');
    for (const h of ['ID', 'Version', 'Source', 'Enabled', 'Loaded', 'Calls', 'Errors', 'Avg ms', 'Last error']) hr.appendChild(el('th', '', h));
    table.appendChild(hr);
    for (const x of snap.extensions) {
      const tr = el('tr');
      tr.appendChild(el('td', '', x.name ?? x.id));
      tr.appendChild(el('td', '', x.version ?? '—'));
      tr.appendChild(el('td', '', x.source));
      tr.appendChild(el('td', '', x.enabled ? 'yes' : 'no'));
      tr.appendChild(el('td', x.loaded ? '' : 'diag-bad', x.loaded ? 'yes' : x.loadError ? `no: ${x.loadError}` : 'no'));
      tr.appendChild(el('td', '', String(x.calls)));
      tr.appendChild(el('td', x.errors > 0 ? 'diag-bad' : '', String(x.errors)));
      tr.appendChild(el('td', '', String(x.avgMs)));
      tr.appendChild(el('td', 'diag-small', x.lastError ?? '—'));
      table.appendChild(tr);
    }
    extBody.appendChild(table);
  }

  function renderNetwork(): void {
    netBody.innerHTML = '';
    const btn = el('button', 'btn-primary', 'Run network checks');
    btn.addEventListener('click', () => void runChecks());
    netBody.appendChild(btn);
    if (!lastChecks) {
      netBody.appendChild(stateBox('empty', 'No checks run yet in this session.'));
      return;
    }
    netBody.appendChild(checkTable(lastChecks));
  }

  async function runChecks(): Promise<void> {
    try {
      lastChecks = await window.sakuga.networkChecks();
      if (destroyed) return;
      renderNetwork();
      renderSummary();
    } catch (e) {
      actionState.textContent = `Checks failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  function renderErrors(): void {
    errBody.innerHTML = '';
    const groups = groupErrors(logs);
    if (!groups.length) {
      errBody.appendChild(stateBox('empty', 'No recent errors.'));
      return;
    }
    for (const g of groups) {
      const item = el('details', 'diag-error');
      const sum = el('summary');
      sum.appendChild(el('span', g.entry.level === 'error' ? 'diag-bad' : 'diag-warn', g.entry.level));
      sum.appendChild(el('span', '', `${g.message} — ${g.count}x, last ${g.last}`));
      item.appendChild(sum);
      const pre = el('pre', 'diag-stack');
      pre.textContent = fmtLogLine(g.entry);
      item.appendChild(pre);
      errBody.appendChild(item);
    }
  }

  function renderSessions(): void {
    sessBody.innerHTML = '';
    const sessions = recentSessions().slice().reverse();
    if (!sessions.length) {
      sessBody.appendChild(stateBox('empty', 'No playback sessions recorded yet.'));
      selectedSession = null;
      return;
    }
    const list = el('div', 'diag-sessions');
    const pick =
      requestedKey !== null
        ? sessions.find((s) => `${s.sourceId}/${s.animeId}/${s.episodeId}` === requestedKey) ??
          sessions[0]
        : sessions[0];
    for (const s of sessions) {
      const btn = el('button', 'diag-session', `${new Date(s.startedAt).toLocaleTimeString()} — ${s.sourceId} / ${s.animeId} / ${s.episodeId}`);
      btn.addEventListener('click', () => {
        list.querySelectorAll('.diag-session').forEach((n) => n.classList.remove('active'));
        btn.classList.add('active');
        selectedSession = s;
        renderTimeline(s);
      });
      if (s === pick) btn.classList.add('active');
      list.appendChild(btn);
    }
    sessBody.appendChild(list);
    selectedSession = pick;
    renderTimeline(pick);
  }

  function renderTimeline(s: PlaybackSession): void {
    const pre = el('pre', 'diag-timeline');
    const lines = s.events.map((ev) => `${ev.t} ms  ${ev.kind}${ev.detail ? ` — ${ev.detail}` : ''}`);
    pre.textContent = lines.join('\n');
    sessBody.appendChild(pre);
  }

  function renderLogs(): void {
    logBox.innerHTML = '';
    const visible = logs.filter((e) => {
      if (levelFilter !== 'all' && e.level !== levelFilter) return false;
      if (componentFilter && e.component !== componentFilter) return false;
      if (search && !(e.message + ' ' + (e.fields ? JSON.stringify(e.fields) : '')).toLowerCase().includes(search)) return false;
      return true;
    });
    for (const e of visible) {
      const line = el('div', 'diag-logline');
      line.appendChild(el('span', `diag-lvl diag-lvl-${e.level}`, e.level));
      line.appendChild(el('span', 'diag-comp', e.component));
      line.appendChild(el('span', 'diag-msg', `${e.ts} ${e.message}${e.fields ? ' ' + JSON.stringify(e.fields) : ''}`));
      const copy = el('button', 'diag-copy', 'copy');
      copy.title = 'Copy line';
      const text = fmtLogLine(e);
      copy.addEventListener('click', () => {
        void navigator.clipboard?.writeText(text);
      });
      line.appendChild(copy);
      logBox.appendChild(line);
    }
    if (!visible.length) logBox.appendChild(stateBox('empty', 'No log lines match.'));
    if (tail && logBox.scrollHeight > logBox.clientHeight) logBox.scrollTop = logBox.scrollHeight;
  }

  function renderLogControls(): void {
    logControls.innerHTML = '';
    const lvl = document.createElement('select');
    for (const [v, l] of [['all', 'All levels'], ['debug', 'debug'], ['info', 'info'], ['warn', 'warn'], ['error', 'error']] as Array<[string, string]>) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      lvl.appendChild(o);
    }
    lvl.value = levelFilter;
    lvl.addEventListener('change', () => {
      levelFilter = lvl.value;
      renderLogs();
    });
    logControls.appendChild(lvl);
    const comp = document.createElement('input');
    comp.className = 'diag-input';
    comp.placeholder = 'component…';
    comp.value = componentFilter;
    comp.addEventListener('input', () => {
      componentFilter = comp.value.trim();
      renderLogs();
    });
    logControls.appendChild(comp);
    const searchEl = document.createElement('input');
    searchEl.className = 'diag-input';
    searchEl.placeholder = 'search…';
    searchEl.value = search;
    searchEl.addEventListener('input', () => {
      search = searchEl.value.trim().toLowerCase();
      renderLogs();
    });
    logControls.appendChild(searchEl);
    const tailBtn = el('button', 'btn-secondary', tail ? 'Tail: on' : 'Tail: off');
    tailBtn.addEventListener('click', () => {
      tail = !tail;
      tailBtn.textContent = tail ? 'Tail: on' : 'Tail: off';
      renderLogs();
    });
    logControls.appendChild(tailBtn);
    const olderBtn = el('button', 'btn-secondary', 'Load older');
    olderBtn.addEventListener('click', () => {
      logCount = Math.min(logCount * 3, 2000);
      void fetchLogs();
    });
    logControls.appendChild(olderBtn);
    logControls.appendChild(el('span', 'diag-small', `${visibleCount()} of ${logs.length} shown`));
  }

  function visibleCount(): number {
    return logs.filter((e) => {
      if (levelFilter !== 'all' && e.level !== levelFilter) return false;
      if (componentFilter && e.component !== componentFilter) return false;
      if (search && !(e.message + ' ' + (e.fields ? JSON.stringify(e.fields) : '')).toLowerCase().includes(search))
        return false;
      return true;
    }).length;
  }

  async function fetchLogs(): Promise<void> {
    try {
      logs = await window.sakuga.diagnosticsLogs(logCount);
      if (destroyed) return;
      renderErrors();
      renderLogs();
    } catch {
      // Retry button instead of a bare red error.
      logBox.querySelector('.diag-state-error')?.remove();
      const box = el('div', 'diag-state diag-state-error');
      box.appendChild(el('span', '', 'Could not load logs.'));
      const retryBtn = el('button', 'btn-secondary', 'Retry');
      retryBtn.addEventListener('click', () => {
        box.remove();
        void fetchLogs();
      });
      box.appendChild(retryBtn);
      logBox.appendChild(box);
    }
  }

  function renderProtection(): void {
    const p = protData;
    if (!p) return;
    protBody.innerHTML = '';
    const rows: Array<[string, string]> = [
      ['Block ads in embeds', p.settings.blockAdsInEmbeds ? 'on' : 'off'],
      ['Block popups from embeds', p.settings.blockEmbedPopups ? 'on' : 'off'],
      ['Protection level', p.settings.embedProtectionLevel],
      ['Clear embed storage on exit', p.settings.clearEmbedStorageOnExit ? 'on' : 'off'],
      [
        'Custom filter rules',
        p.settings.customFilterRulesChars > 0
          ? `set (${p.settings.customFilterRulesChars} chars)`
          : 'none'
      ],
      [
        'Protection off for',
        p.settings.protectionOffSites.length
          ? p.settings.protectionOffSites.join(', ')
          : 'none'
      ]
    ];
    if (p.adblock) {
      rows.push([
        'Filter lists',
        `${p.adblock.ready ? 'ready' : 'not ready'} (${p.adblock.source}) — ${p.adblock.lists} list(s), ${p.adblock.ruleCount} rule(s)` +
          (p.adblock.lastUpdated
            ? `, updated ${new Date(p.adblock.lastUpdated).toLocaleString()}`
            : '')
      ]);
      rows.push([
        'Ads blocked',
        `${p.adblock.sessionBlocked} this session / ${p.adblock.allTimeBlocked} all time`
      ]);
    }
    if (p.guard) {
      rows.push([
        'Guard blocked (session)',
        Object.entries(p.guard.counters)
          .map(([k, n]) => `${k}=${n}`)
          .join(', ') || 'none'
      ]);
    }
    const table = el('table', 'diag-table');
    for (const [k, v] of rows) {
      const tr = el('tr');
      tr.appendChild(el('td', 'diag-key', k));
      tr.appendChild(el('td', '', v));
      table.appendChild(tr);
    }
    protBody.appendChild(table);
    const evs = p.guard ? p.guard.events.slice(-20) : [];
    const evBox = el('div', 'diag-protection-events');
    evBox.appendChild(el('p', 'diag-small', 'Last blocked events (20) — kind and host only'));
    if (!evs.length) evBox.appendChild(stateBox('empty', 'No blocked events this session.'));
    for (const e of evs) evBox.appendChild(el('div', 'diag-protection-event', `${e.kind} — ${e.host}`));
    protBody.appendChild(evBox);
  }

  async function fetchProtection(): Promise<void> {
    protBody.innerHTML = '';
    protBody.appendChild(stateBox('loading', 'Loading protection stats…'));
    try {
      const [g, a, s] = await Promise.all([
        window.sakuga.embedGuardStats(),
        window.sakuga.adblockStatus(),
        window.sakuga.getSettings()
      ]);
      if (destroyed) return;
      protData = {
        settings: {
          blockAdsInEmbeds: s.blockAdsInEmbeds !== false,
          blockEmbedPopups: s.blockEmbedPopups !== false,
          embedProtectionLevel: s.embedProtectionLevel ?? 'standard',
          clearEmbedStorageOnExit: s.clearEmbedStorageOnExit !== false,
          customFilterRulesChars: (s.customFilterRules ?? '').length,
          protectionOffSites: (s.protectionOffSites ?? []).slice()
        },
        adblock: {
          ready: a.ready,
          source: a.source,
          lists: a.lists.length,
          lastUpdated: a.lastUpdated,
          ruleCount: a.ruleCount,
          sessionBlocked: a.sessionBlocked,
          allTimeBlocked: a.allTimeBlocked
        },
        guard: {
          counters: { ...g.counters },
          events: g.events.map((e) => ({ kind: e.kind, host: e.host }))
        }
      };
      renderProtection();
    } catch (e) {
      if (destroyed) return;
      sectionError(
        protBody,
        'Could not load protection stats: ' + (e instanceof Error ? e.message : String(e)),
        () => void fetchProtection()
      );
    }
  }

  function makeReport(): string | null {
    if (!snap) return null;
    return buildReport(
      { env: snap, checks: lastChecks, logs, sessions: recentSessions(), protection: protData },
      { redact: redactOn }
    );
  }

  function renderActions(): void {
    actions.innerHTML = '';
    const redactLbl = el('label', 'diag-redact');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = redactOn;
    cb.addEventListener('change', () => {
      redactOn = cb.checked;
    });
    redactLbl.appendChild(cb);
    redactLbl.appendChild(document.createTextNode(' Redact file paths and user name'));
    actions.appendChild(redactLbl);
    const copyBtn = el('button', 'btn-primary', 'Copy full report');
    copyBtn.addEventListener('click', () => {
      const report = makeReport();
      if (!report) return;
      void navigator.clipboard?.writeText(report);
      actionState.textContent = 'Report copied to clipboard.';
    });
    actions.appendChild(copyBtn);
    const bugBtn = el('button', 'btn-secondary', 'Copy bug report');
    bugBtn.addEventListener('click', () => {
      if (!snap) return;
      void navigator.clipboard?.writeText(buildBugReport(snap, logs, selectedSession));
      actionState.textContent = 'Bug report copied to clipboard.';
    });
    actions.appendChild(bugBtn);
    const saveBtn = el('button', 'btn-secondary', 'Save report to file');
    saveBtn.addEventListener('click', async () => {
      const report = makeReport();
      if (!report) return;
      try {
        const p = await window.sakuga.saveReport(report, 'sakuga-report.md');
        if (typeof p === 'string') {
          actionState.textContent = p ? `Report saved to ${p}` : 'Save cancelled.';
        } else if (p && p.filename) {
          // 2e: remote — the bridge downloaded the report.
          actionState.textContent = 'Report downloaded.';
        } else {
          actionState.textContent = 'Save cancelled.';
        }
      } catch (e) {
        actionState.textContent = `Save failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    });
    actions.appendChild(saveBtn);
    const openBtn = el('button', 'btn-secondary', 'Open logs folder');
    openBtn.addEventListener('click', () => {
      void window.sakuga.openLogsDir();
    });
    actions.appendChild(openBtn);
    // 2e: the logs folder lives on the computer; app:open-logs-dir is
    // denied remotely.
    if (isRemote()) {
      openBtn.remove();
      actions.appendChild(managedNote());
    }
    const clearBtn = el('button', 'btn-secondary', 'Clear logs');
    clearBtn.addEventListener('click', async () => {
      if (!window.confirm('Delete all log files? The in-memory ring for this session is kept.')) return;
      try {
        await window.sakuga.diagnosticsClearLogs();
        actionState.textContent = 'Log files cleared.';
      } catch (e) {
        actionState.textContent = `Clear failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    });
    actions.appendChild(clearBtn);
  }

  // phone Diagnostics loads sequentially (one in-flight
  // call at a time) and shows a Retry button instead of a bare red error.
  function sectionError(body: HTMLElement, text: string, retry: () => void): void {
    body.innerHTML = '';
    const box = el('div', 'diag-state diag-state-error');
    box.appendChild(el('span', '', text));
    const btn = el('button', 'btn-secondary', 'Retry');
    btn.addEventListener('click', () => retry());
    box.appendChild(btn);
    body.appendChild(box);
  }

  async function loadEnv(): Promise<void> {
    sysBody.innerHTML = '';
    appBody.innerHTML = '';
    remoteBody.innerHTML = '';
    extBody.innerHTML = '';
    logBody.querySelector('.diag-state')?.remove();
    sysBody.appendChild(stateBox('loading', 'Loading…'));
    appBody.appendChild(stateBox('loading', 'Loading…'));
    remoteBody.appendChild(stateBox('loading', 'Loading…'));
    extBody.appendChild(stateBox('loading', 'Loading…'));
    try {
      snap = await window.sakuga.diagnosticsSnapshot();
      if (destroyed) return;
      sysBody.innerHTML = '';
      appBody.innerHTML = '';
      remoteBody.innerHTML = '';
      extBody.innerHTML = '';
      renderSystem();
      renderApp();
      renderRemote();
      renderExtensions();
      renderSummary();
    } catch (e) {
      if (destroyed) return;
      const msg = e instanceof Error ? e.message : String(e);
      sectionError(sysBody, 'Could not load the environment snapshot: ' + msg, () => void loadEnv());
      sectionError(appBody, msg, () => void loadEnv());
      sectionError(remoteBody, 'Could not load remote diagnostics.', () => void loadEnv());
      sectionError(extBody, msg, () => void loadEnv());
    }
  }

  async function init(): Promise<void> {
    requestedKey = takeRequestedSession();
    renderLogs();
    renderLogControls();
    renderNetwork();
    renderErrors();
    renderSessions();
    renderActions();
    logBody.appendChild(stateBox('loading', 'Loading environment…'));
    // Load sequentially: environment, then protection, then logs,
    // so the phone does not fire every section call at once.
    await loadEnv();
    await fetchProtection();
    if (!destroyed) await fetchLogs();
    if (!destroyed) renderErrors();
    scheduleLogPoll();
  }

  // 5b: on phone the sections are collapsible cards (title row toggles the
  // body), so the default state is a short list instead of a very long page.
  if (isPhone()) {
    for (const s of Array.from(wrap.querySelectorAll<HTMLElement>('section.diag-section'))) {
      const t = s.querySelector('h2.diag-title');
      if (!t) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'diag-section-toggle';
      btn.setAttribute('aria-expanded', 'false');
      const lbl = document.createElement('span');
      lbl.className = 'diag-toggle-label';
      lbl.textContent = t.textContent ?? '';
      btn.appendChild(lbl);
      const chev = document.createElement('span');
      chev.className = 'diag-toggle-chev';
      chev.setAttribute('aria-hidden', 'true');
      chev.textContent = '▾';
      btn.appendChild(chev);
      t.replaceWith(btn);
      const body = s.querySelector<HTMLElement>(':scope > .diag-body');
      if (body) body.hidden = true;
      btn.addEventListener('click', () => {
        const open = btn.getAttribute('aria-expanded') === 'true';
        btn.setAttribute('aria-expanded', open ? 'false' : 'true');
        if (body) body.hidden = open;
      });
    }
  }

  void init();

  (wrap as HTMLElement & { destroy?: () => void }).destroy = () => {
    destroyed = true;
    if (logTimer !== null) {
      window.clearTimeout(logTimer);
      logTimer = null;
    }
  };
  return wrap;
}
