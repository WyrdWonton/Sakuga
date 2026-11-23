/**
 * "Add to Home Screen" on an iPhone showed the old logo.
 * The icon is opaque and 180 px, its URL changes with its content, iOS's root
 * aliases answer with it, and icons are never served from a day-long cache.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { RemoteServer, staticCacheControl, type RemoteServerDeps } from '../core/remote/server';
import type { Logger } from '../core/log/logger';

const ROOT = path.join(import.meta.dirname, '..');
const ICONS = path.join(ROOT, 'ui', 'public', 'icons');
const stamp = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 10);

/** Width, height, colour type and whether any pixel is not fully opaque. */
function pngInfo(file: string): { w: number; h: number; opaque: boolean } {
  const buf = fs.readFileSync(file);
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const colorType = buf[25];
  if (colorType !== 6) return { w, h, opaque: true }; // no alpha channel
  const idat: Buffer[] = [];
  for (let o = 8; o < buf.length; ) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString('ascii', o + 4, o + 8);
    if (type === 'IDAT') idat.push(buf.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * 4 + 1;
  // Filtered scanlines: alpha bytes of an opaque image unfilter to 255. With
  // filters other than None the raw byte is a delta, so unfilter properly.
  const prev = Buffer.alloc(w * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * stride];
    const line = Buffer.from(raw.subarray(y * stride + 1, y * stride + stride));
    for (let i = 0; i < line.length; i++) {
      const a = i >= 4 ? line[i - 4] : 0;
      const b = prev[i];
      const c = i >= 4 ? prev[i - 4] : 0;
      let add = 0;
      if (f === 1) add = a;
      else if (f === 2) add = b;
      else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = (line[i] + add) & 0xff;
    }
    for (let x = 0; x < w; x++) if (line[x * 4 + 3] !== 255) return { w, h, opaque: false };
    line.copy(prev);
  }
  return { w, h, opaque: true };
}

test('the touch icon is 180 x 180 and opaque (iOS fills transparency with black)', () => {
  const info = pngInfo(path.join(ICONS, 'apple-touch-icon.png'));
  assert.equal(info.w, 180);
  assert.equal(info.h, 180);
  assert.ok(info.opaque, 'every pixel opaque');
});

test('icon URLs carry the hash of the file they point at', () => {
  const html = fs.readFileSync(path.join(ROOT, 'ui', 'index.html'), 'utf8');
  const manifest = fs.readFileSync(path.join(ROOT, 'ui', 'public', 'manifest.webmanifest'), 'utf8');
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\.\/icons\/apple-touch-icon\.png\?v=[0-9a-f]{10}"/);
  const refs = [...(html + manifest).matchAll(/\.\/icons\/([a-z0-9-]+\.png)\?v=([0-9a-f]+)/g)];
  assert.ok(refs.length >= 3);
  for (const [, name, v] of refs) assert.equal(v, stamp(path.join(ICONS, name)), `${name} stamp is stale (run node scripts/stamp-icons.mjs)`);
});

test('the page, manifest and icons revalidate; hashed assets may be cached', () => {
  assert.equal(staticCacheControl('/index.html'), 'no-cache');
  assert.equal(staticCacheControl('/manifest.webmanifest'), 'no-cache');
  assert.equal(staticCacheControl('/icons/apple-touch-icon.png'), 'no-cache');
  assert.equal(staticCacheControl('/assets/index-abc.js'), 'public, max-age=86400');
});

test('the remote server answers iOS\'s root touch-icon paths and types the manifest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-touch-'));
  fs.mkdirSync(path.join(dir, 'icons'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  fs.copyFileSync(path.join(ICONS, 'apple-touch-icon.png'), path.join(dir, 'icons', 'apple-touch-icon.png'));
  fs.writeFileSync(path.join(dir, 'manifest.webmanifest'), '{}');
  const quiet = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;
  const deps: RemoteServerDeps = {
    rendererDir: dir,
    logger: quiet,
    settings: () => ({ remoteEnabled: true, remoteMode: 'local', remotePort: 0, remoteKeepAwake: false, remoteExtraHosts: [] }),
    appInfo: { name: 'Sakuga', version: '0.5.8' },
    handlers: () => new Map()
  } as RemoteServerDeps;
  const srv = new RemoteServer(deps);
  await srv.start(0);
  const get = (url: string) =>
    new Promise<{ status: number; type: string; cache: string; len: number }>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: srv.currentStatus.port, path: url }, (res) => {
          let len = 0;
          res.on('data', (c) => (len += c.length));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), cache: String(res.headers['cache-control']), len })
          );
        })
        .on('error', reject);
    });
  try {
    const size = fs.statSync(path.join(ICONS, 'apple-touch-icon.png')).size;
    for (const p of ['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/icons/apple-touch-icon.png?v=1']) {
      const r = await get(p);
      assert.equal(r.status, 200, p);
      assert.equal(r.type, 'image/png', p);
      assert.equal(r.cache, 'no-cache', p);
      assert.equal(r.len, size, p);
    }
    const m = await get('/manifest.webmanifest');
    assert.match(m.type, /^application\/manifest\+json/);
  } finally {
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
