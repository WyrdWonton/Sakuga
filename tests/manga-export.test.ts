/** manga export - MyAnimeList's manga file and AniList's manga list. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildMalMangaXml } from '../core/mal/export';
import { buildAnilistWrite } from '../shared/export-anilist';

test('the MAL manga file is export type 2 with <manga> rows and chapter counts', () => {
  const xml = buildMalMangaXml(
    [{ malId: 164385, title: 'A & B', status: 'watching', chaptersRead: 12, totalChapters: null, score: 8, notes: 'good' }],
    true
  );
  assert.match(xml, /<user_export_type>2<\/user_export_type>/);
  assert.match(xml, /<manga_mangadb_id>164385<\/manga_mangadb_id>/);
  assert.match(xml, /<my_read_chapters>12<\/my_read_chapters>/);
  assert.match(xml, /<my_status>Reading<\/my_status>/);
  assert.match(xml, /<manga_title><!\[CDATA\[A & B\]\]><\/manga_title>/);
  assert.match(xml, /<my_score>8<\/my_score>/);
  assert.ok(!/<anime>/.test(xml));
  assert.match(buildMalMangaXml([{ malId: 1, title: 't', status: 'plan_to_watch', chaptersRead: 0, totalChapters: 10, score: null, notes: '' }], false), /Plan to Read/);
});

test('an AniList manga write goes to the MANGA list with chapters as progress', () => {
  const w = buildAnilistWrite({ title: 'T', anilistId: 172112, status: 'watching', watched: 14, score: null, notes: '', repeat: 0 }, {}, 'MANGA');
  assert.ok(!('skip' in w));
  if ('skip' in w) return;
  assert.equal(w.variables.media.type, 'MANGA');
  assert.equal(w.variables.input.progress, 14);
  assert.equal(w.variables.input.status, 'CURRENT');
});

test('the manga plan reads only the manga library', async () => {
  const db = await import('../db/db');
  const manga = await import('../db/manga');
  const { collectAnilistPlan } = await import('../core/anilist/export');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-mexp-'));
  db.closeDb();
  db.openDb(dir);
  try {
    db.addLibrary('anikoto', 'a', 'An Anime', '', 'watching');
    manga.addManga({ sourceId: 'mangadex', mangaId: 'm1', title: 'With Id', cover: '', anilistId: 5 });
    manga.addManga({ sourceId: 'mangadex', mangaId: 'm2', title: 'No Id', cover: '' });
    manga.saveMangaProgress({ sourceId: 'mangadex', mangaId: 'm1', chapterId: 'c', chapterNumber: 7, chapterLabel: 'Chapter 7', page: 9, pageCount: 10, completed: true });
    const plan = await collectAnilistPlan(new Set(['watching', 'plan_to_watch', 'completed', 'on_hold', 'dropped']), 'manga');
    assert.deepEqual(plan.writes.map((w) => [w.title, w.variables.media.type, w.variables.input.progress]), [['With Id', 'MANGA', 7]]);
    assert.deepEqual(plan.skipped.map((s) => s.title), ['No Id']);
    assert.ok(!plan.writes.some((w) => w.title === 'An Anime'));
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
