#!/usr/bin/env node
// Step 6c: structural checks on the Windows build, run from Linux.
//
// This cannot prove the app RUNS on Windows - there is no Windows machine in
// reach, and running an .exe under wine is not a test of the app. What it CAN
// prove, exactly, is that the bundle is the one we built: a real x64 Windows
// executable, the Electron runtime files Chromium needs, our code and all four
// built-in extensions inside app.asar, the sqlite binary for win32-x64 (and no
// other platform's), and no test or source-map leftovers. If any of those is
// wrong the build is wrong, and every one of them is wrong in a way that is
// invisible until someone tries to run it.
//
//   npm run dist:win && npm run check:win
import { listPackage, extractFile } from '@electron/asar';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
// The folder to check. Argv first, because the release docs (and the build
// notes header) say `node scripts/check-win-build.mjs windows-build/Sakuga-Windows-x64`
// - and until the script read ONLY the environment variable, so
// that documented command quietly checked release/win-unpacked instead of the
// copy it was pointed at. Passing a path that is ignored is worse than an error:
// the run prints "PASS" and the reader believes the copy was verified.
const OUT =
  process.argv[2] || process.env.SAKUGA_WIN_DIR || path.join(ROOT, 'release', 'win-unpacked');

let failures = 0;
const repoPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
let assertions = 0;
const ok = (label, extra = '') => {
  assertions++;
  console.log(`ok   ${label}${extra ? ` (${extra})` : ''}`);
};
const bad = (label, why) => { failures++; console.log(`FAIL ${label}: ${why}`); };
const check = (cond, label, why, extra = '') => (cond ? ok(label, extra) : bad(label, why));

if (!fs.existsSync(OUT)) {
  console.error(`no build at ${OUT} - run: npm run dist:win`);
  process.exit(2);
}

// ---------------------------------------------------------------- executable
const exe = path.join(OUT, 'Sakuga.exe');
check(fs.existsSync(exe), 'Sakuga.exe exists', 'missing', exe);
if (fs.existsSync(exe)) {
  const buf = fs.readFileSync(exe);
  check(buf.slice(0, 2).toString('latin1') === 'MZ', 'Sakuga.exe has an MZ header', 'not a PE file');
  const peOff = buf.readUInt32LE(0x3c);
  const sig = buf.slice(peOff, peOff + 4).toString('latin1');
  const machine = buf.readUInt16LE(peOff + 4);
  check(sig === 'PE\0\0', 'Sakuga.exe is a PE image', `bad PE signature ${JSON.stringify(sig)}`);
  check(machine === 0x8664, 'Sakuga.exe is x64', `machine 0x${machine.toString(16)}, expected 0x8664`);
  // Version metadata inside the exe is what Windows Explorer and the taskbar
  // property sheet show. electron-builder writes it during executable resource
  // editing (package.json build.win.signExecutable:false keeps that step and
  // skips only code signing). If these strings are gone, the icon/version step
  // silently stopped running and the exe looks like a random Electron build.
  check(buf.includes(Buffer.from('FileVersion', 'utf16le')), 'Sakuga.exe carries a VERSION resource', 'no FileVersion string in UTF-16');
  check(buf.includes(Buffer.from(repoPkg.version, 'utf16le')), `Sakuga.exe FileVersion mentions the app version ${repoPkg.version}`, 'the exe still carries Electron\'s own version');
  check(buf.includes(Buffer.from('Sakuga', 'utf16le')), 'Sakuga.exe carries the product name', 'product name not embedded');
  // Icon: electron-builder embeds the PNG payloads of build.win.icon verbatim,
  // so this is an exact byte test. Mutation control (run by hand once): the stock
  // electron.exe inside the Electron zip contains none of these six images.
  const iconPath = path.join(ROOT, repoPkg.build?.win?.icon ?? '');
  if (fs.existsSync(iconPath)) {
    const ico = fs.readFileSync(iconPath);
    const count = ico.readUInt16LE(4);
    const missing = [];
    for (let i = 0; i < count; i++) {
      const e = 6 + i * 16;
      const pxW = ico[e] || 256, pxH = ico[e + 1] || 256;
      const off = ico.readUInt32LE(e + 12), size = ico.readUInt32LE(e + 8);
      if (!buf.includes(ico.subarray(off, off + Math.min(size, 256)))) missing.push(`${pxW}x${pxH}`);
    }
    check(missing.length === 0, `Sakuga.exe carries every image from ${repoPkg.build.win.icon}`, `missing icon image(s): ${missing.join(', ')}`, `${count} sizes`);
  } else {
    bad('icon file configured in package.json', `${repoPkg.build?.win?.icon} not found in the repo`);
  }
  ok('Sakuga.exe size', `${(buf.length / 1024 / 1024).toFixed(1)} MB`);
}

