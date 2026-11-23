/**
 * client-side backup summary (shared/backup-summary.ts).
 * The phone picks the backup file with <input type="file">; this helper
 * builds the replace/merge card summary from the JSON before the text is
 * uploaded to backup:import:apply.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupSummaryFromText } from '../shared/backup-summary';

function fileJson(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    app: 'sakuga',
    schemaVersion: 19,
    appVersion: '0.3.0',
    exportedAt: 1728000000000,
    data: {
      bookshelves: [{ id: 1 }],
      library: [{ id: 1 }, { id: 2 }],
      library_bookshelves: [{ library_id: 1, bookshelf_id: 1 }],
      episode_progress: [],
      watch_events: [],
      mal_map: [],
      mal_skip: [],
      recent_searches: [],
      tags: [{ id: 1 }],
      library_tags: []
    },
    settings: { autoplayNext: true },
    ...over
  });
}

test('backup summary: counts rows from a valid file', () => {
  const s = backupSummaryFromText(fileJson());
  assert.equal(s.schemaVersion, 19);
  assert.equal(s.appVersion, '0.3.0');
  assert.equal(s.exportedAt, 1728000000000);
  assert.equal(s.counts.library, 2);
  assert.equal(s.counts.bookshelves, 1);
  assert.equal(s.counts.memberships, 1);
  assert.equal(s.counts.tags, 1);
  assert.equal(s.counts.libraryTags, 0);
  assert.equal(s.hasSettings, true);
});

test('backup summary: missing tables count as zero, no settings flagged', () => {
  const j = JSON.parse(fileJson());
  delete j.data.tags;
  delete j.settings;
  const s = backupSummaryFromText(JSON.stringify(j));
  assert.equal(s.counts.tags, 0);
  assert.equal(s.hasSettings, false);
});

test('backup summary: rejects non-JSON and non-sakuga files', () => {
  assert.throws(() => backupSummaryFromText('nope'), /JSON/);
  assert.throws(
    () =>
      backupSummaryFromText(
        JSON.stringify({ app: 'other', schemaVersion: 1, data: {} })
      ),
    /Sakuga backup/
  );
  assert.throws(() => backupSummaryFromText(JSON.stringify({ app: 'sakuga' })), /Sakuga backup/);
});
