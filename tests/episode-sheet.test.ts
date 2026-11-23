/** every exposure-sheet state that colours the digits also
 *  sets the fill they sit on, so no state inherits a colour meant for another
 *  background. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const css = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const bodyOf = (sel: string) => rules.filter((r) => r.sel.split(',').map((x) => x.trim()).includes(sel)).map((r) => r.body).join(';');

test('the selected cell is inked and its digits use the page colour', () => {
  assert.match(bodyOf('.ep-sheet .ep-cell.selected'), /background:\s*var\(--text\)/);
  assert.match(bodyOf('.ep-sheet .ep-cell.selected .ep-num'), /color:\s*var\(--bg\)/);
  assert.match(bodyOf('.ep-sheet .ep-cell.selected.done .ep-num'), /color:\s*var\(--bg\)/);
});

test('control: the inherited Details rule alone (bg digits, no fill) is what broke it', () => {
  // the Details list's chip rule sets a fill on .ep-num; the sheet removes it
  assert.match(bodyOf('.ep-sheet .ep-cell .ep-num'), /background:\s*none/);
  assert.match(bodyOf('.episode-btn.selected .ep-num'), /color:\s*var\(--bg\)/);
  // ...so the sheet MUST give the selected cell itself the inked fill
  assert.ok(!/background:\s*var\(--surface\)/.test(bodyOf('.ep-sheet .ep-cell.selected')));
});

test('done and current cells colour digits against their own fills', () => {
  assert.match(bodyOf('.ep-sheet .ep-cell.done'), /background:\s*var\(--cell-done\)/);
  assert.match(bodyOf('.ep-sheet .ep-cell.done .ep-num'), /color:\s*var\(--cell-done-text\)/);
});
