#!/usr/bin/env node
/**
 * Mobile test harness. NOT part of `npm test`.
 *
 * Launches the built app with a temp SAKUGA_DATA_DIR and
 * SAKUGA_ENABLE_MOCK=1. The in-app driver (core/mobile-test.ts, gated on
 * SAKUGA_MOBILE_TEST_OUT) starts the real remote server on an ephemeral
 * loopback port, seeds a small library (mock source), then opens a hidden
 * phone-emulated BrowserWindow (DSR 3, iPhone UA, CDP touch) in its own
 * partition, pairs it with a generated code through /api/pair, and walks
 * every page and tab at 360x740, 390x844, 430x932 and 820x1180, in normal
 * and standalone-emulated modes, asserting the phone UI
 * invariants (no console errors/warnings, no horizontal overflow, tab bar
 * visible and not overlapping content, primary buttons >= 44px, no denied
 * channel invocations) plus the eight automatic layout detectors (D1-D7 layout, D8 WCAG text contrast).
 * Screenshots at 390x844 (both modes) land in tmp/mobile-shots/.
 *
 * STRICT is now ON by default — any page/tab (detector)
 * or harness-case failure exits non-zero (SAKUGA_MOBILE_TEST_STRICT=0
 * restores evidence-only mode). Driver crashes and resolver-phase
 * failures always fail the run.
 *
 * The driver writes a JSON result; this script asserts on it. Needs a
 * display; when DISPLAY is unset it wraps the launch in `xvfb-run` if that
 * is installed. Rebuilds automatically when dist/ is missing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startResolverFixture } from '../tests/fixtures/resolver/server.mjs';


// the scratch data folders this run makes are removed when it ends
// (they were left behind and filled /tmp, which is RAM on this machine).
const __scratchDirs = new Set();
process.on('exit', () => {
  for (const d of __scratchDirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* already gone */
    }
  }
});

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const electron = require('electron'); // binary path string under plain Node

if (!existsSync(path.join(root, 'dist', 'core', 'main.js'))) {
  console.log('dist/ missing — building first (npm run build)');
  const b = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

/*
 * double-themed walk.
 *
 * `npm run test:mobile` now walks every page, tab, size and mode TWICE, once
 * per theme. The theme is seeded into the scratch data dir before boot (the
 * same path a real user's saved themeMode takes), so each run also tests the
 * boot-time paint, not just a mid-session flip. Rather than boot one app and
 * change its theme under the driver, the runner re-runs itself once per
 * theme in its own scratch profile and summarises. `--theme dark`,
 * `--themes dark,light` or SAKUGA_MOBILE_THEME pick a single theme.
 */
const themeArg = process.argv.find((a) => a.startsWith('--themes='))?.slice(9);
const themeArgSingle = process.argv.find((a) => a.startsWith('--theme='))?.slice(8);
let themes = null;
if (themeArg) themes = themeArg.split(',').map((t) => t.trim()).filter(Boolean);
else if (themeArgSingle) themes = [themeArgSingle.trim()];
else if (process.env.SAKUGA_MOBILE_THEME) themes = [process.env.SAKUGA_MOBILE_THEME];
else themes = ['dark', 'light'];
for (const t of themes) {
  if (t !== 'dark' && t !== 'light') {
    console.error(`theme must be dark|light (got ${JSON.stringify(t)})`);
    process.exit(2);
  }
}
if (themes.length > 1) {
  const passthrough = process.argv
    .slice(2)
    .filter((a) => !a.startsWith('--theme=') && !a.startsWith('--themes='));
  const results = [];
  for (const t of themes) {
    console.log(`\n########## mobile walk: ${t} theme ##########`);
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...passthrough], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, SAKUGA_MOBILE_THEME: t }
    });
    results.push({ theme: t, code: r.status ?? -1 });
  }
  console.log('\n=== mobile walk: both themes ===');
  for (const r of results) {
    console.log(`  ${r.theme}: ${r.code === 0 ? 'PASS' : 'FAIL (exit ' + r.code + ')'}`);
  }
  process.exit(results.every((r) => r.code === 0) ? 0 : 1);
}
// Single theme (flag or env): fall through to one run, seeded with it.
process.env.SAKUGA_MOBILE_THEME = themes[0];

