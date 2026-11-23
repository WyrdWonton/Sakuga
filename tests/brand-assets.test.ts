/**
 * Brand asset guard.
 *
 * The SVGs color themselves with `var(--accent, <fallback>)`, so they follow the
 * accent at runtime. The PNG/ICO set is a fixed bitmap and cannot: it silently kept
 * the pre-0.5.2 red after the default accent changed. These tests make that drift
 * impossible to repeat. Pure file/byte checks — no DOM, offline, fast.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { ACCENT_DEFAULT } from '../shared/accent';

const ROOT = path.join(__dirname, '..');
// SAKUGA_LOGO_DIR lets the mutation control point at another copy of the logo
// asset set (e.g. the pre-recolor files extracted from git) without touching
// the tree; SAKUGA_PWA_ICON_DIR does the same for the installable-app icons.
const LOGO = process.env.SAKUGA_LOGO_DIR
  ? path.resolve(process.env.SAKUGA_LOGO_DIR)
  : path.join(ROOT, 'assets', 'logo');
const PWA = process.env.SAKUGA_PWA_ICON_DIR
  ? path.resolve(process.env.SAKUGA_PWA_ICON_DIR)
  : path.join(ROOT, 'ui', 'public', 'icons');

// --- helpers ------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  assert.ok(m, `not a 6-digit hex color: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHue(r: number, g: number, b: number): number {
  const rr = r / 255, gg = g / 255, bb = b / 255;
  const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb), d = max - min;
  if (d === 0) return -1;
  let h: number;
  if (max === rr) h = ((gg - bb) / d) % 6;
  else if (max === gg) h = (bb - rr) / d + 2;
  else h = (rr - gg) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

function saturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

/** Minimal PNG reader for the 8-bit RGBA/RGB files in assets/logo/png. */
function readPng(file: string): { w: number; h: number; rgba: Buffer } {
  const buf = fs.readFileSync(file);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file} is not a PNG`);
  let p = 8, w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idat: Buffer[] = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.subarray(p + 4, p + 8).toString('ascii');
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  assert.equal(bitDepth, 8, `${file}: only 8-bit PNGs are checked here`);
  assert.ok(colorType === 6 || colorType === 2, `${file}: expected RGBA (6) or RGB (2), got ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const channels = colorType === 6 ? 4 : 3;
  const stride = w * channels;
  const out = Buffer.alloc(h * stride);
  const bpp = channels;
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  let rp = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[rp++];
    for (let x = 0; x < stride; x++) {
      const cur = raw[rp + x];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let v: number;
      if (filter === 0) v = cur;
      else if (filter === 1) v = cur + a;
      else if (filter === 2) v = cur + b;
      else if (filter === 3) v = cur + ((a + b) >> 1);
      else v = cur + paeth(a, b, c);
      out[y * stride + x] = v & 255;
    }
    rp += stride;
  }
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = out[i * channels];
    rgba[i * 4 + 1] = out[i * channels + 1];
    rgba[i * 4 + 2] = out[i * channels + 2];
    rgba[i * 4 + 3] = channels === 6 ? out[i * channels + 3] : 255;
  }
  return { w, h, rgba };
}

/** Read the ICO directory: index of { size, payload } with the PNG bytes verified. */
function readIco(file: string) {
  const buf = fs.readFileSync(file);
  const { reserved, type, count } = {
    reserved: buf.readUInt16LE(0),
    type: buf.readUInt16LE(2),
    count: buf.readUInt16LE(4),
  };
  assert.equal(reserved, 0, 'ICO reserved field');
  assert.equal(type, 1, 'ICO type must be 1 (icon)');
  const out: { w: number; h: number; planes: number; bpp: number; payload: Buffer }[] = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + 16 * i;
    const w = buf[o] === 0 ? 256 : buf[o];
    const h = buf[o + 1] === 0 ? 256 : buf[o + 1];
    const planes = buf.readUInt16LE(o + 4);
    const bpp = buf.readUInt16LE(o + 6);
    const size = buf.readUInt32LE(o + 8);
    const offset = buf.readUInt32LE(o + 12);
    assert.ok(offset + size <= buf.length, 'ICO entry runs past EOF');
    out.push({ w, h, planes, bpp, payload: buf.subarray(offset, offset + size) });
  }
  return out;
}

// --- the SVGs follow the accent: their fallback must BE the default accent ----

