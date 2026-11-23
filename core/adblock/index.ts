/**
 * Ad/tracker blocking controller.
 *
 * - The ONLY webRequest listeners live in core/session-hooks.ts (the
 *   SessionHooks instance owned here); this module registers ONE named
 *   handler ("adblock") with it. The @ghostery/adblocker-electron handlers
 *   (onBeforeRequest / onHeadersReceived) are called THROUGH the dispatcher
 *   — enableBlockingInSession() is never used, so the library can never
 *   overwrite the session listeners.
 * - The engine loads asynchronously: startup never blocks on it, and it
 *   always succeeds (cache → seed fallback). List updates happen at most
 *   once per 24 hours or on demand (IPC adblock:update).
 * - Exemptions: non-http(s) schemes and the app's own origin are never
 * evaluated, and per-host "protection off" entries exempt a
 *   host and its subdomains.
 * - Every block is counted per host (session + all-time, persisted) and
 *   logged debounced (component "adblock", hostnames only — never URLs).
 * - IPC: adblock:status (list names, last updated, rule count, counters,
 *   top 10 blocked hosts) and adblock:update (force an update now).
 */
import path from 'node:path';
import { ipcMain } from 'electron';
import type {
  HeadersReceivedResponse,
  OnBeforeRequestListenerDetails,
  OnHeadersReceivedListenerDetails
} from 'electron';
import type { Fetch } from '@ghostery/adblocker';
import { ElectronBlocker } from '@ghostery/adblocker-electron';
import {
  SessionHooks,
  type BeforeRequestDecision,
  type HeadersReceivedDecision,
  type HookHeadersReceivedDetails,
  type HookRequestDetails,
  type RequestHandler
} from '../session-hooks';
import {
  buildUpdatedEngine,
  hostOf,
  isExempt,
  listNames,
  makeEngineConfig,
  loadEngine,
  loadSeedText,
  saveEngine,
  shouldUpdate,
  type EngineMeta
} from './engine';
import { AdblockCounters } from './counters';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Debounce: one summary log line per this many blocks. */
const LOG_EVERY = 25;
/** Persist the all-time counters every this many blocks. */
const FLUSH_EVERY = 100;
const TOP_N = 10;

export interface AdblockLogger {
  info(component: string, message: string, fields?: Record<string, unknown>): void;
  warn(component: string, message: string, fields?: Record<string, unknown>): void;
  debug(component: string, message: string, fields?: Record<string, unknown>): void;
}

export interface AdblockDeps {
  dataDir: string;
  /**
   * Origin that must never be evaluated (the dev server). null in
   * production — the app page is a file: URL, exempt by scheme.
   */
  appOrigin: string | null;
  logger: AdblockLogger;
  /** Injectable for tests; defaults to global fetch with a 60s timeout. */
  fetchImpl?: Fetch;
  /** Injectable seed text (tests); defaults to assets/filters/seed.txt. */
  seedText?: string | null;
  /** Injectable clock (tests). */
  now?: () => number;
  /** Minimum time between list updates; default 24h. */
  minUpdateIntervalMs?: number;
  /** Custom filter rules active at startup. */
  customRules?: string;
  /** Per-site "protection off" hosts at startup. */
  exemptHosts?: string[];
}

export interface AdblockStatus {
  ready: boolean;
  source: 'seed' | 'cache' | 'network';
  lists: string[];
  lastUpdated: number | null;
  ruleCount: number;
  sessionBlocked: number;
  allTimeBlocked: number;
  top: { host: string; count: number }[];
}

export interface AdblockUpdateResult {
  ok: boolean;
  updated: boolean;
  reason?: string;
  ruleCount?: number;
}

export class Adblock {
  readonly hooks: SessionHooks;
  private engine: ElectronBlocker | null = null;
  private meta: EngineMeta | null = null;
  private source: 'seed' | 'cache' | 'network' = 'seed';
  private readonly counters: AdblockCounters;
  private readonly exemptHosts = new Set<string>();
  private customRules = '';
  private customEngine: ElectronBlocker | null = null;
  private readonly pendingHosts = new Map<string, number>();
  private pendingTotal = 0;
  private updateInProgress = false;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly fetchImpl: Fetch;

  constructor(private readonly deps: AdblockDeps) {
    this.hooks = new SessionHooks((name, err) => {
      this.deps.logger.warn('adblock', `handler ${name} failed`, {
        error: err instanceof Error ? err.message : String(err)
      });
    });
    this.counters = new AdblockCounters(path.join(deps.dataDir, 'adblock-counters.json'));
    this.minIntervalMs = deps.minUpdateIntervalMs ?? DAY_MS;
    this.now = deps.now ?? (() => Date.now());
    this.fetchImpl = deps.fetchImpl ?? ((url) => fetch(url, { signal: AbortSignal.timeout(60_000) }));
    this.customRules = deps.customRules ?? '';
    for (const h of deps.exemptHosts ?? []) this.exemptHosts.add(h.toLowerCase());
  }

