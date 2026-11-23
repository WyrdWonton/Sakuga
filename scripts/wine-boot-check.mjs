#!/usr/bin/env node
/**
 * start the packaged Windows build and prove it boots.
 *
 *   node scripts/wine-boot-check.mjs                       # release/win-unpacked
 *   node scripts/wine-boot-check.mjs windows-build/Sakuga-Windows-x64
 *
 * Every earlier Windows gate was structural or static (PE header, asar shape,
 * every.js parses, every require resolves). "A JavaScript error
 * occurred in the main process" on the user's Windows machine — was found by
 * actually RUNNING the exe under wine, so this gate does exactly that:
 *
 *  1. runs Sakuga.exe under wine with a fresh temp data dir (a Z:\ path),
 *  2. asks the app's own test hook (SAKUGA_EVAL / SAKUGA_EVAL_OUT, see
 *     core/main.ts) to report, from inside the rendered window, the page
 *     title, the number of nav items and whether the Browse view mounted,
 *  3. PASSES only when that report arrives with a rendered shell, the app's
 *     own log for the run holds no "uncaught exception"/"unhandled rejection"
 *     line, and no startup-error.log was written (core/startup-guard.ts).
 *
 * It needs wine (it skips — exit 0 with a SKIP line — when wine is absent, so
 * it never pretends to have checked anything). What it cannot prove is said
 * at the end: wine is not Windows (GPU paths, SmartScreen, Defender).
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIR = path.resolve(process.argv[2] || path.join(ROOT, 'release', 'win-unpacked'));
const EXE = path.join(DIR, 'Sakuga.exe');
const TIMEOUT_MS = Number(process.env.SAKUGA_WINE_TIMEOUT_MS || 150_000);

function winPath(p) {
  return 'Z:' + p.replace(/\//g, '\\');
}

// run out of sight. When KWin is available (and we are not already
// inside it), re-run this script inside a headless KWin session — a virtual
// output with its own rootless Xwayland — so the wine window never appears
// on the user's monitors or takes focus. SAKUGA_WINE_VISIBLE=1 opts out.
if (
  process.platform === 'linux' &&
  process.env.SAKUGA_IN_HEADLESS !== '1' &&
  process.env.SAKUGA_WINE_VISIBLE !== '1' &&
  spawnSync('kwin_wayland', ['--version'], { encoding: 'utf8' }).status === 0
) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-wine-headless-'));
  const out = path.join(tmp, 'out.txt');
  const runner = path.join(tmp, 'run.sh');
  const q = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(
    runner,
    `#!/bin/sh\nSAKUGA_IN_HEADLESS=1 ${q(process.execPath)} ${q(process.argv[1])} ${q(DIR)} > ${q(out)} 2>&1\necho $? > ${q(out + '.code')}\n`,
    { mode: 0o755 }
  );
  const env = { ...process.env };
  delete env.DISPLAY;
  spawnSync(
    'kwin_wayland',
    ['--virtual', '--xwayland', '--socket', `wayland-sakuga-wine-${process.pid}`, '--width', '1366', '--height', '900', '--exit-with-session', runner],
    { env, stdio: 'ignore', timeout: TIMEOUT_MS + 60_000 }
  );
  const text = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : 'FAIL wine-boot-check: the headless session produced no output\n';
  process.stdout.write('(ran in a headless KWin session)\n' + text);
  const code = fs.existsSync(out + '.code') ? Number(fs.readFileSync(out + '.code', 'utf8').trim()) : 1;
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(Number.isFinite(code) ? code : 1);
}

const wine = spawnSync('wine', ['--version'], { encoding: 'utf8' });
if (wine.error || wine.status !== 0) {
  console.log('SKIP wine-boot-check: wine is not installed, nothing was started');
  process.exit(0);
}
if (!fs.existsSync(EXE)) {
  console.log(`FAIL wine-boot-check: no Sakuga.exe in ${DIR} (run npm run dist:win first)`);
  process.exit(1);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-wine-boot-'));
const dataDir = path.join(work, 'data');
fs.mkdirSync(dataDir);
const evalOut = path.join(work, 'eval.json');
// Runs inside the renderer once the page has loaded: waits for the shell and
// the Browse view, then reports what it sees.
const evalJs = `(async () => {
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    if (document.querySelector('#content .browse') && document.querySelectorAll('#nav .nav-item').length > 0) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  return JSON.stringify({
    title: document.getElementById('page-title')?.textContent ?? null,
    navItems: document.querySelectorAll('#nav .nav-item').length,
    browse: !!document.querySelector('#content .browse'),
    version: document.getElementById('sidebar-footer')?.textContent ?? null,
    fonts: document.fonts ? document.fonts.status : null
  });
})()`;

console.log(`wine-boot-check: ${EXE}`);
console.log(`  ${wine.stdout.trim()}, data dir ${dataDir}`);
const started = Date.now();
const child = spawn('wine', [EXE], {
  cwd: DIR,
  env: {
    ...process.env,
    WINEDEBUG: '-all',
    SAKUGA_DATA_DIR: winPath(dataDir),
    SAKUGA_EVAL: evalJs,
    SAKUGA_EVAL_OUT: winPath(evalOut)
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let output = '';
child.stdout.on('data', (d) => (output += d));
child.stderr.on('data', (d) => (output += d));

const done = await new Promise((resolve) => {
  const timer = setTimeout(() => {
    child.kill('SIGKILL');
    resolve('timeout');
  }, TIMEOUT_MS);
  child.on('exit', () => {
    clearTimeout(timer);
    resolve('exit');
  });
});
// wineserver may keep the app's child processes for a moment after exit
spawnSync('wineserver', ['-k'], { stdio: 'ignore' });

const fails = [];
const ok = (m) => console.log(`ok   ${m}`);
const bad = (m) => {
  fails.push(m);
  console.log(`FAIL ${m}`);
};

let report = null;
if (fs.existsSync(evalOut)) {
  try {
    const raw = fs.readFileSync(evalOut, 'utf8');
    report = JSON.parse(raw.startsWith('"') ? JSON.parse(raw) : raw);
  } catch (e) {
    bad(`the in-app report is not JSON: ${String(e)}`);
  }
} else {
  bad(`the app never reported from its window (${done} after ${Math.round((Date.now() - started) / 1000)} s)`);
}
if (report) {
  ok(`the window rendered and reported after ${Math.round((Date.now() - started) / 1000)} s`);
  if (report.navItems >= 5) ok(`the shell has its navigation (${report.navItems} items)`);
  else bad(`the shell has ${report.navItems} nav items (expected >= 5)`);
  if (report.browse) ok(`the Browse view mounted (page title "${report.title}")`);
  else bad('the Browse view did not mount');
  if (report.version) ok(`the app reports its version (${report.version})`);
}

const startupLog = path.join(dataDir, 'logs', 'startup-error.log');
if (fs.existsSync(startupLog)) {
  bad(`startup-error.log was written:\n${fs.readFileSync(startupLog, 'utf8').split('\n').slice(0, 8).join('\n')}`);
} else {
  ok('no startup-error.log');
}
const logDir = path.join(dataDir, 'logs');
const logs = fs.existsSync(logDir) ? fs.readdirSync(logDir).filter((f) => f.endsWith('.log') && f !== 'startup-error.log') : [];
if (logs.length === 0) {
  bad('the app wrote no log file (it did not get as far as creating its logger)');
} else {
  const text = logs.map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('\n');
  const crashes = text
    .split('\n')
    .filter((l) => /uncaught exception|unhandled rejection|render process gone/i.test(l));
  if (crashes.length === 0) ok(`the app log has no uncaught errors (${text.split('\n').filter(Boolean).length} lines)`);
  else bad(`the app log records ${crashes.length} crash line(s):\n  ${crashes.slice(0, 5).join('\n  ')}`);
}
if (/A JavaScript error occurred/i.test(output)) bad('the main-process error dialog text appeared in the output');

fs.rmSync(work, { recursive: true, force: true });
console.log(
  fails.length === 0
    ? 'PASS wine-boot-check — the packaged exe starts, renders the shell and logs no crash under wine'
    : `FAIL wine-boot-check — ${fails.length} problem(s)`
);
console.log(
  'Not covered here (wine is not Windows): real GPU/driver paths, SmartScreen and Defender prompts, Windows-only paths outside %APPDATA%.'
);
process.exit(fails.length === 0 ? 0 : 1);
