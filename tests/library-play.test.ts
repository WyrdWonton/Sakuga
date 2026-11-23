/**
 * one decision for the library's play control, and
 * no card variant may render a control that answers nothing.
 *
 * The defect (measured; see the
 * step file): with `status: 'plan_to_watch'` there is no last episode, and in
 * the two variants that rendered in that probe the ▶ button was rendered,
 * pressable and its handler was attached inside `if (e.lastEpisodeId)` — the
 * press changed nothing. What this file checks is the shape that makes the
 * defect impossible in EVERY variant: the decision is total (no "nothing"
 * case), every status and every row shape yields a name and an address, and
 * the renderer has exactly one place that builds the control. The DOM
 * measurement of reach, name and navigation happens in the layout gate
 * and the strict phone walk - vitest has no DOM harness, and that
 * split is the existing pattern in this repo (the layout tests here are
 * source guards; the gates measure DOMs).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { decideLibraryPlay, LIBRARY_PLAY_START_HINT } from '../shared/library-play';
import type { LibraryPlayAction } from '../shared/library-play';

const LIBRARY_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'views', 'library.ts'), 'utf8');

/** Every library status the app can hold. */
const STATUSES = [
  'watching',
  'completed',
  'on_hold',
  'dropped',
  'plan_to_watch'
];

/** The row shapes: started, matched-but-never-started, and never matched. */
const ROWS = [
  {
    label: 'started',
    sourceId: 'mock',
    animeId: 'a-title',
    lastEpisodeId: 'a-title:e4',
    anilistId: 1234,
    knownEpisodeNumbers: [1, 2, 3, 4]
  },
  {
    label: 'matched, never started',
    sourceId: 'mock',
    animeId: 'a-title',
    lastEpisodeId: null,
    anilistId: 1234,
    knownEpisodeNumbers: []
  },
  {
    label: 'reached through another source, no last episode on this one',
    sourceId: 'other',
    animeId: 'a-title',
    lastEpisodeId: null,
    anilistId: 1234,
    knownEpisodeNumbers: [2, 3]
  },
  {
    label: 'never matched to a title',
    sourceId: 'mock',
    animeId: 'a-title',
    lastEpisodeId: null,
    anilistId: null,
    knownEpisodeNumbers: []
  }
];

test('every status and every row shape yields a name and an address', () => {
  const actions: ReadonlyArray<LibraryPlayAction> = ['resume', 'open-title', 'open-detail'];
  for (const status of STATUSES) {
    for (const row of ROWS) {
      const d = decideLibraryPlay({ ...row, status });
      // The defect's shape would answer here: no action, no address, no name.
      assert.ok(
        actions.indexOf(d.action) >= 0,
        'the decision produced an action outside the closed set for ' + status + '/' + row.label
      );
      assert.ok(
        typeof d.hash === 'string' && d.hash.startsWith('#/'),
        'a control with no address: ' + status + '/' + row.label
      );
      assert.ok(
        typeof d.label === 'string' && d.label.length > 0,
        'a control with no accessible name: ' + status + '/' + row.label
      );
      // A control that asks must say what it asks, or the user cannot tell
      // the picker apart from a resume.
      if (d.action !== 'resume') {
        assert.ok(
          d.hint !== undefined && d.hint.length > 0,
          'a not-started control asks nothing: ' + status + '/' + row.label
        );
      }
    }
  }
});

test('a started title still resumes: the previously-working input passes', () => {
  const d = decideLibraryPlay({
    sourceId: 'mock',
    animeId: 'a-title',
    lastEpisodeId: 'a-title:e4',
    anilistId: 1234,
    knownEpisodeNumbers: [1, 2, 3, 4],
    status: 'watching'
  });
  assert.equal(d.action, 'resume', 'a started title got something other than a resume');
  assert.equal(
    d.hash,
    '#/play/mock/a-title/a-title%3Ae4',
    'the resume address changed shape'
  );
  assert.equal(d.label, 'Continue', 'the control the user pressed before changed its name');
});

