/**
 * Extension repositories: index validation, URLs, versions, signatures,
 * size/hash checks, update detection, the build script, and the first-launch
 * decision.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  availableRows,
  compareVersions,
  needsNewerApp,
  parseRepoIndex,
  resolveRepoUrl,
  shouldOfferSources,
  validRepoUrl,
  playerGrade,
  recommendedSource,
  type AvailableRow,
} from '../shared/extension-repo';
import { ExtensionRepos, sha256Hex, verifyIndexSignature, type Fetcher } from '../core/extensions/repos';

const IDX = 'https://example.org/repo/index.json';
const SHA = 'a'.repeat(64);

function entry(p: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'demo', name: 'Demo', type: 'anime', version: '1.2.0', url: 'demo/index.js', sha256: SHA, size: 10, ...p };
}

test('index: valid entries kept, bad ones dropped', () => {
  const idx = parseRepoIndex(
    {
      format: 1,
      name: 'Mine',
      extensions: [
        entry(),
        entry({ id: 'demo' }),
        entry({ id: 'Bad Id' }),
        entry({ id: 'nohash', sha256: 'xyz' }),
        entry({ id: 'insecure', url: 'http://evil.example/x.js' }),
        entry({ id: 'nover', version: 'beta' }),
        entry({ id: 'mock' }),
        entry({ id: 'manga1', type: 'manga', url: 'https://cdn.example/m.js', audio: ['sub', 'x'], player: 'site' })
      ]
    },
    IDX
  );
  assert.ok(idx);
  assert.equal(idx!.name, 'Mine');
  assert.deepEqual(idx!.extensions.map((e) => e.id), ['demo', 'manga1']);
  assert.equal(idx!.extensions[0].url, 'https://example.org/repo/demo/index.js');
  assert.deepEqual(idx!.extensions[1].audio, ['sub']);
  assert.equal(parseRepoIndex({ format: 2, extensions: [] }, IDX), null);
});

test('URLs: relative, https only, GitHub pages become their index', () => {
  assert.equal(resolveRepoUrl(IDX, '../x/index.js'), 'https://example.org/x/index.js');
  assert.equal(resolveRepoUrl(IDX, 'javascript:alert(1)'), null);
  assert.equal(resolveRepoUrl('http://localhost:9000/index.json', 'a/index.js'), 'http://localhost:9000/a/index.js');
  assert.equal(validRepoUrl('https://github.com/someone/my-ext'), 'https://raw.githubusercontent.com/someone/my-ext/main/index.json');
  assert.equal(validRepoUrl('http://example.org/index.json'), null);
  assert.equal(validRepoUrl('ftp://x'), null);
});

test('versions and minimum app version', () => {
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.7.4', '0.7.5'), -1);
  assert.ok(needsNewerApp({ minAppVersion: '0.7.5' }, '0.7.4'));
  assert.ok(!needsNewerApp({ minAppVersion: null }, '0.7.4'));
});

test('available rows: installed repo wins, updates only from the same repo', () => {
  const a = parseRepoIndex({ format: 1, name: 'Official', extensions: [entry({ version: '1.3.0' })] }, IDX)!;
  const b = parseRepoIndex({ format: 1, name: 'Other', extensions: [entry({ version: '9.0.0' })] }, 'https://other.example/index.json')!;
  const rows = availableRows(
    [
      { url: 'https://other.example/index.json', index: b, official: false },
      { url: IDX, index: a, official: true }
    ],
    [{ id: 'demo', version: '1.2.0', repo: IDX }],
    '0.7.4'
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].repo, IDX);
  assert.equal(rows[0].update, true);
  const fromUrl = availableRows([{ url: IDX, index: a, official: true }], [{ id: 'demo', version: '1.0.0', repo: '' }], '0.7.4');
  assert.equal(fromUrl[0].update, false, 'an extension installed from a URL is never updated from a repository');
});

test('first launch offers sources only when none is installed', () => {
  assert.ok(shouldOfferSources({ installedIds: [], dismissed: false, isPhone: false }));
  assert.ok(shouldOfferSources({ installedIds: ['local'], dismissed: false, isPhone: false }));
  assert.ok(!shouldOfferSources({ installedIds: ['local', 'mock'], dismissed: false, isPhone: false }), 'test runs with the mock source');
  assert.ok(!shouldOfferSources({ installedIds: ['animegg'], dismissed: false, isPhone: false }));
  assert.ok(!shouldOfferSources({ installedIds: [], dismissed: true, isPhone: false }));
  assert.ok(!shouldOfferSources({ installedIds: [], dismissed: false, isPhone: true }));
});

function keys(): { pub: string; priv: crypto.KeyObject } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), priv: privateKey };
}

test('signatures: good, tampered, wrong key', () => {
  const k = keys();
  const text = '{"format":1}';
  const sig = crypto.sign(null, Buffer.from(text), k.priv).toString('base64');
  assert.ok(verifyIndexSignature(text, sig, k.pub));
  assert.ok(!verifyIndexSignature(text + ' ', sig, k.pub));
  assert.ok(!verifyIndexSignature(text, sig, keys().pub));
  assert.ok(!verifyIndexSignature(text, 'garbage', k.pub));
});

function fakeNet(files: Record<string, string>): Fetcher {
  return async (url) => {
    const body = files[url];
    return {
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      text: async () => body ?? '',
      arrayBuffer: async () => {
        const b = Buffer.from(body ?? '');
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer;
      }
    };
  };
}

test('repositories: official signature enforced, files checked by size and hash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-repo-'));
  const k = keys();
  const code = 'module.exports = { metadata: { id: "demo" } };';
  const index = JSON.stringify({ format: 1, name: 'Official', extensions: [entry({ sha256: sha256Hex(code), size: Buffer.byteLength(code) }), entry({ id: 'broken', name: 'Broken', url: 'broken/index.js', sha256: SHA, size: 5 })] });
  const files: Record<string, string> = {
    [IDX]: index,
    [IDX + '.sig']: crypto.sign(null, Buffer.from(index), k.priv).toString('base64'),
    'https://example.org/repo/demo/index.js': code,
    'https://example.org/repo/broken/index.js': 'xxxxx'
  };
  let user: string[] = [];
  const repos = new ExtensionRepos({ dataDir: dir, appVersion: '0.7.4', fetch: fakeNet(files), userRepos: () => user, saveUserRepos: (u) => (user = u), official: { url: IDX, publicKey: k.pub } });
  const [st] = await repos.refresh();
  assert.equal(st.error, '');
  assert.equal(st.index?.extensions.length, 2);
  const got = await repos.download(IDX, 'demo');
  assert.equal(got.text, code);
  await assert.rejects(repos.download(IDX, 'broken'), /SHA-256/);

  // a cached index survives a restart
  const again = new ExtensionRepos({ dataDir: dir, appVersion: '0.7.4', fetch: fakeNet({}), userRepos: () => user, saveUserRepos: (u) => (user = u), official: { url: IDX, publicKey: k.pub } });
  assert.equal(again.list()[0].index?.extensions.length, 2);

  // a bad signature makes the official repository unusable
  files[IDX + '.sig'] = crypto.sign(null, Buffer.from('other'), k.priv).toString('base64');
  const [bad] = await repos.refresh();
  assert.match(bad.error, /Signature check failed/);
  assert.equal(bad.index, null);
  await assert.rejects(repos.download(IDX, 'demo'), /not listed/);

  // added repositories need no signature; the official one cannot be removed
  const other = 'https://other.example/index.json';
  files[other] = JSON.stringify({ format: 1, name: 'Other', extensions: [] });
  assert.equal(repos.addRepo(other), other);
  const states = await repos.refresh();
  assert.equal(states.find((s) => s.url === other)?.error, '');
  assert.throws(() => repos.removeRepo(IDX), /cannot be removed/);
  repos.removeRepo(other);
  assert.deepEqual(user, []);
});

test('build script: index, copies, version-bump refusal, signature', async () => {
  const { build } = (await import('../scripts/build-extension-repo.mjs')) as { build: (o: Record<string, unknown>) => { changed: string[]; count: number; signed: boolean } };
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-src-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-out-'));
  const write = (v: string, extra = ''): void => {
    fs.mkdirSync(path.join(src, 'demo'), { recursive: true });
    fs.writeFileSync(
      path.join(src, 'demo', 'index.js'),
      `module.exports = { metadata: { id: 'demo', name: 'Demo', version: '${v}', baseUrl: 'https://www.demo.example', audio: ['sub','dub'], player: 'app' }, search: async () => [] };${extra}\n`
    );
  };
  write('1.0.0');
  const kf = path.join(out, '..', `key-${process.pid}.pem`);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(kf, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const r = build({ src, out, key: kf, appVersion: '0.7.4', changes: {} });
  assert.deepEqual(r, { changed: ['demo 1.0.0'], count: 1, signed: true });
  const text = fs.readFileSync(path.join(out, 'index.json'), 'utf8');
  const idx = parseRepoIndex(JSON.parse(text), 'https://x.example/index.json')!;
  assert.equal(idx.extensions[0].site, 'demo.example');
  assert.deepEqual(idx.extensions[0].audio, ['sub', 'dub']);
  assert.equal(idx.extensions[0].minAppVersion, '0.7.4');
  assert.equal(idx.extensions[0].sha256, sha256Hex(fs.readFileSync(path.join(out, 'demo', 'index.js'))));
  const sig = fs.readFileSync(path.join(out, 'index.json.sig'), 'utf8');
  assert.ok(verifyIndexSignature(text, sig, publicKey.export({ type: 'spki', format: 'der' }).toString('base64')));
  // unchanged: nothing to do
  assert.deepEqual(build({ src, out, appVersion: '0.7.4', changes: {} }).changed, []);
  // changed without a version bump: refused
  write('1.0.0', '// fix');
  assert.throws(() => build({ src, out, appVersion: '0.7.4', changes: {} }), /Raise the version/);
  write('1.0.1', '// fix');
  assert.deepEqual(build({ src, out, appVersion: '0.7.4', changes: { demo: 'A fix' } }).changed, ['demo 1.0.1']);
  fs.rmSync(kf, { force: true });
});

test('first-launch picks: sources that play in Sakuga start checked, site-player ones do not', () => {
  const row = (id: string, type: 'anime' | 'manga', player: 'app' | 'site' | 'mixed' | null): AvailableRow =>
    ({ ext: { id, type, player } as AvailableRow['ext'], repo: 'r', repoName: 'r', official: true, installed: null, update: false, needsApp: false });
  assert.equal(recommendedSource(row('a', 'anime', 'app'), []), true);
  assert.equal(recommendedSource(row('m', 'anime', 'mixed'), []), true);
  assert.equal(recommendedSource(row('s', 'anime', 'site'), []), false);
  assert.equal(recommendedSource(row('s', 'anime', 'site'), ['s']), true, 'one the library uses is always checked');
  assert.equal(recommendedSource(row('k', 'manga', null), []), true);
  assert.deepEqual([playerGrade('app')?.label, playerGrade('mixed')?.label, playerGrade('site')?.label, playerGrade(null)], ['Best', 'Good', 'Basic', null]);
});
