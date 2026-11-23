import test from 'node:test';
import assert from 'node:assert/strict';
import {
  statusAfterEpisodeFinished,
  statusAfterPlaybackStart
} from '../shared/status-rules';

test('playback start moves plan_to_watch to watching, others unchanged', () => {
  assert.equal(statusAfterPlaybackStart('plan_to_watch'), 'watching');
  assert.equal(statusAfterPlaybackStart('watching'), 'watching');
  assert.equal(statusAfterPlaybackStart('completed'), 'completed');
  assert.equal(statusAfterPlaybackStart('on_hold'), 'on_hold');
  assert.equal(statusAfterPlaybackStart('dropped'), 'dropped');
});

test('finishing the last episode with a known total completes the show', () => {
  assert.equal(statusAfterEpisodeFinished('watching', 12, 12), 'completed');
  // not the last episode yet
  assert.equal(statusAfterEpisodeFinished('watching', 11, 12), 'watching');
  assert.equal(statusAfterEpisodeFinished('watching', 1, 13), 'watching');
  // finishing the same last episode again stays completed
  assert.equal(statusAfterEpisodeFinished('completed', 12, 12), 'completed');
});

test('unknown total never auto-completes', () => {
  assert.equal(statusAfterEpisodeFinished('watching', 999, null), 'watching');
});

test('dropped and on_hold are never auto-changed', () => {
  assert.equal(statusAfterEpisodeFinished('dropped', 12, 12), 'dropped');
  assert.equal(statusAfterEpisodeFinished('on_hold', 12, 12), 'on_hold');
  assert.equal(statusAfterPlaybackStart('dropped'), 'dropped');
  assert.equal(statusAfterPlaybackStart('on_hold'), 'on_hold');
});
