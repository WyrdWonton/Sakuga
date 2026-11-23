/** automatic AniList sync (what triggers it, what it writes) and Import from AniList. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { entryOfCall, writeForEntry } from '../core/anilist/autosync';
import { applyListEntry, fuzzyToSeconds, IMPORT_SOURCE } from '../core/anilist/import';

function withDb(fn: () => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-alsync-'));
  db.closeDb();
  db.openDb(dir);
  try {
    fn();
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('sync: the calls that change an entry name it; others do not', () => {
  assert.deepEqual(entryOfCall('progress:save', ['src', 'a1', 'ep']), { sourceId: 'src', animeId: 'a1' });
  assert.deepEqual(entryOfCall('library:fields:update', ['src', 'a1', {}]), { sourceId: 'src', animeId: 'a1' });
  assert.deepEqual(entryOfCall('title:progress:save', [7, 3]), { libraryId: 7 });
  assert.deepEqual(entryOfCall('manga:progress:save', [{ sourceId: 'mangadex', mangaId: 'm' }]), { sourceId: 'mangadex', animeId: 'm' });
  assert.deepEqual(entryOfCall('library:add:title', [5, 'src', 'a1']), { sourceId: 'src', animeId: 'a1' });
  assert.equal(entryOfCall('browse:search', [{}]), null);
  assert.equal(entryOfCall('progress:save', [null, 'a']), null);
});

test('sync: the write carries status and progress (anime and manga); unmatched titles are not written', () => {
  withDb(() => {
    db.addLibrary('src', 'a1', 'Anime A', '', 'watching', null, 101);
    db.saveTitleProgress(db.getLibraryEntry('src', 'a1')!.id, 1, 0, 0, true);
    db.saveTitleProgress(db.getLibraryEntry('src', 'a1')!.id, 2, 0, 0, true);
    const w = writeForEntry(db.getLibraryEntry('src', 'a1')!);
    assert.ok(!('skip' in w));
    const v = (w as { variables: { media: { type: string; id: number }; input: Record<string, unknown> } }).variables;
    assert.equal(v.media.id, 101);
    assert.equal(v.media.type, 'ANIME');
    assert.equal(v.input.progress, 2);
    db.addLibrary('src', 'none', 'No id', '', 'watching', null, null);
    assert.ok('skip' in writeForEntry(db.getLibraryEntry('src', 'none')!));
  });
});

test('import: a new title is added with status, score, notes, dates and progress', () => {
  withDb(() => {
    const what = applyListEntry(
      {
        status: 'CURRENT',
        progress: 5,
        score: 8,
        notes: 'good',
        startedAt: { year: 2024, month: 3, day: 2 },
        media: { id: 4242, idMal: 99, episodes: 12, title: { english: 'Imported Show' }, coverImage: { large: 'https://x/c.jpg' } }
      },
      'anime',
      false
    );
    assert.equal(what, 'added');
    const e = db.listLibrary(null).find((r) => r.anilist_id === 4242)!;
    assert.equal(e.source_id, IMPORT_SOURCE);
    assert.equal(e.title, 'Imported Show');
    assert.equal(e.status, 'watching');
    assert.equal(e.score, 8);
    assert.equal(e.notes, 'good');
    assert.equal(e.mal_id, 99);
    assert.equal(e.started_at, fuzzyToSeconds({ year: 2024, month: 3, day: 2 }));
    assert.equal(e.completed_episodes, 5, 'the card counts the watched episodes');
    assert.equal(Object.keys(db.getTitleProgress(e.id)).length, 5);
    assert.equal(e.last_episode_id, null, 'no fake "continue" pointer');
  });
});

test('import: an existing title keeps its data; progress only moves forward; status / score on request', () => {
  withDb(() => {
    db.addLibrary('src', 'a1', 'Mine', '', 'on_hold', null, 777);
    const id = db.getLibraryEntry('src', 'a1')!.id;
    db.saveTitleProgress(id, 1, 0, 0, true);
    db.saveTitleProgress(id, 2, 0, 0, true);
    db.saveTitleProgress(id, 3, 0, 0, true);
    const entry = { status: 'COMPLETED', progress: 2, score: 9, media: { id: 777, title: { romaji: 'Theirs' } } };
    assert.equal(applyListEntry(entry, 'anime', false), 'unchanged', 'AniList behind: nothing moves');
    assert.equal(db.getLibraryEntry('src', 'a1')!.title, 'Mine');
    assert.equal(applyListEntry({ ...entry, progress: 6 }, 'anime', false), 'updated');
    assert.equal(Object.keys(db.getTitleProgress(id)).length, 6);
    assert.equal(db.getLibraryEntry('src', 'a1')!.status, 'on_hold', 'status untouched without the option');
    assert.equal(applyListEntry({ ...entry, progress: 6 }, 'anime', true), 'updated');
    const after = db.getLibraryEntry('src', 'a1')!;
    assert.equal(after.status, 'completed');
    assert.equal(after.score, 9);
  });
});

test('import: manga progress is the highest chapter read', () => {
  withDb(() => {
    assert.equal(applyListEntry({ status: 'CURRENT', progress: 40, media: { id: 9001, chapters: 100, title: { romaji: 'M' } } }, 'manga', false), 'added');
    const e = db.listLibrary(null, 'manga').find((r) => r.anilist_id === 9001)!;
    assert.equal(e.completed_episodes, 40);
    assert.equal(e.media, 'manga');
  });
});
