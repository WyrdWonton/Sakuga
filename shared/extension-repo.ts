/**
 * Extension repositories: the index format, its validation, URL resolution
 * and version comparison. Network, hashing and signatures are in
 * core/extensions/repos.ts.
 */

export const REPO_FORMAT = 1;

/** The official repository. Its index must carry a valid signature. */
export const OFFICIAL_REPO = {
  url: 'https://raw.githubusercontent.com/WyrdWonton/sakuga-extensions/main/index.json',
  name: 'Sakuga extensions',
  /** Ed25519 public key (SPKI, DER, base64) */
  publicKey: 'MCowBQYDK2VwAyEAatsiuy6U8ZuSc5KI+3sDrd6pTNgzyt71PIzrUhtzojI='
};

export interface RepoExtension {
  id: string;
  name: string;
  type: 'anime' | 'manga';
  version: string;
  minAppVersion: string | null;
  /** absolute https URL of index.js (resolved against the index) */
  url: string;
  sha256: string;
  size: number;
  site: string;
  audio: Array<'sub' | 'dub'>;
  player: 'app' | 'site' | 'mixed' | null;
  changes: string;
}

export interface RepoIndex {
  name: string;
  extensions: RepoExtension[];
}

const ID = /^[a-z0-9_-]{1,64}$/;
const SHA = /^[0-9a-f]{64}$/;

/** `url` relative to the index, or an absolute https URL; null otherwise. */
export function resolveRepoUrl(indexUrl: string, url: string): string | null {
  try {
    const base = new URL(indexUrl);
    const u = new URL(url, base);
    if (u.protocol !== 'https:' && !(base.protocol === 'http:' && isLoopback(base.hostname) && u.origin === base.origin)) return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/** A repository address the user may add: https (loopback http for testing). */
export function validRepoUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' || (u.protocol === 'http:' && isLoopback(u.hostname))) {
      // a GitHub repository page means its index.json on the main branch
      const gh = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(u.pathname);
      if (u.hostname === 'github.com' && gh) return `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/main/index.json`;
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** Parse an index; entries that do not validate are dropped. */
export function parseRepoIndex(raw: unknown, indexUrl: string): RepoIndex | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { format?: unknown; name?: unknown; extensions?: unknown };
  if (r.format !== REPO_FORMAT || !Array.isArray(r.extensions)) return null;
  const seen = new Set<string>();
  const out: RepoExtension[] = [];
  for (const e of r.extensions.slice(0, 500)) {
    if (!e || typeof e !== 'object') continue;
    const x = e as Record<string, unknown>;
    const id = typeof x.id === 'string' ? x.id : '';
    if (!ID.test(id) || seen.has(id) || id === 'local' || id === 'mock') continue;
    const sha = typeof x.sha256 === 'string' ? x.sha256.toLowerCase() : '';
    if (!SHA.test(sha)) continue;
    const url = typeof x.url === 'string' ? resolveRepoUrl(indexUrl, x.url) : null;
    if (!url) continue;
    const version = typeof x.version === 'string' && /^\d+(\.\d+){0,3}$/.test(x.version) ? x.version : null;
    if (!version) continue;
    const size = Number(x.size);
    if (!Number.isInteger(size) || size <= 0 || size > 5_000_000) continue;
    seen.add(id);
    out.push({
      id,
      name: typeof x.name === 'string' && x.name.trim() ? x.name.trim().slice(0, 80) : id,
      type: x.type === 'manga' ? 'manga' : 'anime',
      version,
      minAppVersion: typeof x.minAppVersion === 'string' && /^\d+(\.\d+){0,3}$/.test(x.minAppVersion) ? x.minAppVersion : null,
      url,
      sha256: sha,
      size,
      site: typeof x.site === 'string' ? x.site.slice(0, 120) : '',
      audio: Array.isArray(x.audio) ? (x.audio.filter((a) => a === 'sub' || a === 'dub') as Array<'sub' | 'dub'>) : [],
      player: x.player === 'app' || x.player === 'site' || x.player === 'mixed' ? x.player : null,
      changes: typeof x.changes === 'string' ? x.changes.slice(0, 300) : ''
    });
  }
  return { name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 80) : 'Extensions', extensions: out };
}

