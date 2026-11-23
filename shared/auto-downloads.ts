/**
 * Automatic downloads: the rule shape and the pure planning used by the
 * computer's engine (and, for the keep-ahead part, by the phone).
 */
import type { DownloadAudio, DownloadMedia, QualityPref } from './downloads';

export const KEEP_AHEAD_CHOICES = [0, 1, 2, 3, 5, 10] as const;
/** null = never, 0 = as soon as watched. */
export const DELETE_AFTER_CHOICES: Array<number | null> = [null, 0, 1, 7, 30];
export const MAX_KEEP_AHEAD = 12;
/** At most this many episodes are queued by one rule in one check. */
export const MAX_QUEUE_PER_CHECK = 12;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * "Right away" still waits this long after an episode counts as watched: it
 * counts at the watched threshold, while its ending may still be playing
 * (and on Windows a file that is open cannot be deleted).
 */
export const DELETE_GRACE_MS = 30 * 60 * 1000;
const waitFor = (days: number): number => Math.max(DELETE_GRACE_MS, days * DAY_MS);

export interface DownloadRule {
  id: number;
  media: DownloadMedia;
  anilistId: number | null;
  sourceId: string;
  animeId: string;
  title: string;
  cover: string;
  audio: DownloadAudio | null;
  quality: QualityPref;
  folder: string | null;
  newEps: boolean;
  keepAhead: number;
  deleteAfterDays: number | null;
  baseline: number | null;
  checkedAt: number;
  lastError: string;
  createdAt: number;
}

/** What the download menu sends to create or change a rule. */
export interface DownloadRuleInput {
  media: DownloadMedia;
  anilistId: number | null;
  sourceId: string;
  animeId: string;
  title: string;
  cover?: string;
  audio?: DownloadAudio | null;
  quality?: QualityPref;
  folder?: string | null;
  newEps: boolean;
  keepAhead: number;
  deleteAfterDays: number | null;
}

export function cleanKeepAhead(n: unknown): number {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.max(0, Math.min(MAX_KEEP_AHEAD, v)) : 0;
}

export function cleanDeleteAfter(n: unknown): number | null {
  if (n === null || n === undefined || n === '') return null;
  const v = Math.round(Number(n));
  return Number.isFinite(v) && v >= 0 ? Math.min(365, v) : null;
}

/** A rule that does nothing is removed instead of stored. */
export function ruleIsEmpty(r: { newEps: boolean; keepAhead: number; deleteAfterDays: number | null }): boolean {
  return !r.newEps && r.keepAhead <= 0 && r.deleteAfterDays === null;
}

export interface PlanInput {
  newEps: boolean;
  keepAhead: number;
  baseline: number | null;
  /** episode / chapter numbers the source lists */
  listed: number[];
  /** numbers watched (completed) */
  watched: Set<number>;
  /** numbers already downloaded, queued or downloading */
  have: Set<number>;
}

export interface Plan {
  queue: number[];
  baseline: number | null;
  /** "new" episodes not queued because too many appeared at once */
  skippedNew: number;
}

/**
 * More "new" episodes than this in one check is not a release: the first
 * list was short (a site hiccup) or a whole season was added. They are
 * recorded as seen, not downloaded (keep-ahead still applies).
 */
export const MAX_NEW_AT_ONCE = 6;

