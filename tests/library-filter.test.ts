/**
 * Step 3c: pure-function tests for library filtering/sorting (
 * logic in shared/library-filter.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import type { LibraryEntryInfo } from '../shared/ipc';
import {
  applyLibraryView,
  clearLibraryFilters,
  defaultLibraryView,
  defaultLibraryViewPhone,
  filterLibrary,
  libraryViewActive,
  sanitizeLibraryView,
  sanitizeLibraryViewPhone,
  selectViewFields,
  sortEntries,
  splitPhoneViewPersist,
  type LibraryView
} from '../shared/library-filter';

function mk(over: Partial<LibraryEntryInfo>): LibraryEntryInfo {
  return {
    id: 0,
    sourceId: 'mock',
    animeId: 'x',
    title: 'Title',
    cover: '',
    bookshelfIds: [],
    status: 'watching',
    knownEpisodeCount: null,
    completedEpisodes: 0,
    lastEpisodeId: null,
    lastEpisodeNumber: null,
    lastPosition: 0,
    lastDuration: 0,
    lastWatchedAt: 0,
    addedAt: 0,
    score: null,
    notes: '',
    startedAt: null,
    finishedAt: null,
    favorite: false,
    tags: [],
    ...over
  };
}

function view(over: Partial<LibraryView>): LibraryView {
  return { ...defaultLibraryView(), ...over };
}

test('search: case-insensitive, trimmed, substring', () => {
  const a = mk({ title: 'Frieren' });
  const b = mk({ title: 'cyberpunk' });
  const c = mk({ title: 'Fruits Basket' });
  assert.equal(
    filterLibrary([a, b, c], view({ search: 'fr' })).length,
    2
  );
  assert.deepEqual(
    filterLibrary([a, b, c], view({ search: '  FRIEREN ' })).map((e) =>
      e.title
    ),
    ['Frieren']
  );
  assert.equal(filterLibrary([a, b, c], view({ search: '' })).length, 3);
  assert.equal(filterLibrary([a, b, c], view({ search: 'zzz' })).length, 0);
});

test('statuses: empty = all, multi-select OR', () => {
  const a = mk({ status: 'watching' });
  const b = mk({ status: 'completed' });
  const c = mk({ status: 'plan_to_watch' });
  assert.equal(filterLibrary([a, b, c], view({})).length, 3);
  assert.equal(
    filterLibrary([a, b, c], view({ statuses: ['completed'] })).length,
    1
  );
  assert.deepEqual(
    filterLibrary([a, b, c], view({ statuses: ['watching', 'completed'] })).map(
      (e) => e.status
    ),
    ['watching', 'completed']
  );
});

test('bookshelf: all / each / no bookshelf', () => {
  const a = mk({ id: 1, bookshelfIds: [7] });
  const b = mk({ id: 2, bookshelfIds: [7, 9] });
  const c = mk({ id: 3, bookshelfIds: [9] });
  const d = mk({ id: 4, bookshelfIds: [] });
  assert.equal(filterLibrary([a, b, c, d], view({})).length, 4);
  assert.deepEqual(
    filterLibrary([a, b, c, d], view({ bookshelf: 7 })).map((e) => e.id),
    [1, 2]
  );
  assert.deepEqual(
    filterLibrary([a, b, c, d], view({ bookshelf: 'none' })).map((e) => e.id),
    [4]
  );
});

test('combined filters narrow together', () => {
  const a = mk({ title: 'Alpha', status: 'watching', bookshelfIds: [1] });
  const b = mk({ title: 'Alphabet', status: 'completed', bookshelfIds: [1] });
  const c = mk({ title: 'Alpha2', status: 'watching', bookshelfIds: [2] });
  const d = mk({ title: 'Beta', status: 'watching', bookshelfIds: [] });
  const shown = filterLibrary(
    [a, b, c, d],
    view({ search: 'alpha', statuses: ['watching'], bookshelf: 1 })
  );
  assert.deepEqual(shown.map((e) => e.title), ['Alpha']);
});

test('sort: title A-Z / Z-A (case-insensitive)', () => {
  const a = mk({ title: 'banana' });
  const b = mk({ title: 'Apple' });
  const c = mk({ title: 'cherry' });
  const asc = sortEntries([a, b, c], 'title-asc').map((e) => e.title);
  assert.deepEqual(asc, ['Apple', 'banana', 'cherry']);
  const desc = sortEntries([a, b, c], 'title-desc').map((e) => e.title);
  assert.deepEqual(desc, ['cherry', 'banana', 'Apple']);
});

test('sort: last watched and date added (newest first)', () => {
  const a = mk({ title: 'a', lastWatchedAt: 100, addedAt: 30 });
  const b = mk({ title: 'b', lastWatchedAt: 300, addedAt: 10 });
  const c = mk({ title: 'c', lastWatchedAt: 200, addedAt: 90 });
  assert.deepEqual(
    sortEntries([a, b, c], 'last-watched').map((e) => e.title),
    ['b', 'c', 'a']
  );
  assert.deepEqual(
    sortEntries([a, b, c], 'date-added').map((e) => e.title),
    ['c', 'a', 'b']
  );
});

test('sort: unwatched count (desc, unknown last, ties by last watched)', () => {
  const a = mk({ title: 'a', knownEpisodeCount: 10, completedEpisodes: 0, lastWatchedAt: 50 });
  const b = mk({ title: 'b', knownEpisodeCount: 5, completedEpisodes: 4, lastWatchedAt: 90 });
  const c = mk({ title: 'c', knownEpisodeCount: null, completedEpisodes: 0 });
  const d = mk({ title: 'd', knownEpisodeCount: 10, completedEpisodes: 5, lastWatchedAt: 10 });
  const e = mk({ title: 'e', knownEpisodeCount: 10, completedEpisodes: 0, lastWatchedAt: 20 });
  // a: 10 unwatched (watched 50), e: 10 (watched 20), d: 5, b: 1, c: unknown
  assert.deepEqual(
    sortEntries([a, b, c, d, e], 'unwatched').map((x) => x.title),
    ['a', 'e', 'd', 'b', 'c']
  );
});

test('applyLibraryView filters then sorts; input not mutated', () => {
  const a = mk({ title: 'zebra', status: 'watching', lastWatchedAt: 1 });
  const b = mk({ title: 'ant', status: 'watching', lastWatchedAt: 2 });
  const c = mk({ title: 'antelope', status: 'completed' });
  const input = [a, b, c];
  const out = applyLibraryView(input, view({ search: 'ant', sort: 'title-asc' }));
  assert.deepEqual(out.map((e) => e.title), ['ant', 'antelope']);
  assert.deepEqual(input.map((e) => e.title), ['zebra', 'ant', 'antelope']);
});

test('view active/clear: search, statuses, bookshelf (not sort)', () => {
  assert.equal(libraryViewActive(defaultLibraryView()), false);
  assert.equal(
    libraryViewActive(view({ sort: 'title-asc' })),
    false
  );
  assert.ok(libraryViewActive(view({ search: '  x' })));
  assert.ok(libraryViewActive(view({ statuses: ['watching'] })));
  assert.ok(libraryViewActive(view({ bookshelf: 'none' })));
  const cleared = clearLibraryFilters(
    view({ search: 'x', statuses: ['dropped'], bookshelf: 3, sort: 'unwatched' })
  );
  assert.equal(cleared.search, '');
  assert.deepEqual(cleared.statuses, []);
  assert.equal(cleared.bookshelf, null);
  assert.equal(cleared.sort, 'unwatched');
});

test('sanitizeLibraryView: keeps valid parts, drops garbage', () => {
  const good = sanitizeLibraryView({
    statuses: ['watching', 'banana'],
    bookshelf: 4,
    sort: 'title-desc'
  });
  assert.deepEqual(good.statuses, ['watching']);
  assert.equal(good.bookshelf, 4);
  assert.equal(good.sort, 'title-desc');
  assert.equal(sanitizeLibraryView(null).sort, 'last-watched');
  assert.equal(sanitizeLibraryView('junk').bookshelf, null);
  assert.deepEqual(sanitizeLibraryView({}).statuses, []);
  assert.equal(sanitizeLibraryView({ bookshelf: '4' }).bookshelf, null);
  assert.equal(sanitizeLibraryView({ bookshelf: 'none' }).bookshelf, 'none');
  assert.equal(sanitizeLibraryView({ sort: 'nope' }).sort, 'last-watched');
});

test('filter: tags (multi, OR) and favorites only (12d)', () => {
  const a = mk({ id: 1, title: 'a', tags: ['shonen', 'action'], favorite: true });
  const b = mk({ id: 2, title: 'b', tags: ['slice of life'], favorite: false });
  const c = mk({ id: 3, title: 'c', tags: ['shonen', 'comedy'], favorite: true });
  const d = mk({ id: 4, title: 'd', tags: [], favorite: false });
  assert.deepEqual(
    filterLibrary([a, b, c, d], view({ tags: ['shonen'] })).map((e) => e.id),
    [1, 3]
  );
  assert.deepEqual(
    filterLibrary(
      [a, b, c, d],
      view({ tags: ['shonen', 'slice of life'] })
    ).map((e) => e.id),
    [1, 2, 3]
  );
  assert.deepEqual(
    filterLibrary([a, b, c, d], view({ favoritesOnly: true })).map((e) => e.id),
    [1, 3]
  );
  assert.deepEqual(
    filterLibrary(
      [a, b, c, d],
      view({ tags: ['comedy'], favoritesOnly: true })
    ).map((e) => e.id),
    [3]
  );
});

test('sort: score high/low with nulls last, ties by title (12d)', () => {
  const a = mk({ title: 'a', score: 8 });
  const b = mk({ title: 'b', score: null });
  const c = mk({ title: 'c', score: 8 });
  const d = mk({ title: 'd', score: 2 });
  assert.deepEqual(
    sortEntries([a, b, c, d], 'score-desc').map((x) => x.title),
    ['a', 'c', 'd', 'b']
  );
  assert.deepEqual(
    sortEntries([a, b, c, d], 'score-asc').map((x) => x.title),
    ['d', 'a', 'c', 'b']
  );
});

test('sort: started/finished most-recent and oldest, nulls last (12d)', () => {
  const a = mk({ title: 'a', startedAt: 100 });
  const b = mk({ title: 'b', startedAt: null, finishedAt: 300 });
  const c = mk({ title: 'c', startedAt: 200, finishedAt: 400 });
  assert.deepEqual(
    sortEntries([a, b, c], 'started-desc').map((x) => x.title),
    ['c', 'a', 'b']
  );
  assert.deepEqual(
    sortEntries([a, b, c], 'started-asc').map((x) => x.title),
    ['a', 'c', 'b']
  );
  assert.deepEqual(
    sortEntries([a, b, c], 'finished-desc').map((x) => x.title),
    ['c', 'b', 'a']
  );
  assert.deepEqual(
    sortEntries([a, b, c], 'finished-asc').map((x) => x.title),
    ['b', 'c', 'a']
  );
});

test('sort: favorites first applies within any sort (12d)', () => {
  const a = mk({ title: 'a', score: 9 });
  const b = mk({ title: 'b', score: 3, favorite: true });
  const c = mk({ title: 'c', score: 5, favorite: true });
  assert.deepEqual(
    sortEntries([a, b, c], 'score-desc', true).map((x) => x.title),
    ['c', 'b', 'a']
  );
  assert.deepEqual(
    sortEntries([a, b, c], 'score-desc').map((x) => x.title),
    ['a', 'c', 'b']
  );
  const d = mk({ title: 'd' });
  assert.deepEqual(
    sortEntries([d, b], 'score-asc', true).map((x) => x.title),
    ['b', 'd']
  );
});

test('applyLibraryView passes favorites first through (12d)', () => {
  const a = mk({ title: 'a', score: 9 });
  const b = mk({ title: 'b', score: 3, favorite: true });
  assert.deepEqual(
    applyLibraryView([a, b], view({ sort: 'score-desc' }), true).map(
      (x) => x.title
    ),
    ['b', 'a']
  );
  assert.deepEqual(
    applyLibraryView([a, b], view({ sort: 'score-desc' })).map((x) => x.title),
    ['a', 'b']
  );
});

test('view active/clear and sanitize: tags and favorites only (12d)', () => {
  assert.ok(libraryViewActive(view({ tags: ['x'] })));
  assert.ok(libraryViewActive(view({ favoritesOnly: true })));
  assert.equal(libraryViewActive(view({ tags: [], favoritesOnly: false })), false);
  const cleared = clearLibraryFilters(
    view({
      search: 'x',
      statuses: ['watching'],
      bookshelf: 3,
      sort: 'score-desc',
      tags: ['shonen'],
      favoritesOnly: true
    })
  );
  assert.deepEqual(cleared.tags, []);
  assert.equal(cleared.favoritesOnly, false);
  const sv = sanitizeLibraryView({
    tags: [' a ', '', 7, null, 'b', 'a'],
    favoritesOnly: 'yes'
  });
  assert.deepEqual(sv.tags, ['a', 'b']);
  assert.equal(sv.favoritesOnly, false);
  const sv2 = sanitizeLibraryView({ tags: ['x'], favoritesOnly: true });
  assert.deepEqual(sv2.tags, ['x']);
  assert.equal(sv2.favoritesOnly, true);
});

test('sanitizeLibraryView: view options keep valid parts, default otherwise (12e)', () => {
  const d = defaultLibraryView();
  assert.equal(d.gridSize, 'medium');
  assert.equal(d.viewMode, 'grid');
  assert.deepEqual(d.badges, { unwatched: true, status: true, score: true });
  const v = sanitizeLibraryView({
    gridSize: 'huge',
    viewMode: 'grid',
    badges: { unwatched: 'yes', status: false, score: 1 }
  });
  assert.equal(v.gridSize, 'medium');
  assert.equal(v.viewMode, 'grid');
  assert.deepEqual(v.badges, { unwatched: true, status: false, score: true });
  const v2 = sanitizeLibraryView({
    gridSize: 'small',
    viewMode: 'list',
    badges: { unwatched: false, status: true, score: false }
  });
  assert.equal(v2.gridSize, 'small');
  assert.equal(v2.viewMode, 'list');
  assert.deepEqual(v2.badges, { unwatched: false, status: true, score: false });
});

test('2a: phone view state defaults and sanitization', () => {
  const d = defaultLibraryViewPhone();
  assert.equal(d.viewMode, 'grid');
  assert.equal(d.gridSize, 'medium');
  // missing values fall back to defaults
  assert.deepEqual(sanitizeLibraryViewPhone(undefined), d);
  assert.deepEqual(sanitizeLibraryViewPhone(null), d);
  assert.deepEqual(sanitizeLibraryViewPhone('grid'), d);
  // partial values
  assert.deepEqual(sanitizeLibraryViewPhone({ viewMode: 'list' }), {
    viewMode: 'list',
    gridSize: 'medium'
  });
  assert.deepEqual(sanitizeLibraryViewPhone({ gridSize: 'large' }), {
    viewMode: 'grid',
    gridSize: 'large'
  });
  // invalid values fall back to defaults
  assert.deepEqual(
    sanitizeLibraryViewPhone({ viewMode: 'cards', gridSize: 'huge' }),
    d
  );
});

test('2a: key selection matches the current layout', () => {
  const desktop = {
    viewMode: 'list' as const,
    gridSize: 'small' as const
  };
  const phone = { viewMode: 'grid' as const, gridSize: 'large' as const };
  const settings = {
    libraryView: { viewMode: desktop.viewMode, gridSize: desktop.gridSize },
    libraryViewPhone: phone
  };
  // desktop layout reads libraryView
  assert.deepEqual(selectViewFields(settings, false), desktop);
  // phone layout reads libraryViewPhone
  assert.deepEqual(selectViewFields(settings, true), phone);
  // phone falls back to defaults when the key is absent
  assert.deepEqual(
    selectViewFields({ libraryView: settings.libraryView }, true),
    defaultLibraryViewPhone()
  );
});

test('2a: phone persist keeps desktop viewMode/gridSize untouched', () => {
  const desktopStored = {
    statuses: [] as never[],
    bookshelf: null,
    sort: 'title-asc' as const,
    tags: [] as string[],
    favoritesOnly: false,
    gridSize: 'small' as const,
    viewMode: 'list' as const,
    badges: { unwatched: true, status: true, score: true }
  };
  const shared = {
    ...desktopStored,
    sort: 'unwatched' as const,
    gridSize: 'large',
    viewMode: 'grid'
  };
  const out = splitPhoneViewPersist(shared, desktopStored);
  // shared (non-view) fields flow through to the desktop key
  assert.equal(out.libraryView.sort, 'unwatched');
  // desktop key keeps its own viewMode/gridSize
  assert.equal(out.libraryView.viewMode, 'list');
  assert.equal(out.libraryView.gridSize, 'small');
  // phone key gets the current phone values
  assert.deepEqual(out.libraryViewPhone, { viewMode: 'grid', gridSize: 'large' });
});
