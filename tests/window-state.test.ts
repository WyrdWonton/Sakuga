/**
 * Window state persistence. Offline: temp files only.
 */
import assert from 'node:assert';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  boundsOnDisplay,
  loadWindowState,
  saveWindowState,
  validateState,
  type WindowState
} from '../core/window-state';

function tmpfile(): string {
  return fs
    .mkdtempSync(path.join(os.tmpdir(), 'sakuga-winstate-'))
    .replace(/\/$/, '') + '/state.json';
}

const state: WindowState = {
  bounds: { x: 120, y: 80, width: 1366, height: 768 },
  maximized: false
};

test('saves and loads a window state round-trip', () => {
  const file = tmpfile();
  saveWindowState(file, state);
  const loaded = loadWindowState(file);
  assert.deepEqual(loaded, state);
});

test('load returns null for missing, corrupt, or invalid files', () => {
  assert.equal(loadWindowState(tmpfile()), null);
  const file = tmpfile();
  fs.writeFileSync(file, 'not json');
  assert.equal(loadWindowState(file), null);
  fs.writeFileSync(file, JSON.stringify({ bounds: 'nope' }));
  assert.equal(loadWindowState(file), null);
  fs.writeFileSync(
    file,
    JSON.stringify({ bounds: { x: 0, y: 0, width: 10, height: 800 }, maximized: true })
  );
  assert.equal(loadWindowState(file), null, 'too-small width rejected');
  fs.writeFileSync(
    file,
    JSON.stringify({ bounds: { x: '0', y: 0, width: 400, height: 300 }, maximized: true })
  );
  assert.equal(loadWindowState(file), null, 'non-number x rejected');
});

test('validateState rounds coordinates and coerces maximized', () => {
  const ok = validateState({
    bounds: { x: 10.6, y: -10.2, width: 400, height: 300 },
    maximized: 'yes'
  });
  assert.deepEqual(ok, {
    bounds: { x: 11, y: -10, width: 400, height: 300 },
    maximized: false
  });
  assert.equal(validateState(null), null);
  assert.equal(validateState(42), null);
  assert.deepEqual(
    validateState({ bounds: { x: 0, y: 0, width: 400, height: 300 } }),
    { bounds: { x: 0, y: 0, width: 400, height: 300 }, maximized: false }
  );
});

test('boundsOnDisplay: fully inside, mostly off, and edge overlap', () => {
  const disp = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.equal(boundsOnDisplay({ x: 100, y: 100, width: 800, height: 600 }, [disp]), true);
  // 75%+ of the window is off the right edge -> only a sliver visible.
  assert.equal(boundsOnDisplay({ x: 1800, y: 100, width: 800, height: 600 }, [disp]), false);
  // Exactly 25% visible (480 of 1920 wide window on the edge) -> accepted.
  assert.equal(boundsOnDisplay({ x: 1440, y: 100, width: 1920, height: 600 }, [disp]), true);
  // Negative coordinates: window ending at x=0 has zero overlap.
  assert.equal(boundsOnDisplay({ x: -800, y: 0, width: 800, height: 600 }, [disp]), false);
});

test('boundsOnDisplay: multi-monitor and empty list', () => {
  const a = { x: 0, y: 0, width: 1920, height: 1080 };
  const b = { x: 1920, y: 0, width: 1920, height: 1080 };
  assert.equal(
    boundsOnDisplay({ x: 2400, y: 200, width: 800, height: 600 }, [a, b]),
    true,
    'window on the second display'
  );
  assert.equal(
    boundsOnDisplay({ x: 2400, y: 200, width: 800, height: 600 }, [a]),
    false,
    'same window with only the first display'
  );
  assert.equal(
    boundsOnDisplay({ x: 100, y: 100, width: 800, height: 600 }, []),
    false,
    'no displays means not on a display'
  );
});
