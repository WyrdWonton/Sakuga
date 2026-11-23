#!/usr/bin/env node
/**
 * Recolor the fixed bitmap halves of the brand to a new accent.
 *
 * Why a script and not a hand edit: the bitmaps ARE the brand where an SVG
 * cannot be used — the launcher icon set (assets/logo/png, including the .ico)
 * and the installable-app icons (ui/public/icons). Both silently kept whatever
 * color the app shipped with when the default accent changed.
 * tests/brand-assets.test.ts fails if the bitmaps drift from ACCENT_DEFAULT,
 * so the recolor has to be repeatable and inspectable, not "someone repainted
 * the icons".
 *
 * The mark is not one flat colour: it is one hue at many shades over
 * transparent (measured on the pre-0.5.5 sets: every chromatic pixel of the
 * launcher PNGs — by tests/brand-assets.test.ts' own criterion, alpha >= 40
 * and saturation > 0.4 — sits within 2deg of one hue; the installable-app
 * icons are the same mark at the pre-0.5.2 red hue, which is why they were
 * still red while the rest of the app moved). So the honest recolor is a
 * HUE change: every brand pixel keeps its saturation and value and moves to
 * the new hue; neutral ink strokes and low-chroma edge blends keep their
 * bytes, and alpha is never touched.
 *
 * The source hue is measured per file, not passed in: that is what makes the
 * tool idempotent (a second run finds the target hue and moves nothing) and
 * what makes a file whose pixels are NOT one hue an error instead of a
 * quietly half-repainted icon.
 *
 * Usage: node scripts/recolor-logo.mjs <toHex>
 *   toHex = the new default accent. Rewrites the PNG sets in place and
 *   rebuilds sakuga-icon.ico from the regenerated PNGs (entries byte-identical
 *   to the files, per the test). Pure node (fs + zlib), no image library.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [toHex] = process.argv.slice(2);
if (!toHex) {
  console.error('usage: node scripts/recolor-logo.mjs <toHex>');
  process.exit(1);
}

// (dir, file name pattern, size) — the two bitmap sets the app paints with.
const TARGETS = [
  ...[16, 32, 48, 64, 128, 256, 512].map((s) => ({
    file: path.join('assets', 'logo', 'png', `sakuga-icon-${s}.png`),
    size: s
  })),
  ...[256, 512].map((s) => ({
    file: path.join('ui', 'public', 'icons', `sakuga-${s}.png`),
    size: s
  }))
];
const ICO_SIZES = [16, 32, 48, 64, 128, 256];

function parseHex(hex) {
  const t = hex.replace('#', '').toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(t)) throw new Error(`not a 6-digit hex: ${hex}`);
  return [parseInt(t.slice(0, 2), 16), parseInt(t.slice(2, 4), 16), parseInt(t.slice(4, 6), 16)];
}

function hsv(r, g, b) {
  const rr = r / 255, gg = g / 255, bb = b / 255;
  const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb), d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function hueOf(c) {
  return hsv(c[0], c[1], c[2]).h;
}

function toHsvRgb(targetHue, s, v) {
  const h = targetHue / 60; // hue slot position, 0..6
  const i = Math.floor(h) % 6;
  const f = h - Math.floor(h);
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  const seg = [[v, t, p], [q, v, p], [p, q, v], [p, v, t], [t, p, v], [v, p, q]][i];
  return [Math.round(seg[0] * 255), Math.round(seg[1] * 255), Math.round(seg[2] * 255)];
}

// --- PNG decode/encode (8-bit RGBA/RGB; the only shapes these assets use) ---

function decodePng(file) {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error(`${file} is not a PNG`);
  }
  let p = 8;
  let w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idat = [];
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
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`${file}: expected 8-bit RGBA (6) or RGB (2)`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const channels = colorType === 6 ? 4 : 3;
  const stride = w * channels;
  const out = Buffer.alloc(h * stride);
  const bpp = channels;
  const paeth = (a, b2, c) => {
    const q = a + b2 - c;
    const pa = Math.abs(q - a), pb = Math.abs(q - b2), pc = Math.abs(q - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b2 : c;
  };
  let rp = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[rp++];
    for (let x = 0; x < stride; x++) {
      const cur = raw[rp + x];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b2 = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let v;
      if (filter === 0) v = cur;
      else if (filter === 1) v = cur + a;
      else if (filter === 2) v = cur + b2;
      else if (filter === 3) v = cur + ((a + b2) >> 1);
      else v = cur + paeth(a, b2, c);
      out[y * stride + x] = v & 255;
    }
    rp += stride;
  }
  return { w, h, channels, pixels: out };
}

function encodePng(w, h, channels, pixels) {
  // Unfiltered rows (filter byte 0): small and trivially re-readable by
  // tests/brand-assets.test.ts's own decoder.
  const stride = w * channels;
  const raw = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 4 ? 6 : 2;
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4);
    const crcTable = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable.push(c);
    }
    let crc = 0xffffffff;
    const both = Buffer.concat([Buffer.from(type), body]);
    for (const byte of both) crc = (crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0;
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([head, body, tail]);
  };
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// --- the recolor: measure the file's brand hue, then move it ---

function recolor(file, size, targetHue) {
  const img = decodePng(file);
  if (img.w !== size || img.h !== size) throw new Error(`${file}: size mismatch`);
  const { channels, pixels } = img;
  // The brand pixels, by the test's own criterion — not a guess of mine.
  const brand = [];
  for (let i = 0; i < size * size; i++) {
    const o = i * channels;
    const r = pixels[o], g = pixels[o + 1], b = pixels[o + 2];
    const a = channels === 4 ? pixels[o + 3] : 255;
    if (a < 40) continue;
    const c = hsv(r, g, b);
    if (c.s <= 0.4) continue;
    brand.push({ i, o, c });
  }
  if (brand.length === 0) throw new Error(`${file}: no brand pixels found`);
  // The file must be ONE hue family (a mark at many shades), or a "hue move"
  // would repaint something that is not the brand.
  let votes = new Map();
  for (const p of brand) {
    const k = Math.round(((p.c.h - 2 + 540) % 360) - 180);
    votes.set(k, (votes.get(k) ?? 0) + 1);
  }
  const brandHue = Math.round(
    [...votes].reduce((a, b) => (b[1] > a[1] ? b : a))[0]
  );
  const offFamily = brand.filter((p) => Math.abs(((p.c.h - brandHue + 540) % 360) - 180) > 3);
  if (offFamily.length / brand.length > 0.05) {
    throw new Error(`${file}: ${offFamily.length}/${brand.length} brand pixels are not one hue family — not a single-hue mark`);
  }
  const shift = ((targetHue - brandHue + 360) % 360);
  if (Math.abs(((targetHue - brandHue + 540) % 360) - 180) <= 3) {
    // already this hue family (rounding of the 8-bit grid moves a hue by a
    // degree or two): a re-run of the tool must not chase those degrees
    return 0;
  }
  for (const p of brand) {
    const [nr, ng, nb] = toHsvRgb(targetHue, p.c.s, p.c.v);
    pixels[p.o] = nr;
    pixels[p.o + 1] = ng;
    pixels[p.o + 2] = nb;
  }
  fs.writeFileSync(file, encodePng(size, size, channels, pixels));
  // Self-check: read back what we wrote. An encoder bug must not ship as a
  // broken launcher icon.
  const back = decodePng(file);
  if (
    back.w !== size ||
    back.h !== size ||
    back.channels !== channels ||
    !back.pixels.equals(pixels)
  ) {
    throw new Error(`${file}: the PNG written does not decode back to the pixels we painted`);
  }
  console.log(`${size} ${file}: ${brand.length} brand pixels ${brandHue}deg -> ${Math.round(targetHue)}deg`);
  return brand.length;
}

const to = parseHex(toHex);
const targetHue = hueOf(to);
if (targetHue < 0) throw new Error('the target color is achromatic; there is no hue to move to');

let painted = 0;
for (const t of TARGETS) {
  painted += recolor(path.join(process.cwd(), t.file), t.size, targetHue);
}

// --- the ICO: the six PNG entries, byte-identical to the files ---

const dir = Buffer.alloc(6 + 16 * ICO_SIZES.length);
dir.writeUInt16LE(0, 0); // reserved
dir.writeUInt16LE(1, 2); // type: icon
dir.writeUInt16LE(ICO_SIZES.length, 4);
const entries = [];
let offset = dir.length;
for (let i = 0; i < ICO_SIZES.length; i++) {
  const size = ICO_SIZES[i];
  const png = fs.readFileSync(path.join(process.cwd(), 'assets', 'logo', 'png', `sakuga-icon-${size}.png`));
  const o = 6 + 16 * i;
  dir[o] = size === 256 ? 0 : size; // width byte (0 means 256)
  dir[o + 1] = size === 256 ? 0 : size;
  dir[o + 5] = 1; // planes
  dir[o + 7] = 0x20; // bits per pixel (32)
  dir.writeUInt32LE(png.length, o + 8);
  dir.writeUInt32LE(offset, o + 12);
  entries.push(png);
  offset += png.length;
}
fs.writeFileSync(path.join(process.cwd(), 'assets', 'logo', 'png', 'sakuga-icon.ico'), Buffer.concat([dir, ...entries]));
console.log(`ico: ${ICO_SIZES.join(', ')} entries, ${offset} bytes`);
console.log(`painted ${painted} brand pixels in total -> ${toHex}`);
