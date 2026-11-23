/**
 * Extension loader.
 *
 * Discovers extension folders under <root>/extensions, merges them with the
 * shipped extensions/registry.json defaults (read-only at runtime)
 * and the user's data-dir overrides, loads each effectively enabled
 * extension with require(), validates the extension API shape, and wraps
 * every call so extensions can never crash the app: any throw or timeout
 * becomes a Result error object.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  type AnimeDetails,
  type AnimeEntry,
  type AnimeExtension,
  type Episode,
  type ExtensionError,
  type ExtensionMetadata,
  type MediaHeaderRule,
  type RegistryEntry,
  type Result,
  type Server,
  type Stream
} from '../../shared/extension-api';
import { isExtensionError } from '../../shared/extension-api';
import {
  MANGA_REQUIRED_METHODS,
  type MangaChapter,
  type MangaDetails,
  type MangaEntry,
  type MangaExtensionModule,
  type MangaMetadata,
  type MangaPages,
  type MangaPrefs
} from '../../shared/manga-api';
import { readOverrides } from './registry';
import { readUserRegistry } from './user-extensions';
import { recordExtensionCall } from './stats';
import { summarizeArgs } from '../log/ipc-log';
import type { Logger } from '../log/logger';

export interface LoadedExtension {
  /** Folder name under extensions/ — the key used in registry.json. */
  folder?: string;
  metadata: ExtensionMetadata;
  /** Safe wrappers: never reject, always resolve to Result<T>. */
  search(query: string, page: number): Promise<Result<AnimeEntry[]>>;
  getDetails(id: string): Promise<Result<AnimeDetails>>;
  getEpisodes(id: string): Promise<Result<Episode[]>>;
  getServers(episodeId: string): Promise<Result<Server[]>>;
  getStream(serverId: string): Promise<Result<Stream>>;
  /** OPTIONAL — present only when the extension defines getLatest().
   *  Absent (undefined) extensions are skipped in the Browse latest rows. */
  getLatest?: (page: number) => Promise<Result<AnimeEntry[]>>;
  /** OPTIONAL — present only when the extension defines mediaHeaders()
 *. Read once per extension set by the rule cache in
   *  core/extensions/media-header-rules.ts, never per request. */
  mediaHeaders?: () => Promise<Result<MediaHeaderRule[]>>;
}

/** a loaded manga source (kept apart from anime sources). */
export interface LoadedMangaExtension {
  folder?: string;
  metadata: MangaMetadata;
  search(query: string, page: number, prefs: MangaPrefs): Promise<Result<MangaEntry[]>>;
  getDetails(id: string, prefs: MangaPrefs): Promise<Result<MangaDetails>>;
  getChapters(id: string, prefs: MangaPrefs): Promise<Result<MangaChapter[]>>;
  getPages(chapterId: string, prefs: MangaPrefs): Promise<Result<MangaPages>>;
  getLatest?: (page: number, prefs: MangaPrefs) => Promise<Result<MangaEntry[]>>;
}

export interface LoaderReport {
  loaded: LoadedExtension[];
  /** manga sources, never mixed into `loaded`. */
  manga: LoadedMangaExtension[];
  /** extension folder -> reason it was not loaded */
  failures: Record<string, string>;
  /** all known extensions (loaded or not), for Settings UI. */
  registry: RegistryEntry[];
}

const REQUIRED_METHODS = [
  'search',
  'getDetails',
  'getEpisodes',
  'getServers',
  'getStream'
] as const;

let extLog: Logger | null = null;

/** Inject the app logger so wrapped extension calls can be traced. */
export function setExtensionLogger(l: Logger): void {
  extLog = l;
}

function readRegistryFile(file: string): RegistryEntry[] {
  if (!fs.existsSync(file)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = Array.isArray(raw.extensions) ? raw.extensions : [];
    return entries.map((e: RegistryEntry) => ({
      folder: String(e.folder),
      enabled: e.enabled !== false,
      name: e.name,
      version: e.version,
      note: e.note,
      // a disabled source is never loaded, so the registry must say
      // what kind it is or a disabled manga source would list as anime.
      ...(e.kind === 'manga' ? { kind: 'manga' as const } : {})
    }));
  } catch {
    return [];
  }
}

