/**
 * Step 15g: tray menu ordering, the in-code placeholder icon (a PNG
 * generated without any binary assets), and per-OS tray hints.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { trayMenu } from '../shared/tray';
import { roundedSquarePng, trayIconPng } from '../core/tray-icon';
import { traySupportHint } from '../core/platform';

/** Minimal RGBA PNG decoder (unfilter + pixel extraction) for tests. */
function decodeRgba(png: Buffer): { w: number; h: number; pixels: Buffer } {
  assert.deepEqual([...png.subarray(0, 8)], [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
  ]);
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('ascii', off + 4, off + 8);
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, 'bit depth 8');
      assert.equal(data[9], 6, 'color type RGBA');
    }
    if (type === 'IDAT') idat.push(Buffer.from(data));
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4 + 1;
  assert.equal(raw.length, height * stride);
  const pixels = Buffer.alloc(height * width * 4);
  let prev = Buffer.alloc(width * 4);
  for (let y = 0; y < height; y++) {
    const f = raw[y * stride];
    const line = raw.subarray(y * stride + 1, y * stride + 1 + width * 4);
    const cur = Buffer.alloc(width * 4);
    for (let x = 0; x < width * 4; x++) {
      const a = x >= 4 ? cur[x - 4] : 0;
      const b = y > 0 ? prev[x] : 0;
      const c = x >= 4 && y > 0 ? prev[x - 4] : 0;
      let v = line[x];
      switch (f) {
        case 0:
          break;
        case 1:
          v = (v + a) & 0xff;
          break;
        case 2:
          v = (v + b) & 0xff;
          break;
        case 3:
          v = (v + ((a + b) >> 1)) & 0xff;
          break;
        default: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          v = (v + pr) & 0xff;
        }
      }
      cur[x] = v;
    }
    cur.copy(pixels, y * width * 4);
    prev = cur;
  }
  return { w: width, h: height, pixels };
}

test('trayMenu puts Continue watching on top when available', () => {
  assert.deepEqual(
    trayMenu(true, false).map((e) => e.id),
    ['continue', 'open', 'remote', 'copy-address', 'separator', 'quit']
  );
  assert.equal(trayMenu(true, false)[0].label, 'Continue watching');
  assert.equal(trayMenu(true, false)[1].label, 'Open Sakuga');
  assert.equal(trayMenu(true, false)[5].label, 'Quit');
});

test('trayMenu omits Continue watching when nothing is watching', () => {
  assert.deepEqual(
    trayMenu(false, false).map((e) => e.id),
    ['open', 'remote', 'copy-address', 'separator', 'quit']
  );
});

test('trayMenu remote items reflect the enabled state', () => {
  const off = trayMenu(false, false);
  const on = trayMenu(false, true);
  const remoteOff = off.find((e) => e.id === 'remote');
  const remoteOn = on.find((e) => e.id === 'remote');
  assert.equal(remoteOff?.label, 'Remote access: Off');
  assert.equal(remoteOn?.label, 'Remote access: On');
  const copy = off.find((e) => e.id === 'copy-address');
  assert.equal(copy?.label, 'Copy phone address');
});

test('roundedSquarePng is a valid RGBA PNG of the requested size', () => {
  const png = roundedSquarePng(16, [229, 35, 61]);
  const { w, h, pixels } = decodeRgba(png);
  assert.equal(w, 16);
  assert.equal(h, 16);
  assert.equal(pixels.length, 16 * 16 * 4);
});

test('roundedSquarePng paints a filled rounded square in the given color', () => {
  const color: [number, number, number] = [229, 35, 61];
  const { w, pixels } = decodeRgba(roundedSquarePng(16, color));
  const px = (x: number, y: number): [number, number, number, number] => {
    const o = (y * w + x) * 4;
    return [pixels[o], pixels[o + 1], pixels[o + 2], pixels[o + 3]];
  };
  assert.deepEqual(px(8, 8), [...color, 255], 'center is full color');
  assert.equal(px(0, 0)[3], 0, 'exact corner is transparent');
  assert.equal(px(7, 1)[3], 255, '1px inside the top edge is opaque');
  assert.equal(px(7, 8)[3], 255, 'left middle is opaque');
});

test('trayIconPng uses the accent color, falling back for bad input', () => {
  for (const arg of [null, '', 'nope', '#e5233d']) {
    const { w, pixels } = decodeRgba(trayIconPng(arg));
    const o = (8 * w + 8) * 4;
    assert.deepEqual(
      [pixels[o], pixels[o + 1], pixels[o + 2]],
      [229, 35, 61],
      `center color for ${String(arg)}`
    );
    assert.equal(pixels[o + 3], 255);
  }
});

test('traySupportHint covers every platform', () => {
  for (const p of ['linux', 'darwin', 'win32'] as const) {
    assert.ok(traySupportHint(p).length > 0, p);
  }
  assert.notEqual(traySupportHint('linux'), traySupportHint('win32'));
});
