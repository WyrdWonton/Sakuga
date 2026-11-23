/**
 * Step 10h — report generator tests (offline, no temp dir needed).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildReport,
  fmtLogLine,
  groupErrors,
  redactPathsAndUser,
  selectLogTail,
  userNameFromDataDir,
  REPORT_CAP_BYTES,
  type ProtectionReportData
} from '../shared/report';
import type { EnvSnapshot, NetworkCheckResult } from '../shared/diagnostics';
import type { LogEntry } from '../shared/log';
import { makeRedact } from '../core/log/redact';
import { maskSettings } from '../core/diagnostics/snapshot';
import type { SettingsData } from '../shared/ipc';

function rawSettings(): SettingsData {
  return {
    defaultExtensionId: null,
    subDubPreference: 'none',
    coverCacheSizeMB: 300,
    restoreLastPage: true,
    uiScale: 100,
    reduceMotion: null,
    showTrayIcon: false,
    closeToTray: false,
    defaultServer: '',
    autoplayNext: true,
    defaultSubtitle: 'none',
    watchedThreshold: 70,
    accentColor: '#ff0000',
    blockAdsInEmbeds: true,
    blockEmbedPopups: true,
    embedProtectionLevel: 'standard',
    clearEmbedStorageOnExit: true,
    customFilterRules: '',
    protectionOffSites: []
  };
}

function fixtureEnv(): EnvSnapshot {
  return {
    app: { name: 'Sakuga', version: '0.2.0', electron: '44.0.0', chrome: '130.0.0.0', node: '24.0.0', v8: '13.0.0' },
    os: { type: 'linux', release: '6.8.0', arch: 'x64', locale: 'en_US.UTF-8' },
    cpu: { model: 'Fake CPU', cores: 8 },
    memory: { totalBytes: 16 * 1024 ** 3, freeBytes: 8 * 1024 ** 3 },
    process: { pid: 1234, rssBytes: 100_000_000, heapTotalBytes: 10_000_000, heapUsedBytes: 5_000_000, uptimeSec: 60 },
    systemUptimeSec: 1000,
    gpu: { info: { vendor: 'fake-vendor' }, features: { vulkan: true } },
    displays: [{ width: 1920, height: 1080, scaleFactor: 2 }],
    dataDir: {
      path: '/home/alice/.config/Sakuga',
      sizes: { database: 1000, logs: 2000, cache: 3000, extensions: 4000 },
      db: { schemaVersion: 3, migrationBackups: 1, rowCount: { library: 5, folders: 1 } }
    },
    settings: {},
    extensions: [
      {
        id: 'site-ext',
        name: 'Site Ext',
        version: '1.0.0',
        source: 'bundled',
        enabled: true,
        loaded: true,
        calls: 10,
        errors: 2,
        avgMs: 120,
        lastError: 'HTTP 500',
        lastErrorAt: '2026-01-01T00:01:00Z',
        lastSuccessAt: '2026-01-01T00:02:00Z'
      }
    ],
    startup: { ready: 100, db: 150, extensions: 300, window: 400 },
    envVarNames: ['SAKUGA_DATA_DIR']
  };
}

const logs: LogEntry[] = [
  { ts: '2026-01-01T00:00:00Z', level: 'info', component: 'main', message: 'app ready' },
  { ts: '2026-01-01T00:00:01Z', level: 'warn', component: 'net', message: 'slow response', fields: { host: 'graphql.anilist.co', ms: 5000 } },
  { ts: '2026-01-01T00:00:02Z', level: 'error', component: 'ext:site-ext', message: 'getEpisodes failed: HTTP 500' }
];

test('report contains every section with fixture content', () => {
  const env = fixtureEnv();
  env.settings = maskSettings({ ...rawSettings(), malClientId: 'ab'.repeat(16) });
  const checks: NetworkCheckResult[] = [
    { name: 'site-ext', kind: 'extension', ok: true, ms: 120, count: 1 },
    { name: 'anilist', kind: 'anilist', ok: false, ms: 8000, error: 'timed out after 8000 ms' }
  ];
  const sessions = [
    {
      startedAt: '2026-01-01T00:00:00Z',
      sourceId: 'site-ext',
      animeId: 'a1',
      episodeId: 'e1',
      serverId: 's1',
      streamType: 'hls' as const,
      events: [{ t: 0, kind: 'start' }, { t: 1200, kind: 'playing' }],
      ended: true
    }
  ];
  const out = buildReport({ env, checks, logs, sessions });
  for (const s of [
    '# Sakuga report',
    '## Health',
    '## Environment',
    '## Extensions',
    '## Network checks',
    '## Settings',
    '## Recent errors',
    '## Playback sessions',
    '## Log tail'
  ]) {
    assert.ok(out.includes(s), `missing section: ${s}`);
  }
  assert.ok(!out.includes('## Protection'), 'Protection section must be absent without data');
  assert.ok(out.includes('Sakuga 0.2.0'));
  assert.ok(out.includes('Fake CPU'));
  assert.ok(out.includes('site-ext (v1.0.0, bundled, enabled, loaded): 10 calls, 2 errors'));
  assert.ok(out.includes('anilist: FAIL (8000 ms), timed out after 8000 ms'));
  assert.ok(out.includes('[error] getEpisodes failed: HTTP 500 x1'));
  assert.ok(out.includes('### 2026-01-01T00:00:00Z — site-ext/a1/e1 (server s1) (hls)'));
  assert.ok(out.includes('- 1200 ms playing'));
  assert.ok(out.includes('2026-01-01T00:00:01Z [warn] (net) slow response'));
});

test('report includes the Protection section with hosts only (no URLs)', () => {
  const env = fixtureEnv();
  env.settings = maskSettings(rawSettings());
  const protection: ProtectionReportData = {
    settings: {
      blockAdsInEmbeds: true,
      blockEmbedPopups: true,
      embedProtectionLevel: 'strict',
      clearEmbedStorageOnExit: true,
      customFilterRulesChars: 42,
      protectionOffSites: ['embed.example.com', 'ads.example.tv']
    },
    adblock: {
      ready: true,
      source: 'cache',
      lists: 5,
      lastUpdated: 1767225600000,
      ruleCount: 41234,
      sessionBlocked: 12,
      allTimeBlocked: 340
    },
    guard: {
      counters: { popup: 3, 'top-navigation': 1, scheme: 0, download: 1, permission: 0 },
      events: [
        { kind: 'popup', host: 'popup.example.com' },
        { kind: 'top-navigation', host: 'redirect.example.org' },
        { kind: 'download', host: 'cdn.example.net' }
      ]
    }
  };
  const out = buildReport({ env, checks: null, logs: [], sessions: [], protection });
  for (const s of [
    '## Protection',
    '### Settings in effect',
    '### Filter lists',
    '### Counters',
    '### Last blocked events (20)',
    'block ads in embeds: on',
    'protection level: strict',
    'custom filter rules: set (42 chars)',
    'protection off for: embed.example.com, ads.example.tv',
    'ready (source: cache) — 5 list(s), 41234 rule(s)',
    'guard blocked (session): popup=3, top-navigation=1, scheme=0, download=1, permission=0',
    'ads blocked: 12 this session / 340 all time',
    '- popup popup.example.com',
    '- top-navigation redirect.example.org',
    '- download cdn.example.net'
  ]) {
    assert.ok(out.includes(s), `missing: ${s}`);
  }
  // The Protection section itself must contain hosts only — no URLs,
  // and no query strings.
  const prot = out.slice(out.indexOf('## Protection'), out.indexOf('## Recent errors'));
  assert.ok(!/https?:\/\//.test(prot), 'Protection section contains a URL');
  assert.ok(!prot.includes('?'), 'Protection section contains a query string');
  // No full URLs with query strings anywhere in this report.
  assert.ok(!/https?:\/\/[^\s)]*\?/.test(out), 'report contains a URL with a query string');
});

test('Protection section keeps the last 20 blocked events (newest)', () => {
  const env = fixtureEnv();
  env.settings = maskSettings(rawSettings());
  const many = Array.from({ length: 50 }, (_, i) => ({ kind: 'popup', host: `h${i}.example.com` }));
  const out = buildReport({
    env,
    checks: null,
    logs: [],
    sessions: [],
    protection: {
      settings: {
        blockAdsInEmbeds: false,
        blockEmbedPopups: true,
        embedProtectionLevel: 'standard',
        clearEmbedStorageOnExit: false,
        customFilterRulesChars: 0,
        protectionOffSites: []
      },
      adblock: null,
      guard: { counters: { popup: 50 }, events: many }
    }
  });
  const prot = out.slice(out.indexOf('## Protection'), out.indexOf('## Recent errors'));
  const evLines = prot.split('\n').filter((l) => l.startsWith('- popup h'));
  assert.equal(evLines.length, 20);
  assert.ok(evLines[0].includes('h30.example.com'), 'newest events kept');
  assert.ok(!prot.includes('h0.example.com'));
});

test('fake client id and token never appear in the report', () => {
  const clientId = 'ab'.repeat(16);
  const token = 'saku' + 'A1b2C3d4E5f6G7h8I9j0KlMn'.repeat(4);
  const env = fixtureEnv();
  // Settings go through the same masking the main process applies.
  env.settings = maskSettings({ ...rawSettings(), malClientId: clientId });
  // Log lines go through the same redaction the logger applies.
  const redact = makeRedact({ malClientId: clientId, homeDir: '/home/alice' });
  const raw = `auth failed for token ${token} client=${clientId}`;
  const redacted = redact(raw);
  assert.ok(!redacted.includes(clientId) && !redacted.includes(token));
  const leaky: LogEntry[] = [
    { ts: '2026-01-01T00:00:03Z', level: 'error', component: 'mal', message: redacted, fields: { host: 'api.myanimelist.net' } }
  ];
  const out = buildReport({ env, checks: null, logs: [...logs, ...leaky], sessions: [] });
  assert.ok(!out.includes(clientId));
  assert.ok(!out.includes(token));
  assert.ok(out.includes('[REDACTED]'));
  assert.ok(out.includes('- malClientId: set'));
});

test('report stays under the 200 KB hard cap with huge logs', () => {
  const env = fixtureEnv();
  env.settings = maskSettings(rawSettings());
  const big = 'x'.repeat(8000);
  const bigLogs: LogEntry[] = Array.from({ length: 300 }, (_, i) => ({
    ts: new Date(1767225600000 + i * 1000).toISOString(),
    level: i % 5 === 0 ? 'error' : 'info',
    component: 'net',
    message: big
  }));
  const out = buildReport({ env, checks: null, logs: bigLogs, sessions: [] });
  assert.ok(out.length <= REPORT_CAP_BYTES, `report is ${out.length} bytes`);
  assert.ok(out.includes('## Log tail'));
  assert.ok(out.includes('x'.repeat(1000)));
});

test('redact option hides paths and user name; off keeps them', () => {
  const env = fixtureEnv();
  env.settings = maskSettings(rawSettings());
  const pathLog: LogEntry = {
    ts: '2026-01-01T00:00:04Z',
    level: 'warn',
    component: 'main',
    message: 'wrote /home/alice/.config/Sakuga/cache/abc.json'
  };
  const on = buildReport({ env, checks: null, logs: [pathLog], sessions: [] });
  assert.ok(!on.includes('alice'), 'user name leaked');
  assert.ok(on.includes('[PATH]'));
  const off = buildReport({ env, checks: null, logs: [pathLog], sessions: [] }, { redact: false });
  assert.ok(off.includes('/home/alice/.config/Sakuga'));
});

test('redactPathsAndUser handles windows/posix paths, spares URLs', () => {
  assert.equal(redactPathsAndUser('C:\\Users\\alice\\AppData\\Roaming\\x', 'alice'), '[PATH]');
  assert.equal(redactPathsAndUser('/home/alice/.config/Sakuga/logs', 'alice'), '[PATH]');
  assert.equal(redactPathsAndUser('user alice logged in', 'alice'), 'user [USER] logged in');
  assert.equal(redactPathsAndUser('POST https://graphql.anilist.co/?query=Media', null), 'POST https://graphql.anilist.co/?query=Media');
});

test('userNameFromDataDir finds the home segment', () => {
  assert.equal(userNameFromDataDir('/home/alice/.config/Sakuga'), 'alice');
  assert.equal(userNameFromDataDir('/Users/alice/Library/Application Support/Sakuga'), 'alice');
  assert.equal(userNameFromDataDir('C:\\Users\\alice\\AppData\\Roaming\\Sakuga'), 'alice');
  assert.equal(userNameFromDataDir('/var/tmp/sakuga'), null);
});

test('selectLogTail prioritizes warn/error within the limit', () => {
  const mk = (i: number, level: LogEntry['level']): LogEntry => ({
    ts: new Date(1767225600000 + i * 1000).toISOString(),
    level,
    component: 'main',
    message: `m${i}`
  });
  const entries: LogEntry[] = [
    mk(0, 'info'),
    mk(1, 'debug'),
    mk(2, 'info'),
    mk(3, 'info'),
    mk(4, 'error'),
    mk(5, 'error')
  ];
  const tail = selectLogTail(entries, 3);
  assert.equal(tail.length, 3);
  assert.equal(tail.filter((l) => l.level === 'error').length, 2);
  assert.equal(tail[0].ts, new Date(1767225600000 + 3000).toISOString());
  assert.equal(tail[2].message, 'm5');
});

test('groupErrors groups warn+error by message and caps at 30', () => {
  const entries: LogEntry[] = [
    { ts: '2026-01-01T00:00:00Z', level: 'info', component: 'main', message: 'ignore me' },
    { ts: '2026-01-01T00:00:01Z', level: 'warn', component: 'net', message: 'flaky' },
    { ts: '2026-01-01T00:00:02Z', level: 'warn', component: 'net', message: 'flaky' },
    { ts: '2026-01-01T00:00:03Z', level: 'error', component: 'db', message: 'boom' }
  ];
  const groups = groupErrors(entries);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].message, 'boom');
  assert.equal(groups[1].count, 2);
  const many: LogEntry[] = Array.from({ length: 40 }, (_, i) => ({
    ts: new Date(1767225600000 + i * 1000).toISOString(),
    level: 'error',
    component: 'main',
    message: `e${i}`
  }));
  assert.equal(groupErrors(many).length, 30);
});

test('fmtLogLine includes fields as JSON', () => {
  assert.equal(
    fmtLogLine({ ts: 't', level: 'warn', component: 'c', message: 'm', fields: { a: 1 } }),
    't [warn] (c) m {"a":1}'
  );
});