const dir = mkdtempSync(path.join(os.tmpdir(), 'sakuga-mobile-'));
__scratchDirs.add(dir);
// theme walk. SAKUGA_MOBILE_THEME=dark|light seeds the theme
// into the scratch data dir BEFORE boot, so theme-boot.js paints the whole
// run in that theme (the same path a real user's saved setting takes).
const theme = process.env.SAKUGA_MOBILE_THEME;
if (theme && theme !== 'dark' && theme !== 'light') {
  console.error('SAKUGA_MOBILE_THEME must be dark|light');
  process.exit(2);
}
if (theme) {
  writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ themeMode: theme }));
}
console.log(`theme: ${theme || 'dark (app default)'}`);
// probe mode: SAKUGA_EMBED_PROBE_OUT (result path) +
// SAKUGA_EMBED_PROBE_URL (the embed to load) switch the in-app driver from the
// page walk (core/mobile-test.ts) to the embed probe (core/embed-probe.ts).
const probeOut = process.env.SAKUGA_EMBED_PROBE_OUT;
const probeUrl = process.env.SAKUGA_EMBED_PROBE_URL;
const probeMode = !!probeOut;
const out = probeMode ? probeOut : path.join(dir, 'result.json');

// the walk opens manga pages (MangaDex): it needs the sources. They come
// from SAKUGA_EXTENSIONS_DIR (for example a clone of the extensions
// repository), else from a sources/ folder next to the project when there is one
const sourcesDir = process.env.SAKUGA_EXTENSIONS_DIR || (existsSync(path.join(root, 'sources')) ? path.join(root, 'sources') : '');
if (!sourcesDir) console.log('note: no SAKUGA_EXTENSIONS_DIR; the manga pages will show "source not loaded"');
const env = {
  ...process.env,
  SAKUGA_DATA_DIR: dir,
  SAKUGA_ENABLE_MOCK: '1',
  ...(sourcesDir ? { SAKUGA_EXTENSIONS_DIR: sourcesDir } : {})
};
for (const k of [
  'SAKUGA_SCREENSHOT',
  'SAKUGA_DUMP_DOM',
  'SAKUGA_EVAL',
  'SAKUGA_EVAL_OUT',
  'SAKUGA_EMBED_TEST_OUT',
  'SAKUGA_INITIAL_HASH',
  'SAKUGA_MOBILE_TEST_OUT',
  'SAKUGA_EMBED_PROBE_OUT',
  'SAKUGA_EMBED_PROBE_URL',
  'SAKUGA_RESOLVER_EMBED',
  'SAKUGA_RESOLVER_EMBED_FAIL'
]) {
  delete env[k];
}
if (probeMode) {
  env.SAKUGA_EMBED_PROBE_OUT = out;
  if (probeUrl) env.SAKUGA_EMBED_PROBE_URL = probeUrl;
} else {
  env.SAKUGA_MOBILE_TEST_OUT = out;
}
// the ad-free resolver phase. Start the real
// fixture (the media origin demands the player's cookie + a Referer) and
// point the mock extension's two resolver embed servers at its /click
// (success) and /challenge (fallback) pages.
let fixture = null;
if (!probeMode) {
  fixture = await startResolverFixture();
  env.SAKUGA_RESOLVER_EMBED = fixture.player.base + '/click';
  env.SAKUGA_RESOLVER_EMBED_FAIL = fixture.player.base + '/challenge';
}

let cmd;
if (process.env.DISPLAY) {
  cmd = [electron, '.'];
} else {
  const r = spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' });
  if (r.error) {
    console.error('FAIL: no DISPLAY and xvfb-run is not installed');
    process.exit(2);
  }
  cmd = ['xvfb-run', '-a', electron, '.'];
}