/** The numbers to queue for one rule, and its new baseline. */
export function planRule(p: PlanInput): Plan {
  const listed = [...new Set(p.listed.filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  const max = listed.length ? listed[listed.length - 1] : null;
  const want = new Set<number>();
  let baseline = p.baseline;
  let skippedNew = 0;
  if (p.newEps) {
    if (baseline === null) baseline = max;
    else {
      const fresh = listed.filter((n) => n > (baseline as number));
      if (fresh.length > MAX_NEW_AT_ONCE) skippedNew = fresh.length;
      else for (const n of fresh) want.add(n);
      if (max !== null && max > baseline) baseline = max;
    }
  }
  if (p.keepAhead > 0) {
    const h = highestWatched(p.watched);
    for (const n of listed) if (n > h && n <= h + p.keepAhead) want.add(n);
  }
  const queue = [...want]
    .filter((n) => !p.have.has(n))
    .sort((a, b) => a - b)
    .slice(0, MAX_QUEUE_PER_CHECK);
  return { queue, baseline, skippedNew };
}

export function highestWatched(watched: Set<number>): number {
  let h = 0;
  for (const n of watched) if (n > h) h = n;
  return h;
}

/**
 * Downloaded numbers to delete: watched at least `days` ago, and not inside
 * the keep-ahead window.
 */
export function planCleanup(p: {
  deleteAfterDays: number | null;
  keepAhead: number;
  downloaded: number[];
  /** number -> when it was finished (ms) */
  watchedAt: Map<number, number>;
  now: number;
}): number[] {
  if (p.deleteAfterDays === null) return [];
  const h = highestWatched(new Set(p.watchedAt.keys()));
  const out: number[] = [];
  for (const n of new Set(p.downloaded)) {
    const at = p.watchedAt.get(n);
    if (at === undefined) continue;
    if (p.keepAhead > 0 && n > h && n <= h + p.keepAhead) continue;
    if (p.now - at >= waitFor(p.deleteAfterDays)) out.push(n);
  }
  return out.sort((a, b) => a - b);
}

/** "New episodes · Keep 3 · Delete after 7 days" */
export function ruleSummary(r: { media: DownloadMedia; newEps: boolean; keepAhead: number; deleteAfterDays: number | null }): string {
  const unit = r.media === 'manga' ? 'chapters' : 'episodes';
  const parts: string[] = [];
  if (r.newEps) parts.push(`New ${unit}`);
  if (r.keepAhead > 0) parts.push(`Keep ${r.keepAhead}`);
  if (r.deleteAfterDays === 0) parts.push(r.media === 'manga' ? 'Delete when read' : 'Delete when watched');
  else if (r.deleteAfterDays !== null) parts.push(`Delete after ${r.deleteAfterDays} day${r.deleteAfterDays === 1 ? '' : 's'}`);
  return parts.join(' · ') || 'Off';
}

// ---------------------------------------------------------------- the phone

export const PHONE_KEEP_CHOICES = [0, 1, 2, 3, 5] as const;
export const PHONE_REMOVE_CHOICES: Array<number | null> = [null, 0, 1, 7];

/** "Keep on this phone", stored on the phone. */
export interface PhoneRule {
  media: DownloadMedia;
  anilistId: number | null;
  sourceId: string;
  animeId: string;
  title: string;
  cover: string;
  keepAhead: number;
  /** null = never, 0 = as soon as watched */
  removeAfterDays: number | null;
}

export function phoneRuleKey(r: { media: DownloadMedia; anilistId: number | null; sourceId: string; animeId: string }): string {
  return r.anilistId ? `${r.media}|a${r.anilistId}` : `${r.media}|${r.sourceId}|${r.animeId}`;
}

/**
 * What the phone does for one rule: save what the computer has, ask the
 * computer for what it does not (when the source lists it), remove watched
 * copies after the set time.
 */
export function planPhoneKeep(p: {
  keepAhead: number;
  removeAfterDays: number | null;
  /** numbers downloaded on the computer */
  computer: number[];
  /** numbers saved (or being saved) on the phone */
  phone: number[];
  watched: Set<number>;
  /** number -> when the phone first saw it watched (ms) */
  watchedSince: Map<number, number>;
  /** numbers the source lists; null when unknown (nothing is queued) */
  listed: number[] | null;
  now: number;
}): { save: number[]; queue: number[]; remove: number[] } {
  const h = highestWatched(p.watched);
  const inWindow = (n: number): boolean => p.keepAhead > 0 && n > h && n <= h + p.keepAhead;
  const computer = new Set(p.computer);
  const phone = new Set(p.phone);
  const wanted = new Set<number>();
  for (const n of computer) if (inWindow(n)) wanted.add(n);
  for (const n of p.listed ?? []) if (inWindow(n)) wanted.add(n);
  const save: number[] = [];
  const queue: number[] = [];
  for (const n of [...wanted].sort((a, b) => a - b)) {
    if (phone.has(n)) continue;
    if (computer.has(n)) save.push(n);
    else queue.push(n);
  }
  const remove: number[] = [];
  if (p.removeAfterDays !== null) {
    for (const n of phone) {
      if (!p.watched.has(n) || inWindow(n)) continue;
      const since = p.watchedSince.get(n);
      if (since !== undefined && p.now - since >= waitFor(p.removeAfterDays)) remove.push(n);
    }
  }
  return { save, queue, remove: remove.sort((a, b) => a - b) };
}
