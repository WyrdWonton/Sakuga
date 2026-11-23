#!/usr/bin/env node
/**
 * Embed-protection integration test. NOT part of `npm test`.
 *
 * What it does:
 *   1. Starts two local fixture origins on random 127.0.0.1 ports (a fake
 *      "ad player" + a "scam" pop-up target) — tests/fixtures/embed/.
 *   2. Launches the real app with a temp SAKUGA_DATA_DIR. The mock
 *      extension exposes a "Mock Embed" server only because
 *      SAKUGA_EMBED_FIXTURE is set, pointing at the fake player.
 *   3. The in-app driver (core/embed-test.ts) pins the window and drives
 *      REAL clicks into the embed iframe via CDP
 *      (webContents.debugger + Input.dispatchMouseEvent — the same full
 *      input pipeline Puppeteer uses; Electron 44's sendInputEvent
 *      dispatches to the top frame only and cannot reach a cross-origin
 *      child frame, and OS-level xdotool clicks are unusable in this
 *      environment). The driver writes a JSON result before quitting;
 *      this script asserts on it.
 *   4. This script asserts: the BrowserWindow count stays 1, the main
 *      window URL never changes, no files are downloaded, and (from step
 *      1b on) the guard counters match the fixture beacon counts.
 *
 * Needs a display; when DISPLAY is unset it wraps the launch in
 * `xvfb-run` if that is installed. Build first (`npm run build`) — the
 * script rebuilds automatically when dist/ is missing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startFixture } from '../tests/fixtures/embed/server.mjs';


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

const fixture = await startFixture();
const dir = mkdtempSync(path.join(os.tmpdir(), 'sakuga-embed-'));
__scratchDirs.add(dir);
const out = path.join(dir, 'result.json');

const env = {
  ...process.env,
  SAKUGA_DATA_DIR: dir,
  SAKUGA_ENABLE_MOCK: '1',
  SAKUGA_EMBED_FIXTURE: fixture.player.base,
  SAKUGA_EMBED_TEST_OUT: out,
  // Explicit server in the hash so the player opens the mock embed directly.
  SAKUGA_INITIAL_HASH: '#/play/mock/naruto-shippuden/naruto-shippuden:e1/mock-embed'
};
for (const k of ['SAKUGA_SCREENSHOT', 'SAKUGA_DUMP_DOM', 'SAKUGA_EVAL', 'SAKUGA_EVAL_OUT']) {
  delete env[k];
}

let cmd;
if (process.env.DISPLAY) {
  cmd = [electron, '.'];
} else {
  const r = spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' });
  if (r.error) {
    console.error('FAIL: no DISPLAY and xvfb-run is not installed');
    await fixture.close();
    process.exit(2);
  }
  cmd = ['xvfb-run', '-a', electron, '.'];
}

const child = spawn(cmd[0], cmd.slice(1), { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deadline = Date.now() + 90000;
while (!existsSync(out) && Date.now() < deadline && child.exitCode === null) {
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
  console.error(
    'FAIL: no result file — the app never reached the test driver ' +
      '(exit code ' + code + '). Is another Sakuga instance holding the single-instance lock?'
  );
  await fixture.close();
  process.exit(1);
}

const res = JSON.parse(readFileSync(out, 'utf8'));
const beacons = fixture.stats.object();
res.beacons = beacons;

if (res.errors && res.errors.length) failures.push('driver errors: ' + res.errors.join('; '));
if (res.windowsMax !== 1) failures.push(`BrowserWindow count: expected 1, saw ${res.windowsMax}`);
if (res.urlChanged) failures.push(`main window URL changed to ${res.mainUrlAfter}`);
const completed = (res.downloads || []).filter((d) => d.completed);
if (completed.length > 0) {
  failures.push(`files downloaded: ${completed.map((d) => d.filename).join(', ')}`);
}
// Guard counters must account for every attempt the fixture page
// made. Mapping: beacons -> guard kinds.
const MAP = {
  popup: ['popup', 'anchor', 'form', 'overlay'], // new-window requests
  'top-navigation': ['topnav'],
  scheme: ['intent', 'magnet', 'mailto'],
  download: ['download']
};
// Frame/window hardening.
const h = res.hardening || {};
if (!h.mainFrame) {
  failures.push('hardening: main frame check missing');
} else {
  if (h.mainFrame.sakuga !== 'object') failures.push(`hardening: window.sakuga in main frame is ${h.mainFrame.sakuga}, expected object`);
  for (const g of ['ipcRenderer', 'require', 'process']) {
    if (h.mainFrame[g] !== 'undefined') failures.push(`hardening: window.${g} visible in main frame (${h.mainFrame[g]})`);
  }
  if (h.mainFrame.webview !== 'undefined') failures.push('hardening: webviewTag appears enabled (HTMLWebViewElement present)');
}
if (h.iframeSakuga !== undefined && h.iframeSakuga !== 'undefined') {
  failures.push(`hardening: window.sakuga visible inside embed iframe (${h.iframeSakuga})`);
}
if (h.iframeNode) {
  for (const g of ['require', 'process']) {
    if (h.iframeNode[g] !== 'undefined') failures.push(`hardening: window.${g} visible in embed sub-frame (nodeIntegrationInSubFrames?)`);
  }
}
if (h.iframeTopSakuga !== undefined && !String(h.iframeTopSakuga).startsWith('blocked:')) {
  failures.push(`hardening: cross-origin top.sakuga access not blocked (${h.iframeTopSakuga})`);
}
if (Array.isArray(res.consoleErrors) && res.consoleErrors.length > 0) {
  failures.push('console errors: ' + res.consoleErrors.join(' | ').slice(0, 400));
}
if (res.guard === null) {
  failures.push('guard counters missing (core/embed-guard.ts not implemented yet)');
} else {
  for (const [kind, kinds] of Object.entries(MAP)) {
    const expected = kinds.reduce((n, k) => n + (beacons[k] || 0), 0);
    const got = res.guard[kind] || 0;
    if (got !== expected) {
      failures.push(`guard '${kind}': got ${got}, expected ${expected} (beacons: ${JSON.stringify(Object.fromEntries(kinds.map((k) => [k, beacons[k] || 0])))})`);
    }
  }
  if ((beacons.popup || 0) === 0) failures.push('no attempts were recorded (fixture page never clicked?)');
}

console.log('\n=== embed test ===');
console.log(`clicks driven: ${res.clicks}`);
console.log(`windows max:    ${res.windowsMax}`);
console.log(`url changed:    ${res.urlChanged ? 'yes -> ' + res.mainUrlAfter : 'no'}`);
console.log(`downloads:      ${completed.length} completed`);
console.log(`beacons:        ${JSON.stringify(beacons)}`);
console.log(`guard:          ${JSON.stringify(res.guard)}`);
if (failures.length) {
  console.log('\nFAIL:');
  for (const f of failures) console.log('  - ' + f);
} else {
  console.log('\nPASS');
}

await fixture.close();
process.exit(failures.length ? 1 : 0);
