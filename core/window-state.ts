/**
 * Window state persistence. Pure module: no Electron imports,
 * so load/save/display validation is testable offline.
 */
import fs from 'node:fs';

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  bounds: WindowBounds;
  maximized: boolean;
}

/** Smallest accepted saved size (the window min size is enforced anyway). */
const MIN_SAVED_SIZE = 100;

/** Fraction of the window area that must be visible on a display. */
const MIN_VISIBLE_FRACTION = 0.25;

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Validate an unknown parsed value; null when it is not a usable state. */
export function validateState(v: unknown): WindowState | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const b = o.bounds;
  if (typeof b !== 'object' || b === null) return null;
  const bb = b as Record<string, unknown>;
  const x = bb.x;
  const y = bb.y;
  const w = bb.width;
  const h = bb.height;
  if (!isFiniteNum(x) || !isFiniteNum(y)) return null;
  if (!isFiniteNum(w) || !isFiniteNum(h)) return null;
  if (w < MIN_SAVED_SIZE || h < MIN_SAVED_SIZE) return null;
  return {
    bounds: {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(w),
      height: Math.round(h)
    },
    maximized: o.maximized === true
  };
}

/** Read a saved window state; null for a missing or corrupt file. */
export function loadWindowState(file: string): WindowState | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return validateState(parsed);
}

/** Persist a window state (best effort — a failure is never fatal). */
export function saveWindowState(file: string, state: WindowState): void {
  try {
    fs.writeFileSync(file, JSON.stringify(state));
  } catch {
    /* best effort */
  }
}

/**
 * True when at least 25% of the window's area falls inside at least one
 * connected display. An empty display list (e.g. headless) is "not on a
 * display", so the caller falls back to the default centered window.
 */
export function boundsOnDisplay(
  bounds: WindowBounds,
  displays: WindowBounds[]
): boolean {
  const area = bounds.width * bounds.height;
  if (area <= 0 || displays.length === 0) return false;
  for (const d of displays) {
    const ox = Math.min(bounds.x + bounds.width, d.x + d.width) - Math.max(bounds.x, d.x);
    const oy = Math.min(bounds.y + bounds.height, d.y + d.height) - Math.max(bounds.y, d.y);
    if (ox > 0 && oy > 0 && ox * oy >= MIN_VISIBLE_FRACTION * area) return true;
  }
  return false;
}

/**
 * Decide what geometry to start a window with. Pure so the rule is testable
 * without Electron.
 *
 * `applied` is the saved state when it is on a connected display; null means
 * "the save cannot be honoured as-is". `reason` separates a missing save from
 * an off-screen one, because an off-screen save is usually a display we cannot
 * see right now (on a two-output Linux box `getAllDisplays()` sometimes
 * reports only ONE output for the whole life of the process, not a startup
 * blip) and in that case throwing away the user's window size is wrong.
 */
export type WindowPlanReason = 'no-save' | 'applied' | 'off-screen'

export interface WindowPlan {
  applied: WindowState | null
  reason: WindowPlanReason
}

export function planWindow(
  state: WindowState | null,
  displays: WindowBounds[]
): WindowPlan {
  if (!state) return { applied: null, reason: 'no-save' }
  if (boundsOnDisplay(state.bounds, displays)) return { applied: state, reason: 'applied' }
  return { applied: null, reason: 'off-screen' }
}


/**
 * Keep a saved window's SIZE and fix its POSITION instead of throwing the
 * state away.
 *
 * The window is resized down only as far as the target display requires, and
 * shifted just enough to be fully inside it. This is the fallback used when
 * the saved geometry is not on any display we can see: a monitor that is
 * genuinely unplugged (the user keeps the size they had, which is what they
 * want) and a monitor that is present but missing from the display list
 * (where the previous behaviour of opening the 1280x800 default made
 * the app look like it had forgotten the user's window — and made the layout
 * gate measure a different window size than the one it claimed to assert).
 *
 * An empty display list returns the input unchanged: with nothing to place a
 * window on, the caller's own default path is the honest answer.
 */
export function clampIntoDisplay(bounds: WindowBounds, display: WindowBounds): WindowBounds {
  const width = Math.max(MIN_SAVED_SIZE, Math.min(bounds.width, display.width))
  const height = Math.max(MIN_SAVED_SIZE, Math.min(bounds.height, display.height))
  const x = Math.min(Math.max(bounds.x, display.x), display.x + display.width - width)
  const y = Math.min(Math.max(bounds.y, display.y), display.y + display.height - height)
  return { x, y, width, height }
}

/**
 * Pick the display a rescued window should land on: the largest visible one,
 * which is the display the user is most likely looking at. Ties break toward
 * the lower x, then lower y, so the choice is deterministic.
 */
export function rescueDisplay(displays: WindowBounds[]): WindowBounds | null {
  if (displays.length === 0) return null
  let best = displays[0]
  for (const d of displays) {
    const a = d.width * d.height
    const b = best.width * best.height
    if (a > b || (a === b && (d.x < best.x || (d.x === best.x && d.y < best.y)))) best = d
  }
  return best
}

/**
 * The whole startup decision in one pure function, so the rule that matters —
 * "never silently forget the user's window size" — has a test on it.
 *
 * `saved`   honoured exactly.
 * `moved`   size kept, position corrected onto the largest visible display.
 * `default` no save, or no display at all (headless): the caller's own default.
 */
export type StartupWindowMode = 'saved' | 'moved' | 'default'

export interface StartupWindow {
  bounds: WindowBounds | null
  mode: StartupWindowMode
}

export function planStartupWindow(
  state: WindowState | null,
  displays: WindowBounds[]
): StartupWindow {
  if (!state) return { bounds: null, mode: 'default' }
  const plan = planWindow(state, displays)
  if (plan.applied) return { bounds: plan.applied.bounds, mode: 'saved' }
  const target = rescueDisplay(displays)
  if (!target) return { bounds: null, mode: 'default' }
  return { bounds: clampIntoDisplay(state.bounds, target), mode: 'moved' }
}
