/**
 * Extension repositories in the running app: fetch and cache each index,
 * check the official index's signature, download an extension's file and
 * check its size and SHA-256 before it is stored as a user extension.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  OFFICIAL_REPO,
  availableRows,
  parseRepoIndex,
  validRepoUrl,
  type AvailableRow,
  type RepoExtension,
  type RepoIndex
} from '../../shared/extension-repo';
import { readUserRegistry } from './user-extensions';

export type Fetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> }>;

export interface RepoState {
  url: string;
  official: boolean;
  index: RepoIndex | null;
  /** '' when fine; otherwise why the index cannot be used */
  error: string;
  checkedAt: number;
}

const TIMEOUT_MS = 20_000;

/** Verify a detached Ed25519 signature (base64) over the exact index bytes. */
export function verifyIndexSignature(indexText: string, sigBase64: string, publicKeyB64: string): boolean {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.from(indexText, 'utf8'), key, Buffer.from(sigBase64.trim(), 'base64'));
  } catch {
    return false;
  }
}

export function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function timed<T>(f: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    return await f(ac.signal);
  } finally {
    clearTimeout(t);
  }
}

export interface RepoDeps {
  dataDir: string;
  appVersion: string;
  fetch: Fetcher;
  /** the repositories the user added (settings) */
  userRepos(): string[];
  saveUserRepos(urls: string[]): void;
  /** for tests: another official repository */
  official?: { url: string; publicKey: string };
}

export class ExtensionRepos {
  private states = new Map<string, RepoState>();

  constructor(private readonly d: RepoDeps) {
    this.loadCache();
  }

  private get official(): { url: string; publicKey: string } {
    return this.d.official ?? OFFICIAL_REPO;
  }

  private cacheFile(): string {
    return path.join(this.d.dataDir, 'extension-repos.json');
  }

  private loadCache(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.cacheFile(), 'utf8')) as Record<string, { text: string; checkedAt: number; error?: string }>;
      for (const [url, c] of Object.entries(raw)) {
        let index: RepoIndex | null = null;
        try {
          index = parseRepoIndex(JSON.parse(c.text), url);
        } catch {
          index = null;
        }
        this.states.set(url, { url, official: url === this.official.url, index, error: c.error ?? '', checkedAt: c.checkedAt || 0 });
      }
    } catch {
      /* first run */
    }
  }

  private saveCache(texts: Map<string, string>): void {
    let raw: Record<string, { text: string; checkedAt: number; error?: string }> = {};
    try {
      raw = JSON.parse(fs.readFileSync(this.cacheFile(), 'utf8'));
    } catch {
      raw = {};
    }
    for (const [url, st] of this.states) {
      const text = texts.get(url) ?? raw[url]?.text;
      if (text === undefined) continue;
      raw[url] = { text, checkedAt: st.checkedAt, error: st.error };
    }
    for (const url of Object.keys(raw)) if (!this.states.has(url)) delete raw[url];
    try {
      fs.writeFileSync(this.cacheFile(), JSON.stringify(raw));
    } catch {
      /* kept in memory */
    }
  }

  repoUrls(): string[] {
    return [this.official.url, ...this.d.userRepos().filter((u) => u !== this.official.url)];
  }

  list(): RepoState[] {
    return this.repoUrls().map((url) => this.states.get(url) ?? { url, official: url === this.official.url, index: null, error: '', checkedAt: 0 });
  }

  addRepo(raw: string): string {
    const url = validRepoUrl(raw);
    if (!url) throw new Error('Enter an https:// address of a repository (its index.json, or a GitHub repository page).');
    if (url === this.official.url) return url;
    const list = this.d.userRepos();
    if (!list.includes(url)) this.d.saveUserRepos([...list, url].slice(0, 20));
    return url;
  }

  removeRepo(url: string): void {
    if (url === this.official.url) throw new Error('The official repository cannot be removed.');
    this.d.saveUserRepos(this.d.userRepos().filter((u) => u !== url));
    this.states.delete(url);
    this.saveCache(new Map());
  }

  /** Fetch every index (or one). Errors are kept per repository. */
  async refresh(only?: string): Promise<RepoState[]> {
    const texts = new Map<string, string>();
    const urls = only ? [only] : this.repoUrls();
    await Promise.all(
      urls.map(async (url) => {
        const official = url === this.official.url;
        const prev = this.states.get(url);
        const st: RepoState = { url, official, index: prev?.index ?? null, error: '', checkedAt: Date.now() };
        try {
          const text = await timed(async (signal) => {
            const r = await this.d.fetch(url, { signal });
            if (!r.ok) throw new Error(`The repository answered ${r.status}.`);
            return r.text();
          });
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            throw new Error('The repository index is not valid JSON.');
          }
          const index = parseRepoIndex(parsed, url);
          if (!index) throw new Error('This is not a Sakuga extension repository (index format 1).');
          if (official) {
            const sig = await timed(async (signal) => {
              const r = await this.d.fetch(url + '.sig', { signal });
              if (!r.ok) throw new Error('signature missing');
              return r.text();
            }).catch(() => '');
            if (!sig || !verifyIndexSignature(text, sig, this.official.publicKey)) {
              st.index = null;
              throw new Error('Signature check failed: nothing from this repository can be installed.');
            }
          }
          st.index = index;
          texts.set(url, text);
        } catch (e) {
          st.error = e instanceof Error ? e.message : String(e);
          if (st.error.startsWith('Signature')) st.index = null;
          if (e instanceof Error && e.name === 'AbortError') st.error = 'The repository did not answer.';
        }
        this.states.set(url, st);
      })
    );
    this.saveCache(texts);
    return this.list();
  }

  installed(): Array<{ id: string; version: string; repo: string }> {
    return readUserRegistry(this.d.dataDir).map((m) => ({ id: m.id, version: m.version, repo: (m as { repo?: string }).repo ?? '' }));
  }

  rows(): AvailableRow[] {
    return availableRows(this.list(), this.installed(), this.d.appVersion);
  }

  /** Updates waiting (extensions installed from a repository that lists a higher version). */
  updates(): AvailableRow[] {
    return this.rows().filter((r) => r.update && !r.needsApp);
  }

  find(repo: string, id: string): { ext: RepoExtension; official: boolean } | null {
    const st = this.states.get(repo);
    const ext = st?.index?.extensions.find((e) => e.id === id);
    return ext ? { ext, official: !!st?.official } : null;
  }

  /** Download an extension's file and check it against the index. */
  async download(repo: string, id: string): Promise<{ ext: RepoExtension; official: boolean; text: string }> {
    const f = this.find(repo, id);
    if (!f) throw new Error('That extension is not listed by the repository any more. Refresh and try again.');
    if (f.ext.minAppVersion && this.rows().find((r) => r.ext.id === id && r.repo === repo)?.needsApp) {
      throw new Error(`${f.ext.name} needs Sakuga ${f.ext.minAppVersion} or newer.`);
    }
    const buf = await timed(async (signal) => {
      const r = await this.d.fetch(f.ext.url, { signal });
      if (!r.ok) throw new Error(`The repository answered ${r.status} for ${f.ext.name}.`);
      return Buffer.from(await r.arrayBuffer());
    });
    if (buf.length !== f.ext.size) throw new Error(`${f.ext.name}: the file is ${buf.length} bytes, the repository says ${f.ext.size}. Not installed.`);
    if (sha256Hex(buf) !== f.ext.sha256) throw new Error(`${f.ext.name}: the file does not match the repository's SHA-256. Not installed.`);
    return { ...f, text: buf.toString('utf8') };
  }
}
