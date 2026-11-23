/**
 * LIVE embed-protection test. NOT part of `npm test` — it hits the
 * real sites. Run with:  npm run test:live
 *
 * For each bundled real extension that serves embed streams:
 *   1. search a popular title,
 *   2. resolve a real embed stream URL (getEpisodes -> getServers -> getStream),
 *   3. launch the real app headless with the in-app driver
 *      (core/embed-test.ts, triggered by SAKUGA_EMBED_TEST_OUT) pointed at
 *      that episode, driving FIVE real clicks (CDP) across the control
 *      areas and the center of the embed,
 *   4. assert the BrowserWindow count stays 1, the main window URL never
 *      changes, no file is downloaded, and the main frame logged no console
 *      errors; record how many popups / redirects / downloads / ad requests
 *      the guard and the ad blocker blocked.
 *
 * If a real embed does not load in the default (Standard) protection mode,
 * that is recorded in the test output; the hard invariants above still apply
 * to whatever the guard observed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadExtensions } from '../../core/extensions/loader';

const require = createRequire(import.meta.url);
const root = path.join(__dirname, '..', '..');
const electron = require('electron'); // binary path string under plain Node

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Five clicks, iframe-relative CSS px: control-bar row, center, bottom
 *  control area (the real players put their UI in roughly these places). */
const LIVE_CLICK_PLAN: [number, number][] = [
  [70, 40],
  [190, 40],
  [310, 40],
  [640, 300],
  [640, 640]
];

interface ExtLike {
  metadata: { id: string; name: string };
  search: (q: string, p?: number) => Promise<unknown>;
  getEpisodes: (id: string) => Promise<unknown>;
  getServers: (id: string) => Promise<unknown>;
  getStream: (id: string) => Promise<unknown>;
}

function loadExt(id: string): ExtLike {
  const extRoot = path.join(root, 'extensions');
  const report = loadExtensions(extRoot, 30000);
  const ext = report.loaded.find((e) => e.metadata.id === id) as ExtLike | undefined;
  if (!ext) {
    throw new Error(id + ' not loaded: ' + JSON.stringify(report.failures));
  }
  return ext;
}

interface Resolved {
  extId: string;
  animeId: string;
  animeTitle: string;
  episodeId: string;
  episodeTitle: string;
  serverId: string;
  serverName: string;
  stream: { url: string; type: string };
}

/** Search a popular title and resolve one embed stream for the first result. */
async function resolveEmbed(extId: string, query: string): Promise<Resolved> {
  const ext = loadExt(extId);
  const found = (await ext.search(query, 1)) as Array<{
    title?: unknown;
    id?: unknown;
  }>;
  assert.equal((found as { error?: unknown }).error, undefined, 'search error');
  assert.ok(Array.isArray(found) && found.length > 0, 'search returned no entries');
  const entry = found[0];
  const animeId = String(entry.id);
  const animeTitle = String(entry.title);

  const eps = (await ext.getEpisodes(animeId)) as Array<{
    id?: unknown;
    title?: unknown;
    number?: unknown;
  }>;
  assert.ok(Array.isArray(eps) && eps.length > 0, 'no episodes resolved');
  const ep = eps[0];

  const servers = (await ext.getServers(String(ep.id))) as Array<{
    name?: unknown;
    id?: unknown;
  }>;
  assert.ok(Array.isArray(servers) && servers.length > 0, 'no servers resolved');
  for (const s of servers) {
    const st = (await ext.getStream(String(s.id))) as {
      error?: unknown;
      url?: unknown;
      type?: unknown;
    };
    if (st.error) continue;
    if (st.type === 'embed' && typeof st.url === 'string') {
      return {
        extId,
        animeId,
        animeTitle,
        episodeId: String(ep.id),
        episodeTitle: String(ep.title ?? ''),
        serverId: String(s.id),
        serverName: String(s.name ?? ''),
        stream: { url: st.url, type: 'embed' }
      };
    }
  }
  throw new Error(
    extId + ': no embed server resolved for ' + animeTitle + ' ' + String(ep.id)
  );
}

interface RunOutcome {
  res: Record<string, unknown> & {
    ok?: boolean;
    windowsMax?: number;
    urlChanged?: boolean;
    mainUrlBefore?: string;
    mainUrlAfter?: string;
    downloads?: { filename: string; completed: boolean }[];
    guard: Record<string, number> | null;
    clicks?: number;
    errors?: string[];
    consoleErrors?: string[];
  };
  dataDir: string;
}

