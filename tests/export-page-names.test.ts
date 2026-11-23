/**
 * the Export page's name in the two UIs must be ONE name.
 *
 * The desktop menu and the phone's More list are different code in different
 * files; the app promises the user the same thing in both, so this test reads
 * both sources and compares what they would draw: the label, and the icon's
 * actual path data. A renamed page whose icon still spells a site is caught
 * here, as is a phone that shows a different word from the desktop.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

const MAIN = fs.readFileSync(path.join(__dirname, '..', 'ui', 'main.ts'), 'utf8');
const MOBILE = fs.readFileSync(path.join(__dirname, '..', 'ui', 'mobile-ui.ts'), 'utf8');
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'ui', 'views', 'export.ts'), 'utf8');
const ANILIST_PAGE = fs.readFileSync(path.join(__dirname, '..', 'ui', 'views', 'export-anilist.ts'), 'utf8');
const ROUTES_MOVED = fs.readFileSync(path.join(__dirname, '..', 'shared', 'routes-moved.ts'), 'utf8');

const EXPORT_LABEL = 'Export';

/** The label an entry of one of the two menus carries for the export page. */
function menuLabel(src: string): string | null {
  const m =
    src.match(/\{\s*id:\s*'(?:export|mal)',\s*label:\s*'([^']*)'/) ||
    src.match(/\{\s*label:\s*'([^']*)',\s*icon:\s*ICON_EXPORT/);
  return m ? m[1] : null;
}

/** The icon's own path data, so two drawings of the same idea compare. */
function iconPaths(src: string, name: string): string | null {
  const start = src.indexOf(name);
  if (start < 0) return null;
  const ends = [src.indexOf('\n}', start), src.indexOf('\n);', start)].filter((n) => n > start);
  if (ends.length === 0) return null;
  const region = src.slice(start, Math.min.apply(null, ends));
  const d = [...region.matchAll(/d="([^"]*)"/g)].map((x) => x[1]);
  return d.length > 0 ? d.join('|') : null;
}

test('the two menus name the page with the same word', () => {
  const desktop = menuLabel(MAIN);
  const phone = menuLabel(MOBILE);
  assert.ok(desktop !== null, 'the desktop menu has no entry for the Export page, nothing was compared');
  assert.ok(phone !== null, 'the phone More list has no entry for the Export page, nothing was compared');
  assert.strictEqual(desktop, EXPORT_LABEL, 'the desktop names the page something else: ' + desktop);
  assert.strictEqual(phone, EXPORT_LABEL, 'the phone names the page something else: ' + phone);
  assert.strictEqual(desktop, phone, 'the two UIs disagree about the name of one page');
  // The control: the old word is not still used as a name in either menu.
  assert.ok(
    MAIN.indexOf("label: 'MyAnimeList'") < 0 && MOBILE.indexOf("label: 'MyAnimeList'") < 0,
    'a menu still names a site for a page that does two things'
  );
});

test('both UIs draw the same icon for the page', () => {
  const desktop = iconPaths(MAIN, 'function iconExport');
  const phone = iconPaths(MOBILE, 'const ICON_EXPORT');
  assert.ok(desktop !== null, 'the desktop icon for the page was not found');
  assert.ok(phone !== null, 'the phone icon for the page was not found');
  assert.strictEqual(desktop, phone, 'the two UIs draw different icons for the same page');
  // The control: an icon that is letters of a site is not an icon of what the
  // page does. (The old glyph carried a <text> node with the site's letters.)
  assert.ok(
    (desktop ?? '').indexOf('text') < 0,
    'the drawn icon is text, not a shape'
  );
  assert.ok(!desktop!.includes('MAL'), 'the icon still spells a site');
});

test('the page and both halves name themselves by what they do', () => {
  const own = PAGE.match(/h\.textContent\s*=\s*'([^']*)'/);
  assert.ok(own && own[1] === EXPORT_LABEL, 'the page heading is not what the page does');
  const destinations = ['MyAnimeList', 'AniList'];
  for (const name of destinations) {
    assert.ok(
      PAGE.includes("'" + name + "'") || ANILIST_PAGE.includes("'" + name + "'"),
      'the page never names one of the two destinations: ' + name
    );
  }
  // A site's three letters alone anywhere in the page or the menus would put
  // the old name back on screen.
  for (const src of [PAGE, ANILIST_PAGE, MAIN, MOBILE]) {
    assert.ok(!/label:\s*'MAL'/.test(src), 'a label is a site\'s three letters');
    assert.ok(!/>MAL</.test(src), 'a drawn icon spells a site');
  }
});

test('the old address still names the page', () => {
  assert.ok(
    ROUTES_MOVED.includes("mal: 'export'"),
    'the moved address is not resolved: an old bookmark would land on Browse'
  );
  // The control: the alias is a page alias, not a settings-section alias - a
  // whole page that vanished would answer with a different page entirely.
  assert.ok(
    ROUTES_MOVED.includes('MOVED_PAGE_IDS'),
    'the alias table is not the page table'
  );
});
