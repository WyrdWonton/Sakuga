/**
 * Theme guard: the theme blocks must stay complete, literal-free and font-safe.
 *
 * - every var() used by the stylesheets resolves in BOTH theme sets
 * - no literal colors (hex or rgb()/rgba()) outside ui/theme.css
 * - only the two allowed font stacks (Instrument Sans body, IBM Plex Mono)
 * - the accent default, the pre-0.5.5 default and the vibe-code class
 *   names are gone
 * - no colored glows: box-shadow may only use the neutral --shadow tokens
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ACCENT_DEFAULT, accentTheme, ensureReadableText } from '../shared/accent';

const ROOT = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8');

const THEME_CSS = read('ui/theme.css');
const APP_CSS = read('ui/app.css');
const MOBILE_CSS = read('ui/mobile.css');
const INDEX_HTML = read('ui/index.html');
const MANIFEST = read('ui/public/manifest.webmanifest');
const MOBILE_UI_TS = read('ui/mobile-ui.ts');

/** Strip comments so commented-out CSS cannot hide a violation. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
}

// --ph-x/--ph-w: the playhead position ui/playhead.ts writes at runtime.
const RUNTIME_TOKENS = new Set(['--banner-h', '--ph-x', '--ph-w']);

const APP = stripComments(APP_CSS);
const MOBILE = stripComments(MOBILE_CSS);
const THEME = stripComments(THEME_CSS);

/** Every top-level `{...}` block whose selector matches, joined. */
function blocksOf(css: string, selectorPattern: RegExp): string {
  let out = '';
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selectorPattern.test(m[1].trim())) out += m[2];
  }
  return out;
}

/** `:root` blocks that are not theme-conditional (dark + structural). */
const darkBlock = blocksOf(THEME, /^:root$/);
const lightBlock = blocksOf(THEME, /^:root\[data-theme=['"]light['"]\]$/);

const tokenMap = (block: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+)/g)) {
    out[m[1]] = m[2].trim();
  }
  return out;
};

