/** "Where to read" — manga source rows matched to an AniList title. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import * as manga from '../db/manga';
import { findMangaRows, clearMangaFindCache } from '../core/manga-find';
import type { LoadedMangaExtension } from '../core/extensions/loader';

function fakeSource(id: string, rows: Array<{ id: string; title: string; anilistId?: number | null }>): LoadedMangaExtension & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    metadata: { id, name: id, version: '1', baseUrl: 'https://' + id + '.example', type: 'manga' },
    search: async (q: string) => {
      asked.push(q);
      return rows.map((r) => ({ ...r, url: '', cover: '' }));
    },
    getDetails: async () => ({ error: true, message: 'no' }),
    getChapters: async () => [],
    getPages: async () => ({ pages: [] })
  } as unknown as LoadedMangaExtension & { asked: string[] };
}

const prefs = { languages: ['en'], adult: false };

test('a row whose source states the AniList id is a match; a different id never is', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-mfind-'));
  db.closeDb();
  db.openDb(dir);
  try {
    clearMangaFindCache();
    const dex = fakeSource('dex', [
      { id: 'wrong', title: 'Frieren', anilistId: 999 },
      { id: 'right', title: 'Sousou no Frieren', anilistId: 118586 }
    ]);
    const words = fakeSource('words', [{ id: 'w1', title: 'Frieren: Beyond Journey’s End' }, { id: 'w2', title: 'Frieren' }]);
    const r = await findMangaRows({ anilistId: 118586, names: ['Frieren', 'Sousou no Frieren'], sources: [dex, words], prefs });
    const ids = r.aliases.map((a) => `${a.sourceId}:${a.animeId}`);
    assert.deepEqual(ids, ['dex:right', 'words:w2']);
    assert.equal(r.aliases[0].confidence, 1);
    assert.deepEqual(r.aliases[1].notes, ['same-title-words']);
    assert.deepEqual(dex.asked, ['Frieren'], 'an id match stops the name searches');

    // A library entry records the id matches as its aliases.
    manga.addManga({ sourceId: 'dex', mangaId: 'right', title: 'Frieren', cover: '', anilistId: 118586 });
    manga.addManga({ sourceId: 'other', mangaId: 'o', title: 'Frieren', cover: '', anilistId: 118586 });
    clearMangaFindCache();
    const again = await findMangaRows({ anilistId: 118586, names: ['Frieren'], sources: [dex], prefs });
    assert.ok(again.libraryId !== null);
    assert.ok(again.aliases.some((a) => a.sourceId === 'other'), 'rows the entry already has stay listed');
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a source whose rows name no AniList id is checked through the top rows\' details', async () => {
  clearMangaFindCache();
  const asked: string[] = [];
  const quiet = {
    metadata: { id: 'quiet', name: 'quiet', version: '1', baseUrl: 'https://quiet.example', type: 'manga' },
    search: async () => [
      { id: 'q1', title: 'Some Other Title', url: '', cover: '' },
      { id: 'q2', title: 'Totally Different Words', url: '', cover: '' }
    ],
    getDetails: async (id: string) => {
      asked.push(id);
      return { title: '', description: '', cover: '', genres: [], status: '', anilistId: id === 'q2' ? 4242 : 7 };
    },
    getChapters: async () => [],
    getPages: async () => ({ pages: [] })
  } as unknown as LoadedMangaExtension;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-mfind2-'));
  db.closeDb();
  db.openDb(dir);
  try {
    const r = await findMangaRows({ anilistId: 4242, names: ['Anything'], sources: [quiet], prefs });
    assert.deepEqual(r.aliases.map((a) => a.animeId), ['q2']);
    assert.equal(r.aliases[0].confidence, 1);
    assert.deepEqual(asked.sort(), ['q1', 'q2']);
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