test('logo SVGs carry the current default accent as their var() fallback', () => {
  for (const f of ['sakuga-icon.svg', 'sakuga-mark.svg', 'sakuga-mark-small.svg']) {
    const src = fs.readFileSync(path.join(LOGO, f), 'utf8');
    const m = src.match(/var\(\s*--accent\s*,\s*(#[0-9a-fA-F]{6})\s*\)/g) ?? [];
    assert.ok(m.length > 0, `${f} has no var(--accent, #rrggbb) fallback`);
    for (const chunk of m) {
      const hex = /#[0-9a-fA-F]{6}/.exec(chunk)![0].toLowerCase();
      assert.equal(hex, ACCENT_DEFAULT.toLowerCase(), `${f} fallback ${hex} != ACCENT_DEFAULT`);
    }
  }
});

// --- the fixed rasters match the default accent ---------------------------

/**
 * A fixed bitmap is painted in the default accent when its chromatic pixels
 * are the accent's hue (the mark is one hue at many shades over transparent,
 * so hue is the invariant; lightness/shading is the mark's own design).
 * The chromatic criterion is the same one both callers use: alpha >= 40 and
 * saturation > 0.4. Shared by the launcher set and the installable-app icons
 * so the two cannot be guarded by two subtly different rules.
 */
function paintedInAccent(file: string, size: number): void {
  const [ar, ag, ab] = hexToRgb(ACCENT_DEFAULT);
  const wantHue = rgbToHue(ar, ag, ab);
  assert.ok(wantHue >= 0, 'the default accent must be chromatic');
  const { w, rgba } = readPng(file);
  assert.equal(w, size);
  const hues = new Map<number, number>();
  let chromatic = 0;
  for (let i = 0; i < w * w; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    if (a < 40 || saturation(r, g, b) <= 0.4) continue;
    const h = rgbToHue(r, g, b);
    if (h < 0) continue;
    chromatic++;
    const key = Math.round(((h - wantHue + 540) % 360) - 180);
    hues.set(key, (hues.get(key) ?? 0) + 1);
  }
  // the play-triangle mark (no background) is back, so the floor
  // returns to the pre-0.5.6 value; the hue rule below is the real guard.
  assert.ok(chromatic > (w * w) / 8, `${file}: too few painted pixels (${chromatic} of ${w * w})`);
  const nearest = [...hues.entries()]
    .filter(([dh]) => Math.abs(dh) <= 6)
    .reduce((s, [, n]) => s + n, 0);
  assert.ok(
    nearest / chromatic > 0.9,
    `${file}: only ${nearest}/${chromatic} chromatic pixels sit within 6deg of the default accent`
  );
}

test('launcher PNGs are painted in the default accent, not an old brand color', () => {
  for (const size of [16, 32, 48, 64, 128, 256, 512]) {
    paintedInAccent(path.join(LOGO, 'png', `sakuga-icon-${size}.png`), size);
  }
});

test('the installable-app icons follow the default accent too', () => {
  // These are a second copy of the same mark (ui/public/manifest.webmanifest
  // points at them). Before the fix they were never touched by any guard, and
  // they had drifted twice over: they are still painted in the pre-0.5.2 red
  // while the rest of the app moved on. The control proves it: pointing
  // SAKUGA_PWA_ICON_DIR at the pre-recolor files extracted from git fails.
  for (const size of [256, 512]) {
    paintedInAccent(path.join(PWA, `sakuga-${size}.png`), size);
  }
  // the manifest really does point at these files
  const manifest = fs.readFileSync(path.join(ROOT, 'ui', 'public', 'manifest.webmanifest'), 'utf8');
  for (const size of [256, 512]) {
    assert.match(manifest, new RegExp(`sakuga-${size}\\.png`), 'the manifest must reference the icon it ships');
  }
});

test('the ICO is six PNG entries and each payload is the matching PNG file', () => {
  const entries = readIco(path.join(LOGO, 'png', 'sakuga-icon.ico'));
  assert.equal(entries.length, 6);
  assert.deepEqual(entries.map((e) => e.w), [16, 32, 48, 64, 128, 256]);
  for (const e of entries) {
    assert.equal(e.payload.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${e.w}px entry is not a PNG`);
    const file = fs.readFileSync(path.join(LOGO, 'png', `sakuga-icon-${e.w}.png`));
    assert.ok(e.payload.equals(file), `${e.w}px ICO entry is not byte-identical to sakuga-icon-${e.w}.png`);
  }
});

test('the window icon file main.ts asks for exists', () => {
  const main = fs.readFileSync(path.join(ROOT, 'core', 'main.ts'), 'utf8');
  assert.match(main, /windowIconPath|readLogoSvg|sakuga-icon-\d+\.png/, 'main.ts should reference a PNG icon');
  assert.ok(fs.existsSync(path.join(LOGO, 'png', 'sakuga-icon-256.png')));
});

test('the marks have no background shape (they read on any colour)', () => {
  for (const f of ['sakuga-icon.svg', 'sakuga-mark.svg', 'sakuga-mark-small.svg']) {
    const src = fs.readFileSync(path.join(LOGO, f), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    assert.ok(!/<rect\b|<circle\b|<ellipse\b|<mask\b/.test(src), `${f} draws a background or decoration shape`);
    assert.ok(!/#[0-9a-f]{6}(?![^"]*var\()/i.test(src.replace(/var\(--accent,\s*#[0-9a-f]{6}\)/gi, '')), `${f} paints a fixed colour besides the accent fallback`);
  }
});
