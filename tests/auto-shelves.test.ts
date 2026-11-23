/**
 * auto bookshelves by AniList genre. Every rule in the design notes,
 * against a real database, with AniList answered by a stub.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { runAutoShelves, stopAutoShelves, type GenreFetch } from '../core/auto-shelves';

const GENRES: Record<number, string[]> = {
  1: ['Action', 'Fantasy'],
  2: ['Action', 'Comedy'],
  3: ['Romance'],
  9: ['Action'] // a manga
};
let asked: number[][] = [];
const stub: GenreFetch = async (ids) => {
  asked.push(ids);
  return new Map(ids.map((id) => [id, GENRES[id] ?? []] as const));
};

function fresh(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-auto-'));
  db.openDb(dir);
  asked = [];
  db.addLibrary('mock', 'a', 'A', '', 'watching', null, 1);
  db.addLibrary('mock', 'b', 'B', '', 'watching', null, 2);
  db.addLibrary('mock', 'c', 'C', '', 'watching', null, 3);
  db.addLibrary('mock', 'nolink', 'No link', '', 'watching', null, null);
  db.addLibrary('mdx', 'm', 'Manga M', '', 'watching', null, 9, null, null, 'manga');
}

const shelf = (name: string) => db.listBookshelves().find((b) => b.name.toLowerCase() === name.toLowerCase());
const shelvesOf = (src: string, id: string): string[] => {
  const e = db.getLibraryEntry(src, id)!;
  const names = new Map(db.listBookshelves().map((b) => [b.id, b.name] as const));
  return e.bookshelf_ids.map((x) => names.get(x)!).sort();
};

test('on: a shelf per genre, every linked title placed; titles without a link are left alone', async () => {
  fresh();
  const r = await runAutoShelves('anime', stub);
  assert.equal(r.created, 4); // Action, Fantasy, Comedy, Romance
  assert.deepEqual(shelvesOf('mock', 'a'), ['Action', 'Fantasy']);
  assert.deepEqual(shelvesOf('mock', 'b'), ['Action', 'Comedy']);
  assert.deepEqual(shelvesOf('mock', 'nolink'), []);
  // the manga is not touched by the anime switch
  assert.deepEqual(shelvesOf('mdx', 'm'), []);
  // genres are cached: a second pass asks AniList nothing
  asked = [];
  await runAutoShelves('anime', stub);
  assert.deepEqual(asked, []);
  db.closeDb();
});

test('off: exactly what auto did is undone, and empty auto shelves go', async () => {
  fresh();
  await runAutoShelves('anime', stub);
  const r = stopAutoShelves('anime');
  assert.equal(r.removed, 5);
  assert.equal(db.listBookshelves().length, 0);
  db.closeDb();
});

test("the user's own shelves are kept, and a genre-named one is merged (case ignored)", async () => {
  fresh();
  const mine = db.createBookshelf('action');
  const other = db.createBookshelf('Favourites');
  db.setBookshelves('mock', 'c', [mine.id, other.id]); // C put on both by hand
  await runAutoShelves('anime', stub);
  assert.equal(db.listBookshelves().filter((b) => b.name.toLowerCase() === 'action').length, 1, 'no duplicate Action');
  assert.deepEqual(shelvesOf('mock', 'a'), ['Fantasy', 'action']);
  stopAutoShelves('anime');
  // their shelves stay, with exactly what they put there
  assert.ok(shelf('action'));
  assert.ok(shelf('Favourites'));
  assert.deepEqual(shelvesOf('mock', 'c'), ['Favourites', 'action']);
  assert.deepEqual(shelvesOf('mock', 'a'), []);
  assert.equal(shelf('Fantasy'), undefined);
  db.closeDb();
});

test('a title added by hand to an auto shelf keeps that shelf after off (only it stays)', async () => {
  fresh();
  await runAutoShelves('anime', stub);
  const romance = shelf('Romance')!;
  // B is put on Romance by hand (auto never would: B is Action/Comedy)
  const b = db.getLibraryEntry('mock', 'b')!;
  db.setBookshelves('mock', 'b', [...b.bookshelf_ids, romance.id]);
  stopAutoShelves('anime');
  assert.ok(shelf('Romance'), 'the shelf the user used stays');
  assert.deepEqual(shelvesOf('mock', 'b'), ['Romance']);
  assert.deepEqual(shelvesOf('mock', 'c'), [], 'C was placed there by auto: removed');
  assert.equal(shelf('Action'), undefined);
  db.closeDb();
});

test('an auto placement the user removed is never put back', async () => {
  fresh();
  await runAutoShelves('anime', stub);
  const fantasy = shelf('Fantasy')!;
  const a = db.getLibraryEntry('mock', 'a')!;
  db.setBookshelves('mock', 'a', a.bookshelf_ids.filter((x) => x !== fantasy.id));
  await runAutoShelves('anime', stub);
  assert.deepEqual(shelvesOf('mock', 'a'), ['Action']);
  db.closeDb();
});

test('a shelf the user deleted is not made again; a renamed auto shelf is theirs', async () => {
  fresh();
  await runAutoShelves('anime', stub);
  db.deleteBookshelf(shelf('Comedy')!.id);
  db.renameBookshelf(shelf('Romance')!.id, 'Love');
  await runAutoShelves('anime', stub);
  assert.equal(shelf('Comedy'), undefined);
  stopAutoShelves('anime');
  // Love was renamed by hand: kept (its auto placements are gone with off)
  assert.ok(shelf('Love'));
  db.closeDb();
});

test('anime and manga are separate switches over shared shelves', async () => {
  fresh();
  await runAutoShelves('anime', stub);
  await runAutoShelves('manga', stub);
  assert.deepEqual(shelvesOf('mdx', 'm'), ['Action']);
  stopAutoShelves('anime');
  assert.ok(shelf('Action'), 'still holds the manga');
  assert.deepEqual(shelvesOf('mdx', 'm'), ['Action']);
  stopAutoShelves('manga');
  assert.equal(shelf('Action'), undefined);
  db.closeDb();
});

test('AniList not answering: nothing is placed for those titles and the pass says so', async () => {
  fresh();
  const r = await runAutoShelves('anime', async () => null);
  assert.equal(r.missing, 3);
  assert.equal(r.added, 0);
  assert.equal(db.listBookshelves().length, 0);
  db.closeDb();
});
