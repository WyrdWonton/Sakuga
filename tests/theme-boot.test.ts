/**
 * Theme boot: the saved theme mode must be painted BEFORE
 * app.css/mobile.css load, so a light-theme user never sees a dark first
 * frame. ui/public/theme-boot.js is a plain script (no imports, no async),
 * so it is tested by running it against a fake window/document.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(__dirname, '..');
const BOOT_SRC = fs.readFileSync(
  path.join(ROOT, 'ui/public/theme-boot.js'),
  'utf8'
);
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'ui/index.html'), 'utf8');
const THEME_CSS = fs.readFileSync(path.join(ROOT, 'ui/theme.css'), 'utf8');

// The pre-paint script derives --accent-text with its own inlined copy of
// shared/accent.ts' rule (it cannot import). Running the fixture against the
// real rule here is what keeps the two implementations from quietly
// disagreeing — the constants themselves are drift-checked in tests/theme-guard.test.ts.
import { ensureReadableText } from '../shared/accent';

interface FakeMeta {
  content: string;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string;
}

function fakeMeta(content: string): FakeMeta {
  const attrs: Record<string, string> = { content };
  return {
    content,
    setAttribute(name: string, value: string) {
      attrs[name] = value;
      if (name === 'content') this.content = value;
    },
    getAttribute(name: string) {
      return attrs[name] ?? '';
    }
  };
}

interface RunResult {
  theme: string | undefined;
  meta: string;
  vars: Record<string, string>;
}

function runBoot(
  bootTheme: unknown,
  opts: { prefersLight?: boolean; metaContent?: string } = {}
): RunResult {
  const vars: Record<string, string> = {};
  const meta = fakeMeta(opts.metaContent ?? '#141b31');
  const documentElement = {
    style: { setProperty: (k: string, v: string) => void (vars[k] = v) },
    dataset: {} as Record<string, string>,
    classList: { add: () => {} }
  };
  const fakeDocument = {
    documentElement,
    querySelector: (sel: string) =>
      sel === 'meta[theme-color][name]' ? meta : null
  };
  const fakeWindow = {
    sakuga: { bootTheme },
    matchMedia: (query: string) => ({
      matches: query.includes('light') ? opts.prefersLight === true : false
    })
  };
  // The script is an IIFE reading the globals `window` and `document`.
  new Function('window', 'document', BOOT_SRC)(fakeWindow, fakeDocument);
  return { theme: documentElement.dataset.theme, meta: meta.content, vars };
}

const BOOT_VALID = {
  accent: '#c8371f',
  hover: '#af321c',
  soft: 'rgba(200, 55, 31, 0.14)',
  onAccent: '#ffffff',
  uiScale: 100,
  reduceMotion: null,
  themeMode: 'dark'
};

// The surfaces the boot script mirrors from ui/theme.css (drift-checked in
// tests/theme-guard.test.ts). The expected --accent-text for each theme is
// the SHARED rule applied to that surface — the fixture asserts the boot
// script's inlined copy answers the same hex.
const SURFACE_DARK = '#23211e';
const SURFACE_LIGHT = '#fbf9f4';
const TEXT_ON_DARK = ensureReadableText(BOOT_VALID.accent, SURFACE_DARK);
const TEXT_ON_LIGHT = ensureReadableText(BOOT_VALID.accent, SURFACE_LIGHT);

test('boot: themeMode dark paints data-theme=dark', () => {
  const r = runBoot({ ...BOOT_VALID, themeMode: 'dark' });
  assert.equal(r.theme, 'dark');
  assert.equal(r.meta, '#151412');
  // the light-table charcoal is the dark page; neither the pre-0.5.5
  // beige nor the navy may come back on the first frame
  assert.notEqual(r.meta, '#211d16');
  assert.notEqual(r.meta, '#141b31');
  assert.equal(r.vars['--accent-text'], TEXT_ON_DARK);
  // keyframe red is too dark to be text on the charcoal: it is lifted
  assert.notEqual(TEXT_ON_DARK, BOOT_VALID.accent);
});

test('boot: themeMode light paints data-theme=light (and no dark flash)', () => {
  const r = runBoot({ ...BOOT_VALID, themeMode: 'light' });
  assert.equal(r.theme, 'light');
  assert.equal(r.meta, '#f3efe6');
  assert.notEqual(r.meta, '#f3ecdf');
  assert.notEqual(r.meta, '#f0f4fa');
  // the raw gold is never text on the light page: the boot script hands back
  // the derived bronze, and it must be the same hex the shared rule gives.
  assert.equal(r.vars['--accent-text'], TEXT_ON_LIGHT);
  assert.notEqual(TEXT_ON_LIGHT, BOOT_VALID.accent);
});

test('boot: auto follows the OS light/dark preference', () => {
  assert.equal(
    runBoot({ ...BOOT_VALID, themeMode: 'auto' }, { prefersLight: true }).theme,
    'light'
  );
  assert.equal(
    runBoot({ ...BOOT_VALID, themeMode: 'auto' }, { prefersLight: false }).theme,
    'dark'
  );
});

test('boot: absent or corrupt mode follows the OS (the default is auto)', () => {
  assert.equal(runBoot(null).theme, undefined); // nothing to apply at all
  assert.equal(runBoot(undefined).theme, undefined);
  for (const bad of ['', 'blue', 'AUTO', 7, {}, null]) {
    const light = runBoot({ ...BOOT_VALID, themeMode: bad }, { prefersLight: true });
    assert.equal(light.theme, 'light', `${String(bad)} follows a light OS`);
    const dark = runBoot({ ...BOOT_VALID, themeMode: bad }, { prefersLight: false });
    assert.equal(dark.theme, 'dark', `${String(bad)} follows a dark OS`);
  }
  // an explicit 'dark' is never overridden by the OS (control for the rule)
  assert.equal(runBoot({ ...BOOT_VALID, themeMode: 'dark' }, { prefersLight: true }).theme, 'dark');
  // ...and the stylesheet default really is dark with no attribute set.
  const rootAt = THEME_CSS.search(/:root\s*\{/);
  const lightAt = THEME_CSS.search(/:root\[data-theme=['"]light['"]\]/);
  assert.ok(rootAt >= 0 && lightAt > rootAt, 'dark :root block comes first');
  const rootBlock = THEME_CSS.slice(rootAt, lightAt);
  assert.ok(rootBlock.includes('color-scheme: dark'));
  // The default block must be plain `:root` (a comment may mention the
  // attribute, but no selector inside it may use it).
  assert.ok(!/\[data-theme/.test(rootBlock));
});

test('boot: light wins over a prefers-dark OS when the mode says light', () => {
  const r = runBoot(
    { ...BOOT_VALID, themeMode: 'light' },
    { prefersLight: false }
  );
  assert.equal(r.theme, 'light');
});

test('boot: accent vars still land before the stylesheets', () => {
  const r = runBoot({ ...BOOT_VALID, themeMode: 'light' });
  assert.equal(r.vars['--accent'], '#c8371f');
  assert.equal(r.vars['--accent-on'], '#ffffff');
  assert.equal(r.vars['--accent-text'], TEXT_ON_LIGHT);
  assert.equal(r.vars['--accent-hover'], BOOT_VALID.hover);
  assert.equal(r.vars['--accent-soft'], BOOT_VALID.soft);
});

test('boot: the script is loaded before the stylesheets and reads no settings', () => {
  const bootAt = INDEX_HTML.indexOf('./theme-boot.js');
  const cssAt = INDEX_HTML.indexOf('./app.css');
  assert.ok(bootAt >= 0 && cssAt >= 0);
  assert.ok(bootAt < cssAt, 'theme-boot.js must load before app.css');
  assert.ok(!INDEX_HTML.includes('theme-boot.js?v='), 'no cache-busted src');
  // Sync only: it must not wait on settings or any async bridge call.
  assert.ok(!BOOT_SRC.includes('getSettings'));
  assert.ok(!BOOT_SRC.includes('await'));
  assert.ok(!BOOT_SRC.includes('.then('));
  assert.ok(BOOT_SRC.includes('bootTheme'), 'reads the sync boot channel');
});