/** Numeric dotted comparison: -1, 0, 1. Missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

export function needsNewerApp(e: { minAppVersion: string | null }, appVersion: string): boolean {
  return e.minAppVersion !== null && compareVersions(e.minAppVersion, appVersion) > 0;
}

/** Where an installed extension came from (user-extensions.json). */
export interface InstalledInfo {
  id: string;
  version: string;
  /** index URL of the repository it was installed from, '' = from a URL */
  repo: string;
}

export interface AvailableRow {
  ext: RepoExtension;
  repo: string;
  repoName: string;
  official: boolean;
  installed: InstalledInfo | null;
  update: boolean;
  needsApp: boolean;
}

/**
 * Every extension the repositories list, with its install state. An id
 * listed by several repositories shows once: the one it was installed from,
 * else the official one, else the first.
 */
export function availableRows(
  repos: Array<{ url: string; index: RepoIndex | null; official: boolean }>,
  installed: InstalledInfo[],
  appVersion: string
): AvailableRow[] {
  const inst = new Map(installed.map((i) => [i.id, i]));
  const byId = new Map<string, AvailableRow>();
  const ordered = [...repos].sort((a, b) => Number(b.official) - Number(a.official));
  for (const r of ordered) {
    if (!r.index) continue;
    for (const ext of r.index.extensions) {
      const i = inst.get(ext.id) ?? null;
      const row: AvailableRow = {
        ext,
        repo: r.url,
        repoName: r.index.name,
        official: r.official,
        installed: i,
        update: !!i && i.repo === r.url && compareVersions(ext.version, i.version) > 0,
        needsApp: needsNewerApp(ext, appVersion)
      };
      const prev = byId.get(ext.id);
      if (!prev || (i && i.repo === r.url && prev.repo !== r.url)) byId.set(ext.id, row);
    }
  }
  return [...byId.values()].sort((a, b) => (a.ext.type === b.ext.type ? a.ext.name.localeCompare(b.ext.name) : a.ext.type === 'anime' ? -1 : 1));
}

/** First launch: show "Get sources" when no site source is installed. */
export function shouldOfferSources(p: { installedIds: string[]; dismissed: boolean; isPhone: boolean }): boolean {
  if (p.isPhone || p.dismissed) return false;
  // the offline mock source is loaded only for tests and development: no offer
  if (p.installedIds.includes('mock')) return false;
  return !p.installedIds.some((id) => id !== 'local');
}

/** What the Sources page and the first-launch dialog get from the computer. */
export interface ReposState {
  repos: Array<{ url: string; official: boolean; name: string; count: number; error: string; checkedAt: number }>;
  rows: AvailableRow[];
  autoUpdate: boolean;
  sourcesDismissed: boolean;
  /** source ids the library and downloads refer to, most used first */
  usedIds: string[];
  /** anime and manga sources loaded now (with the local downloads source) */
  installedIds: string[];
}

/** The label an anime source gets for how its episodes play. */
export function playerGrade(p: string | null | undefined): { key: 'best' | 'good' | 'basic'; label: string } | null {
  if (p === 'app') return { key: 'best', label: 'Best' };
  if (p === 'mixed') return { key: 'good', label: 'Good' };
  if (p === 'site') return { key: 'basic', label: 'Basic' };
  return null;
}

/** Checked at first: every manga source, anime sources that play in
 *  Sakuga's player (all or some servers), and what the library already uses. */
export function recommendedSource(r: AvailableRow, usedIds: string[]): boolean {
  if (usedIds.includes(r.ext.id)) return true;
  if (r.ext.type !== 'anime') return true;
  return r.ext.player === 'app' || r.ext.player === 'mixed';
}
