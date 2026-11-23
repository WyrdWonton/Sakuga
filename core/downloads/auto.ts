/**
 * Automatic downloads: runs every rule (new episodes, keep ahead, clean up)
 * against its source's episode list and queues through the normal queue.
 *
 * Episode lists are fetched per rule at most every LIST_TTL_MS; the other
 * kicks (progress saved, a download finished, the timer) plan from the
 * cached list, so watching an episode tops the window up without a request.
 */
import { planCleanup, planRule, type DownloadRule } from '../../shared/auto-downloads';

export const LIST_TTL_MS = 30 * 60 * 1000;
const TICK_MS = 5 * 60 * 1000;
const FETCH_AT_A_TIME = 2;
/** a rule's job that has not finished within a week is no longer "its" for the notice */
const QUEUED_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface EpisodeRef {
  number: number;
  episodeId: string;
}

export interface AutoDeps {
  listRules(): DownloadRule[];
  episodes(rule: DownloadRule): Promise<EpisodeRef[] | { error: true; message: string }>;
  /** numbers downloaded (present) or queued for the rule's title */
  have(rule: DownloadRule): Set<number>;
  /** downloaded items of the rule's title, for clean up */
  downloaded(rule: DownloadRule): Array<{ titleId: string; key: string; number: number }>;
  watchedAt(rule: DownloadRule): Map<number, number>;
  /** queue items; throws with a message the rule shows */
  enqueue(rule: DownloadRule, items: EpisodeRef[]): { added: number };
  remove(titleId: string, keys: string[]): void;
  setChecked(id: number, baseline: number | null, error: string): void;
  paused(): boolean;
  now?(): number;
  log?(msg: string, data?: Record<string, unknown>): void;
}

interface Cached {
  at: number;
  list: EpisodeRef[] | null;
  error: string;
}

export class AutoDownloads {
  private cache = new Map<number, Cached>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  /** media|source|episodeId -> when a rule queued it (for the "downloaded" notice) */
  private queued = new Map<string, number>();

  constructor(private readonly d: AutoDeps) {}

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  start(delayMs = 20_000): void {
    if (this.timer) return;
    this.startTimer = setTimeout(() => void this.kick(), delayMs);
    this.timer = setInterval(() => void this.kick(), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.startTimer) clearTimeout(this.startTimer);
    this.timer = null;
    this.startTimer = null;
  }

  /** Drop a rule's cached list (the rule changed): the next run fetches it. */
  forget(ruleId: number): void {
    this.cache.delete(ruleId);
  }

  /** True once for a job a rule queued. */
  takeQueued(media: string, sourceId: string, episodeId: string): boolean {
    const k = `${media}|${sourceId}|${episodeId}`;
    const at = this.queued.get(k);
    this.queued.delete(k);
    return at !== undefined && this.now() - at < QUEUED_TTL_MS;
  }

  /** Run every rule (coalesced: a kick during a run runs once more after it). */
  kick(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.runAll();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async runAll(): Promise<void> {
    if (this.d.paused()) return;
    const rules = this.d.listRules();
    const live = new Set(rules.map((r) => r.id));
    for (const id of [...this.cache.keys()]) if (!live.has(id)) this.cache.delete(id);
    // fetch the stale lists, a few at a time
    const stale = rules.filter((r) => (r.newEps || r.keepAhead > 0) && this.isStale(r));
    for (let i = 0; i < stale.length; i += FETCH_AT_A_TIME) {
      await Promise.all(stale.slice(i, i + FETCH_AT_A_TIME).map((r) => this.fetch(r)));
    }
    for (const r of rules) {
      if (this.d.paused()) return;
      this.runRule(r);
    }
  }

  private isStale(r: DownloadRule): boolean {
    const c = this.cache.get(r.id);
    return !c || this.now() - c.at >= LIST_TTL_MS;
  }

  private async fetch(r: DownloadRule): Promise<void> {
    let got: EpisodeRef[] | { error: true; message: string };
    try {
      got = await this.d.episodes(r);
    } catch (e) {
      got = { error: true, message: e instanceof Error ? e.message : String(e) };
    }
    if (Array.isArray(got)) this.cache.set(r.id, { at: this.now(), list: got, error: '' });
    else this.cache.set(r.id, { at: this.now(), list: null, error: got.message || 'The source did not answer.' });
  }

  private runRule(r: DownloadRule): void {
    const c = this.cache.get(r.id);
    let baseline = r.baseline;
    let error = c?.error ?? '';
    if ((r.newEps || r.keepAhead > 0) && c?.list) {
      const byNumber = new Map(c.list.map((e) => [e.number, e]));
      const plan = planRule({
        newEps: r.newEps,
        keepAhead: r.keepAhead,
        baseline: r.baseline,
        listed: c.list.map((e) => e.number),
        watched: new Set(this.d.watchedAt(r).keys()),
        have: this.d.have(r)
      });
      baseline = plan.baseline;
      if (plan.skippedNew) error = `${plan.skippedNew} older ${r.media === 'manga' ? 'chapters' : 'episodes'} appeared at once and were not downloaded as new ones. Use Download for them.`;
      const items = plan.queue.map((n) => byNumber.get(n)).filter((e): e is EpisodeRef => !!e);
      if (items.length) {
        try {
          const res = this.d.enqueue(r, items);
          const now = this.now();
          for (const [k, at] of this.queued) if (now - at >= QUEUED_TTL_MS) this.queued.delete(k);
          for (const it of items) this.queued.set(`${r.media}|${r.sourceId}|${it.episodeId}`, now);
          this.d.log?.('auto: queued', { rule: r.id, numbers: items.map((i) => i.number), added: res.added });
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
          // the baseline only moves once the new episodes are queued
          baseline = r.baseline;
        }
      }
    }
    if (r.deleteAfterDays !== null) {
      const items = this.d.downloaded(r);
      const del = new Set(
        planCleanup({ deleteAfterDays: r.deleteAfterDays, keepAhead: r.keepAhead, downloaded: items.map((i) => i.number), watchedAt: this.d.watchedAt(r), now: this.now() })
      );
      const byTitle = new Map<string, string[]>();
      for (const it of items) if (del.has(it.number)) byTitle.set(it.titleId, [...(byTitle.get(it.titleId) ?? []), it.key]);
      for (const [titleId, keys] of byTitle) {
        try {
          this.d.remove(titleId, keys);
          this.d.log?.('auto: deleted watched', { rule: r.id, count: keys.length });
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
      }
    }
    if (baseline !== r.baseline || error !== r.lastError || (c && c.at > r.checkedAt)) this.d.setChecked(r.id, baseline, error);
  }
}
