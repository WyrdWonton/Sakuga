#!/usr/bin/env node
/**
 * Regenerate the fixed brand bitmaps from the SVG.
 *
 *   npx electron scripts/render-logo.mjs
 *
 * The launcher icon set (assets/logo/png/*.png + sakuga-icon.ico) and the
 * installable-app icons (ui/public/icons/*.png) cannot follow the accent at
 * runtime, so they are rasterized from assets/logo/sakuga-icon.svg (and the
 * small mark for 16/32 px) in the DEFAULT accent. Chromium's own SVG renderer
 * draws them (a hidden Electron window + canvas), so the bitmaps are the same
 * pixels the app paints. The .ico is six PNG entries whose payloads are the
 * PNG files byte-for-byte (tests/brand-assets.test.ts checks both).
 */
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { stampIcons } from './stamp-icons.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const LOGO = path.join(ROOT, 'assets', 'logo');
const PNG_DIR = path.join(LOGO, 'png');
const PWA_DIR = path.join(ROOT, 'ui', 'public', 'icons');

function svgFor(size) {
  const file = size <= 32 ? 'sakuga-mark-small.svg' : 'sakuga-icon.svg';
  return fs.readFileSync(path.join(LOGO, file), 'utf8');
}

function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...pngs.map((p) => p.data)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 600, height: 600, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<!doctype html><canvas id=c></canvas>');
  const render = async (size) => {
    const svg = svgFor(size);
    const url = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(${JSON.stringify(svg)});
      await img.decode();
      const c = document.getElementById('c');
      c.width = ${size}; c.height = ${size};
      const g = c.getContext('2d');
      g.clearRect(0, 0, ${size}, ${size});
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, ${size}, ${size});
      return c.toDataURL('image/png');
    })()`);
    return Buffer.from(url.split(',')[1], 'base64');
  };
  const sizes = [16, 32, 48, 64, 128, 256, 512];
  const out = {};
  for (const s of sizes) {
    out[s] = await render(s);
    fs.writeFileSync(path.join(PNG_DIR, `sakuga-icon-${s}.png`), out[s]);
  }
  fs.writeFileSync(
    path.join(PNG_DIR, 'sakuga-icon.ico'),
    ico([16, 32, 48, 64, 128, 256].map((size) => ({ size, data: out[size] })))
  );
  fs.mkdirSync(PWA_DIR, { recursive: true });
  fs.writeFileSync(path.join(PWA_DIR, 'sakuga-256.png'), out[256]);
  fs.writeFileSync(path.join(PWA_DIR, 'sakuga-512.png'), out[512]);
  // iOS's home-screen icon. iOS fills transparency with black
  // and wants 180 px, so this one is opaque: the mark at 72 % on the app's
  // dark window colour (WINDOW_BG.dark, the manifest's background_color).
  const touchSvg = fs.readFileSync(path.join(LOGO, 'sakuga-icon.svg'), 'utf8');
  const touch = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(${JSON.stringify(touchSvg)});
    await img.decode();
    const c = document.getElementById('c');
    c.width = 180; c.height = 180;
    const g = c.getContext('2d');
    g.fillStyle = '#151412';
    g.fillRect(0, 0, 180, 180);
    g.imageSmoothingQuality = 'high';
    const s = 180 * 0.72, o = (180 - s) / 2;
    g.drawImage(img, o, o, s, s);
    return c.toDataURL('image/png');
  })()`);
  fs.writeFileSync(path.join(PWA_DIR, 'apple-touch-icon.png'), Buffer.from(touch.split(',')[1], 'base64'));
  stampIcons();
  console.log('render-logo: wrote', sizes.map((s) => `${s}px`).join(' '), '+ ico + 3 app icons (stamped)');
  app.quit();
});