const child = spawn(cmd[0], cmd.slice(1), { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Probe mode runs six ~30s embed variants; give it a longer leash.
// The resolver phase adds up to ~2x60s of waits on top of the
// page walk; give the non-probe run a longer leash.
const deadline = Date.now() + (probeMode ? 300000 : 900000);
while (
  !existsSync(out) &&
  Date.now() < deadline &&
  child.exitCode === null &&
  child.signalCode === null
) {
  await sleep(250);
}
const code = await new Promise((resolve) => {
  if (child.exitCode !== null) return resolve(child.exitCode);
  const t = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
    resolve(null);
  }, 15000);
  child.on('close', (c) => {
    clearTimeout(t);
    resolve(c);
  });
});

let failures = [];
if (!existsSync(out)) {
  const why =
    child.signalCode !== null
      ? 'killed by ' + child.signalCode
      : 'exit code ' + (code === null ? 'null (deadline)' : code);
  console.error(
    'FAIL: no result file — the app never reached the mobile test driver ' +
      '(' + why + '). Is another Sakuga instance holding the single-instance lock?'
  );
  process.exit(1);
}

const res = JSON.parse(readFileSync(out, 'utf8'));
// STRICT FLIP (the 1a contract, flipped now that Steps
// 1-5 are done): test:mobile exits non-zero on ANY page/tab (detector) or
// harness-case failure. SAKUGA_MOBILE_TEST_STRICT=0 restores the old
// evidence-only behavior for debugging. Driver crashes and resolver-phase
// failures ALWAYS fail the run, strict or not.
const STRICT = process.env.SAKUGA_MOBILE_TEST_STRICT !== '0';
if (res.errors && res.errors.length) {
  failures.push('driver errors: ' + res.errors.join(' | ').slice(0, 400));
}
if (probeMode) {
  // Data-collection harness: per-variant errors are evidence, not failures;
  // only a driver-level crash (no/partial result) fails the run.
  console.log('\n=== embed probe ===');
  console.log(`embed: ${res.embed} (host ${res.host || '?'})`);
  for (const v of res.variants || []) {
    console.log(
      `  ${v.variant}: top.sec=${v.top ? v.top.sec : '?'} contexts=${(v.contexts || []).length} hostReqs=${(v.hostRequests || []).length}`
    );
    for (const c of v.contexts || []) {
      console.log(
        `    ctx sec=${c.sec} bodyLen=${c.bodyLen} dec=${c.dec ? JSON.stringify(c.dec) : 'null'} video=${JSON.stringify(c.video)} href=${c.href.slice(0, 100)}`
      );
    }
    for (const r of v.hostRequests || []) {
      const hdr =
        (r.xfo ? ' xfo=' + r.xfo : '') +
        (r.csp ? ' csp=' + r.csp.slice(0, 200) : '') +
        (r.cf ? ' cf=' + r.cf : '') +
        (r.loc ? ' loc=' + r.loc.slice(0, 150) : '');
      console.log(`    req ${r.status ?? '?'} ${r.url.slice(0, 150)}${hdr}`);
    }
    for (const fl of v.failures || [])
      console.log(`    failed ${fl.url.slice(0, 120)} err=${fl.err} blocked=${fl.blocked}`);
    for (const m of v.consoleMsgs || [])
      console.log(`    console ${m.slice(0, 300)}`);
    for (const e of v.errors || []) console.log(`    variant error: ${e.slice(0, 300)}`);
    if (v.firstDoc)
      console.log(
        `    firstDoc ct=${v.firstDoc.ct} len=${v.firstDoc.len} markers=[${v.firstDoc.markers}]`
      );
    if (v.firstDoc) console.log(`    firstDoc head=${JSON.stringify(v.firstDoc.head.slice(0, 220))}`);
    for (const f of v.frames || [])
      console.log(
        `    frame ${f.ev} ${f.fid || ''} ${f.url || ''} ${f.err || ''} ${f.reason || ''}`.trim()
      );
    console.log(
      `    navFinished=${v.navFinished} navHeaders=${
        v.navHeaders ? Object.keys(v.navHeaders).sort().join(',') : 'none'
      }`
    );
    if (v.shot) console.log(`    shot ${v.shot}`);
  }
  console.log(failures.length ? '\nFAIL (driver errors):' : '\nPASS (data collected):');
  for (const f of failures) console.log('  - ' + f);
  process.exit(failures.length ? 1 : 0);
}
// page/tab failures (old invariants + the seven detectors)
// are collected separately — evidence until Step 5 (see STRICT above).
const pageFailures = [];
for (const s of res.sizes || []) {
  for (const p of s.pages || []) {
    if (!p.ok) pageFailures.push(`${s.label} ${p.id}: ` + (p.failures || []).join('; '));
  }
  for (const t of s.tabs || []) {
    if (!t.ok) pageFailures.push(`${s.label} ${t.id}: ` + (t.failures || []).join('; '));
  }
}
// library harness cases (seeded data): column counts,
// first-screen density, list controls, immediate sheet switches, desktop
// settings untouched. Evidence like page/tab failures until STRICT.
const caseFailures = [];
for (const s of res.sizes || []) {
  for (const c of s.libraryCases || []) {
    if (!c.ok) caseFailures.push(`${s.label} lib:${c.id}: ` + (c.failures || []).join('; '));
  }
  for (const c of s.detailCases || []) {
    if (!c.ok) caseFailures.push(`${s.label} detail:${c.id}: ` + (c.failures || []).join('; '));
  }
  for (const c of s.playerCases || []) {
    if (!c.ok) caseFailures.push(`${s.label} player:${c.id}: ` + (c.failures || []).join('; '));
  }
  for (const c of s.settingsCases || []) {
    if (!c.ok) caseFailures.push(`${s.label} settings:${c.id}: ` + (c.failures || []).join('; '));
  }
}
// the ad-free resolver phase (the phone side of the
// capture: issued proxy URLs, the proxy chain, the chip, the fallback).
const rv = res.resolver || null;
const SKIP_RESOLVER = process.env.SAKUGA_MOBILE_SKIP_RESOLVER === '1';
if (SKIP_RESOLVER) {
  console.log('(resolver phase skipped via SAKUGA_MOBILE_SKIP_RESOLVER=1 — debug only)');
} else if (!rv) {
  failures.push('resolver: no resolver section in the result');
} else {
  for (const f of rv.failures || []) failures.push('resolver: ' + f);
  if (!rv.okChip) {
    failures.push('resolver: Ad-free chip + resolved <video> never appeared (ok page)');
  }
  if (!rv.okIframe) {
    failures.push('resolver: embed iframe fallback never appeared (challenge page)');
  }
  if (!rv.issued || typeof rv.issued.url !== 'string' || !rv.issued.url.startsWith('/proxy/')) {
    failures.push('resolver: issued stream is not a /proxy/ URL: ' + JSON.stringify(rv.issued));
  }
  if (rv.issued && rv.issued.type !== 'hls') {
    failures.push('resolver: issued type ' + JSON.stringify(rv.issued.type) + ', expected "hls"');
  }
  if (rv.issued && rv.issued.resolved !== true) {
    failures.push('resolver: issued.resolved ' + JSON.stringify(rv.issued.resolved) + ', expected true');
  }
  if (rv.masterStatus !== 200) failures.push('resolver: master playlist http ' + rv.masterStatus + ', expected 200');
  if (rv.mediaStatus !== 200) failures.push('resolver: media playlist http ' + rv.mediaStatus + ', expected 200');
  if (rv.keyStatus !== 200) failures.push('resolver: key http ' + rv.keyStatus + ', expected 200');
  if (rv.segStatus !== 200) failures.push('resolver: segment http ' + rv.segStatus + ', expected 200');
  if (rv.tamperedStatus !== 403) failures.push('resolver: tampered signature http ' + rv.tamperedStatus + ', expected 403');
}