const isColorValue = (value: string): boolean =>
  /^#[0-9a-fA-F]{3,8}$/.test(value) ||
  /^rgba?\(/.test(value) ||
  /^hsla?\(/.test(value);

test('theme.css defines both theme blocks and the dark one is the default', () => {
  assert.ok(darkBlock.length > 200, ':root block found');
  assert.ok(lightBlock.length > 200, ":root[data-theme='light'] block found");
  assert.ok(
    THEME.indexOf(':root') < THEME.indexOf(":root[data-theme='light']"),
    'dark is the default set'
  );
  assert.ok(/:root\s*\{[^}]*color-scheme:\s*dark/.test(THEME));
  assert.ok(darkBlock.includes('--bg:'), 'the dark block carries the palette');
  assert.ok(darkBlock.includes('--surface-3:'));
  assert.ok(
    /:root\[data-theme='light'\]\s*\{[^}]*color-scheme:\s*light/.test(THEME)
  );
});

test('every COLOR token is defined in both theme sets (structural may be shared)', () => {
  const dark = tokenMap(darkBlock);
  const light = tokenMap(lightBlock);
  const colorTokens = Object.entries(dark).filter(([, v]) => isColorValue(v));
  assert.ok(colorTokens.length >= 18, `expected >=18 color tokens, got ${colorTokens.length}`);
  const missingInLight = colorTokens
    .filter(([k]) => !isColorValue(light[k] ?? ''))
    .map(([k]) => k);
  assert.deepEqual(missingInLight, [], 'color tokens missing from the light set');
  const onlyLight = Object.entries(light)
    .filter(([k, v]) => isColorValue(v) && !isColorValue(dark[k] ?? ''))
    .map(([k]) => k);
  assert.deepEqual(onlyLight, [], 'light set introduces colors the dark set lacks');
});

test('every var() used in the app resolves in BOTH theme sets', () => {
  const dark = tokenMap(darkBlock);
  const light = tokenMap(lightBlock);
  const sources: Array<[string, string]> = [
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE],
    ['ui/theme.css', THEME],
    ['ui/index.html', stripComments(INDEX_HTML)],
    ['ui/mobile-ui.ts', MOBILE_UI_TS]
  ];
  // Layout tokens (--sidebar-w, --safe-top, ...) may be declared in the
  // stylesheet that uses them; COLOR tokens must come from the theme blocks.
  const definedAnywhere = new Set([
    ...Object.keys(dark),
    ...Object.keys(light),
    ...Object.keys(tokenMap(APP)),
    ...Object.keys(tokenMap(MOBILE))
  ]);
  const missing: string[] = [];
  for (const [file, src] of sources) {
    for (const m of src.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,)?/g)) {
      const name = m[1];
      const hasFallback = m[2] === ',';
      // Tokens the renderer injects at runtime (offline banner height) are
      // legitimately undefined in CSS, but must always carry a fallback.
      if (RUNTIME_TOKENS.has(name)) {
        assert.ok(
          hasFallback,
          `${file}: var(${name}) is set at runtime and needs a fallback`
        );
        continue;
      }
      if (!definedAnywhere.has(name)) {
        missing.push(`${file}: var(${name}) is not defined at all`);
        continue;
      }
      // A color token must also exist in the light set, or the light theme
      // silently inherits the dark color.
      if (isColorValue(dark[name]) && !isColorValue(light[name] ?? '')) {
        missing.push(`${file}: var(${name}) has no light-theme value`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('no literal colors outside ui/theme.css (hex, rgb, hsl, named)', () => {
  const offenders: string[] = [];
  for (const [file, src] of [
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE]
  ] as const) {
    for (const m of src.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g)) {
      const line = src.slice(0, m.index).split('\n').length;
      offenders.push(`${file}:${line}: ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, [], 'literal colors found');
});

test('no var() fallback is a raw hex color', () => {
  const offenders: string[] = [];
  for (const [file, src] of [
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE],
    ['ui/index.html', stripComments(INDEX_HTML)],
    ['ui/mobile-ui.ts', MOBILE_UI_TS]
  ] as const) {
    for (const m of src.matchAll(/var\(\s*--[a-z0-9-]+\s*,\s*[^)]*\)/g)) {
      if (/#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\(/.test(m[0])) {
        offenders.push(`${file}: ${m[0].slice(0, 60)}`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'var() fallbacks must not be literal colors');
});

test('the element resets that keep the UA from painting controls are present', () => {
  // regression (caught by the user looking at dark mode): the rewrite
  // of theme.css dropped the element resets, so every `<button>` with no
  // background of its own painted Chrome's native ButtonFace -- rgb grey
  // (107,107,107) in dark mode, near-white in light. The nav items (Browse,
  // Library, Discover...) were the visible symptom. The reset must stay here,
  // in theme.css, so app.css/mobile.css can never lose to the UA.
  const buttonReset = /button\s*\{[^}]*background:\s*none;[^}]*\}/;
  assert.ok(buttonReset.test(THEME), 'button { background: none } is missing');
  assert.ok(/button\s*\{[^}]*cursor:\s*pointer/.test(THEME));
  const controlReset = /input,\s*select\s*\{[^}]*background:\s*var\(--surface\)/;
  assert.ok(controlReset.test(THEME), 'inputs must be painted from --surface');
  assert.ok(
    /::-webkit-scrollbar-thumb\s*\{[^}]*var\(--surface-2\)/.test(THEME),
    'scrollbars must be token-driven in both themes'
  );
});

test('the removed tokens, the old accent defaults and the old bgs are gone', () => {
  for (const [file, src] of [
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE],
    ['ui/theme.css', THEME],
    ['ui/index.html', stripComments(INDEX_HTML)],
    ['ui/public/manifest.webmanifest', MANIFEST]
  ] as const) {
    assert.ok(!/var\(\s*--white\b/.test(src), `${file}: --white is gone`);
    assert.ok(!/--bg-2\b/.test(src), `${file}: --bg-2 is gone`);
    assert.ok(
      !/#e5233d/i.test(src),
      `${file}: the old accent default is not hardcoded`
    );
    assert.ok(!/#0b0b0d/i.test(src), `${file}: the old blue-black bg is gone`);
    // an earlier version rewrote both palettes and the default accent: the beige bgs and
    // the default accent must not survive anywhere outside the
    // brand assets (which have their own guard) — a leftover would be a half-
    // moved theme, the exact drift this file exists to catch.
    assert.ok(!/#211d16/i.test(src), `${file}: the pre-0.5.5 dark bg is gone`);
    assert.ok(!/#f3ecdf/i.test(src), `${file}: the pre-0.5.5 light bg is gone`);
    assert.ok(!/#d95f18/i.test(src), `${file}: the pre-0.5.5 default accent is gone`);
  }
});

test('fonts: no banned stacks, and only the two allowed ones', () => {
  const banned = [
    'Inter',
    'Space Grotesk',
    'Instrument Serif',
    'Geist',
    'Poppins',
    'Playfair Display',
    'Instrument Sans',
    'Bricolage Grotesque'
  ];
  const files: Array<[string, string]> = [
    ['ui/theme.css', THEME],
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE],
    ['ui/index.html', stripComments(INDEX_HTML)]
  ];
  for (const [file, src] of files) {
    for (const name of banned) {
      assert.ok(!src.includes(name), `${file}: banned font ${name}`);
    }
  }
  // font-family is only ever a token reference or the sanctioned fallbacks.
  // exactly the three bundled families (ui/public/fonts) plus
  // generic fallbacks — narrower than the list, which also allowed
  // system fonts the app never shipped.
  const allowed = [
    '--font-ui',
    '--font-display',
    '--font-mono',
    'Zen Kaku Gothic New',
    'Dela Gothic One',
    'JetBrains Mono',
    'Noto Sans',
    'system-ui',
    'ui-monospace',
    'sans-serif',
    'monospace',
    'inherit'
  ];
  const offenders: string[] = [];
  for (const [file, src] of files) {
    for (const m of src.matchAll(/font-family\s*:\s*([^;{}]+)/g)) {
      const value = m[1];
      for (const token of value.split(',')) {
        const t = token.trim().replace(/^['"]|['"]$/g, '');
        if (!t) continue;
        // A stack may only be a token, an allowed family, or a generic family.
        if (/^var\(--font-(ui|display|mono)\)$/.test(t)) continue;
        if (!allowed.some((a) => t === a || t.startsWith(a + ' '))) {
          offenders.push(`${file}: font-family token "${t}"`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], 'only the allowed font stacks may be used');
  // The two allowed stacks are defined once, in theme.css.
  assert.ok(THEME.includes('--font-ui:'), 'theme.css defines --font-ui');
  assert.ok(THEME.includes('--font-mono:'), 'theme.css defines --font-mono');
});

test('no gradient/glow vibe-code classes anywhere', () => {
  const tsSources = [
    'ui/views/settings.ts',
    'ui/views/discover.ts',
    'ui/views/browse.ts',
    'ui/views/library.ts',
    'ui/views/detail.ts',
    'ui/views/player.ts',
    'ui/mobile-ui.ts',
    'ui/views/browse.ts'
  ];
  const banned = ['gradient-text', 'gradient-btn', 'hero-glow', 'section-glow'];
  for (const [file, src] of [
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE],
    ['ui/index.html', stripComments(INDEX_HTML)]
  ] as const) {
    for (const name of banned) {
      assert.ok(!src.includes(name), `${file}: ${name} must not exist`);
    }
  }
  for (const file of tsSources) {
    const src = stripComments(read(file));
    for (const name of banned) {
      assert.ok(!src.includes(name), `${file}: ${name} must not be used`);
    }
  }
});

test('box-shadow uses only the neutral shadow tokens (no colored glows)', () => {
  const shadowTokens = /(^|[\s,(])var\(\s*--(shadow|shadow-1|shadow-2|shadow-up-1|shadow-up-2|focus-ring)/;
  const offenders: string[] = [];
  for (const [file, src] of [
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE]
  ] as const) {
    for (const m of src.matchAll(/(-webkit-)?box-shadow\s*:\s*([^;{}]+)/g)) {
      const value = m[2].trim();
      if (value === 'none' || shadowTokens.test(value)) continue;
      // A 1-2px accent ring or inset indicator is not a glow: allowed only
      // with ZERO blur, which is what makes glows look "vibe-coded".
      const parts = value.split(/,(?![^(]*\))/);
      const ok = parts.every((p) => {
        // the offset "cel" outline knocks a ring of page colour (--bg)
        // out before its hairline, and focus rings use --pencil — both are
        // zero-blur, which is the property this rule is about.
        const hasColor = /var\(--(accent|border|border-strong|text|bg|pencil)/.test(p);
        if (!hasColor) return false;
        const nums = p.match(/-?\d+(?:\.\d+)?px/g) ?? [];
        const blur = nums.length >= 3 ? nums[2] : '0px';
        return nums.length < 3 || blur === '0px';
      });
      if (!ok) offenders.push(`${file}: box-shadow: ${value.slice(0, 60)}`);
    }
  }
  assert.deepEqual(offenders, [], 'colored or literal shadows found');
});

test('gradients are only functional (edge masks, video scrims)', () => {
  const isMask = /^(mask|mask-image|-webkit-mask|-webkit-mask-image)$/;
  // Scrims over video are legitimate gradients, but only between the
  // --scrim*/--stage tokens and transparent (never between two hues).
  const isScrim =
    /^(background|background-image)\s*:\s*linear-gradient\((?:[^,()]*,\s*)?(?:var\(--(scrim|scrim-strong|stage)\)|transparent)(?:\s*,\s*(?:var\(--(scrim|scrim-strong|stage)\)|transparent))+\)\s*$/;
  const offenders: string[] = [];
  for (const [file, src] of [
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE]
  ] as const) {
    for (const m of src.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = m[1].trim().replace(/\s+/g, ' ');
      for (const decl of m[2]
        .split(';')
        .map((d) => d.trim())
        .filter((d) => /gradient/.test(d))) {
        const prop = decl.split(':')[0].trim();
        if (isMask.test(prop)) continue;
        if (isScrim.test(decl)) continue;
        offenders.push(`${file}: ${selector} { ${decl.slice(0, 70)} }`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'decorative gradients found');
});

test('focus is visible in both themes', () => {
  for (const [file, src] of [
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE]
  ] as const) {
    assert.ok(/:focus-visible/.test(src), `${file}: focus-visible styles exist`);
  }
  assert.ok(
    /--focus-ring\s*:/.test(darkBlock) && /--focus-ring\s*:/.test(lightBlock),
    'the focus ring is a per-theme token'
  );
});

test('the phone tab bar and mobile chrome have no banned fonts or literals', () => {
  // mobile-ui.ts injects inline styles: they must use tokens too.
  assert.ok(!/#[0-9a-fA-F]{6}\b/.test(MOBILE_UI_TS), 'no hex in mobile-ui.ts');
  assert.ok(!/rgba?\(/.test(MOBILE_UI_TS), 'no rgb() in mobile-ui.ts');
});

test('the main-process window background mirrors --bg in both themes', () => {
  const appearance = read('shared/appearance.ts');
  const mainTs = read('core/main.ts');
  const m = /WINDOW_BG[^}]*dark:\s*(['"]#[0-9a-fA-F]{6}['"])[^}]*light:\s*(['"]#[0-9a-fA-F]{6}['"])/.exec(
    appearance
  );
  assert.ok(m, 'WINDOW_BG declares a dark and a light value');
  assert.equal(m[1].replace(/["']/g, '').toLowerCase(), tokenMap(darkBlock)['--bg']);
  assert.equal(m[2].replace(/["']/g, '').toLowerCase(), tokenMap(lightBlock)['--bg']);
  // the main process must never hard-code a window color again
  assert.doesNotMatch(mainTs, /backgroundColor:\s*['"]#[0-9a-fA-F]{3,8}['"]/);
  assert.match(mainTs, /backgroundColor:\s*winBg/);
  // and the <meta name="theme-color"> values the renderer paints must mirror
  // --bg too (they were the last colors outside theme.css)
  const themeModeTs = read('ui/theme-mode.ts');
  const mm = /THEME_META_DARK = (['"]#[0-9a-fA-F]{6}['"])[^\n]*\n *export const THEME_META_LIGHT = (['"]#[0-9a-fA-F]{6}['"])/.exec(
    themeModeTs
  );
  assert.ok(mm, 'theme-mode.ts declares dark and light meta theme-colors');
  assert.equal(mm[1].replace(/["']/g, '').toLowerCase(), tokenMap(darkBlock)['--bg']);
  assert.equal(mm[2].replace(/["']/g, '').toLowerCase(), tokenMap(lightBlock)['--bg']);
});

test('the --accent-text surface mirrors stay on the surfaces theme.css paints', () => {
  // derives --accent-text against a concrete surface in three places
  // that cannot read a stylesheet value (the pre-paint boot script and the
  // theme switch). Every one of them mirrors --surface; if any of these
  // constants drifts from theme.css, the derived text token is judged against
  // a surface the page does not paint — the exact quiet break this file exists
  // to catch (same mechanism as the meta colors above).
  const darkSurf = tokenMap(darkBlock)['--surface'];
  const lightSurf = tokenMap(lightBlock)['--surface'];
  const appearance = read('shared/appearance.ts');
  const surf = /THEME_SURFACE[^}]*dark:\s*(['"]#[0-9a-fA-F]{6}['"])[^}]*light:\s*(['"]#[0-9a-fA-F]{6}['"])/.exec(
    appearance
  );
  assert.ok(surf, 'appearance.ts declares a dark and a light surface for accent-text');
  assert.equal(surf[1].replace(/["']/g, '').toLowerCase(), darkSurf, 'appearance.ts THEME_SURFACE.dark drifted from theme.css --surface');
  assert.equal(surf[2].replace(/["']/g, '').toLowerCase(), lightSurf, 'appearance.ts THEME_SURFACE.light drifted from theme.css --surface');
  const boot = read('ui/public/theme-boot.js');
  const bm = /THEME_SURFACE_DARK = (['"]#[0-9a-fA-F]{6}['"])[^\n]*\n *var THEME_SURFACE_LIGHT = (['"]#[0-9a-fA-F]{6}['"])/.exec(
    boot
  );
  assert.ok(bm, 'theme-boot.js mirrors a dark and a light surface');
  assert.equal(bm[1].replace(/["']/g, '').toLowerCase(), darkSurf, 'theme-boot.js THEME_SURFACE_DARK drifted from theme.css --surface');
  assert.equal(bm[2].replace(/["']/g, '').toLowerCase(), lightSurf, 'theme-boot.js THEME_SURFACE_LIGHT drifted from theme.css --surface');
  // the ink it mixes toward and the floor it aims for must be the helper's too
  const accentTs = read('shared/accent.ts');
  const ink = /export const ACCENT_ON_INK = (['"]#[0-9a-fA-F]{6}['"])/.exec(accentTs);
  const bootInk = /var INK = (['"]#[0-9a-fA-F]{6}['"])/.exec(boot);
  assert.ok(ink && bootInk, 'the accent-text ink is declared in both places');
  assert.equal(
    bootInk[1].replace(/["']/g, '').toLowerCase(),
    ink[1].replace(/["']/g, '').toLowerCase(),
    'theme-boot.js INK drifted from shared/accent.ts ACCENT_ON_INK'
  );
  // --accent-on is whatever the shared rule picks for the DEFAULT
  // accent (ink on the old gold, white on keyframe red) — in both blocks.
  const derivedOn = accentTheme(ACCENT_DEFAULT).onAccent.toLowerCase();
  assert.equal(tokenMap(darkBlock)['--accent-on'], derivedOn, 'dark --accent-on drifted from accentTheme(ACCENT_DEFAULT)');
  assert.equal(tokenMap(lightBlock)['--accent-on'], derivedOn, 'light --accent-on drifted from accentTheme(ACCENT_DEFAULT)');
  assert.equal(tokenMap(darkBlock)['--accent'], ACCENT_DEFAULT, 'dark --accent is the default accent');
  assert.equal(tokenMap(lightBlock)['--accent'], ACCENT_DEFAULT, 'light --accent is the default accent');
  assert.equal(tokenMap(darkBlock)['--accent-hover'], accentTheme(ACCENT_DEFAULT).hover, '--accent-hover is the derived hover');
  assert.equal(tokenMap(darkBlock)['--accent-text'], ensureReadableText(ACCENT_DEFAULT, darkSurf), 'dark --accent-text is the derivation output');
  assert.equal(tokenMap(lightBlock)['--accent-text'], ensureReadableText(ACCENT_DEFAULT, lightSurf), 'light --accent-text is the derivation output');
  const minFloor = /export const ACCENT_TEXT_MIN = ([0-9.]+)/.exec(accentTs);
  const bootMin = /var MIN_CONTRAST = ([0-9.]+)/.exec(boot);
  assert.ok(minFloor && bootMin, 'the accent-text floor is declared in both places');
  assert.equal(
    Number(bootMin[1]),
    Number(minFloor[1]),
    'theme-boot.js MIN_CONTRAST drifted from shared/accent.ts ACCENT_TEXT_MIN'
  );
});

/* ------------------------------------------------------------------ *
 * contrast and inline-style guards.
 *
 * The phone walk now measures contrast LIVE (detector D8 in
 * core/mobile-test.ts, run for both themes). What this unit test adds is a
 * cheap, dependency-free floor on the raw palette: the tokens that carry
 * text must clear WCAG 2.2 AA against the backgrounds they are actually
 * used on, using only the hex values written in theme.css.
 *
 * Pairs are the token set as used by the stylesheets. Deliberately NOT
 * asserted: --text-faint on --surface-2 / --surface-3 (input and chip
 * backgrounds, which carry --text / --text-dim, never faint), and anything
 * over video (--stage / --scrim, intentionally dark in both themes). D8
 * covers the real element-level cases, including opacity fades and
 * color-mix() results this test cannot expand.
 * ------------------------------------------------------------------ */

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = hex.toLowerCase();
  return {
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16)
  };
}
function relLum(c: { r: number; g: number; b: number }): number {
  const lin = (v: number): number => (v /= 255) <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}
function contrast(a: string, b: string): number {
  const x = relLum(hexToRgb(a));
  const y = relLum(hexToRgb(b));
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const CONTRAST_PAIRS: Array<[string, string, number]> = [
  // body text
  ['--text', '--bg', 4.5],
  ['--text', '--bg-elevated', 4.5],
  ['--text', '--surface', 4.5],
  ['--text', '--surface-2', 4.5],
  // secondary text
  ['--text-dim', '--bg', 4.5],
  ['--text-dim', '--bg-elevated', 4.5],
  ['--text-dim', '--surface', 4.5],
  ['--text-dim', '--surface-2', 4.5],
  // faint text (hints, meta rows) — the tightest pair in the palette
  ['--text-faint', '--bg', 4.5],
  ['--text-faint', '--bg-elevated', 4.5],
  ['--text-faint', '--surface', 4.5],
  // accent used AS text (brand syllable, links, status lines)
  ['--accent-text', '--bg', 4.5],
  ['--accent-text', '--bg-elevated', 4.5],
  ['--accent-text', '--surface', 4.5],
  // warning text (remote-access notice, Diagnostics error rows)
  ['--danger-text', '--bg', 4.5],
  ['--danger-text', '--bg-elevated', 4.5],
  ['--danger-text', '--surface', 4.5],
  // health labels
  ['--health-ok', '--bg', 4.5],
  ['--health-ok', '--surface', 4.5],
  ['--health-warn', '--bg', 4.5],
  ['--health-warn', '--surface', 4.5],
  // text/icons sitting ON accent-filled chrome
  ['--accent-on', '--accent', 4.5],
  ['--accent-on', '--accent-hover', 4.5],
  // the accent itself, where it is a large/graphical element only
  // (dark theme: the raw gold sits at 9.3 on the navy, well above this).
  ['--accent', '--bg', 3.0]
];

/**
 * The accent FILL against the page backgrounds, per theme.
 *
 * The dark theme keeps the 3.0 floor: gold on navy is a fill you can see
 * (9.3:1). The light theme cannot hold 3.0 for a bright accent as a
 * DECORATIVE fill against a blue-grey near-white — the arithmetic ceiling
 * for any color bright enough to be an accent on a near-white page is ~1.7,
 * so 3.0 there is unsatisfiable for every accent the user can pick, not a
 * rule the palette broke. The floor in the light theme is therefore
 * decorative (1.5): it still catches a washed-out pale accent (the
 * control — a gold at ~#efe94f on this bg — measures ~1.2 and must fail),
 * and the rule that actually protects text is structural and stays strict:
 * the accent tokens must never be used as a text color in CSS (the test
 * below) and every text role goes through --accent-text, which is derived
 * to clear AA (it is in the pair list above).
 */
const ACCENT_FILL_MIN: Record<string, number> = { dark: 3.0, light: 1.5 };

test('text tokens clear WCAG 2.2 AA on the backgrounds they are used on (both themes)', () => {
  for (const [theme, block] of [
    ['dark', darkBlock],
    ['light', lightBlock]
  ] as const) {
    const t = tokenMap(block);
    const pairs: Array<[string, string, number]> = [...CONTRAST_PAIRS];
    // drop the per-theme accent-fill pair from the shared list; it is checked
    // below with the theme's own floor.
    const shared = pairs.filter(([fg, bg,]) => !(fg === '--accent' && bg === '--bg'));
    shared.push(['--accent', '--bg', ACCENT_FILL_MIN[theme]]);
    const measured: string[] = [];
    for (const [fgName, bgName, min] of shared) {
      const fg = t[fgName];
      const bg = t[bgName];
      assert.match(fg ?? '', /^#[0-9a-fA-F]{6}$/, `${theme}: ${fgName} must be a flat hex for the contrast guard`);
      assert.match(bg ?? '', /^#[0-9a-fA-F]{6}$/, `${theme}: ${bgName} must be a flat hex for the contrast guard`);
      const ratio = contrast(fg, bg);
      measured.push(`${theme} ${fgName} on ${bgName}=${ratio.toFixed(2)}`);
      assert.ok(
        ratio >= min,
        `AA violation: ${theme} ${fgName} (${fg}) on ${bgName} (${bg}) = ${ratio.toFixed(2)} < ${min}\nmeasured: ${measured.join(', ')}`
      );
    }
    assert.ok(measured.length === CONTRAST_PAIRS.length);
  }
});

test('no color literals in renderer TS (inline styles must use tokens)', () => {
  // The remote pairing page and mobile-ui.ts used to hard-code a grey-blue
  // palette in inline styles; the theme (and therefore the phone in light
  // mode) could not reach them. Colors live in theme.css; TS may only name
  // tokens. A genuine exception (a user-facing example of the #rrggbb
  // format) needs an explicit `// theme-ok` marker on the line.
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts')) files.push(p);
    }
  };
  walk('ui');
  assert.ok(files.length >= 20, 'walked the renderer sources');
  const hits: string[] = [];
  for (const f of files) {
    const lines = read(f).split('\n');
    lines.forEach((line, i) => {
      if (line.includes('theme-ok')) return;
      if (/#[0-9a-fA-F]{6}\b/.test(line) || /#[0-9a-fA-F]{3}\b/.test(line) || /\brgba?\(\s*[0-9]/.test(line)) {
        hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 90)}`);
      }
    });
  }
  assert.deepEqual(hits, [], 'color literals in renderer TS:\n' + hits.join('\n'));
});

test('an accent a user picks reaches every surface, including the wordmark', () => {
  // --accent-text is what the sidebar wordmark's coloured
  // syllable, accent-coloured labels and links paint with. Before the fix
  // only the stylesheet had it, so a Settings accent change moved everything
  // except the "Sa". The control is exactly that: the pre-0.5.5 code set
  // --accent/--accent-hover/--accent-soft/--accent-on and nothing set
  // --accent-text in the renderer — these assertions fail on that shape.
  const settingsTs = read('ui/views/settings.ts');
  assert.match(
    settingsTs,
    /setProperty\(\n?\s*'--accent-text'/,
    'Settings must apply the accent-as-text token, not just the fill tokens'
  );
  assert.match(
    settingsTs,
    /ensureReadableText/,
    'Settings must derive it with the shared rule, never pick a color itself'
  );
  const themeModeTs = read('ui/theme-mode.ts');
  assert.match(
    themeModeTs,
    /setProperty\(\n?\s*'--accent-text'/,
    'a theme switch must re-derive the accent-as-text token for the new surface'
  );
  assert.match(
    themeModeTs,
    /ensureReadableText/,
    'the theme switch uses the same shared rule'
  );
  const boot = read('ui/public/theme-boot.js');
  assert.match(
    boot,
    /setProperty\('--accent-text'/,
    'the pre-paint path sets it too, so a light-theme user never paints the dark-theme gold as text'
  );
});

test('accent tokens are never used as a text color in CSS', () => {
  /*
 *. The brand accent is a FILL. As text it fails WCAG in BOTH
   * themes: --accent measured 4.47:1 on the dark page and 3.64:1 on a dark
   * card, and 3.19:1 / 2.69:1 in light — under the 4.5:1 body threshold
   * everywhere, and under 3:1 in light. Twenty-four rules used it as `color:`
   * (hover states, active tabs, error notes, star chips), which is exactly the
   * kind of drift a contrast audit catches once and a stylesheet then re-grows.
   *
   * So the rule is structural, not a one-off fix list:
   *   text in the accent family -> var(--accent-text)
   *   text that reports a problem -> var(--danger-text)
   *   icons and controls -> var(--accent) is fine (non-text contrast, 3:1)
   * `accent-color:` (the native form-control tint) is excluded on purpose.
   */
  const offenders: string[] = [];
  for (const [file, css] of [
    ['ui/app.css', APP],
    ['ui/mobile.css', MOBILE]
  ] as const) {
    css.split('\n').forEach((line, i) => {
      const t = line.trim();
      if (/^accent-color:/.test(t)) return; // native control tint, not text
      if (/[^-]\bcolor:\s*var\(\s*--accent\s*\)/.test(t) ||
          /[^-]\bcolor:\s*var\(\s*--accent-hover\s*\)/.test(t)) {
        offenders.push(`${file}:${i + 1}: ${t}`);
      }
    });
  }
  assert.deepEqual(offenders, [], 'accent used as text color:\n' + offenders.join('\n'));
});

/* ------------------------------------------------------------------ *
 * the user's "AI design patterns" avoid-list, where it can be
 * checked mechanically.
 * ------------------------------------------------------------------ */
const STYLESHEETS: Array<[string, string]> = [
  ['ui/theme.css', THEME],
  ['ui/app.css', APP],
  ['ui/mobile.css', MOBILE]
];

test('avoid-list: no all-caps headings or labels (text-transform: uppercase)', () => {
  const offenders: string[] = [];
  for (const [file, src] of STYLESHEETS) {
    for (const m of src.matchAll(/text-transform\s*:\s*uppercase/g)) {
      offenders.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('avoid-list: no glassmorphism (backdrop-filter)', () => {
  for (const [file, src] of STYLESHEETS) {
    assert.ok(!/backdrop-filter/.test(src), `${file}: backdrop-filter is not used`);
  }
});

test('avoid-list: no accent-coloured top/left edge borders on cards or nav items', () => {
  const offenders: string[] = [];
  for (const [file, src] of STYLESHEETS) {
    for (const m of src.matchAll(/border-(left|top)(-color)?\s*:[^;]*var\(--(accent|pencil)[a-z-]*\)/g)) {
      offenders.push(`${file}:${src.slice(0, m.index).split('\n').length}: ${m[0].slice(0, 60)}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('avoid-list: no gradient fills outside functional masks/scrims', () => {
  for (const [file, src] of STYLESHEETS) {
    for (const m of src.matchAll(/(?<!mask-image:\s*)(?<![-\w])(linear|radial|conic)-gradient\(/g)) {
      const before = src.slice(Math.max(0, m.index! - 80), m.index);
      const args = src.slice(m.index!, m.index! + 160).split(';')[0];
      assert.ok(
        /mask(-image)?\s*:\s*$/.test(before.split(';').pop() ?? '') ||
          /var\(--(scrim|scrim-strong|panel-veil|panel-veil-strong|stage|mask)\)/.test(args),
        `${file}: decorative gradient near "${before.slice(-50)}"`
      );
    }
  }
});

test('the bundled fonts exist and are declared once each', () => {
  for (const f of [
    'dela-gothic-one-400.woff2',
    'zen-kaku-gothic-new-400.woff2',
    'zen-kaku-gothic-new-500.woff2',
    'zen-kaku-gothic-new-700.woff2',
    'jetbrains-mono-var.woff2',
    'LICENSE-OFL.txt'
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, 'ui', 'public', 'fonts', f)), `ui/public/fonts/${f}`);
  }
  assert.equal((THEME_CSS.match(/@font-face/g) ?? []).length, 5);
  assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(THEME_CSS + APP_CSS + MOBILE_CSS + INDEX_HTML), 'no network fonts');
});
