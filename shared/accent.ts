/**
 * Accent color.
 * Pure helpers shared by main (settings validation) and the renderer (theme
 * derivation); no DOM access here.
 */
// the default accent was no longer #e5233d; an earlier version changed it
// again — the gold from the theme spec. The other presets the user can
// pick stay exactly as they were.
// the "cel & pencil" redesign — the animator's keyframe red.
export const ACCENT_DEFAULT = '#c8371f';

/**
 * Text/icon color used on accent-filled surfaces when white would fail WCAG
 * (was warm near-black, matching --accent-on in the beige theme.css; an earlier version's
 * cool pages changed it to a cool near-black — warm ink on gold reads brown).
 */
export const ACCENT_ON_INK = '#17110d';
export const ACCENT_ON_LIGHT = '#ffffff';

/** Accent presets offered in Settings (first entry = default). */
export interface AccentPreset {
  hex: string;
  label: string;
}
export const ACCENT_PRESETS: AccentPreset[] = [
  { hex: '#c8371f', label: 'Keyframe red (default)' },
  { hex: '#3563cc', label: 'Pencil blue' },
  { hex: '#b5532a', label: 'Rust' },
  { hex: '#b8405e', label: 'Rose' },
  { hex: '#9c6616', label: 'Ochre' },
  { hex: '#3f7d4a', label: 'Moss' },
  { hex: '#17808f', label: 'Teal' }
];

/** Accept a 6-digit hex string (case-insensitive, optional #), else null. */
export function sanitizeAccentColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(t)) return null;
  return `#${t.toLowerCase()}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const t = hex.replace('#', '');
  return [
    parseInt(t.slice(0, 2), 16),
    parseInt(t.slice(2, 4), 16),
    parseInt(t.slice(4, 6), 16)
  ];
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** WCAG relative luminance (0..1). */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio between two hex colors (1..21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** Blend `hex` toward `target` by t (0..1); used for hover shades. */
function mix(hex: string, t: number, target: string): string {
  const [r, g, b] = hexToRgb(hex);
  const [tr, tg, tb] = hexToRgb(target);
  const c = (x: number, y: number): string =>
    Math.round(x + (y - x) * t)
      .toString(16)
      .padStart(2, '0');
  return `#${c(r, tr)}${c(g, tg)}${c(b, tb)}`;
}

export interface AccentTheme {
  accent: string;
  hover: string;
  soft: string;
  /** Text color that stays readable on top of the accent. */
  onAccent: string;
}

/**
 * The contrast floor the derived --accent-text token must clear against the
 * page's own surface. AA is 4.5; the light bronze actually sat at
 * 5.38 against its surfaces, so the derivation asks for room to spare
 *, not a hair over the bar.
 */
export const ACCENT_TEXT_MIN = 5.0;

/**
 * Derive a readable TEXT color from an accent fill. The gold
 * default cannot clear WCAG as text on a light blue near-white (bright
 * fills are capped at ~1.7:1 there), so the theme mints --accent-text
 * with this rule instead of hand-picking a color:
 *   1. the raw accent, kept untouched whenever it already clears `min`;
 *   2. otherwise the accent mixed toward the far end of the page — the
 *      dark ink on light surfaces, white on dark ones — in 12 fixed
 *      steps, returning the FIRST mix that clears `min`;
 *   3. if even a full mix fails, the better of the two endpoints.
 * Deterministic: same inputs, same hex, always. ui/theme.css carries the
 * literal output for the default accent on the default surfaces — when
 * either changes, regenerate the literal with this function, never
 * hand-tune it.
 */
export function ensureReadableText(
  fg: string,
  bg: string,
  min: number = ACCENT_TEXT_MIN
): string {
  const c = sanitizeAccentColor(fg) ?? ACCENT_DEFAULT;
  const b = sanitizeAccentColor(bg);
  if (!b) return c;
  if (contrastRatio(c, b) >= min) return c;
  const toward = relativeLuminance(b) > 0.5 ? ACCENT_ON_INK : '#ffffff';
  for (let i = 1; i <= 12; i++) {
    const t = mix(c, i / 12, toward);
    if (contrastRatio(t, b) >= min) return t;
  }
  const full = mix(c, 1, toward);
  return contrastRatio(full, b) >= contrastRatio(c, b) ? full : c;
}

/**
 * Derive the CSS-var values for an accent. `null`/invalid falls back to the
 * default accent. Hover is a lighter shade, soft is the translucent tint.
 *
 * On-accent text: white only while it clears WCAG AA (4.5:1);
 * otherwise the warm near-black ink, provided that reads better than white.
 * This is what changed from the old rule (white until 3:1) left
 * 3.7-4.4:1 labels, which are hard to read at button sizes.
 */
export function accentTheme(accent: string | null): AccentTheme {
  const base = sanitizeAccentColor(accent) ?? ACCENT_DEFAULT;
  const [r, g, b] = hexToRgb(base);
  const whiteContrast = contrastRatio(base, ACCENT_ON_LIGHT);
  const inkContrast = contrastRatio(base, ACCENT_ON_INK);
  const onAccent =
    whiteContrast >= 4.5
      ? ACCENT_ON_LIGHT
      : inkContrast > whiteContrast
        ? ACCENT_ON_INK
        : ACCENT_ON_LIGHT;
  return {
    accent: base,
    // Hover moves AWAY from the text color so button labels stay readable on
    // hover in both directions: lighter when the label is ink, darker when it
    // is white. (an earlier version always lightened, which pushed white labels under AA.)
    hover:
      onAccent === ACCENT_ON_INK
        ? mix(base, 0.2, '#ffffff')
        : mix(base, 0.14, ACCENT_ON_INK),
    soft: `rgba(${r}, ${g}, ${b}, 0.14)`,
    onAccent
  };
}
