/**
 * Pure helpers for the Library History tab.
 * All date math is in the user's local time zone and `now` is passed in
 * explicitly so the functions are deterministic and unit-testable.
 */

/** One playback watch event shown in the History timeline. */
export interface HistoryEventInfo {
  id: number;
  sourceId: string;
  animeId: string;
  title: string;
  cover: string;
  episode: number | null;
  /** Epoch ms when the episode became watched. */
  at: number;
}

export interface HistoryGroup {
  label: string;
  items: HistoryEventInfo[];
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const;

function localDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** 'Today', 'Yesterday', or a local date such as 'Oct 12, 2026'. */
export function dayLabel(at: number, now: number): string {
  if (localDayKey(at) === localDayKey(now)) return 'Today';
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yesterdayKey = `${y.getFullYear()}-${y.getMonth() + 1}-${y.getDate()}`;
  if (localDayKey(at) === yesterdayKey) return 'Yesterday';
  const d = new Date(at);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/**
 * Group newest-first history items into consecutive same-day groups,
 * preserving input order inside each group.
 */
export function groupHistoryByDay(
  items: HistoryEventInfo[],
  now: number
): HistoryGroup[] {
  const groups: Array<{
    key: string;
    label: string;
    items: HistoryEventInfo[];
  }> = [];
  for (const item of items) {
    const key = localDayKey(item.at);
    const last = groups.length > 0 ? groups[groups.length - 1] : undefined;
    if (last && last.key === key) {
      last.items.push(item);
    } else {
      groups.push({ key, label: dayLabel(item.at, now), items: [item] });
    }
  }
  return groups.map((g) => ({ label: g.label, items: g.items }));
}

/** Local time of day as 'H:MM', e.g. '9:05' or '21:30'. */
export function formatEventTime(at: number): string {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}
