/**
 * In-app driver for the resolver integration test.
 *
 * Runs only when SAKUGA_RESOLVER_TEST_OUT is set (scripts/run-resolver.mjs).
 * It drives the REAL ResolverDriver against the local fixture origins
 * (tests/fixtures/resolver/server.mjs) and writes a JSON result the script
 * asserts on:
 *   - /click: the player does nothing until clicked, a transparent overlay
 *     swallows the first click and attempts a popup, the page sets a
 *     cookie, and the second click makes the player fetch the master
 *     playlist from the media origin (which requires cookie + Referer).
 *     Expected: success, kind hls, the media origin's master.m3u8, via
 *     "session" (the cookie only exists in the capture session).
 *   - /never: nothing ever plays -> failure "timeout" at the configured
 *     timeout.
 *   - /challenge: a bot-check-looking page -> failure "challenge".
 * Step 4c adds two more scenarios:
 *   - cancel: a /never resolve with a cancelKey; the driver's cancel(key)
 *     is called mid-flight and must destroy the capture window, settle the
 *     promise fast, and NOT remember a failure for the server.
 *   - rapid: three /never resolves started at once (two episodes requested
 *     rapidly) -> the queue absorbs the overflow and the MAX_WINDOWS cap
 *     holds (never more than main + 2 resolver windows).
 * It also samples BrowserWindow.getAllWindows() so the script can assert
 * the popup never opened (count never above main + MAX_WINDOWS=2 resolver
 * windows) and that the capture window is destroyed after each scenario.
 */
import fs from 'node:fs';
import { app, BrowserWindow } from 'electron';
import { hostPath, type ResolveResult } from './resolver/capture';
import type { ResolverDriver } from './resolver/driver';

export interface ResolverScenarioOutcome {
  /** Present on failure: the closed ResolveFailureReason. */
  failed?: string;
  /** Present on failure: sanitized detail (no URLs with queries). */
  detail?: string;
  /** Present on success. */
  kind?: string;
  host?: string | null;
  path?: string | null;
  via?: string;
  /** Wall time for the whole resolveEmbed call, ms. */
  ms: number;
}

export interface ResolverRapidOutcome {
  requested: number;
  /** Resolves that settled (success or failure). */
  settled: number;
  /** Settled with the 'resolver queue full' fast-fail (must stay 0 here). */
  queueFull: number;
  /** Settled as the expected timeout (the /never pages never play). */
  timeouts: number;
  ms: number;
}

