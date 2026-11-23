/**
 * hash routing, including the Settings section deep links.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHashRoute, settingsHash } from '../shared/routes';
import {
  MOVED_SETTINGS_IDS,
  SETTINGS_SECTIONS,
  sectionIdOf
} from '../shared/settings-sections';

const VIEWS = ['browse', 'library', 'settings', 'diagnostics', 'help', 'export', 'extensions'];
const p = (hash: string) => parseHashRoute(hash, VIEWS);

test('plain pages route to their view with no params', () => {
  assert.deepEqual(p('#/browse'), { id: 'browse', params: [] });
  assert.deepEqual(p('#/library'), { id: 'library', params: [] });
  assert.deepEqual(p(''), { id: 'browse', params: [] });
  assert.deepEqual(p('#/'), { id: 'browse', params: [] });
});

test('unknown hashes fall back to Browse rather than a blank page', () => {
  assert.deepEqual(p('#/nope'), { id: 'browse', params: [] });
  assert.deepEqual(p('#/settings2'), { id: 'browse', params: [] });
});

test('detail and player keep their params', () => {
  assert.deepEqual(p('#/detail/anikoto/88'), {
    id: 'detail',
    params: ['anikoto', '88']
  });
  assert.deepEqual(p('#/play/anikoto/88/2/7'), {
    id: 'play',
    params: ['anikoto', '88', '2', '7']
  });
  // encoded ids survive (source names and ids can carry punctuation)
  assert.deepEqual(p('#/detail/ani%20me/1%2F2'), {
    id: 'detail',
    params: ['ani me', '1/2']
  });
});

// the title page is addressed by its AniList id, and a
// bare `#/title` has no subject to name — so it goes back to Browse, like
// every unknown hash.
test('an address for a page that moved resolves to the page', () => {
  assert.deepEqual(p('#/mal'), { id: 'export', params: [] });
  assert.deepEqual(p('#/export'), { id: 'export', params: [] });
  // not the fallback: the fallback is a different page
  assert.notStrictEqual(p('#/mal').id, p('#/nope').id);
});

test('the title page takes exactly its AniList id', () => {
  assert.deepEqual(p('#/title/5081'), { id: 'title', params: ['5081'] });
  assert.deepEqual(p('#/title/20517/extra'), {
    id: 'title',
    params: ['20517']
  });
  assert.deepEqual(p('#/title/%205081%20'), { id: 'title', params: [' 5081 '] });
  // no id ⇒ no subject: the fallback, not a blank title page
  assert.deepEqual(p('#/title'), { id: 'browse', params: [] });
  assert.deepEqual(p('#/title/'), { id: 'browse', params: [] });
  // the source-level page still keeps its two params (the old form stays, R1)
  assert.deepEqual(p('#/detail/anikoto/88'), {
    id: 'detail',
    params: ['anikoto', '88']
  });
});

test('settings deep links: bare, by section, with a query, and both', () => {
  assert.deepEqual(p('#/settings'), { id: 'settings', params: [] });
  assert.deepEqual(p('#/settings/general'), { id: 'settings', params: ['general'] });
  assert.deepEqual(p('#/settings/privacy-and-ads'), {
    id: 'settings',
    params: ['privacy-and-ads']
  });
  assert.deepEqual(p('#/settings?q=autoplay'), { id: 'settings', params: ['', 'autoplay'] });
  assert.deepEqual(p('#/settings/data?q=backup file'), {
    id: 'settings',
    params: ['data', 'backup file']
  });
  // a query never leaks into the section id
  assert.deepEqual(p('#/settings/data?other=1'), { id: 'settings', params: ['data'] });
});

test('a settings section that moved off Settings resolves to the page that owns it', () => {
  // source management lives on the Extensions page, so the
  // old bookmarks show the control instead of Settings' top.
  assert.deepEqual(p('#/settings/sources'), { id: 'extensions', params: [] });
  assert.deepEqual(p('#/settings/extensions'), { id: 'extensions', params: [] });
  assert.deepEqual(p('#/settings/SOURCES'), { id: 'extensions', params: [] });
  // the map is the only place that knows about the move, and it cannot
  // contradict the section list (a moved id must not also be a section).
  for (const id of Object.keys(MOVED_SETTINGS_IDS)) {
    assert.ok(
      !SETTINGS_SECTIONS.map(sectionIdOf).includes(id),
      'a moved id must not also be a Settings section'
    );
    assert.equal(p('#/settings/' + id).id, MOVED_SETTINGS_IDS[id]);
  }
  // an id that never existed is still not a jump to the Extensions page.
  assert.deepEqual(p('#/settings/not-a-section'), {
    id: 'settings',
    params: ['not-a-section']
  });
});

test('settingsHash produces hashes parseHashRoute understands', () => {
  const round = (id: string, q?: string) => p(settingsHash(id, q));
  assert.deepEqual(round('').params, []);
  assert.deepEqual(round('playback').params, ['playback']);
  assert.deepEqual(round('', 'dark mode').params, ['', 'dark mode']);
  assert.deepEqual(round('appearance', 'accent color').params, ['appearance', 'accent color']);
  // spaces and symbols survive
  assert.deepEqual(round('data', 'a&b=c').params, ['data', 'a&b=c']);
});

// manga routes.
test('manga page and reader routes', () => {
  const ids = ['browse', 'manga', 'read'];
  assert.deepEqual(parseHashRoute('#/manga/mangadex/abc', ids), { id: 'manga', params: ['mangadex', 'abc'] });
  assert.deepEqual(parseHashRoute('#/read/mangadex/abc/ch1?page=12', ids), { id: 'read', params: ['mangadex', 'abc', 'ch1', '12'] });
  assert.deepEqual(parseHashRoute('#/read/mangadex/abc/ch1?page=x', ids), { id: 'read', params: ['mangadex', 'abc', 'ch1', '0'] });
});
