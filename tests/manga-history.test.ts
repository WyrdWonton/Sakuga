/** manga reading history and statistics. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import * as manga from '../db/manga';
import { buildStatsSummary } from '../core/stats';

test('a chapter read to its end is one reading event; anime history never shows it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-mhist-'));
  db.closeDb();
  db.openDb(dir);
  try {
    manga.addManga({ sourceId: 's', mangaId: 'm', title: 'Read Me', cover: '', anilistId: 5 });
    const save = (chapterId: string, n: number, page: number, completed: boolean): void =>
      manga.saveMangaProgress({ sourceId: 's', mangaId: 'm', chapterId, chapterNumber: n, chapterLabel: '', page, pageCount: 20, completed });
    save('c1', 1, 5, false);
    assert.equal(db.listWatchEvents(50, undefined, 'playback', 'manga').length, 0, 'not finished yet');
    save('c1', 1, 19, true);
    save('c1', 1, 19, true); // saved again: still one event
    save('c2', 2, 19, true);
    manga.setMangaChapterRead('s', 'm', 'c3', 3, true); // marked by hand: a manual event
    const hist = db.listWatchEvents(50, undefined, 'playback', 'manga');
    assert.deepEqual(hist.map((h) => h.episode).sort(), [1, 2]);
    assert.equal(db.listWatchEvents(50, undefined, 'manual', 'manga').length, 1);
    assert.equal(db.listWatchEvents(50, undefined, 'playback', 'anime').length, 0, 'anime history is anime only');

    const stats = buildStatsSummary(Date.now(), 'manga');
    assert.equal(stats.titles, 1);
    assert.equal(stats.totalEpisodesWatched, 3, 'chapters read = the highest chapter read');
    assert.equal(stats.estimatedSeconds, 0, 'no watch time for manga');
    const thisMonth = stats.months[stats.months.length - 1];
    assert.ok(thisMonth.count >= 3, 'this month counts the reading events');
    assert.equal(buildStatsSummary(Date.now(), 'anime').titles, 0, 'anime stats exclude manga');

    assert.equal(db.clearWatchEvents('anime'), 0, 'clearing anime history leaves manga history');
    assert.equal(db.clearWatchEvents('manga'), 3);
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