// ------------------------------------------------------- electron runtime bits
// Verified against the electron-an earlier version-win32-x64 zip this build was made from
// (`unzip -l ~/.cache/electron/*/electron-an earlier version-win32-x64.zip`): Electron 44
// ships no libEGL.dll / libGLESv2.dll (the GL path lives behind
// d3dcompiler_47/dxcompiler/vk_swiftshader), and electron-builder renames
// `electron.exe` -> Sakuga.exe, `LICENSE` -> LICENSE.electron.txt, and drops
// resources/default_app.asar and the `version` file. The zip comparison below
// re-derives that list, so it stays honest when Electron changes.
const REQUIRED = [
  'resources/app.asar',
  'icudtl.dat',
  'ffmpeg.dll',
  'resources.pak',
  'chrome_100_percent.pak',
  'chrome_200_percent.pak',
  'v8_context_snapshot.bin',
  'snapshot_blob.bin',
  'locales/en-US.pak',
  'd3dcompiler_47.dll',
  'dxcompiler.dll',
  'vk_swiftshader.dll',
  'vulkan-1.dll',
  'LICENSE.electron.txt',
];
for (const rel of REQUIRED) {
  check(fs.existsSync(path.join(OUT, rel)), `runtime file ${rel}`, 'missing from the build');
}
if (fs.existsSync(path.join(OUT, 'version'))) {
  ok('Electron version file', fs.readFileSync(path.join(OUT, 'version'), 'utf8').trim());
}

