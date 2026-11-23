/**
 * Theme mode: dark / light / auto.
 *
 * `ui/public/theme-boot.js` applies the saved mode before the first paint
 * (pre-paint, no flash). This module is the same logic for runtime changes:
 * applying it live from Settings, and re-resolving when the mode is `auto`
 * and the OS preference changes.
 */
import {
  THEME_SURFACE,
  resolveThemeMode,
  sanitizeThemeMode,
  type ThemeMode
} from '../shared/appearance';
import { ensureReadableText } from '../shared/accent';

// theme-ok: <meta name="theme-color"> needs a real color, not a var(). These
// mirror --bg in ui/theme.css; tests/theme-guard.test.ts fails if they drift.
export const THEME_META_DARK = '#151412'; // theme-ok (mirrors dark --bg)
export const THEME_META_LIGHT = '#f3efe6'; // theme-ok (mirrors light --bg)

/** The mode currently painted (read back from the document attribute). */
export function currentPaintedTheme(): 'dark' | 'light' {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/**
 * The accent text-color an accent must use on this theme's surface. Only
 * runs when an accent override is actually inline (Settings or theme-boot
 * set --accent on the root style): with no override the stylesheet's own
 * per-theme --accent-text is already right. Re-deriving on a theme switch
 * is what keeps a light-theme bronze from being carried onto a dark
 * surface (or the reverse) when the user flips Dark/Light with a custom
 * accent (--accent-text was never re-derived before, which is the
 * "Settings accent leaves the sidebar 'Sa'" bug).
 */
function repaintAccentText(resolved: 'dark' | 'light'): void {
  const st = document.documentElement.style;
  const inline = st.getPropertyValue('--accent').trim();
  if (!inline) return; // no override: the stylesheet's token stays
  st.setProperty('--accent-text', ensureReadableText(inline, THEME_SURFACE[resolved]));
}

/** Paint a mode (resolving 'auto' against the OS preference). */
export function applyThemeMode(mode: unknown): 'dark' | 'light' {
  const resolved = resolveThemeMode(mode, systemPrefersLight());
  document.documentElement.dataset.theme = resolved;
  repaintAccentText(resolved);
  // Mobile browser chrome picks this up (status bar / toolbar tint).
  for (const attr of ['name', 'media']) {
    for (const meta of document.querySelectorAll(`meta[theme-color][${attr}]`)) {
      meta.setAttribute('content', resolved === 'light' ? THEME_META_LIGHT : THEME_META_DARK);
    }
  }
  return resolved;
}

export function systemPrefersLight(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches;
  } catch {
    return false;
  }
}

let watching = false;

/** With mode 'auto', re-apply when the OS flips light/dark. Idempotent. */
export function watchSystemTheme(mode: unknown): void {
  if (sanitizeThemeMode(mode) !== 'auto' || watching) return;
  try {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    watching = true;
    mq.addEventListener('change', (e: MediaQueryListEvent) => {
      const flipped = e.matches ? 'light' : 'dark';
      document.documentElement.dataset.theme = flipped;
      repaintAccentText(flipped);
    });
  } catch {
    /* no matchMedia (old browser): the mode stays at its resolved value */
  }
}
