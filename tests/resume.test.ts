/**
 * Tests for the pure resume decision.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  decideResume,
  RESUME_MIN_SECONDS,
  RESUME_MAX_FRACTION
} from '../shared/resume';

test('no saved position or no duration means nothing to resume', () => {
  assert.equal(decideResume(0, 1200, false), 'none');
  assert.equal(decideResume(120, 0, false), 'none');
  assert.equal(decideResume(-5, 1200, false), 'none');
  assert.equal(decideResume(NaN, 1200, false), 'none');
});

test('positions at or under 30 s start over without a prompt', () => {
  assert.equal(decideResume(RESUME_MIN_SECONDS, 1200, false), 'start-over');
  assert.equal(decideResume(1, 1200, false), 'start-over');
});

test('positions at or over 95% of the duration start over', () => {
  const d = 1200;
  assert.equal(decideResume(d * RESUME_MAX_FRACTION, d, false), 'start-over');
  assert.equal(decideResume(d * 0.99, d, false), 'start-over');
});

test('middle positions prompt when asking is enabled (default)', () => {
  assert.equal(decideResume(301, 1200, false), 'prompt');
  assert.equal(decideResume(600, 1200, false), 'prompt');
  assert.equal(decideResume(1200 * 0.94, 1200, false), 'prompt');
});

test('alwaysResume skips the prompt and seeks silently', () => {
  assert.equal(decideResume(301, 1200, true), 'resume');
  assert.equal(decideResume(600, 1200, true), 'resume');
});

test('alwaysResume never overrides start-over cases', () => {
  assert.equal(decideResume(10, 1200, true), 'start-over');
  assert.equal(decideResume(1200 * 0.96, 1200, true), 'start-over');
});

// ---- a saved timestamp when the playback cannot seek ----
import {
  unmeasurableResumeOffer,
  clockWords,
  leftEpisodeWords
} from '../shared/resume';

test('a saved timestamp is offered to be SAID, not applied, when the player cannot seek', () => {
  // The rule: an embed has no position to seek to. The entry still holds the
  // position (that is what "leaves an episode midway" saves), and the app
  // must speak about it rather than restart silently.
  const offer = unmeasurableResumeOffer(300);
  assert.ok(offer.worthSaying, 'a saved 5:00 is worth saying');
  assert.equal(offer.positionSeconds, 300, 'the words name the saved position');
  const words = leftEpisodeWords('Frieren', 12, offer.positionSeconds);
  assert.ok(words.includes('was left at 5:00'), 'the statement names the timestamp');
  assert.ok(
    words.includes('cannot resume inside episode 12'),
    'and says why this player starts from the beginning instead'
  );
  // The control: a position at or below the "just started" floor is not
  // mentioned — a rule that always spoke would fail here.
  assert.equal(
    unmeasurableResumeOffer(RESUME_MIN_SECONDS).worthSaying,
    false,
    'a position at the floor is "just started", nothing to say'
  );
  assert.equal(
    unmeasurableResumeOffer(0).worthSaying,
    false,
    'nothing saved is nothing to say'
  );
  // The control: an entry with no recorded episode number still says the
  // title was left, without inventing an episode number.
  const noNumber = leftEpisodeWords('Frieren', null, 120);
  assert.ok(noNumber.includes('was left at 2:00'), 'the timestamp is still stated');
  assert.ok(
    !noNumber.includes('episode'),
    'and no episode number is invented for an entry that has none'
  );
  // The control: a clock that cannot count is not a clock.
  assert.equal(clockWords(0), '0:00', 'the mm:ss floor');
  assert.equal(clockWords(65), '1:05', 'and the padding that keeps it readable');
});
