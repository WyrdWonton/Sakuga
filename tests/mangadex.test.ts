/**
 * the MangaDex manga source. Offline parsers on saved API answers
 * (tests/fixtures/mangadex), plus one live pass guarded by SAKUGA_LIVE_MANGA=0.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadExtensions } from '../core/extensions/loader';

const FIX = path.join(import.meta.dirname, 'fixtures', 'mangadex');
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ext = require('../extensions/mangadex/index.js');
const P = ext._parse;

test('loads as a manga source, never into the anime list', () => {
  const r = loadExtensions(path.join(import.meta.dirname, '..', 'extensions'), 30000);
  assert.ok(r.manga.some((m) => m.metadata.id === 'mangadex'), JSON.stringify(r.failures));
  assert.ok(!r.loaded.some((m) => m.metadata.id === 'mangadex'), 'not an anime source');
  assert.equal(r.registry.find((e) => e.folder === 'mangadex')?.kind, 'manga');
});

test('search results become entries with a cover', () => {
  const rows = json('search.json').data.map(P.toEntry);
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.match(r.id, /^[0-9a-f-]{36}$/);
    assert.ok(r.title.length > 0);
    assert.match(r.url, /^https:\/\/mangadex\.org\/title\//);
    assert.match(r.cover, /^https:\/\/uploads\.mangadex\.org\/covers\/.+\.512\.jpg$/);
  }
});

test('details carry the AniList and MyAnimeList ids, authors and tags', () => {
  const d = P.parseManga(json('manga.json'));
  assert.equal(d.title, 'I Met the Male Lead in Prison');
  assert.equal(d.anilistId, 172112);
  assert.equal(d.malId, 164385);
  assert.ok(d.authors.length >= 1);
  assert.ok(d.genres.includes('Romance'));
  assert.ok(d.altTitles.length > 1);
});

test('chapters: numbered, grouped, external links dropped', () => {
  const items = json('feed.json').data;
  const withExternal = [...items, { id: 'x', attributes: { chapter: '99', pages: 0, externalUrl: 'https://example.com' }, relationships: [] }];
  const ch = P.parseChapters(withExternal);
  assert.equal(ch.length, items.length, 'the external chapter is left out');
  assert.equal(ch[0].number, 1);
  assert.equal(ch[0].language, 'en');
  assert.equal(ch[0].group, 'Princess Alliance');
});

test('pages: built from the at-home answer with a stable key', () => {
  const body = json('athome.json');
  const p = P.parsePages(body);
  assert.equal(p.pages.length, body.chapter.data.length);
  assert.ok(p.pages[0].url.startsWith(body.baseUrl + '/data/' + body.chapter.hash + '/'));
  assert.equal(p.pages[0].key, body.chapter.hash + '/' + body.chapter.data[0]);
});

test('preferences reach the query: languages and adult ratings', () => {
  const safe = P.qs(P.listParams({ languages: ['en'], adult: false }, 2));
  assert.match(safe, /offset=30/);
  assert.match(safe, /availableTranslatedLanguage\[\]=en/);
  assert.ok(!/erotica/.test(safe));
  const adult = P.qs(P.listParams({ languages: ['en', 'es-la'], adult: true }, 1));
  assert.match(adult, /contentRating\[\]=pornographic/);
  assert.match(adult, /availableTranslatedLanguage\[\]=es-la/);
});

test('bad ids are refused without a request', async () => {
  assert.equal((await ext.getDetails('../x')).error, true);
  assert.equal((await ext.getPages('nope')).error, true);
});

test('live: latest -> details -> chapters -> pages', { skip: process.env.SAKUGA_LIVE_MANGA === '0', timeout: 60_000 }, async () => {
  const prefs = { languages: ['en'], adult: false };
  const latest = await ext.getLatest(1, prefs);
  assert.ok(Array.isArray(latest) && latest.length > 0, JSON.stringify(latest));
  const d = await ext.getDetails(latest[0].id, prefs);
  assert.ok(d.title, JSON.stringify(d));
  const ch = await ext.getChapters(latest[0].id, prefs);
  assert.ok(Array.isArray(ch) && ch.length > 0, JSON.stringify(ch).slice(0, 200));
  const pages = await ext.getPages(ch[ch.length - 1].id, prefs);
  assert.ok(pages.pages && pages.pages.length > 0, JSON.stringify(pages).slice(0, 200));
});
