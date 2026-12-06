/**
 * desktop Settings layout guards.
 *
 * These read the source rather than a live DOM: the layout contract between
 * ui/views/settings.ts (which owns the section list), ui/main.ts (routing)
 * and the two stylesheets is what breaks silently when someone renames a
 * section or restyles a row. The live behavior is covered by
 * `npm run test:mobile` and by scripts/layout-check.mjs.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MOVED_SETTINGS_IDS, SETTINGS_SECTIONS, sectionIdOf } from '../shared/settings-sections';

const ROOT = path.join(__dirname, '..');
const read = (p: string): string => readFileSync(path.join(ROOT, p), 'utf8');
const SETTINGS_TS = read('ui/views/settings.ts');
const MAIN_TS = read('ui/main.ts');
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
const APP = stripComments(read('ui/app.css'));
const MOBILE = stripComments(read('ui/mobile.css'));

const block = (css: string, sel: RegExp): string => {
  let out = '';
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (sel.test(m[1].trim())) out += m[2];
  }
  return out;
};

test('SETTINGS_SECTIONS matches the sections the view actually builds', () => {
  const built = [...SETTINGS_TS.matchAll(/\bsection\('([^']+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(
    built,
    [...SETTINGS_SECTIONS],
    'the section list used by the palette/nav drifted from the rendered sections'
  );
});

test('a section that moved off Settings is not also listed in Settings', () => {
  // the Extensions page owns the source controls, and the old
  // section ids jump there. The control that keeps the two lists from drifting
  // is this one: an id in MOVED_SETTINGS_IDS must not be a section the page
  // still renders, or the app would show the same control twice.
  const ids = SETTINGS_SECTIONS.map(sectionIdOf);
  for (const id of Object.keys(MOVED_SETTINGS_IDS)) {
    assert.notEqual(
      ids.includes(id),
      true,
      `${id} is both a Settings section and a moved id`
    );
  }
});

test('section ids are unique, URL-safe and derived from the titles', () => {
  const ids = SETTINGS_SECTIONS.map(sectionIdOf);
  assert.equal(new Set(ids).size, ids.length, 'duplicate section id');
  for (const id of ids) assert.match(id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.equal(sectionIdOf('Privacy and Ads'), 'privacy-and-ads');
  assert.equal(sectionIdOf('Ad-free playback (experimental)'), 'ad-free-playback-experimental');
});

test('the palette and the nav share one section list (no second copy)', () => {
  assert.match(
    MAIN_TS,
    /import\s*\{[^}]*SETTINGS_SECTIONS[^}]*\}\s*from\s*'\.\.\/shared\/settings-sections'/
  );
  assert.doesNotMatch(MAIN_TS, /const SETTINGS_SECTIONS\s*=/);
  assert.match(SETTINGS_TS, /sectionIdOf\(/);
  assert.match(MAIN_TS, /settingsControlIndex\(\)/);
});

test('deep links and jumps go through shared routes, not hand-built strings', () => {
  assert.match(MAIN_TS, /parseHashRoute\(location\.hash, Object\.keys\(VIEWS\)\)/);
  assert.match(MAIN_TS, /settingsHash\(/);
  // the mounted view is reused when Settings is already open
  assert.match(MAIN_TS, /'sakuga:settings-jump'/);
  assert.match(SETTINGS_TS, /addEventListener\('sakuga:settings-jump'/);
  assert.match(SETTINGS_TS, /'sakuga:settings-section'/);
});

test('the section nav exists, is sticky, and marks the active item without a coloured edge', () => {
  // The active item is not marked with an accent inset left edge (the old
  // sidebar pattern; that sidebar no longer exists). The structure rules are
  // unchanged; the active-state rule now states what the new design does.
  const nav = block(APP, /^body:not\(\.is-phone\) \.settings-nav$/);
  assert.match(nav, /position:\s*sticky/);
  const cols = block(APP, /^body:not\(\.is-phone\) \.settings-body$/);
  assert.match(cols, /grid-template-columns:\s*200px minmax\(0, 1fr\)/);
  assert.match(cols, /minmax\(0, 1fr\)/, 'the content column must be fluid');
  assert.doesNotMatch(cols, /align-items:\s*start/);
  const active = block(APP, /^\.settings-nav-item\.active$/);
  assert.match(active, /background:\s*var\(--surface-2\)/, 'the active item is inked');
  assert.match(active, /font-weight:\s*600/);
  assert.match(block(APP, /^\.settings-nav-item\.active::before$/), /background:\s*var\(--accent\)/, 'a keyframe dot marks it');
  for (const sel of [/^\.settings-nav-item\.active$/, /^\.nav-item\.active$/]) {
    const b = block(APP, sel);
    assert.doesNotMatch(b, /inset\s+\d+px\s+0\s+0\s+var\(--accent\)/, `${sel}: no accent inset left edge`);
    assert.doesNotMatch(b, /border-left[^;]*var\(--accent/, `${sel}: no accent left border`);
  }
  assert.match(block(APP, /^\.settings-nav-item:focus-visible$/), /outline:/);
});

test('the nav pane is hidden on the phone, which keeps its groups', () => {
  assert.match(
    MOBILE,
    /body\.is-phone \.settings-nav\s*\{\s*display:\s*none;/,
    'phone must not show the desktop section list'
  );
  assert.match(MOBILE, /body\.is-phone \.settings-section \.section-title/, 'groups still tappable');
  assert.match(MOBILE, /body\.is-phone \.settings-section\.collapsed > :not\(\.section-title\)/);
});

test('settings cards flow into a capped responsive grid, never fixed columns', () => {
  // column count follows the width next to the section list (a query
  // container), not the window width, and is capped at three
  assert.match(
    APP,
    /body:not\(\.is-phone\) \.settings-cols\s*\{[^}]*container-type:\s*inline-size/,
    'the card area needs to be a query container'
  );
  const sec = block(APP, /^body:not\(\.is-phone\) \.settings-section$/);
  assert.match(sec, /grid-template-columns:\s*minmax\(0,\s*1fr\)/, 'one column while narrow');
  assert.doesNotMatch(sec, /repeat\(auto-fit/, 'auto-fit gives newspaper columns on wide screens');
  assert.doesNotMatch(sec, /grid-template-columns:[^;]*\d+px/);
  const bands = [
    ...APP.matchAll(
      /@container \(min-width: (\d+)px\)\s*\{\s*body:not\(\.is-phone\) \.settings-section\s*\{[^}]*grid-template-columns: repeat\((\d+), minmax\(0,\s*1fr\)\)/g
    )
  ].map((m) => [Number(m[1]), Number(m[2])]);
  assert.deepEqual(bands, [[760, 2], [1400, 3]], 'spec: 2 columns from 760px, 3 from 1400px');
  // labels keep a readable measure; controls sit under them
  const label = block(APP, /^body:not\(\.is-phone\) \.setting-row > \.setting-label-block$/);
  assert.match(label, /max-width:\s*68ch/);
  const row = block(APP, /^body:not\(\.is-phone\) \.setting-row$/);
  assert.match(row, /grid-template-columns:\s*minmax\(0, 1fr\)/);
  // checkbox rows stay inline, exactly like the phone
  assert.match(
    APP,
    /body:not\(\.is-phone\) \.setting-row-check \.setting-label-block|body:not\(\.is-phone\) \.setting-row-check/,
    'checkbox rows need the inline treatment'
  );
  const check = block(APP, /^body:not\(\.is-phone\) \.setting-row-check > \.setting-check$/);
  assert.match(check, /justify-self:\s*end/);
});

test('the phone row stack is untouched by the desktop grid', () => {
  const row = block(MOBILE, /^body\.is-phone \.setting-row$/);
  assert.match(row, /flex-direction:\s*column/);
  const chk = block(MOBILE, /^body\.is-phone \.setting-row-check$/);
  assert.match(chk, /flex-direction:\s*row/);
  // every app.css rule that lays settings out on a grid must be scoped to
  // non-phone, or it will reach the phone page
  for (const m of APP.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim();
    if (!/\.settings-|\.setting-/.test(sel)) continue;
    if (!/grid-template-columns/.test(m[2])) continue;
    assert.ok(sel.includes('body:not(.is-phone)'), `unscoped grid rule reaches the phone: ${sel}`);
  }
});

test('search jumps mark hits instead of hiding the page', () => {
  assert.match(APP, /\.control-hit\s*\{[^}]*outline:\s*2px solid var\(--(accent|pencil)\)/);
  assert.match(APP, /\.settings-nomatch\s*\{\s*opacity:\s*0\.55/);
  assert.match(MOBILE, /body\.is-phone \.settings-nomatch,\s*body\.is-phone \.settings-match\s*\{\s*opacity:\s*1;/);
  assert.match(SETTINGS_TS, /classList\.add\('control-hit'\)/);
});

/* ------------------------------------------------------------------ *
 * the Save control has to be reachable.
 *
 * Pre-fix measurements: on desktop the button sat in the view head at the
 * top of a scroll range of 5143-7898px and was 5079-7834px above the scrollport
 * at maximum scroll; on the phone the control did not exist at all, because it
 * lived in the same `.lib-head` class that mobile.css hides for the Library.
 * Both are asserted structurally here; the live geometry is measured by
 * scripts/layout-check.mjs (desktop) and the mobile harness (phone).
 * ------------------------------------------------------------------ */