/** Run a promise with a timeout; timeouts become error Results. */
function withTimeout<T>(p: Promise<Result<T>>, timeoutMs: number): Promise<Result<T>> {
  return new Promise<Result<T>>((resolve) => {
    let done = false;
    const t = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ error: true, message: `Extension call timed out after ${timeoutMs}ms` });
      }
    }, timeoutMs);
    p.then(
      (v) => {
        if (!done) {
          done = true;
          clearTimeout(t);
          resolve(v);
        }
      },
      (e: unknown) => {
        if (!done) {
          done = true;
          clearTimeout(t);
          resolve({ error: true, message: e instanceof Error ? e.message : String(e) });
        }
      }
    );
  });
}

/** The safe-call wrapper both source kinds share: never rejects, times out, logs, counts. */
function makeSafe(id: string, timeoutMs: number) {
  return <T,>(impl: (...args: any[]) => any, method: string): (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ...args: any[]
  ) => Promise<Result<T>> => {
    return (...args: unknown[]): Promise<Result<T>> => {
      const t0 = Date.now();
      return withTimeout(
        (async () => {
          try {
            return (await impl(...(args as any[]))) as Result<T>;
          } catch (e: unknown) {
            return {
              error: true,
              message: e instanceof Error ? e.message : String(e)
            };
          }
        })(),
        timeoutMs
      ).then((r) => {
        const ms = Date.now() - t0;
        const err = isExtensionError(r) ? (r as ExtensionError) : null;
        const summary = summarizeArgs(
          args,
          (s) => (extLog ? extLog.redactText(s) : s)
        );
        if (err) {
          recordExtensionCall(id, method, ms, false, err.message);
          extLog?.error('ext', `ext ${id} ${method} failed after ${ms} ms: ${err.message}`, {
            id,
            method,
            ms,
            args: summary
          });
        } else {
          const count = Array.isArray(r)
            ? r.length
            : typeof r === 'string'
              ? r.length
              : undefined;
          recordExtensionCall(id, method, ms, true);
          extLog?.debug('ext', `ext ${id} ${method} ok (${ms} ms)`, {
            id,
            method,
            ms,
            args: summary,
            count
          });
        }
        return r;
      });
    };
  };
}

/** Wrap an extension so no method can ever reject or throw. */
function wrapExtension(mod: AnimeExtension, timeoutMs: number): LoadedExtension {
  const safe = makeSafe(mod.metadata.id, timeoutMs);
  const out: LoadedExtension = {
    metadata: mod.metadata,
    search: safe<AnimeEntry[]>(mod.search.bind(mod), 'search'),
    getDetails: safe<AnimeDetails>(mod.getDetails.bind(mod), 'getDetails'),
    getEpisodes: safe<Episode[]>(mod.getEpisodes.bind(mod), 'getEpisodes'),
    getServers: safe<Server[]>(mod.getServers.bind(mod), 'getServers'),
    getStream: safe<Stream>(mod.getStream.bind(mod), 'getStream')
  };
  // getLatest is optional: only expose the safe wrapper when the
  // extension actually defines it, so the UI can skip sources that lack it.
  if (typeof mod.getLatest === 'function') {
    out.getLatest = safe<AnimeEntry[]>(mod.getLatest.bind(mod), 'getLatest');
  }
  // mediaHeaders is optional and never allowed to break the network path:
  // safe() contains throws/timeouts, and invalid rules are dropped by the
  // validator rather than thrown at the caller.
  if (typeof mod.mediaHeaders === 'function') {
    out.mediaHeaders = safe<MediaHeaderRule[]>(mod.mediaHeaders.bind(mod), 'mediaHeaders');
  }
  return out;
}

