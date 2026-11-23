/**
 * Placeholder tray icon: an accent-colored rounded square
 * rendered to a PNG buffer in code. No binary icon files are committed;
 * the user will supply a real icon later.
 *
 * Pure module (node:zlib only — no Electron, no DOM): testable offline.
 */
import zlib from 'node:zlib';
import { sanitizeAccentColor } from '../shared/accent';

export type Rgb = [number, number, number];

const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function be32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([be32(data.length), typeBuf, data, crc]);
}

/**
 * Rasterize a rounded square (1 px anti-aliased edge via a signed
 * distance field) and encode it as a 32-bit RGBA PNG.
 */
export function roundedSquarePng(size: number, color: Rgb, radius?: number): Buffer {
  const s = Math.max(1, Math.floor(size));
  const r = radius === undefined ? s * 0.22 : Math.max(0, radius);
  const stride = s * 4 + 1; // per-row filter byte + RGBA pixels
  const raw = Buffer.alloc(s * stride);
  const cx = (s - 1) / 2;
  const inset = s / 2 - 0.5;
  for (let y = 0; y < s; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // PNG filter: none
    for (let x = 0; x < s; x++) {
      const qx = Math.abs(x - cx) - (inset - r);
      const qy = Math.abs(y - cx) - (inset - r);
      const dist =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
        Math.min(Math.max(qx, qy), 0) -
        r;
      const a = Math.max(0, Math.min(1, 0.5 - dist));
      const o = rowStart + 1 + x * 4;
      raw[o] = color[0];
      raw[o + 1] = color[1];
      raw[o + 2] = color[2];
      raw[o + 3] = Math.round(a * 255);
    }
  }
  const ihdr = Buffer.concat([
    be32(s),
    be32(s),
    Buffer.from([8, 6, 0, 0, 0]) // 8-bit RGBA, no compression/filter/interlace
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * The tray PNG for the given accent hex ('#rrggbb' or null = default red).
 */
export function trayIconPng(accentHex: string | null): Buffer {
  const hex = sanitizeAccentColor(accentHex ?? '');
  const rgb: Rgb = hex
    ? [
        parseInt(hex.slice(1, 3), 16),
        parseInt(hex.slice(3, 5), 16),
        parseInt(hex.slice(5, 7), 16)
      ]
    : [0xe5, 0x23, 0x3d]; // ACCENT_DEFAULT fallback
  return roundedSquarePng(16, rgb);
}
