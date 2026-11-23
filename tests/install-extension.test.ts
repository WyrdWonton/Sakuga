/**
 * install-from-URL tests (spec 6e).
 *
 * All download tests use an injected fake fetcher — NO network.
 * Covers: URL normalization (blob -> raw), https-only enforcement,
 * redirect limit, size limit, id validation and bundled-id collision,
 * exact snapshot + hash storage, a changed remote file not altering the
 * installed copy (and nothing fetching at startup), the source NOT being
 * executed before confirmation, removal cleanup, and remote denial of
 * every new IPC channel.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  fetchExtensionSource,
  toRawUrl,
  EXT_MAX_BYTES,
  type FetchImpl,
  type FetchLikeResponse
} from '../core/extensions/fetch';
import {
  installUserExtension,
  removeUserExtension,
  readUserRegistry
} from '../core/extensions/user-extensions';
import { loadExtensions } from '../core/extensions/loader';
import { classify } from '../core/remote/policy';
import { dispatch, genericInvokeError } from '../core/remote/dispatch';
import type { IpcHandler } from '../core/log/ipc-log';

function tmp(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `sakuga-inst-${name}-`));
}

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

/** Build a fake fetch response. */
function resp(
  status: number,
  body = '',
  headers: Record<string, string> = {}
): FetchLikeResponse {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    ok: status >= 200 && status < 300,
    status,
    url: '',
    headers: { get: (n: string) => lower[n.toLowerCase()] ?? null },
    async arrayBuffer(): Promise<ArrayBuffer> {
      const bytes = Buffer.from(body, 'utf8');
      const ab = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(ab).set(bytes);
      return ab;
    }
  };
}

/** A fetcher that replays a fixed sequence of responses. */
function seqFetcher(
  seq: FetchLikeResponse[],
  calls: { n: number }
): FetchImpl {
  return async () => {
    calls.n += 1;
    const i = Math.min(calls.n - 1, seq.length - 1);
    return seq[i];
  };
}

const MINIMAL = [
  'module.exports = {',
  "  metadata: { id: 'snapsrc', name: 'Snap', version: '1.0.0', baseUrl: 'https://snap.example' },",
  '  async search() { return []; },',
  "  async getDetails(id) { return { error: true, message: 'nope: ' + id }; },",
  '  async getEpisodes() { return []; },',
  '  async getServers() { return []; },',
  "  async getStream() { return { error: true, message: 'nope' }; }",
  '};'
].join('\n');

const FLAG_SRC =
  "globalThis.__sakuga_ext_flag = true;\n" +
  'module.exports = {\n' +
  "  metadata: { id: 'flagext', name: 'Flag', version: '1.0.0', baseUrl: 'https://flag.example' },\n" +
  '  async search() { return []; },\n' +
  "  async getDetails(id) { return { error: true, message: 'nope: ' + id }; },\n" +
  '  async getEpisodes() { return []; },\n' +
  '  async getServers() { return []; },\n' +
  "  async getStream() { return { error: true, message: 'nope' }; }\n" +
  '};\n';

// ---- URL normalization (blob -> raw) ---------------------------------------

test('5e: toRawUrl converts GitHub blob URLs to raw.githubusercontent.com', () => {
  assert.equal(
    toRawUrl('https://github.com/o/r/blob/main/ext/index.js'),
    'https://raw.githubusercontent.com/o/r/main/ext/index.js'
  );
  assert.equal(
    toRawUrl('https://www.github.com/o/r/blob/develop/src/a.js'),
    'https://raw.githubusercontent.com/o/r/develop/src/a.js'
  );
  // Non-GitHub and non-blob URLs are unchanged.
  assert.equal(
    toRawUrl('https://example.com/a/b.js'),
    'https://example.com/a/b.js'
  );
  assert.equal(
    toRawUrl('https://github.com/o/r/tree/main'),
    'https://github.com/o/r/tree/main'
  );
});

// ---- https-only ------------------------------------------------------------