/** a manga extension declares metadata.type 'manga'. */
export function isMangaModule(mod: unknown): boolean {
  const md = (mod as { metadata?: { type?: unknown } } | null)?.metadata;
  return !!md && md.type === 'manga';
}

function validateManga(mod: unknown): string | null {
  if (!mod || typeof mod !== 'object') return 'module.exports must be an object';
  const m = mod as Record<string, unknown>;
  const md = m.metadata as MangaMetadata | undefined;
  if (!md || typeof md !== 'object') return 'missing metadata object';
  if (typeof md.id !== 'string' || !md.id) return 'metadata.id must be a string';
  if (typeof md.name !== 'string') return 'metadata.name must be a string';
  if (typeof md.baseUrl !== 'string') return 'metadata.baseUrl must be a string';
  for (const method of MANGA_REQUIRED_METHODS) {
    if (typeof m[method] !== 'function') return `missing method ${method}()`;
  }
  return null;
}

function wrapManga(mod: MangaExtensionModule, timeoutMs: number): LoadedMangaExtension {
  const safe = makeSafe(mod.metadata.id, timeoutMs);
  const out: LoadedMangaExtension = {
    metadata: mod.metadata,
    search: safe<MangaEntry[]>(mod.search.bind(mod), 'search'),
    getDetails: safe<MangaDetails>(mod.getDetails.bind(mod), 'getDetails'),
    getChapters: safe<MangaChapter[]>(mod.getChapters.bind(mod), 'getChapters'),
    getPages: safe<MangaPages>(mod.getPages.bind(mod), 'getPages')
  };
  if (typeof mod.getLatest === 'function') {
    out.getLatest = safe<MangaEntry[]>(mod.getLatest.bind(mod), 'getLatest');
  }
  return out;
}

function validate(mod: unknown): string | null {
  if (!mod || typeof mod !== 'object') return 'module.exports must be an object';
  const m = mod as Record<string, unknown>;
  const md = m.metadata as ExtensionMetadata | undefined;
  if (!md || typeof md !== 'object') return 'missing metadata object';
  if (typeof md.id !== 'string' || !md.id) return 'metadata.id must be a string';
  if (typeof md.name !== 'string') return 'metadata.name must be a string';
  if (typeof md.baseUrl !== 'string') return 'metadata.baseUrl must be a string';
  for (const method of REQUIRED_METHODS) {
    if (typeof m[method] !== 'function') return `missing method ${method}()`;
  }
  return null;
}

