/**
 * Logo asset helpers.
 *
 * Assets live under assets/logo/: PNGs in the
 * default red for installers and the startup window icon, plus the SVG
 * marks that self-color with currentColor and are recolored at runtime
 * (shared/recolor.ts) before rasterization.
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export function logoDir(): string {
  return path.join(app.getAppPath(), 'assets', 'logo');
}

/** 256 px window icon path, or undefined when the asset is missing. */
export function windowIconPath(): string | undefined {
  const p = path.join(logoDir(), 'png', 'sakuga-icon-256.png');
  return fs.existsSync(p) ? p : undefined;
}

/** Raw SVG text for the recolor + rasterize pipeline; null on failure. */
export function readLogoSvg(file: string): string | null {
  try {
    return fs.readFileSync(path.join(logoDir(), file), 'utf8');
  } catch {
    return null;
  }
}
