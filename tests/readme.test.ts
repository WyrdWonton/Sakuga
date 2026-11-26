/** The project documentation: README as the landing page, the rest under docs/. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const README = read('README.md');
const DOCS = ['docs/install-windows.md', 'docs/install-linux.md', 'docs/devices.md', 'docs/building.md', 'docs/extensions.md', 'docs/extension-api.md', 'docs/guide.md'];

test('the README links every document, and every link points at a file that exists', () => {
  for (const d of DOCS) assert.ok(README.includes(`](${d})`), `README does not link ${d}`);
  for (const f of ['README.md', ...DOCS]) {
    const dir = path.dirname(path.join(ROOT, f));
    for (const m of read(f).matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
      const target = m[1];
      if (/^https?:|^mailto:/.test(target)) continue;
      assert.ok(fs.existsSync(path.resolve(dir, target)), `${f}: broken link ${target}`);
    }
  }
});

test('the README stays a landing page', () => {
  assert.ok(README.split('\n').length <= 80, `README is ${README.split('\n').length} lines`);
  for (const need of ['## Install', '## Documentation', '## License']) assert.ok(README.includes(need), `README lacks ${need}`);
});

test('no graphical emoji in the documentation', () => {
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  for (const f of ['README.md', ...DOCS]) {
    const hit = read(f).split('\n').findIndex((l) => emoji.test(l));
    assert.equal(hit, -1, `emoji in ${f} line ${hit + 1}`);
  }
});

test('the in-app guide is packaged and is what Help shows', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.build.files.includes('docs/guide.md'));
  assert.match(read('core/ipc.ts'), /'docs', 'guide\.md'/);
  for (const need of ['## Keyboard shortcuts', '## Troubleshooting', '## Data location', '## Downloads']) {
    assert.ok(read('docs/guide.md').includes(need), `guide lacks ${need}`);
  }
});