function findEntryFile(dir: string): string | null {
  for (const name of ['index.js', 'index.mjs', 'extension.js']) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Load all extensions from <extensionsRoot>.
 * @param extensionsRoot absolute path to the extensions directory.
 * @param timeoutMs per-call timeout applied to every extension method.
 */
export function loadExtensions(
  extensionsRoot: string,
  timeoutMs = 30000,
  dataDir?: string
): LoaderReport {
  const failures: Record<string, string> = {};
  // registry.json holds the shipped defaults (read-only); user
  // enable/disable overrides live in the data dir (extension-state.json).
  const registryFile = path.join(extensionsRoot, 'registry.json');
  const existing = readRegistryFile(registryFile);
  const overrides: Record<string, boolean> = dataDir ? readOverrides(dataDir) : {};
  // the mock is a test fixture — SAKUGA_ENABLE_MOCK=1 is its only
  // switch; registry entries and user overrides cannot enable or hide it.
  const mockAllowed = process.env.SAKUGA_ENABLE_MOCK === '1';
  const registry = new Map<string, RegistryEntry>(
    existing.map((e) => [e.folder, e])
  );

  const loaded: LoadedExtension[] = [];
  const manga: LoadedMangaExtension[] = [];

  // Shared load path for bundled and user-installed folders:
  // same require/validate/wrap, same enable-state resolution.
  function loadFolder(root: string, folder: string, mockGate: boolean): void {
    const dir = path.join(root, folder);
    const entryFile = findEntryFile(dir);
    if (!entryFile) return; // not an extension folder
    let reg = registry.get(folder);
    if (!reg) {
      reg = { folder, enabled: true };
      registry.set(folder, reg);
    }
    const enabled =
      mockGate && folder === 'mock'
        ? mockAllowed
        : overrides[folder] !== undefined
          ? overrides[folder]
          : reg.enabled !== false;
    if (!enabled) return;
    try {
      // a user-installed extension can be removed and installed again
      // (that is how it is updated). Node caches a module by path, so without
      // this the old code kept running until the app restarted.
      if (!mockGate) {
        try {
          delete require.cache[require.resolve(entryFile)];
        } catch {
          /* not cached yet */
        }
      }
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require(entryFile);
      if (isMangaModule(mod)) {
        const merr = validateManga(mod);
        if (merr) {
          failures[reg.folder] = `invalid manga extension: ${merr}`;
          return;
        }
        const mext = wrapManga(mod as MangaExtensionModule, timeoutMs);
        mext.folder = reg.folder;
        reg.name = mext.metadata.name;
        reg.version = String(mext.metadata.version ?? '');
        reg.kind = 'manga';
        manga.push(mext);
        return;
      }
      const err = validate(mod);
      if (err) {
        failures[reg.folder] = `invalid extension: ${err}`;
        return;
      }
      const ext = wrapExtension(mod as AnimeExtension, timeoutMs);
      ext.folder = reg.folder;
      if (!ext.metadata.id) ext.metadata.id = reg.folder;
      // Cache display name/version so disabled entries keep their labels.
      reg.name = ext.metadata.name;
      reg.version = String(ext.metadata.version ?? '');
      loaded.push(ext);
    } catch (e) {
      failures[reg.folder] =
        'failed to load: ' + (e instanceof Error ? e.message : String(e));
    }
  }

  if (fs.existsSync(extensionsRoot)) {
    const dirs = fs
      .readdirSync(extensionsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    for (const folder of dirs) loadFolder(extensionsRoot, folder, true);
  }

  // Development: SAKUGA_EXTENSIONS_DIR=<folder> loads every <id>/index.js
  // there, ahead of an installed copy with the same id.
  const devIds = new Set<string>();
  const devDir = process.env.SAKUGA_EXTENSIONS_DIR;
  if (devDir && fs.existsSync(devDir)) {
    const root = path.resolve(devDir);
    for (const d of fs.readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name === 'mock' || !findEntryFile(path.join(root, d.name))) continue;
      devIds.add(d.name);
      loadFolder(root, d.name, false);
    }
  }

  // User-installed extensions: stored under
  // <dataDir>/extensions/<id>/index.js, recorded in
  // <dataDir>/user-extensions.json. They load through the exact same path
  // as bundled extensions; the app's own extensions/ dir is never written.
  if (dataDir && fs.existsSync(path.join(dataDir, 'extensions'))) {
    for (const meta of readUserRegistry(dataDir)) {
      if (devIds.has(meta.id)) continue;
      if (!registry.has(meta.id)) {
        registry.set(meta.id, {
          folder: meta.id,
          enabled: true,
          name: meta.name,
          version: meta.version,
          ...(meta.kind === 'manga' ? { kind: 'manga' as const } : {})
        });
      }
      loadFolder(path.join(dataDir, 'extensions'), meta.id, false);
    }
  }

  // never write the shipped registry file. The report carries the
  // effective state for this run; user choices persist in the data dir.
  // in normal runs the mock is invisible, so drop it from the report.
  const entries = [...registry.values()]
    .filter((e) => !(e.folder === 'mock' && !mockAllowed))
    .map((e) => ({
      ...e,
      enabled:
        e.folder === 'mock'
          ? mockAllowed
          : overrides[e.folder] !== undefined
            ? overrides[e.folder]
            : e.enabled !== false
    }));
  return { loaded, manga, failures, registry: entries };
}
