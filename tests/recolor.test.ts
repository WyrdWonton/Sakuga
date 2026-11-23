import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recolorSvg } from '../shared/recolor';

const SAMPLE =
  '<svg xmlns="http://www.w3.org/2000/svg"><g style="color:var(--accent, #e5233d)"><path stroke="currentColor"/></g></svg>';

test('recolorSvg: replaces the accent var with the given hex', () => {
  const out = recolorSvg(SAMPLE, '#00aa55');
  assert.ok(out.includes('color:#00aa55'));
  assert.ok(!out.includes('var('));
});

test('recolorSvg: tolerates extra whitespace inside var()', () => {
  const out = recolorSvg('<g style="color:var( --accent , #e5233d )"/>', '#123456');
  assert.ok(out.includes('color:#123456'));
});

test('recolorSvg: replaces every occurrence', () => {
  const two =
    '<i style="color:var(--accent, #e5233d)"></i><b style="color:var(--accent, #e5233d)"></b>';
  assert.equal((recolorSvg(two, '#112233').match(/#112233/g) ?? []).length, 2);
});

test('recolorSvg: leaves other variables untouched', () => {
  const other = '<g style="color:var(--accent-hover, #ff3b53); fill:currentColor"/>';
  assert.equal(recolorSvg(other, '#00aa55'), other);
});

test('recolorSvg: invalid color returns the input unchanged', () => {
  assert.equal(recolorSvg(SAMPLE, 'nope'), SAMPLE);
  assert.equal(recolorSvg(SAMPLE, '#zzz'), SAMPLE);
});
