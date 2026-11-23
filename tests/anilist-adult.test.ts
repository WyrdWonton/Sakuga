/** the adult-titles switch (Settings), per medium. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAdultChoice, adultCacheSuffix, setAdultAllowed } from '../core/anilist/adult';
import { isAdultBlocked } from '../core/anilist/normalize';
import { SEARCH_FILTERED_DOCUMENT, MANGA_SEARCH_FILTERED_DOCUMENT, TOP_DOCUMENTS } from '../core/anilist/documents';

test('off by default: queries keep isAdult: false and adult entries are dropped', () => {
  setAdultAllowed({ anime: false, manga: false });
  assert.equal(applyAdultChoice(SEARCH_FILTERED_DOCUMENT), SEARCH_FILTERED_DOCUMENT);
  assert.equal(isAdultBlocked({ isAdult: true, type: 'ANIME' }), true);
  assert.equal(adultCacheSuffix(), '', 'old cache keys stay valid');
});

test('anime on: anime queries drop the argument and keep adult entries; manga is untouched', () => {
  setAdultAllowed({ anime: true, manga: false });
  const a = applyAdultChoice(SEARCH_FILTERED_DOCUMENT);
  assert.doesNotMatch(a, /isAdult:\s*false/);
  assert.match(a, /media\(type: ANIME, search: \$search/, 'the argument list stays well formed');
  assert.doesNotMatch(applyAdultChoice(TOP_DOCUMENTS.popular), /isAdult:\s*false/);
  assert.match(applyAdultChoice(TOP_DOCUMENTS.popular), /sort: POPULARITY_DESC\)/);
  assert.equal(applyAdultChoice(MANGA_SEARCH_FILTERED_DOCUMENT), MANGA_SEARCH_FILTERED_DOCUMENT);
  assert.equal(isAdultBlocked({ isAdult: true, type: 'ANIME' }), false);
  assert.equal(isAdultBlocked({ isAdult: true, type: 'MANGA' }), true);
  assert.equal(adultCacheSuffix(), '|adult:a');
  setAdultAllowed({ anime: false, manga: false });
});

test('manga on follows Settings > Manga', () => {
  setAdultAllowed({ anime: false, manga: true });
  assert.doesNotMatch(applyAdultChoice(MANGA_SEARCH_FILTERED_DOCUMENT), /isAdult:\s*false/);
  assert.equal(isAdultBlocked({ isAdult: true, type: 'MANGA' }), false);
  setAdultAllowed({ anime: false, manga: false });
});
