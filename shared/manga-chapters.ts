/**
 * Chapter rules for the manga reader and the manga page. Pure.
 *
 * Sources list one row per (chapter, scanlation group): chapter 12 may come
 * from two groups. The reader goes to the NEXT NUMBER, keeping the group it is
 * reading when that group has the next chapter; the chapter list shows one row
 * per number. Unnumbered chapters (oneshots) keep their place by date.
 */
import type { MangaChapterInfo } from './manga-api';

export function chapterLabel(c: Pick<MangaChapterInfo, 'number' | 'title' | 'volume'>): string {
  const base = c.number == null ? 'Oneshot' : `Chapter ${formatNumber(c.number)}`;
  return c.title ? `${base}: ${c.title}` : base;
}

export function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

/** Reading order: by number, unnumbered by date among them, ties by date. */
export function readingOrder<T extends MangaChapterInfo>(list: T[]): T[] {
  const date = (c: T) => (c.publishedAt ? Date.parse(c.publishedAt) || 0 : 0);
  return list
    .map((c, i) => ({ c, i }))
    .sort((a, b) => {
      const an = a.c.number;
      const bn = b.c.number;
      if (an != null && bn != null && an !== bn) return an - bn;
      if (an == null && bn != null) return date(a.c) - date(b.c) || 1;
      if (an != null && bn == null) return date(a.c) - date(b.c) || -1;
      return date(a.c) - date(b.c) || a.i - b.i;
    })
    .map((x) => x.c);
}

export interface ChapterRow<T> {
  /** The chapter shown for this number (preferred group, else the newest). */
  primary: T;
  /** The same number from other groups. */
  others: T[];
}

/** One row per chapter number (unnumbered chapters stay one row each). */
export function chapterRows<T extends MangaChapterInfo>(list: T[], preferGroup?: string | null): ChapterRow<T>[] {
  const order = readingOrder(list);
  const rows: ChapterRow<T>[] = [];
  const byNum = new Map<number, ChapterRow<T>>();
  for (const c of order) {
    if (c.number == null) {
      rows.push({ primary: c, others: [] });
      continue;
    }
    const row = byNum.get(c.number);
    if (!row) {
      const r = { primary: c, others: [] as T[] };
      byNum.set(c.number, r);
      rows.push(r);
    } else if (preferGroup && c.group === preferGroup && row.primary.group !== preferGroup) {
      row.others.push(row.primary);
      row.primary = c;
    } else {
      row.others.push(c);
    }
  }
  return rows;
}

/** The chapter after `current` in reading order: next number, same group when it has it. */
export function nextChapter<T extends MangaChapterInfo>(list: T[], current: T): T | null {
  const order = readingOrder(list);
  const at = order.findIndex((c) => c.id === current.id);
  if (at < 0) return null;
  if (current.number == null) return order[at + 1] ?? null;
  const later = order.filter((c) => c.number != null && c.number > (current.number as number));
  if (later.length === 0) {
    // only unnumbered chapters after it, in order
    return order.slice(at + 1).find((c) => c.number == null) ?? null;
  }
  const n = later[0].number;
  const same = later.filter((c) => c.number === n);
  return same.find((c) => c.group === current.group) ?? same[0];
}

export function previousChapter<T extends MangaChapterInfo>(list: T[], current: T): T | null {
  const order = readingOrder(list);
  if (current.number == null) {
    const at = order.findIndex((c) => c.id === current.id);
    return at > 0 ? order[at - 1] : null;
  }
  const earlier = order.filter((c) => c.number != null && c.number < (current.number as number));
  if (earlier.length === 0) return null;
  const n = earlier[earlier.length - 1].number;
  const same = earlier.filter((c) => c.number === n);
  return same.find((c) => c.group === current.group) ?? same[0];
}

export interface ResumeTarget<T> {
  chapter: T;
  page: number;
  /** 'continue' = mid-chapter, 'next' = the last one was finished, 'start' = nothing read. */
  kind: 'continue' | 'next' | 'start';
}

/** Where "Continue" opens: the last chapter at its page, or the next one when it was finished. */
export function resumeTarget<T extends MangaChapterInfo>(
  list: T[],
  progress: Record<string, { page: number; pageCount: number; completed: boolean }>,
  lastChapterId: string | null
): ResumeTarget<T> | null {
  const order = readingOrder(list);
  if (order.length === 0) return null;
  const last = lastChapterId ? order.find((c) => c.id === lastChapterId) : undefined;
  if (last) {
    const p = progress[last.id];
    if (p && p.completed) {
      const nx = nextChapter(order, last);
      return nx ? { chapter: nx, page: 0, kind: 'next' } : { chapter: last, page: Math.max(0, p.page), kind: 'continue' };
    }
    return { chapter: last, page: Math.max(0, p ? p.page : 0), kind: 'continue' };
  }
  return { chapter: order[0], page: 0, kind: 'start' };
}