test('a title the app matched is asked about, on desktop and on the phone', () => {
  const d = decideLibraryPlay({
    sourceId: 'mock',
    animeId: 'a-title',
    lastEpisodeId: null,
    anilistId: 1234,
    knownEpisodeNumbers: [],
    status: 'plan_to_watch'
  });
  assert.equal(d.action, 'open-title', 'the not-started case is not the title page');
  assert.equal(d.hash, '#/title/1234', 'the title page is addressed by its AniList id (Step 1e)');
  assert.equal(d.hint, LIBRARY_PLAY_START_HINT, 'the question the user asked for is not asked');
  assert.ok(
    (d.startAt ?? []).indexOf(1) >= 0,
    'Episode 1 is not offered'
  );
  // The progress the app already has is offered as "continue from", never as
  // a number the user never watched.
  const withProgress = decideLibraryPlay({
    sourceId: 'mock',
    animeId: 'a-title',
    lastEpisodeId: null,
    anilistId: 1234,
    knownEpisodeNumbers: [2, 3],
    status: 'plan_to_watch'
  });
  assert.ok(
    (withProgress.startAt ?? []).indexOf(1) >= 0 &&
      (withProgress.startAt ?? []).indexOf(4) >= 0 &&
      (withProgress.startAt ?? []).indexOf(2) < 0 &&
      (withProgress.startAt ?? []).indexOf(3) < 0,
    'a row with progress offers nothing to continue from, or offers an episode already watched'
  );
});

test('a row with no title identity gets the stated worse answer, not silence', () => {
  const d = decideLibraryPlay({
    sourceId: 'mock',
    animeId: 'a-title',
    lastEpisodeId: null,
    anilistId: null,
    knownEpisodeNumbers: [],
    status: 'plan_to_watch'
  });
  assert.equal(d.action, 'open-detail', 'the fallback is the source-level page (Step 1d)');
  assert.equal(d.hash, '#/detail/mock/a-title', 'the fallback address');
  assert.ok(d.label.length > 0, 'the fallback control has no name');
});

test('one builder: no variant builds its own play control', () => {
  // The bug class: the copies. After the fix the renderer has exactly ONE
  // place that makes a play control, and no place that names it from whether
  // a last episode exists.
  const classNameSites = (LIBRARY_SRC.match(/'btn-primary lib-play/g) ?? []).length;
  assert.equal(classNameSites, 1, 'more than one place in the renderer makes a play control');
  assert.equal(
    (LIBRARY_SRC.match(/title\s*=\s*e\.lastEpisodeId/g) ?? []).length,
    0,
    'a control is still named from whether a last episode exists'
  );
  assert.ok(
    LIBRARY_SRC.includes('buildPlayControl(e,'),
    'the shared builder is not used by the variants at all'
  );
  const uses = (LIBRARY_SRC.match(/buildPlayControl\(/g) ?? []).length;
  assert.ok(
    uses >= 5,
    'a card variant still builds its own control: ' + uses + ' uses found (4 variants + 1 builder)'
  );
});

test('the phone sheet and the desktop control are one decision', () => {
  assert.ok(
    LIBRARY_SRC.includes('decideLibraryPlay({'),
    'the phone sheet decides for itself again'
  );
  const decisions = (LIBRARY_SRC.match(/decideLibraryPlay\(\{/g) ?? []).length;
  assert.ok(
    decisions >= 2,
    'the phone action sheet does not go through the decision: ' + decisions
  );
  assert.ok(
    LIBRARY_SRC.includes("'Start from an episode'"),
    'the phone never gained the capability the desktop gained'
  );
  // The control: the phone must not decide to do nothing when the desktop
  // would open the picker.
  assert.ok(
    !/label:\s*'Play',\s*onClick:\s*\(\)\s*=>\s*\{\s*\}/.test(LIBRARY_SRC),
    'a sheet entry does nothing'
  );
});
