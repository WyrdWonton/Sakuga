/**
 * Where automated test runs put their window.
 *
 * The developer works on one monitor while gates and screenshots run, so a
 * test launch (any of the harness env vars below) opens its window on another
 * display and is shown WITHOUT taking focus. `SAKUGA_TEST_DISPLAY` picks the
 * display: `secondary` (default — the first display that is not the primary),
 * `primary`, a 0-based index, or a substring of the display's label.
 * Normal launches are untouched. Pure: displays are passed in.
 */
export const TEST_ENV_KEYS = [
  'SAKUGA_EVAL',
  'SAKUGA_SCREENSHOT',
  'SAKUGA_DUMP_DOM',
  'SAKUGA_MOBILE_TEST_OUT',
  'SAKUGA_EMBED_TEST_OUT',
  'SAKUGA_RESOLVER_TEST_OUT',
  'SAKUGA_EMBED_PROBE_OUT',
  'SAKUGA_TEST_DISPLAY'
] as const;

export function isTestRun(env: Record<string, string | undefined>): boolean {
  return TEST_ENV_KEYS.some((k) => typeof env[k] === 'string' && env[k] !== '');
}

export interface DisplayLike {
  id: number;
  label?: string;
  workArea: { x: number; y: number; width: number; height: number };
}

export function pickTestDisplay<D extends DisplayLike>(displays: D[], primaryId: number, want = 'secondary'): D | null {
  if (displays.length === 0) return null;
  const primary = displays.find((d) => d.id === primaryId) ?? displays[0];
  const w = want.trim().toLowerCase();
  if (w === 'primary') return primary;
  if (/^\d+$/.test(w)) return displays[Number(w)] ?? primary;
  if (w !== '' && w !== 'secondary') {
    const byLabel = displays.find((d) => (d.label ?? '').toLowerCase().includes(w));
    if (byLabel) return byLabel;
  }
  return displays.find((d) => d.id !== primary.id) ?? primary;
}

/** The window's bounds centred in the display's work area (size kept, clamped to fit). */
export function placeOn(
  d: DisplayLike,
  size: { width: number; height: number }
): { x: number; y: number; width: number; height: number } {
  const width = Math.min(size.width, d.workArea.width);
  const height = Math.min(size.height, d.workArea.height);
  return {
    x: Math.round(d.workArea.x + (d.workArea.width - width) / 2),
    y: Math.round(d.workArea.y + (d.workArea.height - height) / 2),
    width,
    height
  };
}
