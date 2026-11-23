/**
 * extension enable/disable state.
 *
 * extensions/registry.json holds the SHIPPED DEFAULTS and is read-only at
 * runtime (the app never writes it). The user's choices live in the data
 * directory as <dataDir>/extension-state.json: { folder: enabled }.
 * Effective state = override when present, otherwise the shipped default.
 * Every reader/writer of extension enable state routes through this module.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { RegistryEntry } from '../../shared/extension-api';

function readAll(file: string): RegistryEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(raw.extensions) ? raw.extensions : [];
  } catch {
    return [];
  }
}

/** Shipped defaults from extensions/registry.json (read-only). */
export function listRegistry(file: string): RegistryEntry[] {
  return readAll(file);
}

/** Location of the user overrides inside the data directory. */
export function stateFile(dataDir: string): string {
  return path.join(dataDir, 'extension-state.json');
}

/**
 * User overrides { folder: enabled }. A missing or corrupt file yields {}
 * so the app falls back to shipped defaults instead of crashing.
 */
export function readOverrides(dataDir: string): Record<string, boolean> {
  const file = stateFile(dataDir);
  if (!fs.existsSync(file)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'boolean') out[k] = v;
    }
    return out;
  } catch {
    console.warn(
      '[sakuga] corrupt extension-state.json, falling back to shipped defaults'
    );
    return {};
  }
}

/** Persist a user choice. Only ever writes inside the data directory. */
export function setExtensionEnabled(
  dataDir: string,
  folder: string,
  enabled: boolean
): void {
  const file = stateFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cur = readOverrides(dataDir);
  cur[folder] = enabled;
  fs.writeFileSync(file, JSON.stringify(cur, null, 2));
}

/** Effective state: the override wins, else the shipped default. */
export function effectiveEnabled(
  dataDir: string,
  folder: string,
  defaultEnabled: boolean
): boolean {
  const o = readOverrides(dataDir)[folder];
  return o === undefined ? defaultEnabled : o;
}
