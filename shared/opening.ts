/**
 * Pure helpers for per-anime opening-skip timestamps.
 * No I/O, no DOM — unit-tested in tests/opening.test.ts.
 */
export interface OpeningRange {
  /** Opening start in seconds (inclusive). */
  start: number;
  /** Opening end in seconds (exclusive). */
  end: number;
}

/** True if (start, end) describes a usable opening range. */
export function validOpening(start: number, end: number): boolean {
  return (
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    start >= 0 &&
    end > start
  );
}

/** True if playback time t is inside the range (start inclusive, end exclusive). */
export function inOpening(range: OpeningRange, t: number): boolean {
  if (!validOpening(range.start, range.end)) return false;
  if (!Number.isFinite(t) || t < 0) return false;
  return t >= range.start && t < range.end;
}

/** Seek target when the opening should be skipped, else null. */
export function openingSkipTarget(
  range: OpeningRange | null,
  t: number
): number | null {
  if (!range || !inOpening(range, t)) return null;
  return range.end;
}
