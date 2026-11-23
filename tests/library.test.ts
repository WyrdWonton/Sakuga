/**
 * Phase 5: SQLite library/bookshelves/progress tests (hermetic, temp dir).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';

function fresh(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-db-'));
  db.openDb(dir);
}

function finish(): void {
  db.closeDb();
}

test('bookshelves: create, list, rename, delete; duplicate rejected', () => {
  fresh();
  const f1 = db.createBookshelf('Action');
  const f2 = db.createBookshelf('Slice of Life');
  assert.ok(f1.id >= 1 && f2.id !== f1.id);
  assert.throws(() => db.createBookshelf('Action'), /already exists/);
  assert.throws(() => db.createBookshelf('   '), /empty/);
  db.renameBookshelf(f1.id, 'Shonen');
  const names = db.listBookshelves()
    .map((f) => f.name)
    .sort();
  assert.deepEqual(names, ['Shonen', 'Slice of Life']);
  db.deleteBookshelf(f2.id);
  assert.equal(db.listBookshelves().length, 1);
  finish();
});

test('library: add, list all/by bookshelf, set membership, remove', () => {
  fresh();
  const f = db.createBookshelf('Favorites');
  db.addLibrary('mock', 'naruto-shippuden', 'Naruto', 'https://c/1.png');
  db.addLibrary('mock', 'frieren', 'Frieren', 'https://c/2.png');
  assert.equal(db.listLibrary(null).length, 2);
  assert.deepEqual(db.getLibraryEntry('mock', 'naruto-shippuden')?.bookshelf_ids, []);
  db.setBookshelves('mock', 'naruto-shippuden', [f.id]);
  assert.equal(db.listLibrary(f.id).length, 1);
  db.setBookshelves('mock', 'naruto-shippuden', []);
  assert.equal(db.listLibrary(f.id).length, 0);
  db.setBookshelves('mock', 'frieren', [f.id]);
  assert.equal(db.listLibrary(f.id).length, 1);
  assert.throws(() => db.setBookshelves('mock', 'frieren', [999]), /Unknown bookshelf/);
  assert.throws(() => db.setBookshelves('mock', 'missing', []), /not in the library/);
  db.removeLibrary('mock', 'naruto-shippuden');
  assert.equal(db.listLibrary(null).length, 1);
  finish();
});

test('an anime can be in two bookshelves at once', () => {
  fresh();
  const a = db.createBookshelf('Airing');
  const b = db.createBookshelf('Favorites');
  db.addLibrary('mock', 'frieren', 'Frieren', '');
  db.setBookshelves('mock', 'frieren', [a.id, b.id]);
  assert.equal(db.listLibrary(a.id).length, 1);
  assert.equal(db.listLibrary(b.id).length, 1);
  const row = db.getLibraryEntry('mock', 'frieren');
  const ids = [...(row?.bookshelf_ids ?? [])].sort((x, y) => x - y);
  assert.deepEqual(ids, [a.id, b.id].sort((x, y) => x - y));
  // membership is replace-all, not append
  db.setBookshelves('mock', 'frieren', [b.id]);
  assert.equal(db.listLibrary(a.id).length, 0);
  assert.equal(db.listLibrary(b.id).length, 1);
  finish();
});

test('deleting a bookshelf keeps its anime (ungrouped)', () => {
  fresh();
  const f = db.createBookshelf('Temp');
  db.addLibrary('mock', 'frieren', 'Frieren', '');
  db.setBookshelves('mock', 'frieren', [f.id]);
  db.deleteBookshelf(f.id);
  const rows = db.listLibrary(null);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].bookshelf_ids, []);
  finish();
});

test('progress: save, get, sticky completed, library pointer, clear', () => {
  fresh();
  db.addLibrary('mock', 'naruto-shippuden', 'Naruto', '');
  db.saveProgress('mock', 'naruto-shippuden', 'naruto-shippuden:e1', 120, 2400, false, 1);
  db.saveProgress('mock', 'naruto-shippuden', 'naruto-shippuden:e1', 130, 2400, true, 1);
  // a later partial save must not un-complete, and must not erase duration
  db.saveProgress('mock', 'naruto-shippuden', 'naruto-shippuden:e1', 20, 0, false, 1);
  const m = db.getProgress('mock', 'naruto-shippuden');
  assert.equal(m['naruto-shippuden:e1'].completed, true);
  assert.equal(m['naruto-shippuden:e1'].position, 20);
  assert.equal(m['naruto-shippuden:e1'].duration, 2400);
  const row = db.getLibraryEntry('mock', 'naruto-shippuden');
  assert.equal(row && row.last_episode_id, 'naruto-shippuden:e1');
  assert.equal(row && row.last_episode_number, 1);
  assert.equal(row && row.last_position, 20);
  db.clearProgress('mock', 'naruto-shippuden');
  assert.deepEqual(db.getProgress('mock', 'naruto-shippuden'), {});
  const row2 = db.getLibraryEntry('mock', 'naruto-shippuden');
  assert.equal(row2 && row2.last_episode_id, null);
  finish();
});

test('removeLibrary also drops progress rows', () => {
  fresh();
  db.addLibrary('mock', 'frieren', 'Frieren', '');
  db.saveProgress('mock', 'frieren', 'frieren:e1', 30, 100, false, 1);
  db.removeLibrary('mock', 'frieren');
  assert.equal(db.getLibraryEntry('mock', 'frieren'), null);
  assert.deepEqual(db.getProgress('mock', 'frieren'), {});
  finish();
});

test('library: mal_id stored, coalesced on re-add, nullable', () => {
  fresh();
  db.addLibrary('mock', 'frieren', 'Frieren', '', 'watching', 5114);
  assert.equal(db.getLibraryEntry('mock', 'frieren')?.mal_id, 5114);
  // a re-add without a match must not clobber a known id
  db.addLibrary('mock', 'frieren', 'Frieren (TV)', '', 'watching');
  assert.equal(db.getLibraryEntry('mock', 'frieren')?.mal_id, 5114);
  // a later corrected match updates the id
  db.addLibrary('mock', 'frieren', 'Frieren (TV)', '', 'watching', 5115);
  assert.equal(db.getLibraryEntry('mock', 'frieren')?.mal_id, 5115);
  // new rows without a match are null
  db.addLibrary('mock', 'cyberpunk', 'Cyberpunk', '');
  assert.equal(db.getLibraryEntry('mock', 'cyberpunk')?.mal_id, null);
  finish();
});

// ---- the Library is ONE entry per anime, on its AniList identity ----

test('the same show from two sources is one entry, not two', () => {
  fresh();
  // The user's report, at the bridge's own call: each add carries the AniList
  // title the resolver named for that source's row. Control: the code before
  // the old schema keyed the row by (source_id, anime_id) and made two entries.
  db.addLibrary('animeheaven', 'dr-stone-ah', 'Dr. Stone', '', 'watching', null, 90210);
  db.addLibrary('anikoto', 'dr-stone-ak', 'Dr. Stone (2018)', '', 'watching', null, 90210);
  const entries = db.listLibrary(null);
  assert.equal(entries.length, 1, 'one entry for one AniList title');
  const entry = entries[0];
  assert.equal(entry.anilist_id, 90210, 'the entry is the AniList title');
  assert.equal(entry.title, 'Dr. Stone', 'the second source did not re-name the entry');

  // Every source row can reach the entry, and it is the SAME entry.
  const viaSecond = db.getLibraryEntry('anikoto', 'dr-stone-ak');
  assert.ok(viaSecond !== null, 'a source page still finds its title');
  assert.equal(viaSecond.id, entry.id, 'by the entry, not by a second row');

  // The library's other features, reached from the OTHER source: a control per
  // feature, since the item's own warning is that none of them may regress.
  const shelf = db.createBookshelf('Rewatching');
  db.setBookshelves('anikoto', 'dr-stone-ak', [shelf.id]);
  assert.deepEqual(
    db.getLibraryEntry('animeheaven', 'dr-stone-ah').bookshelf_ids,
    [shelf.id],
    'the shelf belongs to the entry, whichever source named it'
  );
  db.setLibraryStatus('anikoto', 'dr-stone-ak', 'plan_to_watch');
  assert.equal(
    db.getLibraryEntry('animeheaven', 'dr-stone-ah').status,
    'plan_to_watch',
    'the status is the entry\u2019s, whichever source set it'
  );
  db.addLibraryTag('anikoto', 'dr-stone-ak', 'space');
  assert.deepEqual(
    db.getLibraryEntry('animeheaven', 'dr-stone-ah').tags,
    ['space'],
    'a tag added from either source lands on the entry'
  );
  db.updateLibraryFields('anikoto', 'dr-stone-ak', { score: 9 });
  assert.equal(
    db.getLibraryEntry('animeheaven', 'dr-stone-ah').score,
    9,
    'a score set from either source lands on the entry'
  );
  db.setLastEpisode('anikoto', 'dr-stone-ak', 'ep-1-anikoto', 1, 300, 1440);
  const pointer = db.getLibraryEntry('animeheaven', 'dr-stone-ah');
  assert.equal(pointer.last_episode_id, 'ep-1-anikoto', 'the last-watched pointer is the entry\u2019s');
  assert.equal(pointer.last_episode_number, 1, 'and it names the episode number, so another source can play it');

  // Both source rows are recorded as aliases: that is what keeps the entry
  // playable when one of them is gone.
  assert.deepEqual(
    db.listAliases(entry.id).map((a) => `${a.sourceId}/${a.animeId}`).sort(),
    ['anikoto/dr-stone-ak', 'animeheaven/dr-stone-ah'],
    'both source rows are aliases of the one entry'
  );
  finish();
});

test('removing the title from either source removes the entry once', () => {
  fresh();
  db.addLibrary('animeheaven', 'y-ah', 'Some Show', '', 'watching', null, 4242);
  db.addLibrary('anikoto', 'y-ak', 'Some Show', '', 'watching', null, 4242);
  db.removeLibrary('anikoto', 'y-ak');
  assert.equal(db.listLibrary(null).length, 0, 'one entry, removed once');
  assert.deepEqual(db.listAliases(1).map((a) => a.sourceId), [], 'the other source\u2019s alias went with it');
  finish();
});

test('a title nothing matched keeps its own row and says so (no guessed match)', () => {
  fresh();
  // An add whose reverse match refused (no honest AniList title): the row is
  // stored WITHOUT an identity — control: filling any id here would be a guess
  // the app is not allowed to make.
  const first = db.addLibrary('anikoto', 'odd-1', 'A Title Nothing Knows', '');
  assert.equal(first.anilistId, null, 'no identity was invented');
  const entry = db.getLibraryEntry('anikoto', 'odd-1');
  assert.equal(entry.anilist_id, null, 'and the row says so');
  // A second source of the same un-named title is a second row: naming them
  // one anime is a match, and only the provider can make one. The app keeps
  // both rows and every page states they are unmatched (never a silent merge).
  const second = db.addLibrary('reanime', 'odd-2', 'A Title Nothing Knows', '');
  assert.equal(second.alreadyInLibrary, false, 'no merge was guessed');
  assert.equal(db.listLibrary(null).length, 2, 'both rows are kept, neither dropped');
  finish();
});
