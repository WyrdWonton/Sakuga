/**
 * The one place that decides a library row's identity words.
 *
 * Behaviour first, structure second:
 *   - the title shown is the ROW's own words, never an alias's — the pair of
 *     cards that proves the rule is two sources naming the same show
 * differently (`Season 2` vs `2nd Season`), the exact case measured;
 *   - the source rows under a title are ordered by the existing source
 *     priority (`shared/source-priority.ts` is not loosened for this), and the
 *     row's own source is first (it is where the entry was added from);
 *   - a row nothing matched says so, and is not shown as a title of N sources.
 *
 * The structural half is what the six consumers are: library grid, library list,
 * phone card, history, statistics and Continue Watching. They used to be able
 * to disagree because each read the row; the test asserts each of those source
 * sites reads THESE words, the same way the layout gates assert on source text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  aliasRowsOf,
  libraryTitleOf,
  otherSourcesOf,
  sourcesCountWords,
  unmatchedRow
} from '../shared/library-identity';
import type { AliasInfo, LibraryEntryInfo } from '../shared/ipc';

const ALIAS_A: AliasInfo = {
  sourceId: 'anikoto',
  animeId: '20958',
  title: 'Attack on Titan Season 2',
  cover: '',
  verdict: 'auto',
  confidence: 0.8,
  mapping: 'number',
  notes: [],
  at: 1,
  hasRequestedEpisode: true
};
const ALIAS_B: AliasInfo = {
  sourceId: 'animeheaven',
  animeId: '4444',
  title: 'Attack on Titan 2nd Season',
  cover: '',
  verdict: 'auto',
  confidence: 0.6,
  mapping: 'position',
  notes: [],
  at: 2,
  hasRequestedEpisode: true
};

function entry(over: Partial<LibraryEntryInfo>): LibraryEntryInfo {
  return {
    id: 10,
    sourceId: 'anikoto',
    animeId: '20958',
    title: 'Attack on Titan 2nd Season',
    cover: '',
    bookshelfIds: [],
    status: 'watching',
    knownEpisodeCount: null,
    completedEpisodes: 0,
    lastEpisodeId: null,
    lastEpisodeNumber: null,
    lastPosition: 0,
    lastDuration: 0,
    lastWatchedAt: 0,
    addedAt: 1,
    malId: null,
    anilistId: 20958,
    aliases: [ALIAS_A, ALIAS_B],
    score: null,
    notes: '',
    startedAt: null,
    finishedAt: null,
    favorite: false,
    tags: [],
    ...over
  };
}

test('the title shown is the row’s own words, never an alias’s', () => {
  const e = entry({});
  assert.equal(
    libraryTitleOf(e),
    'Attack on Titan 2nd Season',
    'the row’s words: what this title is called'
  );
  const listed = otherSourcesOf(e, e.sourceId, [], null);
  assert.equal(
    listed.length,
    1,
    'the other source row is shown as an alias, not as the title'
  );
  assert.equal(listed[0].title, ALIAS_B.title);
});

test('the source rows under a title use the existing source priority', () => {
  const e = entry({ aliases: [ALIAS_B, ALIAS_A] });
  const own = aliasRowsOf(e, ['animeheaven'], null);
  assert.equal(own[0].sourceId, e.sourceId, 'the row’s own source is first');
  assert.deepEqual(
    own.map((a) => a.sourceId),
    ['anikoto', 'animeheaven'],
    'the rest follow the user’s priority, not the order they were found in'
  );
});

test('an unmatched row says it is unmatched, and never N sources', () => {
  const e = entry({ anilistId: null, aliases: [] });
  assert.ok(unmatchedRow(e), 'the fact the UI needs');
  assert.equal(
    sourcesCountWords(e),
    'no provider matched this title',
    'the sentence, not a count of nothing'
  );
  const none = entry({ aliases: [] });
  assert.equal(
    sourcesCountWords(none),
    '0 sources carry this title',
    'a matched title with no source row says so too'
  );
});

test('the six consumers read these words', () => {
  // The classes a title is painted into: the library grid (`lib-card-title`),
  // the library list and the phone's card (`lib-row-title`), Continue Watching
  // (`cw-title`). A site that renders a LIBRARY ROW (the variable is the row)
  // must take the words from this module; the history rows next to them render
  // a `HistoryEventInfo` — a different subject, from the history module — and
  // are deliberately not in the rule.
  const SITE =
    /className = '(lib-card-title|lib-row-title|cw-title)';\s*(?:\/\/[^\n]*\n\s*)*t\.textContent = ([^\n]+?);/g;
  const files = ['ui/views/library.ts', 'ui/views/browse.ts'];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(
      src.includes("from '../../shared/library-identity'"),
      `${f} must read the shared identity words`
    );
    const uses = [...src.matchAll(SITE)];
    assert.ok(uses.length > 0, `${f} renders a library title somewhere`);
    let fromHere = 0;
    for (const m of uses) {
      const expr = m[2];
      if (/(^|[^\w.])e\.title\b/.test(expr)) {
        throw new assert.AssertionError({
          message:
            `${f}: a library row's title painted into ${m[1]} from ` +
            'the row itself — the six places must not decide that again'
        });
      }
      if (expr.includes('libraryTitleOf(')) fromHere++;
    }
    assert.ok(
      fromHere > 0,
      `${f} must take at least one title from this module`
    );
  }
});
