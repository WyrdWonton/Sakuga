/**
 * Regression test for BUG #1: the "Loading stream…" overlay never
 * disappearing because an author `display` rule (display:flex on
 * .player-busy / .player-error) overrides the `hidden` attribute's
 * default display:none.
 *
 * The guard is a global `[hidden] { display: none !important; }` rule.
 * This test enforces two things:
 *   1. The guard rule exists in the CSS.
 *   2. Every class in ui/*.css that sets a `display` (other than none) on
 *      an element the code toggles with `.hidden = ...` is covered by that
 *      guard — i.e. if the guard is ever removed while such a class still
 *      exists, this test fails.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

const UI_DIR = path.join(__dirname, '..', 'ui');

function readCss(): string {
  return [path.join(UI_DIR, 'theme.css'), path.join(UI_DIR, 'app.css')]
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
}

function walkTs(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkTs(p, out);
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

/** Classes whose CSS block sets a `display` value other than none. */
function cssClassesWithDisplay(css: string): Set<string> {
  const classes = new Set<string>();
  const blocks = css.match(/[^{}]+{[^{}]*}/g) ?? [];
  for (const block of blocks) {
    const sep = block.indexOf('{');
    const selector = block.slice(0, sep);
    const body = block.slice(sep + 1);
    const m = body.match(/display\s*:\s*([^;}]+)/);
    if (!m) continue;
    const value = m[1].trim().split(/[;\s]/)[0];
    if (value === 'none' || value === 'inherit' || value === 'initial') continue;
    const names = selector.match(/\.([A-Za-z_][\w-]*)/g) ?? [];
    for (const n of names) classes.add(n.slice(1));
  }
  return classes;
}

/** Class names of elements the renderer code toggles via `.hidden =`. */
function tsHiddenToggledClasses(files: string[]): Set<string> {
  const toggledVars = new Set<string>();
  const classOf = new Map<string, string[]>();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\b([A-Za-z_$][\w$]*)\.hidden\s*=/g)) {
      toggledVars.add(m[1]);
    }
    for (const m of src.matchAll(
      /\b([A-Za-z_$][\w$]*)\.className\s*=\s*['"]([\w\s-]+)['"]/g
    )) {
      const varName = m[1];
      const cls = m[2].trim().split(/\s+/)[0];
      classOf.set(varName, [...(classOf.get(varName) ?? []), cls]);
    }
  }
  const out = new Set<string>();
  for (const v of toggledVars) {
    for (const c of classOf.get(v) ?? []) out.add(c);
  }
  return out;
}

const css = readCss();
const hasGuard = /\[hidden\]\s*{\s*display\s*:\s*none\s*!\s*important\s*;?\s*}/.test(css);
const tsFiles = walkTs(UI_DIR);

test('global [hidden] guard rule exists in the CSS', () => {
  assert.ok(
    hasGuard,
    'missing "[hidden] { display: none !important; }" in ui/theme.css or ui/app.css'
  );
});

test('every display-rule class toggled via .hidden is covered by the guard', () => {
  const withDisplay = cssClassesWithDisplay(css);
  const hiddenToggled = tsHiddenToggledClasses(tsFiles);
  const atRisk = [...hiddenToggled].filter((c) => withDisplay.has(c));
  // Sanity: the scan must actually find the known offenders, otherwise the
  // test would pass vacuously.
  assert.ok(
    atRisk.includes('player-busy') && atRisk.includes('player-error'),
    `expected player-busy/player-error to be in the at-risk set, got: ${atRisk.join(', ')}`
  );
  assert.ok(
    hasGuard,
    `classes with both a display rule and .hidden toggling exist (${atRisk.join(', ')}), ` +
      'but the [hidden] guard rule is missing — the overlay bug would regress'
  );
});