/** Launch the real app once with the in-app driver; return the result JSON. */
async function runApp(hash: string): Promise<RunOutcome | null> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sakuga-live-'));
  const out = path.join(dir, 'result.json');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SAKUGA_DATA_DIR: dir,
    SAKUGA_EMBED_TEST_OUT: out,
    SAKUGA_INITIAL_HASH: hash,
    SAKUGA_EMBED_CLICK_PLAN: JSON.stringify(LIVE_CLICK_PLAN)
  };
  for (const k of ['SAKUGA_SCREENSHOT', 'SAKUGA_DUMP_DOM', 'SAKUGA_EVAL', 'SAKUGA_EVAL_OUT']) {
    delete env[k];
  }
  let cmd: string[];
  if (process.env.DISPLAY) {
    cmd = [electron, '.'];
  } else {
    const r = spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' });
    if (r.error) throw new Error('no DISPLAY and xvfb-run is not installed');
    cmd = ['xvfb-run', '-a', electron, '.'];
  }
  const child = spawn(cmd[0], cmd.slice(1), {
    cwd: root,
    env,
    stdio: ['ignore', 'ignore', 'ignore']
  });
  const deadline = Date.now() + 120000;
  while (!existsSync(out) && Date.now() < deadline && child.exitCode === null) {
    await sleep(300);
  }
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve();
    const t = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      resolve();
    }, 20000);
    child.on('close', () => {
      clearTimeout(t);
      resolve();
    });
  });
  if (!existsSync(out)) {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
    return null;
  }
  const res = JSON.parse(readFileSync(out, 'utf8')) as RunOutcome['res'];
  return { res, dataDir: dir };
}

/** adblock counters: the temp data dir is fresh, so all-time == this run. */
function adblockBlocked(dataDir: string): number {
  try {
    const raw = JSON.parse(
      readFileSync(path.join(dataDir, 'adblock-counters.json'), 'utf8')
    ) as { allTime?: [string, number][] };
    return (raw.allTime ?? []).reduce((n, [, c]) => n + c, 0);
  } catch {
    return 0;
  }
}

async function runForSource(extId: string, query: string): Promise<Resolved> {
  const r = await resolveEmbed(extId, query);
  console.log(
    `[${extId}] ${r.animeTitle} — ep ${r.episodeId} (${r.episodeTitle}) via ${r.serverName} -> ${r.stream.url}`
  );
  const hash =
    `#/play/${encodeURIComponent(r.extId)}/${encodeURIComponent(r.animeId)}` +
    `/${encodeURIComponent(r.episodeId)}/${encodeURIComponent(r.serverId)}`;
  const run = await runApp(hash);
  assert.ok(run, extId + ': the app never wrote a result (single-instance lock held?)');
  const res = run.res;
  const embeddedLoaded = !(res.errors ?? []).some((e) =>
    e.includes('embed iframe never appeared')
  );
  const guard = res.guard ?? {};
  const blocked = {
    popups: guard['popup'] ?? 0,
    redirects: guard['top-navigation'] ?? 0,
    schemes: guard['scheme'] ?? 0,
    downloads: guard['download'] ?? 0,
    permissions: guard['permission'] ?? 0,
    adRequests: adblockBlocked(run.dataDir)
  };
  console.log(
    `[${extId}] clicks: ${res.clicks} | embed loaded: ${embeddedLoaded ? 'yes' : 'NO — recorded, not loadable in Standard mode'}`
  );
  console.log(
    `[${extId}] blocked: ${JSON.stringify(blocked)} | windows max: ${res.windowsMax} | url changed: ${res.urlChanged ? 'yes' : 'no'}`
  );

  // Hard invariants (the design's assertions):
  assert.equal(res.windowsMax, 1, 'BrowserWindow count must stay 1');
  assert.equal(
    res.urlChanged,
    false,
    `main window URL changed to ${res.mainUrlAfter}`
  );
  const completed = (res.downloads ?? []).filter((d) => d.completed);
  assert.equal(
    completed.length,
    0,
    'files downloaded: ' + completed.map((d) => d.filename).join(', ')
  );
  // Console noise that third-party players legitimately trigger under the
  // browser's DEFAULT permissions policy (e.g. flixcloud calling
  // navigator.wakeLock in the iframe) is recorded, not failed on: it is
  // embed behaviour, not an app defect. Every other main-frame console
  // error still fails the test.
  const consoleErrors = res.consoleErrors ?? [];
  const policyNoise = consoleErrors.filter((m) =>
    m.includes('Permissions policy violation')
  );
  const appErrors = consoleErrors.filter(
    (m) => !m.includes('Permissions policy violation')
  );
  if (policyNoise.length > 0) {
    console.log(
      `[${extId}] recorded: ${policyNoise.length} permissions-policy violation(s) from the embed's own API usage (default browser policy, not an app error)`
    );
  }
  assert.equal(
    appErrors.length,
    0,
    'main frame console errors: ' + appErrors.join(' | ').slice(0, 400)
  );
  assert.ok(
    (res.clicks ?? 0) > 0,
    extId + ': no clicks were driven (embed never appeared?)'
  );
  return r;
}

test('live: anikoto real embed is protected (megaplay.buzz)', async () => {
  await runForSource('anikoto', 'naruto');
}, 300000);

test('live: reanime real embed is protected (flixcloud.cc)', async () => {
  await runForSource('reanime', 'naruto');
}, 300000);
