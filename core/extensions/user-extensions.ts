/**
 * User-installed extensions.
 *
 * User extensions live ONLY inside the data directory:
 *   <dataDir>/extensions/<id>/index.js
 *   <dataDir>/user-extensions.json   (array of UserExtensionMeta)
 *
 * The app's own extensions/ folder is never written to. Ids must match
 * [a-z0-9_-]+ and must not collide with a bundled extension folder.
 * The install flow fetches a snapshot of a single index.js once
 * and hands it to installUserExtension(); this module only stores, records
 * and removes — it never touches the network and never re-fetches.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export interface UserExtensionMeta {
  id: string;
  name: string;
  version: string;
  /** The URL exactly as the user entered it. */
  sourceUrl: string;
  /** The final raw URL actually fetched (after conversion/redirects). */
  rawUrl: string;
  /** SHA-256 of the stored snapshot file. */
  sha256: string;
  /** Size in bytes of the stored snapshot file. */
  size: number;
  /** Unix ms when the snapshot was installed. */
  installedAt: number;
  /** 'manga' for a manga source (so a disabled one stays a manga one). */
  kind?: 'anime' | 'manga';
  /** index URL of the repository it was installed from (none = from a URL) */
  repo?: string;
}

export type UserExtensionResult =
  | { ok: true; meta: UserExtensionMeta }
  | { ok: false; message: string };

export function userExtensionsDir(dataDir: string): string {
  return path.join(dataDir, 'extensions');
}

export function userRegistryFile(dataDir: string): string {
  return path.join(dataDir, 'user-extensions.json');
}

export function isValidExtensionId(id: string): boolean {
  return /^[a-z0-9_-]+$/.test(id);
}

/** Bundled extension folder names (the app's own extensions/ dir). */
export function bundledFolderNames(extensionsRoot: string): Set<string> {
  const out = new Set<string>();
  if (!fs.existsSync(extensionsRoot)) return out;
  for (const d of fs.readdirSync(extensionsRoot, { withFileTypes: true })) {
    if (d.isDirectory()) out.add(d.name);
  }
  return out;
}

/**
 * Read <dataDir>/user-extensions.json. A missing or corrupt file yields []
 * so the app falls back to bundled-only instead of crashing.
 */
export function readUserRegistry(dataDir: string): UserExtensionMeta[] {
  const file = userRegistryFile(dataDir);
  if (!fs.existsSync(file)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (e) => e && typeof e.id === 'string' && isValidExtensionId(e.id)
      )
      .map((e) => ({
        id: String(e.id),
        name: String(e.name ?? e.id),
        version: String(e.version ?? ''),
        sourceUrl: String(e.sourceUrl ?? ''),
        rawUrl: String(e.rawUrl ?? ''),
        sha256: String(e.sha256 ?? ''),
        ...(e.kind === 'manga' ? { kind: 'manga' as const } : {}),
        ...(typeof e.repo === 'string' && e.repo ? { repo: e.repo } : {}),
        size: Number(e.size ?? 0),
        installedAt: Number(e.installedAt ?? 0)
      }));
  } catch {
    console.warn(
      '[sakuga] corrupt user-extensions.json, falling back to bundled only'
    );
    return [];
  }
}

function writeAtomic(file: string, text: string): void {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Persist the registry. Only ever writes inside the data directory. */
export function writeUserRegistry(
  dataDir: string,
  entries: UserExtensionMeta[]
): void {
  const file = userRegistryFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, JSON.stringify(entries, null, 2) + '\n');
}

/** Resolve <dataDir>/extensions/<id>; the id regex makes escapes impossible. */
function safeUserDir(dataDir: string, id: string): string {
  const base = path.resolve(dataDir, 'extensions');
  const target = path.resolve(base, id);
  if (path.relative(base, target) !== id) {
    throw new Error('Invalid extension id.');
  }
  return target;
}

/**
 * Store a fetched snapshot as <dataDir>/extensions/<id>/index.js and record
 * it in user-extensions.json. Reinstalling an id replaces the snapshot and
 * the recorded hash/size. Never writes outside the data directory, never
 * writes to the app's own extensions/ folder.
 */
export function installUserExtension(opts: {
  dataDir: string;
  extensionsRoot: string;
  id: string;
  name: string;
  version: string;
  sourceUrl: string;
  rawUrl: string;
  fileContents: string;
  kind?: 'anime' | 'manga';
  repo?: string;
}): UserExtensionResult {
  const {
    dataDir,
    extensionsRoot,
    id,
    name,
    version,
    sourceUrl,
    rawUrl,
    fileContents
  } = opts;
  if (!isValidExtensionId(id)) {
    return { ok: false, message: 'Invalid extension id.' };
  }
  if (bundledFolderNames(extensionsRoot).has(id)) {
    return {
      ok: false,
      message: 'An extension with this id is already bundled.'
    };
  }
  if (typeof fileContents !== 'string' || fileContents.length === 0) {
    return { ok: false, message: 'The extension file is empty.' };
  }
  const dir = safeUserDir(dataDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'index.js');
  fs.writeFileSync(file, fileContents);
  const sha256 = crypto
    .createHash('sha256')
    .update(fileContents, 'utf8')
    .digest('hex');
  const meta: UserExtensionMeta = {
    ...(opts.kind === 'manga' ? { kind: 'manga' as const } : {}),
    ...(opts.repo ? { repo: opts.repo } : {}),
    id,
    name,
    version,
    sourceUrl,
    rawUrl,
    sha256,
    size: Buffer.byteLength(fileContents, 'utf8'),
    installedAt: Date.now()
  };
  const entries = readUserRegistry(dataDir).filter((e) => e.id !== id);
  entries.push(meta);
  entries.sort((a, b) => a.id.localeCompare(b.id));
  writeUserRegistry(dataDir, entries);
  return { ok: true, meta };
}

/**
 * Remove a user-installed extension: delete <dataDir>/extensions/<id> and
 * its registry entry. Bundled extensions can never be removed this way.
 */
export function removeUserExtension(
  dataDir: string,
  id: string
): { ok: true } | { ok: false; message: string } {
  if (!isValidExtensionId(id)) {
    return { ok: false, message: 'Invalid extension id.' };
  }
  const entries = readUserRegistry(dataDir);
  if (!entries.some((e) => e.id === id)) {
    return {
      ok: false,
      message: 'Only user-installed extensions can be removed.'
    };
  }
  fs.rmSync(safeUserDir(dataDir, id), { recursive: true, force: true });
  writeUserRegistry(dataDir, entries.filter((e) => e.id !== id));
  return { ok: true };
}
