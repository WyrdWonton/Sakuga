/**
 * the Atsumaru manga source. Offline parsers on saved answers
 * (tests/fixtures/atsumaru).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadExtensions } from '../core/extensions/loader';

const FIX = path.join(import.meta.dirname, 'fixtures', 'atsumaru');
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ext = require('../extensions/atsumaru/index.js');
const P = ext._parse;

test('loads as a manga source, never into the anime list', () => {
  const r = loadExtensions(path.join(import.meta.dirname, '..', 'extensions'), 30000);
  assert.ok(r.manga.some((m) => m.metadata.id === 'atsumaru'), JSON.stringify(r.failures));
  assert.ok(!r.loaded.some((m) => m.metadata.id === 'atsumaru'));
});

test('search rows: id, words, a CDN cover', () => {
  const rows = json('search.json').hits.map((h: { document: unknown }) => P.toEntry(h.document));
  assert.ok(rows.length > 0);
  assert.equal(rows[0].id, 'tUR3D');
  assert.match(rows[0].cover, /^https:\/\/cdn\.atsu\.moe\/static\/posters\//);
  assert.equal(rows[0].url, 'https://atsu.moe/manga/tUR3D');
});

test('details state the AniList and MyAnimeList ids', () => {
  const d = P.parseDetails(json('page.json').mangaPage);
  assert.equal(d.anilistId, 118586);
  assert.equal(d.malId, 126287);
  assert.ok(d.authors.includes('Kanehito Yamada'));
  assert.ok(d.genres.includes('Adventure'));
  assert.match(d.cover, /^https:\/\/cdn\.atsu\.moe\//);
  assert.ok(d.altTitles.includes('Frieren'));
});

test('chapters carry the manga id, the scanlator, and drop "Chapter N" titles', () => {
  const page = json('page.json').mangaPage;
  const groups = new Map(page.scanlators.map((s: { id: string; name: string }) => [s.id, s.name]));
  const list = P.parseChapters('tUR3D', json('allChapters.json').chapters, groups);
  assert.ok(list.length > 0);
  for (const c of list) {
    assert.match(c.id, /^tUR3D:[A-Za-z0-9_-]+$/);
    assert.equal(c.language, 'en');
    assert.equal(c.group, 'Alpha');
    assert.equal(c.title, '');
  }
  const nums = list.map((c: { number: number }) => c.number);
  assert.deepEqual(nums, [...nums].sort((a, b) => a - b), 'reading order');
});

test('pages come from the CDN with a stable cache key', () => {
  const out = P.parsePages(json('readChapter.json'));
  assert.ok(out.pages.length > 0);
  assert.match(out.pages[0].url, /^https:\/\/cdn\.atsu\.moe\/static\/pages\/tUR3D\//);
  assert.ok(out.pages[0].key.startsWith('atsu/static/pages/'));
});

test('adult titles are filtered unless Settings > Manga allows them', () => {
  assert.match(decodeURIComponent(P.searchParams('x', 1, { languages: ['en'], adult: false })), /isAdult:=false/);
  assert.doesNotMatch(decodeURIComponent(P.searchParams('x', 1, { languages: ['en'], adult: true })), /isAdult:=false/);
});

test('no English among the chapter languages: no chapters (the site is English only)', async () => {
  const r = await ext.getChapters('tUR3D', { languages: ['fr'], adult: false });
  assert.deepEqual(r, []);
});