  /** Register the dispatcher handler and load the engine (cache, or seed). */
  async registerAndLoad(): Promise<void> {
    this.hooks.register(this.handler());
    const loaded = loadEngine(
      this.deps.dataDir,
      loadSeedText(this.deps.seedText ?? null),
      (message, fields) => this.deps.logger.warn('adblock', message, fields)
    );
    this.engine = loaded.engine;
    this.meta = loaded.meta;
    this.source = loaded.from;
    this.rebuildCustom();
    this.deps.logger.info('adblock', 'filter lists ready', {
      source: this.source,
      lists: this.meta?.lists.length ?? 0,
      ruleCount: this.meta?.ruleCount ?? 0
    });
  }

  /** Register the adblock handler in a foreign dispatcher (
   *  the resolver runs one SessionHooks per capture session so its capture
   *  handler sees every request before the adblock handler acts). */
  registerIn(hooks: SessionHooks): void {
    hooks.register(this.handler());
  }

  /** Full startup for the main process (IPC + update scheduling). */
  async start(): Promise<void> {
    await this.registerAndLoad();
    ipcMain.handle('adblock:status', () => this.status());
    ipcMain.handle('adblock:update', () => this.update(true));
    // Async and non-blocking: a failed update keeps the current engine.
    if (shouldUpdate(this.meta, this.now(), false, this.minIntervalMs)) {
      void this.update(false);
    }
  }

  /** Fetch and install the "ads and tracking" lists. */
  async update(force: boolean): Promise<AdblockUpdateResult> {
    if (this.updateInProgress) return { ok: false, updated: false, reason: 'update in progress' };
    if (!shouldUpdate(this.meta, this.now(), force, this.minIntervalMs)) {
      return { ok: false, updated: false, reason: 'up-to-date' };
    }
    this.updateInProgress = true;
    try {
      const engine = await buildUpdatedEngine(this.fetchImpl);
      const meta: EngineMeta = {
        lists: listNames(),
        lastUpdated: this.now(),
        ruleCount: engine.getFilters().networkFilters.length
      };
      saveEngine(this.deps.dataDir, engine, meta);
      this.engine = engine;
      this.meta = meta;
      this.source = 'network';
      this.deps.logger.info('adblock', 'filter lists updated', {
        lists: meta.lists.length,
        ruleCount: meta.ruleCount
      });
      return { ok: true, updated: true, ruleCount: meta.ruleCount };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.deps.logger.warn('adblock', 'filter list update failed; keeping current engine', {
        error: message
      });
      return { ok: false, updated: false, reason: message };
    } finally {
      this.updateInProgress = false;
    }
  }

  status(): AdblockStatus {
    const engine = this.engine;
    return {
      ready: engine !== null,
      source: this.source,
      lists: this.meta?.lists ?? ['seed'],
      lastUpdated: this.meta?.lastUpdated ?? null,
      ruleCount: engine ? engine.getFilters().networkFilters.length : 0,
      sessionBlocked: this.counters.sessionTotal(),
      allTimeBlocked: this.counters.allTimeTotal(),
      top: this.counters.top(TOP_N)
    };
  }

  /** Per-host "protection off": exempts the host and subdomains. */
  addExemptHost(host: string): void {
    this.exemptHosts.add(host.toLowerCase());
  }

  removeExemptHost(host: string): void {
    this.exemptHosts.delete(host.toLowerCase());
  }

  exemptHostList(): string[] {
    return [...this.exemptHosts];
  }

  /** Replace the per-site "protection off" list. */
  setExemptHosts(hosts: string[]): void {
    this.exemptHosts.clear();
    for (const h of hosts) this.exemptHosts.add(h.toLowerCase());
  }

  /**
 * Validate and apply custom filter rules. The adblocker parser
   * is lenient — unparseable lines are inert and never throw at match time
   * — so validation is: string + size limit + a parse attempt. A throwing
   * parse is reported and the previous rules stay active.
   */
  setCustomRules(text: string): { ok: boolean; error?: string } {
    const trimmed = text.slice(0, 10_000);
    if (trimmed.trim() === '') {
      this.customRules = '';
      this.customEngine = null;
      return { ok: true };
    }
    try {
      this.customEngine = ElectronBlocker.parse(trimmed, makeEngineConfig());
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.deps.logger.warn('adblock', 'custom rules failed to parse; previous rules kept', {
        error: message
      });
      return { ok: false, error: message };
    }
    this.customRules = trimmed;
    return { ok: true };
  }