console.log('\n=== mobile test ===');
console.log(`port: ${res.port}, paired: ${res.paired}, pairing page seen: ${res.pairingPageSeen}, strict: ${STRICT}`);
if ((res.pairingPhaseConsole || []).length) {
  console.log('pairing-phase console (informational):');
  for (const m of res.pairingPhaseConsole) console.log('  ' + m.slice(0, 200));
}
for (const s of res.sizes || []) {
  console.log(`${s.label}:`);
  for (const p of s.pages || []) {
    console.log(
      `  ${p.ok ? 'ok  ' : 'FAIL'} ${p.id.padEnd(12)} ` +
        `(scrollW=${p.scrollW ?? '?'}/${p.inner ? p.inner.w : '?'}, calls=${p.callCount ?? '?'}` +
        (p.detectorFailures ? `, detectors=${p.detectorFailures.length}` : '') +
        (p.cardsChecks >= 0 ? `, cards measured=${p.cardsChecks}` : '') +
        (p.searchbarChecks >= 0 ? `, searchbar measured=${p.searchbarChecks}` : '') +
        (p.rowfillChecks >= 0 ? `, rowfill measured=${p.rowfillChecks}` : '') +
        (p.shotPx ? `, shot ${p.shotPx.width}x${p.shotPx.height}` : '') + ')'
    );
  }
  for (const t of s.tabs || []) {
    console.log(`  ${t.ok ? 'ok  ' : 'FAIL'} ${t.id}`);
  }
  for (const c of s.libraryCases || []) {
    console.log(`  ${c.ok ? 'ok  ' : 'FAIL'} lib:${c.id.padEnd(12)} ${c.detail}`.trim());
  }
  for (const c of s.detailCases || []) {
    console.log(`  ${c.ok ? 'ok  ' : 'FAIL'} detail:${c.id.padEnd(12)} ${c.detail}`.trim());
  }
  for (const c of s.playerCases || []) {
    console.log(`  ${c.ok ? 'ok  ' : 'FAIL'} player:${c.id.padEnd(12)} ${c.detail}`.trim());
  }
  for (const c of s.settingsCases || []) {
    console.log(`  ${c.ok ? 'ok  ' : 'FAIL'} settings:${c.id.padEnd(12)} ${c.detail}`.trim());
  }
}
console.log(`screenshots: ${(res.screenshots || []).length} in tmp/mobile-shots/`);
if (rv) {
  console.log(
    `resolver: chip=${rv.okChip ? 'ok' : 'FAIL'} iframe=${rv.okIframe ? 'ok' : 'FAIL'} ` +
      `issued=${rv.issued ? rv.issued.url : 'null'} (type=${rv.issued ? rv.issued.type : '?'}, resolved=${rv.issued ? rv.issued.resolved : '?'})`
  );
  console.log(
    `resolver proxy chain: master=${rv.masterStatus} media=${rv.mediaStatus} key=${rv.keyStatus} seg=${rv.segStatus} tampered=${rv.tamperedStatus}`
  );
}

if (fixture) {
  try {
    await fixture.close();
  } catch {
    /* already closed */
  }
}

if (pageFailures.length || caseFailures.length) {
  if (pageFailures.length) {
    console.log(`\npage/tab failures (${pageFailures.length}) — evidence:`);
    for (const f of pageFailures) console.log('  - ' + f);
  }
  if (caseFailures.length) {
    console.log(`\nharness case failures (${caseFailures.length}) — evidence:`);
    for (const f of caseFailures) console.log('  - ' + f);
  }
  if (STRICT) {
    failures.push(...pageFailures, ...caseFailures);
  } else {
    console.log(
      '  (strict mode off via SAKUGA_MOBILE_TEST_STRICT=0 — these would normally fail the run)'
    );
  }
}

if (failures.length) {
  console.log('\nFAIL:');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log('\nPASS');
process.exit(0);