test('there is exactly one Save control, and it is not in the view head', () => {
  const created = [...SETTINGS_TS.matchAll(/textContent = 'Save settings'/g)];
  assert.equal(created.length, 1, 'a second Save button means two sources of truth');
  assert.match(SETTINGS_TS, /saveBar\.className = 'settings-savebar'/);
  assert.match(SETTINGS_TS, /saveBar\.appendChild\(saveBtn\)/);
  // the bar lives in the content column (.settings-cols), not the
  // outer pane - a full-width bar put the Save button under the section list.
  assert.match(SETTINGS_TS, /cols\.appendChild\(saveBar\)/);
  assert.doesNotMatch(SETTINGS_TS, /wrap\.appendChild\(saveBar\)/);
  // the head must not carry it: that class is `display:none` on the phone
  assert.doesNotMatch(SETTINGS_TS, /head\.appendChild\(saveBtn\)/);
  assert.doesNotMatch(SETTINGS_TS, /\.lib-head[^']*'\s*,\s*undefined\s*,\s*saveBtn/);
});

test('the desktop bar is sticky, opaque and has one top edge (no haze)', () => {
  const bar = block(APP, /^body:not\(\.is-phone\) \.settings-savebar$/);
  assert.match(bar, /position:\s*sticky/);
  assert.match(bar, /bottom:\s*0/);
  assert.match(bar, /background:\s*var\(--surface\)/, 'opaque, or text shows through');
  assert.match(bar, /border-top:\s*1px solid var\(--border\)/);
  assert.doesNotMatch(bar, /backdrop-filter|rgba\(|box-shadow/, 'no translucency, no glow');
  assert.match(bar, /gap:\s*var\(--space-2\)/);
  assert.doesNotMatch(
    bar.replace(/1px solid var\(--border\)/g, ''),
    /\d+px/,
    'no magic layout numbers except the 1px edge'
  );
});

test('the phone bar is fixed above the tab bar and reserves its own space', () => {
  const bar = block(MOBILE, /^body\.is-phone \.settings-savebar$/);
  assert.match(bar, /position:\s*fixed/);
  // sticky would be pinned to its grid area: the phone turns Settings into a
  // two-column grid above 700px, where a sticky bar could never travel
  assert.doesNotMatch(bar, /position:\s*sticky/);
  assert.match(bar, /bottom:\s*var\(--tabbar-total\)/, 'rides the tab bar token, not a px guess');
  assert.doesNotMatch(bar, /bottom:\s*\d+px/);
  assert.match(bar, /min-height:\s*var\(--settings-savebar-h\)/);
  assert.match(bar, /background:\s*var\(--surface\)/);
  assert.match(bar, /padding:\s*var\(--space-2\) var\(--space-5\)/, 'aligns with the page gutter');
  // the token the bar reserves, and the padding that reserves it. The token
  // lives next to `--tabbar-total`, which is what the bar is docked against.
  const tokens = block(MOBILE, /^:root$/);
  assert.match(tokens, /--settings-savebar-h:\s*\d+px/);
  const h = /--settings-savebar-h:\s*(\d+)px/.exec(tokens);
  assert.ok(h, 'save bar height token');
  assert.ok(
    Number(h![1]) >= 44,
    `the bar must be at least a 44px touch row (it is ${h![1]}px)`
  );
  const content = block(MOBILE, /^body\.is-phone \.content$/);
  assert.match(
    content,
    /padding-bottom:\s*calc\(var\(--tabbar-total\) \+ var\(--settings-savebar-h\) \+ 12px\)/,
    'the last settings group must not hide behind the bar'
  );
});

test('Ctrl/Cmd+S saves, and the listener leaves with the view', () => {
  assert.match(SETTINGS_TS, /window\.addEventListener\('keydown', onSaveShortcut\)/);
  assert.match(SETTINGS_TS, /window\.removeEventListener\('keydown', onSaveShortcut\)/);
  const handler = /function onSaveShortcut\(e: KeyboardEvent\): void \{([\s\S]*?)\n  \}/.exec(
    SETTINGS_TS
  );
  assert.ok(handler, 'onSaveShortcut handler');
  const body = handler![1];
  assert.match(body, /e\.ctrlKey \|\| e\.metaKey/, 'either modifier, never one alone');
  assert.match(body, /e\.key !== 's' && e\.key !== 'S'/, 'case-insensitive S');
  assert.match(body, /e\.preventDefault\(\)/, "the browser's own Save-page dialog must not open");
  assert.match(body, /void save\(\)/);
  // pressed twice during a slow write: one write
  const saveFn = /async function save\(\): Promise<void> \{([\s\S]*?)\n  \}/.exec(SETTINGS_TS);
  assert.ok(saveFn, 'save() exists');
  assert.ok(
    /^\s*(?:\/\/[^\n]*\n\s*)*if \(saveBtn\.disabled\) return;/.test(saveFn![1]),
    'a second Ctrl+S during a slow write must be one write, not two'
  );
});

test('nothing is saved before the stored settings are in the form', () => {
  // A save pressed while Settings is still loading wrote the form's
  // placeholders (defaults, empty fields) over the real settings.
  assert.match(SETTINGS_TS, /saveBtn\.disabled = true;\s*saveStatus\.textContent = 'Loading settings\\u2026'/);
  const saveFn = /async function save\(\): Promise<void> \{([\s\S]*?)\n  \}/.exec(SETTINGS_TS);
  assert.ok(saveFn && /if \(!formLoaded\) return;/.test(saveFn[1]), 'save() refuses until loaded');
  const load = /async function loadAll\(\): Promise<void> \{([\s\S]*?)\n  \}/.exec(SETTINGS_TS);
  assert.ok(load, 'loadAll() exists');
  const ok = load![1].indexOf('formLoaded = true');
  assert.ok(ok > load![1].indexOf('await window.sakuga.getSettings()'), 'loaded only after the read');
  assert.ok(ok < load![1].indexOf('catch'), 'a failed read never enables Save');
  assert.match(SETTINGS_TS, /function syncSaveBar\(\): void \{\s*if \(!formLoaded\) return;/);
});

test('the bar states whether the form matches what was saved', () => {
  assert.match(SETTINGS_TS, /saveStatus\.className = 'settings-savebar-status'/);
  // the bar's button goes down the exact same path the old head button did, and
  // the live write is asserted in a real window by the phone case
  // `settings:save-bar` (edit -> Ctrl/Cmd+S -> value read back from the main
  // process), which is where a layout/persistence claim belongs.
  assert.match(SETTINGS_TS, /saveBtn\.addEventListener\('click', \(\) => void save\(\)\)/);
  assert.match(SETTINGS_TS, /saveStatus\.textContent = 'Unsaved changes'/);
  assert.match(SETTINGS_TS, /savedSnapshot = JSON\.stringify\(collected\)/, 'save rebases the form');
  assert.match(SETTINGS_TS, /savedSnapshot = settingsSnapshot\(\)/, 'load bases it on what is on disk');
  assert.match(SETTINGS_TS, /return now !== savedSnapshot/);
  // one pair of form-wide listeners rather than a hook per control, and they
  // are removed with the view like every other listener
  assert.match(SETTINGS_TS, /wrap\.addEventListener\('input', onSettingEdited, true\)/);
  assert.match(SETTINGS_TS, /wrap\.addEventListener\('change', onSettingEdited, true\)/);
  assert.match(SETTINGS_TS, /wrap\.removeEventListener\('input', onSettingEdited, true\)/);
  assert.match(SETTINGS_TS, /wrap\.removeEventListener\('change', onSettingEdited, true\)/);
});
