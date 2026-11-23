/**
 * Unit tests for shared/accent.ts.
 * Pure helpers, no DOM, offline.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCENT_DEFAULT,
  ACCENT_ON_INK,
  ACCENT_ON_LIGHT,
  ACCENT_PRESETS,
  ACCENT_TEXT_MIN,
  ensureReadableText,
  accentTheme,
  contrastRatio,
  relativeLuminance,
  sanitizeAccentColor
} from '../shared/accent';

test('sanitizeAccentColor accepts 6-digit hex with or without # (case-insensitive)', () => {
  assert.equal(sanitizeAccentColor('#E5233D'), '#e5233d');
  assert.equal(sanitizeAccentColor('e5233d'), '#e5233d');
  assert.equal(sanitizeAccentColor('  #abcDEF  '), '#abcdef');
});

test('sanitizeAccentColor rejects invalid input', () => {
  assert.equal(sanitizeAccentColor(''), null);
  assert.equal(sanitizeAccentColor('12345'), null);
  assert.equal(sanitizeAccentColor('1234567'), null);
  assert.equal(sanitizeAccentColor('gggggg'), null);
  assert.equal(sanitizeAccentColor('#e5233d00'), null);
  assert.equal(sanitizeAccentColor('e5233g'), null);
  assert.equal(sanitizeAccentColor(null), null);
  assert.equal(sanitizeAccentColor(42), null);
  assert.equal(sanitizeAccentColor(undefined), null);
});

test('the default accent is the keyframe red from the design', () => {
  assert.equal(ACCENT_DEFAULT, '#c8371f');
  // the earlier defaults are not what the app
  // picks any more.
  assert.notEqual(ACCENT_DEFAULT, '#d95f18');
  assert.notEqual(ACCENT_DEFAULT, '#d1c225');
});

test('no accent falls back to the default with an AA-readable on-accent label', () => {
  for (const bad of [null, 'nope', undefined, '']) {
    const t = accentTheme(bad as string | null);
    assert.equal(t.accent, ACCENT_DEFAULT);
    // keyframe red is dark enough for a white label (5.2:1)
    assert.equal(t.onAccent, ACCENT_ON_LIGHT);
    assert.ok(
      contrastRatio(t.onAccent, t.accent) >= 4.5,
      `on-accent ink on the default accent is AA: ${contrastRatio(t.onAccent, t.accent)}`
    );
  }
});

test('on-accent rule: white only while IT clears AA, otherwise the ink', () => {
  // Dark accents: white clears 4.5 and wins.
  assert.equal(accentTheme('#17808f').onAccent, ACCENT_ON_LIGHT);
  assert.equal(accentTheme('#22284a').onAccent, ACCENT_ON_LIGHT);
  // The an earlier version rule (white until 3:1) kept white on mid accents like the
  // default orange (3.75:1); the new AA rule takes the ink (4.76:1) instead.
  const mid = accentTheme('#d95f18');
  const whiteOnMid = contrastRatio(ACCENT_ON_LIGHT, '#d95f18');
  assert.ok(whiteOnMid >= 3 && whiteOnMid < 4.5, 'the mid case is the 3-4.5 band');
  assert.equal(mid.onAccent, ACCENT_ON_INK);
  // An accent dark enough for AA white keeps white (the old default red does).
  assert.equal(accentTheme('#e5233d').onAccent, ACCENT_ON_LIGHT);
  // Light accents always take the ink.
  assert.equal(accentTheme('#ffffff').onAccent, ACCENT_ON_INK);
  assert.equal(accentTheme('#f5f5f5').onAccent, ACCENT_ON_INK);
  assert.equal(accentTheme('#f5a524').onAccent, ACCENT_ON_INK);
});

test('every preset keeps its label AA on the fill AND on the hover shade', () => {
  assert.ok(ACCENT_PRESETS.length >= 6);
  assert.equal(ACCENT_PRESETS[0].hex, ACCENT_DEFAULT);
  assert.equal(ACCENT_PRESETS[0].label, 'Keyframe red (default)');
  const seen = new Set<string>();
  for (const p of ACCENT_PRESETS) {
    assert.ok(!seen.has(p.hex), `duplicate preset ${p.hex}`);
    seen.add(p.hex);
    const t = accentTheme(p.hex);
    assert.ok(
      contrastRatio(t.onAccent, t.accent) >= 4.5,
      `${p.label}: label/fill ${contrastRatio(t.onAccent, t.accent)}`
    );
    assert.ok(
      contrastRatio(t.onAccent, t.hover) >= 4.5,
      `${p.label}: label/hover ${contrastRatio(t.onAccent, t.hover)}`
    );
    // A fill/border must stay visible against both page backgrounds. The dark
    // page keeps the WCAG-large-text floor (3.0). The light page cannot hold
    // 3.0 for a bright accent against a blue-grey near-white — no accent the
    // user can pick reaches 3.0 there (the gold tops out at 1.7), so the
    // light-side rule is the decorative floor (1.5): a washed pale accent
    // still fails it. Text roles do not rely on this: they go through
    // --accent-text, asserted AA below.
    assert.ok(
      contrastRatio(p.hex, '#151412') >= 3,
      `${p.label}: invisible on the dark background`
    );
    assert.ok(
      contrastRatio(p.hex, '#f3efe6') >= 1.5,
      `${p.label}: washed out on the light background`
    );
  }
  // control for the light-side floor: a pale gold is a real bad pick, and
  // this is the rule that must catch it.
  assert.ok(
    contrastRatio('#efe94f', '#f3efe6') < 1.5,
    'a washed pale accent must fail the light-side floor'
  );
});

test('hover moves away from the label color, not always lighter', () => {
  const inkLabel = accentTheme('#d95f18');
  assert.ok(
    relativeLuminance(inkLabel.hover) > relativeLuminance(inkLabel.accent),
    'ink-labelled accents lighten on hover'
  );
  const whiteLabel = accentTheme('#17808f');
  assert.ok(
    relativeLuminance(whiteLabel.hover) < relativeLuminance(whiteLabel.accent),
    'white-labelled accents darken on hover'
  );
});

test('soft is the accent at low alpha and hover is always a valid hex', () => {
  const t = accentTheme('#d95f18');
  assert.equal(t.soft, 'rgba(217, 95, 24, 0.14)');
  assert.match(t.hover, /^#[0-9a-f]{6}$/);
  assert.notEqual(t.hover, t.accent);
});

test('contrastRatio and relativeLuminance sanity', () => {
  assert.ok(Math.abs(contrastRatio('#000000', '#ffffff') - 21) < 0.01);
  assert.equal(contrastRatio('#ffffff', '#ffffff'), 1);
  assert.ok(relativeLuminance('#000000') < 0.01);
  assert.ok(relativeLuminance('#ffffff') > 0.99);
});

test('ensureReadableText: an accent already readable as text is kept untouched', () => {
  // The dark theme's gold clears the floor on the navy surfaces by itself;
  // the rule must not invent a darker bronze behind it (the theme's
  // --accent-text literal for dark IS the raw gold, and a "helper that
  // always mixes" would be a different, wrong rule).
  assert.equal(ensureReadableText('#f5a524', '#23211e'), '#f5a524');
  assert.equal(ensureReadableText('#f5a524', '#151412'), '#f5a524');
});

test('ensureReadableText: a bright accent on a light surface is darkened, stepwise and deterministically', () => {
  // control: this is the reported case — the default gold cannot be text on
  // a light blue page (1.66:1). The rule must hand back something that clears
  // the floor, and it must hand back the SAME hex every time.
  const surface = '#fbf9f4'; // the light theme's --surface
  const raw = '#c8371f'; // the default keyframe red sits just under the floor
  assert.ok(
    contrastRatio(raw, surface) < ACCENT_TEXT_MIN,
    'the control: raw gold on the light surface must be under the floor'
  );
  const out = ensureReadableText(raw, surface);
  assert.ok(contrastRatio(out, surface) >= ACCENT_TEXT_MIN, `${out} still does not clear ${ACCENT_TEXT_MIN}`);
  assert.notEqual(out, raw);
  assert.equal(out, ensureReadableText(raw, surface));
  assert.match(out, /^#[0-9a-f]{6}$/);
  // mixing direction: toward the ink on a light surface…
  assert.ok(relativeLuminance(out) < relativeLuminance(raw));
  // …and toward white on a dark one, when the accent is too dark there.
  const darkSurface = '#23211e';
  const darkAccent = '#3563cc';
  assert.ok(
    contrastRatio(darkAccent, darkSurface) < ACCENT_TEXT_MIN,
    'the control: a dark accent on the navy is under the floor'
  );
  const lifted = ensureReadableText(darkAccent, darkSurface);
  assert.ok(contrastRatio(lifted, darkSurface) >= ACCENT_TEXT_MIN);
  assert.ok(relativeLuminance(lifted) > relativeLuminance(darkAccent));
  assert.notEqual(lifted, darkAccent);
});

test('ensureReadableText: garbage in is the default accent, never a throw', () => {
  assert.equal(ensureReadableText('not-a-color', '#fbf9f4'), ensureReadableText(ACCENT_DEFAULT, '#fbf9f4'));
  assert.equal(ensureReadableText('#c8371f', 'still-not-a-color'), '#c8371f');
  assert.equal(ensureReadableText(null, '#fbf9f4'), ensureReadableText(ACCENT_DEFAULT, '#fbf9f4'));
});
