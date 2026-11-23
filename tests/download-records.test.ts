/**
 * download records — safe names, `sakuga.json`, the folder scan,
 * deleting, and the server order for a download.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  itemBaseName,
  itemKey,
  nextEpisodes,
  orderServersForDownload,
  parseTitleRecord,
  safeName,
  titleFolderName
} from '../shared/downloads';
import { DownloadIndex, removeItems, titleDir, upsertItem } from '../core/downloads/records';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-dl-'));

test('names are valid on Windows and Linux', () => {
  assert.equal(safeName('Re:Zero / Season 2?'), 'Re Zero Season 2');
  assert.equal(safeName('CON'), '_CON');
  assert.equal(safeName('dots...'), 'dots');
  assert.equal(safeName(''), '_');
  assert.equal(titleFolderName('Frieren', 154587, null), 'Frieren [anilist-154587]');
  assert.equal(titleFolderName('X', null, { sourceId: 'animegg', animeId: 'a/b' }), 'X [animegg-a_b]');
  assert.equal(itemBaseName('anime', 5, 'sub', '1080p'), 'Episode 005 [sub 1080p]');
  assert.equal(itemBaseName('manga', 12.5, null, ''), 'Chapter 012.5');
  assert.equal(itemKey('anime', 5, 'dub', '720p'), 'e5-dub-720p');
});

test('a record from disk is checked: paths stay inside the folder, origin is optional', () => {
  const rec = parseTitleRecord({
    format: 1,
    media: 'anime',
    anilistId: 1,
    title: 'T',
    cover: '../evil.jpg',
    items: [
      { key: 'a', number: 1, file: 'Episode 001.mp4', bytes: 3, origin: null },
      { key: 'b', number: 2, file: '../../etc/passwd', bytes: 3 },
      { key: 'c', number: 3, file: 'Episode 003.mp4', bytes: 3, origin: { sourceId: 's' } }
    ]
  });
  assert.ok(rec);
  assert.equal(rec!.cover, '');
  assert.deepEqual(rec!.items.map((i) => i.key), ['a', 'c']);
  assert.equal(rec!.items[1].origin, null, 'an incomplete origin is no origin');
  assert.equal(parseTitleRecord({ format: 2 }), null);
  assert.equal(parseTitleRecord('nope'), null);
});

test('the scan lists only recorded files; a missing file is shown missing; ids are opaque', () => {
  const folder = tmp();
  const dir = titleDir(folder, 'anime', 'Frieren', 154587, null);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Episode 001 [sub 1080p].mp4'), 'abc');
  fs.writeFileSync(path.join(dir, 'not ours.mkv'), 'zzz'); // never listed
  upsertItem(dir, { media: 'anime', anilistId: 154587, title: 'Frieren', cover: '' }, {
    key: 'e1', number: 1, file: 'Episode 001 [sub 1080p].mp4', bytes: 3, audio: 'sub', quality: '1080p', addedAt: 1, origin: null
  });
  upsertItem(dir, { media: 'anime', anilistId: 154587, title: 'Frieren', cover: '' }, {
    key: 'e2', number: 2, file: 'Episode 002 [sub 1080p].mp4', bytes: 5, audio: 'sub', quality: '1080p', addedAt: 1,
    origin: { sourceId: 'animegg', animeId: 'frieren', episodeId: 'frieren:2' }
  });
  const idx = new DownloadIndex('secret');
  idx.scan([folder, path.join(folder, 'unplugged')], folder);
  assert.equal(idx.titles.length, 1);
  const t = idx.titles[0].title;
  assert.equal(t.items.length, 2);
  assert.equal(t.items[0].present, true);
  assert.equal(t.items[1].present, false, 'file not there');
  assert.equal(t.bytes, 3);
  assert.ok(!t.items[0].id.includes('/'), 'ids name no path');
  assert.equal(idx.pathOf(t.items[0].id), path.join(dir, 'Episode 001 [sub 1080p].mp4'));
  assert.equal(idx.pathOf(t.items[1].id), null, 'a missing file is not served');
  assert.equal(idx.folders[0].connected, true);
  assert.equal(idx.folders[0].isDefault, true);
  assert.equal(idx.folders[1].connected, false, 'an unreachable folder says so');
  assert.equal(idx.forAnilist('anime', 154587).length, 1);
});

test('deleting removes the files and the record line; the folder goes only when empty of ours', () => {
  const folder = tmp();
  const dir = titleDir(folder, 'anime', 'T', 1, null);
  fs.mkdirSync(dir, { recursive: true });
  for (const n of [1, 2]) fs.writeFileSync(path.join(dir, `E${n}.mp4`), 'x');
  for (const n of [1, 2]) {
    upsertItem(dir, { media: 'anime', anilistId: 1, title: 'T', cover: '' }, { key: `e${n}`, number: n, file: `E${n}.mp4`, bytes: 1, audio: null, quality: '', addedAt: 0, origin: null });
  }
  assert.equal(removeItems(dir, ['e1']), 1);
  assert.ok(!fs.existsSync(path.join(dir, 'E1.mp4')));
  assert.ok(fs.existsSync(path.join(dir, 'E2.mp4')));
  removeItems(dir, ['e2']);
  assert.ok(!fs.existsSync(dir), 'nothing left: the title folder goes');
});

test('server order for a download: audio, then quality at/below the choice, then learned names', () => {
  const s = [
    { id: '1', name: 'Dub 1080p', variant: 'dub' },
    { id: '2', name: 'Sub 480p', variant: 'sub' },
    { id: '3', name: 'Sub 1080p', variant: 'sub' },
    { id: '4', name: 'Sub 720p', variant: 'sub' },
    { id: '5', name: 'Mirror', variant: 'sub' }
  ];
  assert.deepEqual(orderServersForDownload(s, 'sub', 'highest').map((x) => x.id), ['3', '4', '2', '5', '1']);
  assert.deepEqual(orderServersForDownload(s, 'sub', '720p').map((x) => x.id), ['4', '2', '3', '5', '1']);
  assert.deepEqual(orderServersForDownload(s, 'dub', 'highest').map((x) => x.id)[0], '1');
  const plain = [{ id: 'a', name: 'HD-1' }, { id: 'b', name: 'HD-2' }];
  assert.deepEqual(orderServersForDownload(plain, null, 'highest', ['HD-2']).map((x) => x.id), ['b', 'a']);
});

test('next 3: after the last watched, skipping what is already downloaded', () => {
  const eps = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ number: n }));
  assert.deepEqual(nextEpisodes(eps, 2, 3, new Set([4])).map((e) => e.number), [3, 5, 6]);
});
