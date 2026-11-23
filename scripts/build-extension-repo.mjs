#!/usr/bin/env node
/**
 * Build an extension repository for Sakuga.
 *
 *   node scripts/build-extension-repo.mjs --src <dir> --out <dir> [--ids a,b]
 *        [--key <private key .pem>] [--changes id=text ...] [--app-version x.y.z]
 *   node scripts/build-extension-repo.mjs --new-key <path>
 *
 * --src holds one folder per extension (<id>/index.js). Each listed (or every)
 * extension is loaded to read its metadata, copied to <out>/<id>/index.js and
 * recorded in <out>/index.json with its size and SHA-256. An extension whose
 * file changed while its version did not is refused. With --key the index is
 * signed (Ed25519) into <out>/index.json.sig.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function args(argv) {
  const out = { changes: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--src') out.src = next();
    else if (a === '--out') out.out = next();
    else if (a === '--ids') out.ids = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--key') out.key = next();
    else if (a === '--new-key') out.newKey = next();
    else if (a === '--app-version') out.appVersion = next();
    else if (a === '--name') out.name = next();
    else if (a === '--changes') {
      const v = next();
      const eq = v.indexOf('=');
      if (eq < 1) throw new Error('--changes takes id=text');
      out.changes[v.slice(0, eq)] = v.slice(eq + 1);
    } else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

export function newKey(file) {
  if (fs.existsSync(file)) throw new Error(`${file} exists; refusing to overwrite a key`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  return publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
}

function metaOf(file) {
  delete require.cache[require.resolve(file)];
  const mod = require(file);
  const m = mod && mod.metadata;
  if (!m || typeof m !== 'object') throw new Error(`${file}: no metadata export`);
  const manga = m.type === 'manga' || typeof mod.getChapters === 'function';
  let site = '';
  try {
    site = m.baseUrl ? new URL(m.baseUrl).hostname.replace(/^www\./, '') : '';
  } catch {
    site = '';
  }
  return {
    id: String(m.id || ''),
    name: String(m.name || m.id || ''),
    version: String(m.version || ''),
    type: manga ? 'manga' : 'anime',
    site,
    audio: Array.isArray(m.audio) ? m.audio.filter((a) => a === 'sub' || a === 'dub') : [],
    player: m.player === 'app' || m.player === 'site' || m.player === 'mixed' ? m.player : null,
    minAppVersion: typeof m.minAppVersion === 'string' ? m.minAppVersion : null
  };
}

export function build(o) {
  if (!o.src || !o.out) throw new Error('--src and --out are required');
  const appVersion = o.appVersion || JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const indexFile = path.join(o.out, 'index.json');
  let old = { format: 1, name: o.name || 'Sakuga extensions', extensions: [] };
  if (fs.existsSync(indexFile)) old = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const byId = new Map((old.extensions || []).map((e) => [e.id, e]));
  const ids = o.ids || fs.readdirSync(o.src, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(o.src, d.name, 'index.js'))).map((d) => d.name);
  const changed = [];
  for (const folder of ids.sort()) {
    const file = path.resolve(o.src, folder, 'index.js');
    if (!fs.existsSync(file)) throw new Error(`${file} does not exist`);
    const meta = metaOf(file);
    if (meta.id !== folder) throw new Error(`${folder}: metadata.id is "${meta.id}"; it must match the folder name`);
    if (!/^[a-z0-9_-]{1,64}$/.test(meta.id) || meta.id === 'mock' || meta.id === 'local') throw new Error(`${folder}: invalid id`);
    if (!/^\d+(\.\d+){0,3}$/.test(meta.version)) throw new Error(`${folder}: metadata.version "${meta.version}" must be numbers and dots`);
    const buf = fs.readFileSync(file);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const prev = byId.get(meta.id);
    if (prev && prev.sha256 === sha256 && prev.version === meta.version && !o.changes[meta.id]) continue;
    if (prev && prev.sha256 !== sha256 && prev.version === meta.version) {
      throw new Error(`${meta.id}: the file changed but metadata.version is still ${meta.version}. Raise the version.`);
    }
    fs.mkdirSync(path.join(o.out, meta.id), { recursive: true });
    fs.writeFileSync(path.join(o.out, meta.id, 'index.js'), buf);
    byId.set(meta.id, {
      id: meta.id,
      name: meta.name,
      type: meta.type,
      version: meta.version,
      minAppVersion: meta.minAppVersion || appVersion,
      url: `${meta.id}/index.js`,
      sha256,
      size: buf.length,
      site: meta.site,
      audio: meta.audio,
      player: meta.player,
      changes: o.changes[meta.id] ?? (prev && prev.version === meta.version ? prev.changes : '') ?? ''
    });
    changed.push(`${meta.id} ${meta.version}`);
  }
  const index = { format: 1, name: o.name || old.name || 'Sakuga extensions', extensions: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)) };
  const text = JSON.stringify(index, null, 2) + '\n';
  fs.mkdirSync(o.out, { recursive: true });
  fs.writeFileSync(indexFile, text);
  if (o.key) {
    const key = crypto.createPrivateKey(fs.readFileSync(o.key));
    const sig = crypto.sign(null, Buffer.from(text, 'utf8'), key).toString('base64');
    fs.writeFileSync(indexFile + '.sig', sig + '\n');
  }
  return { changed, count: index.extensions.length, signed: !!o.key };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const o = args(process.argv.slice(2));
    if (o.newKey) {
      console.log('public key (SPKI, base64):');
      console.log(newKey(o.newKey));
    } else {
      const r = build(o);
      console.log(r.changed.length ? `updated: ${r.changed.join(', ')}` : 'no extension changed');
      console.log(`${r.count} extension(s) in the index${r.signed ? ', signed' : ''}.`);
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