  customRulesText(): string {
    return this.customRules;
  }

  /** Re-parse the stored custom rules (after the base engine (re)loads). */
  private rebuildCustom(): void {
    const text = this.customRules;
    if (text.trim() === '') {
      this.customEngine = null;
      return;
    }
    try {
      this.customEngine = ElectronBlocker.parse(text, makeEngineConfig());
    } catch (e) {
      this.customEngine = null;
      this.deps.logger.warn('adblock', 'stored custom rules failed to parse; ignored', {
        error: e instanceof Error ? e.message : String(e)
      });
    }
  }

  /** Persist counters and emit any pending block log. Call on quit. */
  flush(): void {
    this.emitBlockLog();
    this.counters.flush();
  }

  // ------------------------------------------------------------------ //
  // Dispatcher handler                                                  //
  // ------------------------------------------------------------------ //

  private handler(): RequestHandler {
    return {
      name: 'adblock',
      beforeRequest: (d: HookRequestDetails) => this.decideBeforeRequest(d),
      onHeadersReceived: (d: HookHeadersReceivedDetails) => this.decideHeadersReceived(d)
    };
  }

  private decideBeforeRequest(d: HookRequestDetails): BeforeRequestDecision {
    const engine = this.engine;
    if (engine === null) return undefined;
    if (isExempt(d.url, this.deps.appOrigin)) return undefined;
    const host = hostOf(d.url);
    if (this.exemptHosts.size > 0 && hostIsExempt(host, this.exemptHosts)) return undefined;
    const details = d as unknown as OnBeforeRequestListenerDetails;
    const box: { d?: { cancel?: boolean; redirectURL?: string } } = {};
    engine.onBeforeRequest(details, (r) => {
      box.d = r;
    });
    const decision = box.d;
    if (decision !== undefined && (decision.cancel === true || typeof decision.redirectURL === 'string')) {
      this.onBlocked(host);
      return decision;
    }
    // Custom rules are checked second: base lists win.
    const custom = this.customEngine;
    if (custom !== null) {
      const cbox: { d?: { cancel?: boolean; redirectURL?: string } } = {};
      custom.onBeforeRequest(details, (r) => {
        cbox.d = r;
      });
      const cd = cbox.d;
      if (cd !== undefined && (cd.cancel === true || typeof cd.redirectURL === 'string')) {
        this.onBlocked(host);
        return cd;
      }
    }
    return undefined;
  }

  private decideHeadersReceived(d: HookHeadersReceivedDetails): HeadersReceivedDecision {
    const engine = this.engine;
    if (engine === null) return undefined;
    if (isExempt(d.url, this.deps.appOrigin)) return undefined;
    if (this.exemptHosts.size > 0 && hostIsExempt(hostOf(d.url), this.exemptHosts)) {
      return undefined;
    }
    const details = d as unknown as OnHeadersReceivedListenerDetails;
    const run = (eng: ElectronBlocker): HeadersReceivedDecision | undefined => {
      const box: { d?: HeadersReceivedDecision } = {};
      eng.onHeadersReceived(details, (r: HeadersReceivedResponse) => {
        box.d =
          r.responseHeaders === undefined
            ? undefined
            : { responseHeaders: r.responseHeaders as Record<string, string[]> };
      });
      return box.d;
    };
    const base = run(engine);
    if (base !== undefined) return base;
    const custom = this.customEngine;
    return custom !== null ? run(custom) : undefined;
  }

  private onBlocked(host: string): void {
    this.counters.blocked(host);
    this.pendingHosts.set(host, (this.pendingHosts.get(host) ?? 0) + 1);
    this.pendingTotal += 1;
    if (this.pendingTotal >= LOG_EVERY) this.emitBlockLog();
    if (this.counters.allTimeTotal() % FLUSH_EVERY === 0) this.counters.flush();
  }

  private emitBlockLog(): void {
    if (this.pendingTotal === 0) return;
    const top: { host: string; count: number }[] = [...this.pendingHosts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([host, count]) => ({ host, count }));
    // Hostnames only — never full URLs with query strings.
    this.deps.logger.info('adblock', `blocked ${this.pendingTotal} requests`, { top });
    this.pendingHosts.clear();
    this.pendingTotal = 0;
  }
}

/** Exact host match or subdomain match (ads.example covers x.ads.example). */
function hostIsExempt(host: string, exempt: Set<string>): boolean {
  for (const h of exempt) {
    if (host === h || host.endsWith(`.${h}`)) return true;
  }
  return false;
}
