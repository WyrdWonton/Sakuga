/**
 * Appearance settings model. Pure: no DOM, testable.
 * UI scale is 80–140 (percent, 100 = default). Reduce motion is
 * true/false, or null = follow the OS prefers-reduced-motion preference.
 */
export const UI_SCALE_MIN = 80;
export const UI_SCALE_MAX = 140;
export const UI_SCALE_DEFAULT = 100;

/** Clamp/normalize a stored scale value; non-numbers fall back to 100. */
export function clampUiScale(v: unknown): number {
  if (v === null || v === undefined) return UI_SCALE_DEFAULT;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return UI_SCALE_DEFAULT;
  return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, Math.round(n)));
}

/** Resolve the effective reduce-motion flag (null follows the system). */
export function effectiveReduceMotion(
  setting: boolean | null,
  systemPrefers: boolean
): boolean {
  return setting === null ? systemPrefers : setting;
}

/**
 * Theme mode. `dark` is the default because the app is
 * dark-first; `auto` follows the OS light/dark preference live.
 */
export type ThemeMode = 'dark' | 'light' | 'auto';
export const THEME_MODES: ThemeMode[] = ['dark', 'light', 'auto'];
// follow the OS by default (no perma-dark).
export const THEME_MODE_DEFAULT: ThemeMode = 'auto';

/** Anything unexpected falls back to the default (never to "auto"). */
export function sanitizeThemeMode(value: unknown): ThemeMode {
  return typeof value === 'string' && (THEME_MODES as string[]).includes(value)
    ? (value as ThemeMode)
    : THEME_MODE_DEFAULT;
}

/** Resolve a mode to the theme actually painted ('dark' | 'light'). */
export function resolveThemeMode(mode: unknown, systemPrefersLight: boolean): 'dark' | 'light' {
  const m = sanitizeThemeMode(mode);
  if (m === 'auto') return systemPrefersLight ? 'light' : 'dark';
  return m;
}

/**
 * The window background the main process paints before the renderer draws
 * its first frame. Electron wants a color, not a CSS variable, so these two
 * values mirror `--bg` in ui/theme.css; tests/theme-guard.test.ts fails if
 * the two ever drift apart. (the values moved with the palette —
 * beige pages became deep blue ones.)
 */
// theme-ok (mirrors --bg in ui/theme.css, both blocks)
export const WINDOW_BG: Record<'dark' | 'light', string> = {
  dark: '#151412', // theme-ok
  light: '#f3efe6' // theme-ok
};

export function windowBackground(mode: unknown, systemPrefersLight: boolean): string {
  return WINDOW_BG[resolveThemeMode(mode, systemPrefersLight)];
}

/**
 * The surface an accent-as-TEXT token must clear. `shared/accent.ts`
 * `ensureReadableText` derives --accent-text against a concrete color, and the
 * pre-paint/theme-switch paths run before any stylesheet value can be read,
 * so these mirror `--surface` in ui/theme.css. Same drift rule as WINDOW_BG:
 * tests/theme-guard.test.ts compares both pairs against the theme.css tokens.
 */
// theme-ok (mirrors --surface in ui/theme.css, both blocks)
export const THEME_SURFACE: Record<'dark' | 'light', string> = {
  dark: '#23211e', // theme-ok
  light: '#fbf9f4' // theme-ok
};

/** The accent-as-text surface for a mode (resolved like the theme is). */
export function accentTextSurface(mode: unknown, systemPrefersLight: boolean): string {
  return THEME_SURFACE[resolveThemeMode(mode, systemPrefersLight)];
}