export interface ResolverTestResult {
  ok: boolean;
  /** Max BrowserWindow count observed (main window + at most MAX_WINDOWS=2 resolver windows). */
  windowsMax: number;
  /** BrowserWindow count after all scenarios (must be 1: the main window). */
  windowsAfter: number;
  /** 4c: window counts right after each scenario settles (each must be 1). */
  windowsAfterSuccess: number;
  windowsAfterTimeout: number;
  windowsAfterCancel: number;
  /** 4c: window count right after shutdown() — the quit path. */
  windowsAfterShutdown: number;
  /** 4c: a resolve attempted after shutdown must fast-fail ('shutting down'). */
  shutdownResolve: ResolverScenarioOutcome | null;
  /** 4c: the cancelled server must NOT be in the 6 h failure memory. */
  cancelRemembered: boolean;
  scenarios: {
    click: ResolverScenarioOutcome | null;
    never: ResolverScenarioOutcome | null;
    challenge: ResolverScenarioOutcome | null;
    cancel: ResolverScenarioOutcome | null;
    rapid: ResolverRapidOutcome | null;
  };
  errors: string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function toOutcome(r: ResolveResult, ms: number): ResolverScenarioOutcome {
  if ('failed' in r) return { failed: r.failed, detail: r.detail, ms };
  const hp = hostPath(r.url);
  return { kind: r.kind, host: hp?.host ?? null, path: hp?.path ?? null, via: r.via, ms };
}

export async function runResolverTest(
  out: string,
  fixtureBase: string,
  driver: ResolverDriver | null
): Promise<void> {
  const result: ResolverTestResult = {
    ok: false,
    windowsMax: 0,
    windowsAfter: 0,
    windowsAfterSuccess: 0,
    windowsAfterTimeout: 0,
    windowsAfterCancel: 0,
    windowsAfterShutdown: 0,
    shutdownResolve: null,
    cancelRemembered: false,
    scenarios: { click: null, never: null, challenge: null, cancel: null, rapid: null },
    errors: []
  };
  const watch = setInterval(() => {
    const n = BrowserWindow.getAllWindows().length;
    if (n > result.windowsMax) result.windowsMax = n;
  }, 200);
  try {
    if (!driver) throw new Error('resolver driver not created');

    // Scenario 1: the full chain — cookie, overlay + popup attempt, click
    // to start, playlist from the gated second origin.
    const t1 = Date.now();
    const r1 = await driver.resolveEmbed(fixtureBase + '/click', {
      serverKey: 'fixture-click',
      referer: fixtureBase + '/watch.html'
    });
    result.scenarios.click = toOutcome(r1, Date.now() - t1);

    result.windowsAfterSuccess = BrowserWindow.getAllWindows().length;

    // Scenario 2: the page never plays -> timeout at the configured 6 s.
    const t2 = Date.now();
    const r2 = await driver.resolveEmbed(fixtureBase + '/never', { timeoutMs: 6000 });
    result.scenarios.never = toOutcome(r2, Date.now() - t2);
    result.windowsAfterTimeout = BrowserWindow.getAllWindows().length;

    // Scenario 3: a challenge-looking page -> aborted as "challenge".
    const t3 = Date.now();
    const r3 = await driver.resolveEmbed(fixtureBase + '/challenge', { timeoutMs: 15000 });
    result.scenarios.challenge = toOutcome(r3, Date.now() - t3);

    // Scenario 4: cancel an in-flight resolve. /never never plays, so
    // without the cancel this would run the full 30 s; driver.cancel must
    // destroy the capture window and settle the promise fast instead.
    const cancelKey = 'fixture-cancel';
    const t4 = Date.now();
    const p4 = driver.resolveEmbed(fixtureBase + '/never', {
      timeoutMs: 30000,
      serverKey: cancelKey,
      cancelKey
    });
    await sleep(1500);
    driver.cancel(cancelKey);
    const r4 = await p4;
    result.scenarios.cancel = toOutcome(r4, Date.now() - t4);
    result.cancelRemembered = driver
      .listFailureMemory()
      .some((f) => f.serverKey === cancelKey);
    result.windowsAfterCancel = BrowserWindow.getAllWindows().length;

    // Scenario 5: three episodes requested rapidly. Two capture
    // windows run at once (MAX_WINDOWS), the third waits in the queue
    // (MAX_QUEUE 8) and then runs. All must settle as timeouts; none may
    // hit the 'resolver queue full' fast-fail.
    const t5 = Date.now();
    const rapid = await Promise.all(
      [1, 2, 3].map((i) =>
        driver
          .resolveEmbed(`${fixtureBase}/never?rapid=${i}`, { timeoutMs: 5000 })
          .catch((e) => ({
            failed: 'error' as const,
            detail: e instanceof Error ? e.message : String(e)
          }))
      )
    );
    result.scenarios.rapid = {
      requested: 3,
      settled: rapid.length,
      queueFull: rapid.filter((r) => 'failed' in r && r.detail === 'resolver queue full').length,
      timeouts: rapid.filter((r) => 'failed' in r && r.failed === 'timeout').length,
      ms: Date.now() - t5
    };

    result.windowsAfter = BrowserWindow.getAllWindows().length;

    // Scenario 6: the quit path. main.ts wires will-quit ->
    // resolver.shutdown(); run the same teardown here so the test proves
    // every capture window is destroyed and the session is cleared, and
    // that a resolve after shutdown fast-fails instead of hanging.
    await driver.shutdown();
    result.windowsAfterShutdown = BrowserWindow.getAllWindows().length;
    const t6 = Date.now();
    const r6 = await driver.resolveEmbed(fixtureBase + '/never', {});
    result.shutdownResolve = toOutcome(r6, Date.now() - t6);
    result.ok = true;
  } catch (e) {
    result.errors.push(e instanceof Error ? e.message : String(e));
  } finally {
    clearInterval(watch);
    fs.writeFileSync(out, JSON.stringify(result, null, 2));
    setTimeout(() => app.quit(), 300);
  }
}
