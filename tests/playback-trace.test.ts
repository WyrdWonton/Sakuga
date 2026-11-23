import test from 'node:test';
import assert from 'node:assert/strict';
import {
  startSession,
  addEvent,
  endSession,
  recentSessions,
  resetPlaybackTraces
} from '../ui/playback-trace';

type LogCall = [string, string, string, Record<string, unknown>?];
const sent: LogCall[] = [];
(globalThis as unknown as { window: unknown }).window = {
  sakuga: {
    log: (...args: LogCall) => sent.push(args)
  }
};

test('playback trace: session lifecycle and end send', () => {
  resetPlaybackTraces();
  sent.length = 0;
  const s = startSession('src', 'ani', 'ep1');
  assert.equal(s.ended, false);
  assert.deepEqual(s.events, [{ t: 0, kind: 'start' }]);
  assert.equal(s.serverId, null);
  assert.equal(s.streamType, null);
  assert.equal(recentSessions().length, 1);
  assert.equal(recentSessions()[0], s);

  addEvent(s, 'servers done', '3');
  addEvent(s, 'stream done');
  assert.equal(s.events.length, 3);
  assert.ok(s.events[1].t >= 0);
  assert.equal(s.events[1].kind, 'servers done');
  assert.equal(s.events[1].detail, '3');

  endSession(s, 'done');
  assert.equal(s.ended, true);
  assert.equal(s.events[s.events.length - 1].kind, 'end');
  assert.equal(s.events[s.events.length - 1].detail, 'done');
  assert.equal(sent.length, 1);
  const [level, comp, msg, fields] = sent[0];
  assert.equal(level, 'info');
  assert.equal(comp, 'playback');
  assert.match(msg, /ended/);
  assert.equal(fields?.session, s);

  // endSession is a no-op for an already ended session
  endSession(s, 'again');
  assert.equal(sent.length, 1);
  assert.equal(s.events.length, 4);
});

test('playback trace: events are capped at 500', () => {
  resetPlaybackTraces();
  sent.length = 0;
  const s = startSession('src', 'ani', 'ep2');
  for (let i = 0; i < 600; i++) addEvent(s, 'stall');
  assert.equal(s.events.length, 500);
  endSession(s);
  assert.equal(sent.length, 1);
});

test('playback trace: keeps the last 20 sessions and sends evicted ones', () => {
  resetPlaybackTraces();
  sent.length = 0;
  for (let i = 0; i < 25; i++) startSession('src', 'ani', `ep${i}`);
  const recent = recentSessions();
  assert.equal(recent.length, 20);
  assert.equal(recent[0].episodeId, 'ep5');
  assert.equal(recent[19].episodeId, 'ep24');
  // The 5 oldest sessions were unended -> evicted and forwarded.
  assert.equal(sent.length, 5);
  for (const [level, comp, msg, fields] of sent) {
    assert.equal(level, 'info');
    assert.equal(comp, 'playback');
    assert.match(msg, /session/);
    assert.equal((fields?.session as { ended: boolean }).ended, true);
  }
  resetPlaybackTraces();
});

test('playback trace: reset sends unended sessions and clears', () => {
  resetPlaybackTraces();
  sent.length = 0;
  const s1 = startSession('src', 'ani', 'a');
  startSession('src', 'ani', 'b');
  endSession(s1);
  assert.equal(sent.length, 1);
  resetPlaybackTraces();
  assert.equal(recentSessions().length, 0);
  assert.equal(sent.length, 2);
  // The still-open session 'b' was closed out on reset.
  const last = sent[1][3]?.session as { episodeId: string; ended: boolean };
  assert.equal(last.episodeId, 'b');
  assert.equal(last.ended, true);
  // A second reset with nothing open sends nothing.
  resetPlaybackTraces();
  assert.equal(sent.length, 2);
});