// Compare the top level against the Electron zip it was assembled from, so a
// partially extracted or hand-edited folder is caught rather than trusted.
const RENAMES = new Map([['electron.exe', 'Sakuga.exe'], ['LICENSE', 'LICENSE.electron.txt']]);
const DROPPED = new Set(['resources/default_app.asar', 'version']);
const zipGlob = path.join(os.homedir(), '.cache', 'electron');
const buildTop = new Set(
  (function walk(rel) {
    const out = [];
    for (const e of fs.readdirSync(path.join(OUT, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) out.push(...walk(r));
      else out.push(r);
    }
    return out;
  })(''),
);
let zipFound = null;
if (fs.existsSync(zipGlob)) {
  for (const dir of fs.readdirSync(zipGlob)) {
    for (const f of fs.readdirSync(path.join(zipGlob, dir))) {
      if (/^electron-v[\d.]+-win32-x64\.zip$/.test(f)) zipFound = path.join(zipGlob, dir, f);
    }
  }
}
if (!zipFound) {
  ok('electron win32 zip not in cache - zip comparison skipped', 'fallback list checked above');
} else {
  const listing = spawnSync('unzip', ['-Z1', zipFound], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const expected = [];
  for (const entry of listing) {
    if (entry.endsWith('/')) continue;
    if (DROPPED.has(entry)) continue;
    expected.push(RENAMES.get(entry) ?? entry);
  }
  const missingFromBuild = expected.filter((f) => !buildTop.has(f));
  check(missingFromBuild.length === 0, `build has every file ${path.basename(zipFound)} ships (minus builder drops)`, `missing ${missingFromBuild.join(', ')}`, `${expected.length} files`);
  const extra = [...buildTop].filter((f) => !expected.includes(f) && !DROPPED.has(f) && !f.startsWith('resources/app.asar') && !f.startsWith('locales/'));
  check(extra.length === 0, 'no unexpected files added to the runtime folder', `extra ${extra.join(', ')}`);
  ok('compared against', zipFound);
}

// ------------------------------------------------------------------- the asar
const asarPath = path.join(OUT, 'resources', 'app.asar');
const entries = fs.existsSync(asarPath) ? listPackage(asarPath) : [];
check(fs.existsSync(asarPath), 'resources/app.asar exists', 'missing');
const has = (p) => entries.includes(p);
const any = (re) => entries.some((e) => re.test(e));

for (const p of ['/dist/core/boot.js', '/dist/core/main.js', '/dist/renderer/index.html', '/package.json', '/docs/guide.md', '/LICENSE', '/extensions/registry.json']) {
  check(has(p), `asar contains ${p}`, 'not packaged');
}

// The four built-in extensions. Each one must be a directory in the repo AND
// inside the asar - the registry is loaded from the packaged copy, so a
// directory that exists only in the working tree ships as nothing.
const extDirs = fs.readdirSync(path.join(ROOT, 'extensions')).filter((d) => fs.statSync(path.join(ROOT, 'extensions', d)).isDirectory());
check(extDirs.length >= 4, 'repo has the built-in extensions', `only ${extDirs.join(', ')}`, extDirs.join(', '));
for (const dir of extDirs) {
  check(has(`/extensions/${dir}/index.js`), `asar ships extensions/${dir}/index.js`, 'extension not packaged');
}
// registry <-> directories: the registry must not name an extension that is not
// in the package (it would look installed and then fail to load).
if (has('/extensions/registry.json')) {
  // NB: listPackage() returns paths WITH a leading slash, extractFile() wants one WITHOUT.
  const reg = JSON.parse(extractFile(asarPath, 'extensions/registry.json').toString('utf8'));
  const listed = (reg.extensions ?? reg).map?.((e) => e.folder ?? e.id ?? e) ?? [];
  const missing = listed.filter((id) => !has(`/extensions/${id}/index.js`));
  check(missing.length === 0, 'every registry entry is packaged', `registry names ${missing.join(', ')} but those files are not in the asar`, listed.join(', '));
}

// the entry point package.json points at must exist inside the asar
const pkg = JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'));
check(pkg.version === repoPkg.version, 'packaged version matches the repo', `asar ${pkg.version} vs repo ${repoPkg.version}`, pkg.version);
check(pkg.main && has(`/${pkg.main.replace(/^\.\//, '')}`), `package.json main (${pkg.main}) is packaged`, 'main points at a file that is not in the asar');

// renderer assets referenced by index.html must be inside the asar
if (has('/dist/renderer/index.html')) {
  const html = extractFile(asarPath, 'dist/renderer/index.html').toString('utf8');
  const refs = [...html.matchAll(/(?:src|href)="(\/(?:assets|[^"]*\.(?:js|css))[^"]*)"/g)].map((m) => m[1]);
  const missingRefs = refs.filter((r) => !has(`/dist/renderer${r}`));
  check(missingRefs.length === 0, 'index.html asset references resolve', `missing ${missingRefs.join(', ')}`, refs.join(', '));
}

// nothing that should have been filtered out
const junk = [
  ...entries.filter((e) => e.startsWith('/dist/tests')),
  ...entries.filter((e) => e.endsWith('.map')),
  ...entries.filter((e) => /better-sqlite3\/(deps|src)\//.test(e)),
];
check(junk.length === 0, 'no tests / source maps / sqlite sources packaged', junk.slice(0, 5).join(', '), `${junk.length} entries`);

// sqlite binary: win32-x64 only. A linux or mac binary in here would be loaded
// and crash on start; no binary at all also crashes on start.
const prebuilds = entries.filter((e) => /better-sqlite3\/prebuilds\/[^/]+$/.test(e));
check(prebuilds.includes('/node_modules/better-sqlite3/prebuilds/win32-x64.node'), 'better-sqlite3 win32-x64 binary packaged', `found: ${prebuilds.join(', ') || 'none'}`);
const wrong = prebuilds.filter((p) => !/win32-x64\.node$/.test(p));
check(wrong.length === 0, 'no other platform sqlite binaries', wrong.join(', '));
const unpacked = path.join(OUT, 'resources', 'app.asar.unpacked', 'node_modules', 'better-sqlite3', 'prebuilds', 'win32-x64.node');
check(fs.existsSync(unpacked), 'win32-x64 sqlite binary is unpacked on disk (asarUnpack)', 'native module must live outside the asar to load');

// ------------------------------------------------------------------ size + asar integrity
const du = spawnSync('du', ['-sk', OUT], { encoding: 'utf8' });
const kb = Number.parseInt(du.stdout || '0', 10);
check(kb > 200_000 && kb < 900_000, 'build size is in range', `${(kb / 1024).toFixed(0)} MB`, `${(kb / 1024).toFixed(0)} MB`);

// Electron checks asar integrity from a hash written into the exe's resources;
// electron-builder does that step ("updating asar integrity executable resource").
// Re-derive the SHA256 the same way and report it so a Windows run can be
// compared byte-for-byte if someone suspects a copied build was tampered with.
if (fs.existsSync(asarPath)) {
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(fs.readFileSync(asarPath)).digest('hex');
  ok('app.asar sha256', hash);
  // v1 header: the asar itself carries a header size + block; sanity-check it parses.
  const headerSize = extractFile(asarPath, 'package.json').length > 0;
  check(headerSize, 'asar header parses (extractFile works)', 'corrupt asar');
}

console.log('');
if (failures) {
  console.error(`FAIL check-win-build: ${failures} problem(s) in ${OUT} (${assertions} assertion(s) before the first failure)`);
  console.error('These are structural checks. Nothing here proves the app starts on Windows;');
  console.error('that still needs a real Windows run (see START-HERE-WINDOWS.txt).');
  process.exit(1);
}
console.log(`PASS check-win-build ${OUT} - ${assertions} assertions`);
console.log('Structural only: no Windows machine was used, so "it runs there" is still a hand-test.');