test('5e: non-https input URLs are refused before any fetch', async () => {
  const calls = { n: 0 };
  const r = await fetchExtensionSource('http://example.com/a.js', {
    fetchImpl: seqFetcher([resp(200, 'x')], calls)
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.message, /Only https/);
  assert.equal(calls.n, 0, 'the fetcher must not be called for http: input');

  const r2 = await fetchExtensionSource('not a url', {
    fetchImpl: seqFetcher([resp(200, 'x')], { n: 0 })
  });
  assert.equal(r2.ok, false);
});

test('5e: a redirect that leaves https: is refused', async () => {
  const seq = [resp(302, '', { location: 'http://example.com/next.js' })];
  const r = await fetchExtensionSource('https://example.com/a.js', {
    fetchImpl: seqFetcher(seq, { n: 0 })
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.message, /redirect/i);
});

// ---- redirect limit ---------------------------------------------------------

test('5e: at most 3 redirects are followed (4th is refused)', async () => {
  // Exactly 3 redirects: allowed.
  const ok3 = [
    resp(302, '', { location: 'https://h1.example/a.js' }),
    resp(302, '', { location: 'https://h2.example/a.js' }),
    resp(302, '', { location: 'https://h3.example/a.js' }),
    resp(200, 'const x = 1;')
  ];
  const r3 = await fetchExtensionSource('https://start.example/a.js', {
    fetchImpl: seqFetcher(ok3, { n: 0 })
  });
  assert.equal(r3.ok, true);
  if (r3.ok) {
    assert.equal(r3.redirects, 3);
    assert.equal(r3.rawUrl, 'https://h3.example/a.js');
  }

  // 4 redirects: refused.
  const ok4 = [
    resp(302, '', { location: 'https://h1.example/a.js' }),
    resp(302, '', { location: 'https://h2.example/a.js' }),
    resp(302, '', { location: 'https://h3.example/a.js' }),
    resp(302, '', { location: 'https://h4.example/a.js' }),
    resp(200, 'const x = 1;')
  ];
  const r4 = await fetchExtensionSource('https://start.example/a.js', {
    fetchImpl: seqFetcher(ok4, { n: 0 })
  });
  assert.equal(r4.ok, false);
  if (!r4.ok) assert.match(r4.message, /Too many redirects/);
});

// ---- size limit -------------------------------------------------------------

test('5e: files larger than 512 KB are refused', async () => {
  const big = 'a'.repeat(EXT_MAX_BYTES + 1);
  const r = await fetchExtensionSource('https://example.com/big.js', {
    fetchImpl: seqFetcher([resp(200, big)], { n: 0 })
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.message, /too large/);

  // content-length header over the limit is refused up front.
  const cl = await fetchExtensionSource('https://example.com/cl.js', {
    fetchImpl: seqFetcher(
      [resp(200, 'small', { 'content-length': String(EXT_MAX_BYTES + 1) })],
      { n: 0 }
    )
  });
  assert.equal(cl.ok, false);
  if (!cl.ok) assert.match(cl.message, /too large/);

  // Exactly at the limit is allowed; empty is refused.
  const edge = await fetchExtensionSource('https://example.com/edge.js', {
    fetchImpl: seqFetcher([resp(200, 'b'.repeat(EXT_MAX_BYTES))], { n: 0 })
  });
  assert.equal(edge.ok, true);
  const empty = await fetchExtensionSource('https://example.com/empty.js', {
    fetchImpl: seqFetcher([resp(200, '')], { n: 0 })
  });
  assert.equal(empty.ok, false);
});

// ---- id validation + bundled collision ---------------------------------------

test('5e: id validation and bundled-id collision are refused', () => {
  const root = tmp('root');
  const dataDir = tmp('data');
  const bad = installUserExtension({
    dataDir,
    extensionsRoot: root,
    id: 'Bad ID!',
    name: 'x',
    version: '1.0.0',
    sourceUrl: 'https://example.com/a.js',
    rawUrl: 'https://example.com/a.js',
    fileContents: MINIMAL
  });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.message, /Invalid extension id/);

  const esc = installUserExtension({
    dataDir,
    extensionsRoot: root,
    id: '../evil',
    name: 'x',
    version: '1.0.0',
    sourceUrl: 'https://example.com/a.js',
    rawUrl: 'https://example.com/a.js',
    fileContents: MINIMAL
  });
  assert.equal(esc.ok, false);

  // Collision with a bundled folder name.
  const bundledDir = path.join(root, 'mock');
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.writeFileSync(
    path.join(bundledDir, 'index.js'),
    'module.exports = {};'
  );
  const clash = installUserExtension({
    dataDir,
    extensionsRoot: root,
    id: 'mock',
    name: 'x',
    version: '1.0.0',
    sourceUrl: 'https://example.com/a.js',
    rawUrl: 'https://example.com/a.js',
    fileContents: MINIMAL
  });
  assert.equal(clash.ok, false);
  if (!clash.ok) assert.match(clash.message, /bundled/);

  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ---- exact snapshot + hash stored -------------------------------------------

test('5e: the exact snapshot is stored with its SHA-256 and size', () => {
  const root = tmp('root');
  const dataDir = tmp('data');
  const contents = 'const v = "snapshot-v1";\n' + MINIMAL;
  const res = installUserExtension({
    dataDir,
    extensionsRoot: root,
    id: 'snapsrc',
    name: 'Snap',
    version: '1.0.0',
    sourceUrl: 'https://example.com/a.js',
    rawUrl: 'https://raw.example.com/a.js',
    fileContents: contents
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.meta.sha256, sha256(contents));
    assert.equal(res.meta.size, Buffer.byteLength(contents, 'utf8'));
  }
  const file = path.join(dataDir, 'extensions', 'snapsrc', 'index.js');
  assert.equal(fs.readFileSync(file, 'utf8'), contents);
  const reg = readUserRegistry(dataDir);
  assert.equal(reg.length, 1);
  assert.equal(reg[0].id, 'snapsrc');
  assert.equal(reg[0].sha256, sha256(contents));
  assert.equal(reg[0].rawUrl, 'https://raw.example.com/a.js');
  assert.equal(reg[0].sourceUrl, 'https://example.com/a.js');

  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ---- changed remote file / nothing fetches at startup ------------------------

test('5e: a changed remote file does not alter the installed copy; startup fetches nothing', () => {
  const root = tmp('root');
  const dataDir = tmp('data');
  const v1 = 'const v = "snapshot-v1";\n' + MINIMAL;
  const res = installUserExtension({
    dataDir,
    extensionsRoot: root,
    id: 'snapsrc',
    name: 'Snap',
    version: '1.0.0',
    sourceUrl: 'https://example.com/a.js',
    rawUrl: 'https://raw.example.com/a.js',
    fileContents: v1
  });
  assert.equal(res.ok, true);
  const file = path.join(dataDir, 'extensions', 'snapsrc', 'index.js');

  // Simulate the remote file changing: any fetch now serves v2 bytes.
  const calls = { n: 0 };
  const v2 = 'const v = "snapshot-v2";\n' + MINIMAL;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls.n += 1;
    return resp(200, v2);
  }) as unknown as typeof globalThis.fetch;

  let report: ReturnType<typeof loadExtensions>;
  try {
    report = loadExtensions(root, 5000, dataDir);
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(calls.n, 0, 'the loader must never fetch at startup');
  assert.equal(fs.readFileSync(file, 'utf8'), v1, 'installed copy is untouched');
  const reg = readUserRegistry(dataDir);
  assert.equal(reg[0].sha256, sha256(v1), 'registry hash is still the v1 hash');
  const ids = report.loaded.map((e) => e.metadata.id);
  assert.ok(ids.includes('snapsrc'), 'the stored snapshot still loads');

  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ---- code NOT executed before confirmation ------------------------------------

test('5e: the source is never executed during the fetch/preview path', async () => {
  delete (globalThis as Record<string, unknown>).__sakuga_ext_flag;
  const r = await fetchExtensionSource('https://example.com/flag.js', {
    fetchImpl: seqFetcher([resp(200, FLAG_SRC)], { n: 0 })
  });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.sha256, sha256(FLAG_SRC));
  }
  assert.equal(
    (globalThis as Record<string, unknown>).__sakuga_ext_flag,
    undefined,
    'a module-level flag set by the source must not be set before confirmation'
  );
});

// ---- removal cleans files + registry ------------------------------------------

test('5e: removal deletes the files and the registry entry', () => {
  const root = tmp('root');
  const dataDir = tmp('data');
  const res = installUserExtension({
    dataDir,
    extensionsRoot: root,
    id: 'snapsrc',
    name: 'Snap',
    version: '1.0.0',
    sourceUrl: 'https://example.com/a.js',
    rawUrl: 'https://raw.example.com/a.js',
    fileContents: MINIMAL
  });
  assert.equal(res.ok, true);
  const dir = path.join(dataDir, 'extensions', 'snapsrc');
  assert.ok(fs.existsSync(dir));

  const rm = removeUserExtension(dataDir, 'snapsrc');
  assert.equal(rm.ok, true);
  assert.equal(fs.existsSync(dir), false, 'the extension folder is deleted');
  assert.deepEqual(readUserRegistry(dataDir), [], 'the registry entry is gone');

  // Removing again (or a bundled id) is refused cleanly.
  const again = removeUserExtension(dataDir, 'snapsrc');
  assert.equal(again.ok, false);
  const bogus = removeUserExtension(dataDir, 'not-there');
  assert.equal(bogus.ok, false);

  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ---- remote denial of every new IPC channel -----------------------------------

const NEW_CHANNELS = [
  'extensions:remove',
  'extensions:install:preview',
  'extensions:install:confirm'
];

test('5e: every new install channel is denied to remote clients (generic error)', async () => {
  assert.equal(NEW_CHANNELS.length, 3);
  for (const c of NEW_CHANNELS) {
    assert.equal(classify(c), 'deny', c + ' must be denied in the remote policy');
    const handlers = new Map<string, IpcHandler>();
    handlers.set(c, () => 'must-not-run');
    const expected = genericInvokeError();
    const r = await dispatch(handlers, c, []);
    assert.equal(r.ok, false, c + ' must be refused');
    if (!r.ok) assert.deepEqual(r.error, expected, c + ' must use the generic error');
  }
});

// ---- 5g: malformed inputs for the new IPC channels ---------------------------

test('5g: install:preview pipeline never throws or writes on malformed input', async () => {
  const junk: Array<unknown> = [
    null,
    undefined,
    '',
    '   ',
    42,
    {},
    'ftp://example.com/a.js',
    'http://example.com/a.js',
    'https://',
    'https://'
  ];
  for (const j of junk) {
    const r = await fetchExtensionSource(j as string, {
      fetchImpl: seqFetcher([resp(200, 'x')], { n: 0 })
    });
    assert.equal(r.ok, false, 'must be refused: ' + String(j));
    if (!r.ok) assert.ok(r.message.length > 0, 'a message is required');
  }
});

test('5g: install:confirm storage pipeline rejects malformed meta without writing', () => {
  const root = tmp('root');
  const dataDir = tmp('data');
  // The confirm channel coerces name/version to strings before this call;
  // the storage layer itself refuses bad file contents (null / non-string /
  // empty) without writing anything.
  const cases: Array<{ fileContents: unknown }> = [
    { fileContents: null },
    { fileContents: 42 },
    { fileContents: '' },
    { fileContents: undefined }
  ];
  for (const c of cases) {
    const r = installUserExtension({
      dataDir,
      extensionsRoot: root,
      id: 'snapsrc',
      name: 'x',
      version: '1.0.0',
      sourceUrl: 'https://example.com/a.js',
      rawUrl: 'https://raw.example.com/a.js',
      fileContents: c.fileContents as string
    });
    assert.equal(r.ok, false, 'must be refused: ' + JSON.stringify(c));
  }
  // Nothing was written: no extension folder, no registry file.
  assert.equal(fs.existsSync(path.join(dataDir, 'extensions', 'snapsrc')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'user-extensions.json')), false);
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('5g: extensions:remove pipeline rejects malformed ids without side effects', () => {
  const dataDir = tmp('data');
  const ids: Array<unknown> = [null, undefined, '', {}, 42, 'a/b', 'UPPER', '..'];
  for (const id of ids) {
    const r = removeUserExtension(dataDir, id as string);
    assert.equal(r.ok, false, 'must be refused: ' + String(id));
  }
  assert.equal(fs.existsSync(path.join(dataDir, 'user-extensions.json')), false);
  fs.rmSync(dataDir, { recursive: true, force: true });
});
