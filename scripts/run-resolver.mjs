#!/usr/bin/env node
/**
 * Resolver integration test. NOT part of `npm test`.
 *
 * What it does:
 *   1. Starts two local fixture origins on random 127.0.0.1 ports
 *      (tests/fixtures/resolver/server.mjs): a fake "player" page and a
 *      fake "CDN" whose playlist/key/segment all REQUIRE the player page's
 *      cookie AND a Referer header (403 otherwise).
 *   2. Launches the real app with a temp SAKUGA_DATA_DIR. The in-app
 *      driver (core/resolver-test.ts) drives the REAL ResolverDriver
 *      against the fixture pages and writes a JSON result before quitting;
 *      this script asserts on it.
 *   3. Control fetches from plain Node prove the gate: without the cookie
 *      the media origin refuses (so the driver's session arm — which
 *      carries the session cookie jar — is the only one that can succeed).
 *
 * Needs a display; when DISPLAY is unset it wraps the launch in
 * `xvfb-run` if that is installed. Build first (`npm run build`) — the
 * script rebuilds automatically when dist/ is missing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startResolverFixture, FIXTURE_COOKIE } from '../tests/fixtures/resolver/server.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const electron = require('electron'); // binary path string under plain Node

if (!existsSync(path.join(root, 'dist', 'core', 'main.js'))) {
  console.log('dist/ missing — building first (npm run build)');
  const b = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

const fixture = await startResolverFixture();
const dir = mkdtempSync(path.join(os.tmpdir(), 'sakuga-resolver-'));
const out = path.join(dir, 'result.json');

const env = {
  ...process.env,
  SAKUGA_DATA_DIR: dir,
  SAKUGA_RESOLVER_TEST_OUT: out,
  SAKUGA_RESOLVER_FIXTURE: fixture.player.base
};
// Never let a previous run's mock/eval state leak into this launch.
for (const k of ['SAKUGA_ENABLE_MOCK', 'SAKUGA_EMBED_TEST_OUT', 'SAKUGA_SCREENSHOT', 'SAKUGA_DUMP_DOM', 'SAKUGA_EVAL', 'SAKUGA_EVAL_OUT', 'SAKUGA_INITIAL_HASH']) {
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
const deadline = Date.now() + 120000;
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
  }, 20000);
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

// --- control fetches (plain Node, NO cookie): the gate must refuse -------
async function control(url, headers) {
  try {
    const r = await fetch(url, { headers, redirect: 'follow' });
    const body = await r.text();
    return { status: r.status, isM3u8: body.includes('#EXTM3U'), setCookie: r.headers.get('set-cookie') || '' };
  } catch (e) {
    return { status: 0, isM3u8: false, setCookie: '', error: e.message };
  }
}
const referer = fixture.player.base + '/click';
const noCookie = await control(fixture.media.base + '/master.m3u8', { Referer: referer });
const withCookie = await control(fixture.media.base + '/master.m3u8', {
  Referer: referer,
  Cookie: FIXTURE_COOKIE
});
const keyNoCookie = await control(fixture.media.base + '/key.bin', { Referer: referer });
if (noCookie.status !== 403) failures.push(`control: master without cookie expected 403, got ${noCookie.status}`);
if (!noCookie.setCookie.includes(FIXTURE_COOKIE)) {
  failures.push(
    'control: the 403 handshake must carry Set-Cookie ' + FIXTURE_COOKIE + ' (got ' + JSON.stringify(noCookie.setCookie) + ')'
  );
}
if (withCookie.status !== 200 || !withCookie.isM3u8) {
  failures.push(`control: master with cookie + referer expected 200 + #EXTM3U, got ${withCookie.status}`);
}
if (keyNoCookie.status !== 403) failures.push(`control: key.bin without cookie expected 403, got ${keyNoCookie.status}`);

// --- driver results -------------------------------------------------------
if (res.errors && res.errors.length) failures.push('driver errors: ' + res.errors.join('; '));
// The popup must never open: at most main + one resolver window at a time,
// and back to just the main window when done.
// Cap: main window + MAX_WINDOWS (2) resolver windows. A higher count means
// a popup or an untracked window opened.
if (res.windowsMax > 3) failures.push(`BrowserWindow count reached ${res.windowsMax} (main + 2 resolver windows is 3 — a popup opened?)`);
if (res.windowsAfter !== 1) failures.push(`BrowserWindow count after: expected 1, saw ${res.windowsAfter} (resolver window not destroyed?)`);
const s = res.scenarios || {};
// 4c: the capture window must be gone right after EACH scenario, not just
// at the very end.
if (res.windowsAfterSuccess !== 1) failures.push(`windows after success: expected 1, saw ${res.windowsAfterSuccess}`);
if (res.windowsAfterTimeout !== 1) failures.push(`windows after timeout: expected 1, saw ${res.windowsAfterTimeout}`);
if (res.windowsAfterCancel !== 1) failures.push(`windows after cancel: expected 1, saw ${res.windowsAfterCancel}`);
if (res.cancelRemembered) failures.push('cancel: the cancelled server ended up in the 6 h failure memory (a cancel must not be remembered)');
const cancel = s.cancel;
if (!cancel) {
  failures.push('cancel scenario missing');
} else {
  if (!cancel.failed) failures.push('cancel: expected a failure outcome, got a success');
  if (cancel.ms > 5000) failures.push(`cancel: the promise should settle right after cancel(key), took ${cancel.ms} ms`);
}
const rapid = s.rapid;
if (!rapid) {
  failures.push('rapid scenario missing');
} else {
  if (rapid.settled !== rapid.requested) failures.push(`rapid: expected ${rapid.requested} settled resolves, saw ${rapid.settled}`);
  if (rapid.queueFull !== 0) failures.push(`rapid: ${rapid.queueFull} resolve(s) hit the 'resolver queue full' fast-fail`);
  if (rapid.timeouts !== rapid.requested) failures.push(`rapid: expected ${rapid.requested} timeouts, saw ${rapid.timeouts}`);
  // 3 x 5 s on 2 windows: the third must wait its turn, so ~10 s is the
  // floor. Much less means the queue did not actually serialize them.
  if (rapid.ms < 9000) failures.push(`rapid: ${rapid.ms} ms is below the ~10 s floor for 3 x 5 s resolves on 2 windows`);
}
// 4c: quit path — shutdown() destroys every capture window and clears the
// sessions; a resolve afterwards must fast-fail, not hang.
if (res.windowsAfterShutdown !== 1) failures.push(`windows after shutdown: expected 1, saw ${res.windowsAfterShutdown}`);
const shutdownResolve = res.shutdownResolve;
if (!shutdownResolve) {
  failures.push('shutdown resolve missing');
} else {
  if (shutdownResolve.failed !== 'error' || shutdownResolve.detail !== 'shutting down') {
    failures.push(`shutdown resolve: expected fast-fail 'shutting down', got ${JSON.stringify(shutdownResolve)}`);
  }
}

const click = s.click;
if (!click) {
  failures.push('click scenario missing');
} else {
  if (click.failed) failures.push(`click: expected success, got failed=${click.failed} (${click.detail})`);
  if (click.kind !== 'hls') failures.push(`click: expected kind hls, got ${click.kind}`);
  const mediaHost = new URL(fixture.media.base).hostname;
  if (click.host !== mediaHost) failures.push(`click: expected playlist from media origin ${mediaHost}, got ${click.host}`);
  if (click.path !== '/master.m3u8') failures.push(`click: expected /master.m3u8, got ${click.path}`);
  if (click.via !== 'session') {
    failures.push(`click: expected via=session (only the session arm carries the cookie), got ${click.via}`);
  }
}
const never = s.never;
if (!never) {
  failures.push('never scenario missing');
} else {
  if (never.failed !== 'timeout') failures.push(`never: expected failed=timeout, got ${never.failed} (${never.detail})`);
  if (never.ms < 6000) failures.push(`never: expected at least the 6000 ms timeout, took ${never.ms} ms`);
}
const challenge = s.challenge;
if (!challenge) {
  failures.push('challenge scenario missing');
} else {
  if (challenge.failed !== 'challenge') {
    failures.push(`challenge: expected failed=challenge, got ${challenge.failed} (${challenge.detail})`);
  }
}

console.log('\n=== resolver test ===');
console.log(`windows max:      ${res.windowsMax} (after: ${res.windowsAfter})`);
console.log(`click:            ${JSON.stringify(click)}`);
console.log(`never:            ${JSON.stringify(never)}`);
console.log(`challenge:        ${JSON.stringify(challenge)}`);
console.log(`cancel:           ${JSON.stringify(cancel)}  (remembered=${res.cancelRemembered})`);
console.log(`rapid:            ${JSON.stringify(rapid)}`);
console.log(`shutdown:         windows=${res.windowsAfterShutdown} resolve=${JSON.stringify(res.shutdownResolve)}`);
console.log(`control no-cookie:${JSON.stringify(noCookie)}  with-cookie: ${JSON.stringify(withCookie)}  key no-cookie: ${JSON.stringify(keyNoCookie)}`);
if (failures.length) {
  console.log('\nFAIL:');
  for (const f of failures) console.log('  - ' + f);
} else {
  console.log('\nPASS');
}

await fixture.close();
process.exit(failures.length ? 1 : 0);
