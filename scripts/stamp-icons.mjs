#!/usr/bin/env node
/**
 * give the installable-app icons content-hashed URLs.
 *
 *   node scripts/stamp-icons.mjs        (scripts/render-logo.mjs runs it too)
 *
 * Phones keep a home-screen icon they fetched once, keyed by URL, so a logo
 * change under the same file name never reaches them. This writes
 * `?v=<first 10 hex of sha256>` onto every icon URL in ui/index.html and
 * ui/public/manifest.webmanifest. tests/touch-icon.test.ts checks the stamps
 * match the files.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ICONS = path.join(ROOT, 'ui', 'public', 'icons');

export function iconStamp(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
}

export function stampIcons() {
  const stamp = (text) =>
    text.replace(/(\.\/icons\/)([a-z0-9-]+\.png)(\?v=[0-9a-f]+)?/g, (_m, dir, name) => {
      const file = path.join(ICONS, name);
      return fs.existsSync(file) ? `${dir}${name}?v=${iconStamp(file)}` : `${dir}${name}`;
    });
  for (const rel of ['ui/index.html', 'ui/public/manifest.webmanifest']) {
    const p = path.join(ROOT, rel);
    fs.writeFileSync(p, stamp(fs.readFileSync(p, 'utf8')));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  stampIcons();
  console.log('stamp-icons: icon URLs stamped');
}
