#!/usr/bin/env node
/**
 * the gate that can see the one thing no existing
 * gate could: that the shipped bundle PARSES. `scripts/check-win-build.mjs`
 * proves the shape of a build (PE header, icon, runtime files, asar
 * contents, sqlite prebuild for the right platform, no test leftovers), and
 * says so at the end that structural checks are structural: it never parses
 * a shipped file, so a JavaScript compile error in a handed-out folder is
 * invisible to it.
 *
 *   node scripts/boot-check.mjs                     # the build dist:win just made
 *   node scripts/boot-check.mjs windows-build/Sakuga-Windows-x64
 *   node scripts/boot-check.mjs --pre-package       # the tree's code, before packaging
 *
 * What it measures, in the order the report reads them:
 *
 *  1. every `.js` inside the shipped asar parses (`node --check`, one spawn
 *     per file): this is the shipped copy, the one the runtime loads, so it
 *     is checked FIRST rather than inferred from the tree on disk;
 *  2. every `.js` in the current `dist/` parses, same method;
 *  3. the shipped asar contains exactly the current `dist/`, byte-identical
 * per file: the bug class the notes already recorded twice —
 *     "an earlier build of the same tree was handed out after the docs
 *     sweep" — seen as what it is, a folder whose code is not the code the
 *     tree has;
 *  4. the version claim is NOT re-made here: `scripts/check-win-build.mjs`
 *     already asserts the packaged version equals the repo's, and two
 *     scripts claiming one fact drift. This gate calls that script on the
 *     same path and reports what it said.
 *
 * A path argument is checked; it is never ignored (is the precedent:
 * a gate that claims to check what it was pointed at).
 */
import { listPackage, extractFile } from '@electron/asar';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { checkRequires } from './lib/require-graph.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PRE_PACKAGE = process.argv.includes('--pre-package');
const ARG = process.argv.filter((a) => a !== '--pre-package')[2];
const OUT = path.resolve(ARG || path.join(ROOT, 'release', 'win-unpacked'));
const DIST = path.join(ROOT, 'dist');

const ok = (label, extra = '') =>
  console.log(`ok   ${label}${extra ? ` (${extra})` : ''}`);
const fails = [];
const bad = (label, why) => {
  fails.push(`${label}: ${why}`);
  console.log(`FAIL ${label}: ${why}`);
};
const check = (cond, label, why, extra = '') => (cond ? ok(label, extra) : bad(label, why));

/** The packaging config's own exclusions (`build.files` entries starting with
 * "!"), as a matcher. A file the build is configured not to ship is not a
 * difference between the asar and the tree — and the shape gate separately
 * asserts that none of those kinds of leftovers ARE in the asar. Reading the
 * patterns here is what keeps the two gates reading one rule. */
const repoPkgForFiles = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const EXCLUDE_PATTERNS = (
  (repoPkgForFiles.build?.files ?? []).filter((f) => typeof f === 'string' && f.startsWith('!'))
).map((f) => f.slice(1));
function globToRegExp(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        out += '.*';
        i++;
        if (pattern[i + 1] === '/') i++;
      } else {
        out += '[^/]*';
      }
    } else if (c === '{') {
      const end = pattern.indexOf('}', i);
      const parts = pattern.slice(i + 1, end).split(',');
      out += '(?:' + parts.join('|') + ')';
      i = end;
    } else if (".+?^$()|[]\\".includes(c)) {
      out += '\\' + c;
    } else {
      out += c;
    }
  }
  return new RegExp('^' + out + '$');
}
const EXCLUDED = EXCLUDE_PATTERNS.map((p) => [p, globToRegExp(p)]);
const excludedBy = (relPath) => {
  for (const [pat, re] of EXCLUDED) if (re.test(relPath)) return pat;
  return null;
};

/** Every `.js` under a directory, sorted, so the report is a stable list. */
function jsUnder(rootDir) {
  if (!fs.existsSync(rootDir)) return [];
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(rootDir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.name.endsWith('.js')) out.push(r);
    }
  };
  walk('');
  return out.sort();
}

/** `node --check` on a file. Returns the first line of the error, or null. */
function parseFile(file) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  // Node's spawn result names the exit status `status` (`code` is the older
  // alias and reads undefined on this runtime): asking the wrong one makes a
  // file that parsed look like a file that did not run.
  const status = r.status ?? r.code;
  if (status === 0) return null;
  const err = [
    ...(r.stderr || '').split('\n'),
    ...(r.stdout || '').split('\n')
  ].filter((s) => s.trim().length > 0);
  return err.length ? err[0] : `node --check exited ${status === undefined ? 'spawned but did not report a status' : status}`;
}

/** Parse a code string the way a runtime would: through a temp file. */
function parseCode(name, code) {
  const tmp = path.join(
    mkTempDir(),
    // the name carries the path so a failure says which file it was
    name.replace(/[\\/]/g, '+') + '.js'
  );
  fs.writeFileSync(tmp, code);
  const err = parseFile(tmp);
  fs.rmSync(tmp, { recursive: true, force: true });
  return err;
}
let mkTempCounter = 0;
function mkTempDir() {
  const d = path.join(os.tmpdir(), `sakuga-boot-check-${process.pid}-${mkTempCounter++}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Pre-package mode: the tree's own code, before anything is handed out.
 *  `dist:win` runs this first, so a bundle that does not parse stops the
 *  packaging rather than reaching a folder nobody opened. */
if (PRE_PACKAGE) {
  const preFiles = jsUnder(DIST);
  const preBroken = [];
  for (const f of preFiles) {
    const err = parseFile(path.join(DIST, f));
    if (err !== null) preBroken.push(`${f} -> ${err}`);
  }
  // parsing is not enough — every require must land on a
  // file the package ships. The pre-fix tree failed exactly here.
  const req = checkRequires({
    files: preFiles.map((f) => `dist/${f}`),
    read: (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8'),
    exists: (rel) => fs.existsSync(path.join(ROOT, rel)) && fs.statSync(path.join(ROOT, rel)).isFile(),
    ships: (rel) => excludedBy(rel) === null,
    dependencies: Object.keys(repoPkgForFiles.dependencies ?? {})
  });
  if (preBroken.length === 0 && req.problems.length === 0) {
    console.log(`PASS boot-check (pre-package) - ${preFiles.length} .js in dist/ parse, ${req.checked} requires resolve to shipped files`);
    process.exit(0);
  }
  if (preBroken.length > 0) {
    console.log('FAIL boot-check (pre-package): ' + preBroken.length + ' file(s) in dist/ do not parse');
    for (const b of preBroken.slice(0, 10)) console.log('  - ' + b);
  }
  if (req.problems.length > 0) {
    console.log('FAIL boot-check (pre-package): ' + req.problems.length + ' require(s) do not resolve to a shipped file');
    for (const p of req.problems.slice(0, 10)) console.log(`  - ${p.file}: require('${p.spec}') -> ${p.why}`);
  }
  process.exit(1);
}

console.log('boot-check: ' + OUT);
if (!fs.existsSync(OUT)) {
  console.log('FAIL build folder not found: ' + OUT + ' (run npm run dist:win first)');
  process.exit(1);
}

// ---------------------------------------------------------------- 1. the shipped code
const asarPath = path.join(OUT, 'resources', 'app.asar');
check(fs.existsSync(asarPath), 'resources/app.asar exists', 'no asar in ' + OUT, asarPath);
const allEntries = fs.existsSync(asarPath) ? listPackage(asarPath) : [];
// listPackage names directories as well as files (`/dist/core` is an entry).
// The comparison below is about bytes, so only entries that no other entry
// sits inside are files.
const entries = allEntries.filter((p) => !allEntries.some((q) => q !== p && q.startsWith(p + '/')));
const shipped = entries.filter((e) => e.startsWith('/dist/') && e.endsWith('.js'));
check(shipped.length > 0, 'the asar carries the built code', 'no /dist/*.js entries inside', `${entries.length} entries`);

let parsed = 0;
let firstParseFailure = null;
for (const e of shipped) {
  const err = parseCode(e, extractFile(asarPath, e.slice(1)));
  if (err === null) parsed++;
  else if (firstParseFailure === null) firstParseFailure = [e, err];
}
check(
  firstParseFailure === null,
  `every .js inside the shipped asar parses (${parsed} of ${shipped.length})`,
  firstParseFailure === null ? '' : `${firstParseFailure[0]} -> ${firstParseFailure[1]}`,
  `${parsed} files`
);

// ---------------------------------------------------------------- 2. the tree's own code
const distFiles = jsUnder(DIST);
let distParsed = 0;
const distBroken = [];
for (const f of distFiles) {
  const err = parseFile(path.join(DIST, f));
  if (err === null) distParsed++;
  else distBroken.push(`${f} -> ${err}`);
}
check(
  distBroken.length === 0,
  `every .js in the current dist/ parses (${distParsed} of ${distFiles.length})`,
  distBroken.slice(0, 3).join(' | '),
  `${distParsed} files`
);

// ---------------------------------------------------------------- 3. asar == dist
const asarDist = entries.filter((e) => e.startsWith('/dist/'));
const diskDist = (
  (() => {
    const all = [];
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(DIST, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(r);
        else all.push(r);
      }
    };
    if (fs.existsSync(DIST)) walk('');
    return all.sort();
  })()
).map((f) => `/dist/${f}`);
const wanted = diskDist.filter((p) => excludedBy(p.slice(1)) === null);
const skipped = diskDist.filter((p) => excludedBy(p.slice(1)) !== null);
const notShipped = wanted.filter((p) => !asarDist.includes(p));
const notOnDisk = asarDist.filter((p) => !diskDist.includes(p));
if (skipped.length > 0) {
  ok(
    'files the packaging config says not to ship are left out of the comparison',
    `${skipped.length} files: ${skipped.slice(0, 3).join(', ')} (asked by ${[...new Set(skipped.map((p) => excludedBy(p.slice(1))))].join(', ')})`
  );
}
check(
  notShipped.length === 0,
  `the asar carries every file the current dist/ ships (${wanted.length})`,
  notShipped.slice(0, 5).join(', '),
  `${wanted.length} files`
);
check(
  notOnDisk.length === 0,
  'the asar carries nothing the current dist/ does not have',
  notOnDisk.slice(0, 5).join(', '),
  `${asarDist.length} entries`
);
let compared = 0;
const differs = [];
for (const p of wanted) {
  if (!asarDist.includes(p)) continue;
  const shippedBytes = extractFile(asarPath, p.slice(1));
  const diskBytes = fs.readFileSync(path.join(ROOT, p));
  compared++;
  if (!shippedBytes.equals(diskBytes)) differs.push(p);
}
check(
  differs.length === 0,
  `the shipped asar is byte-identical to the current dist/ (${compared} files compared)`,
  differs.slice(0, 5).join(', '),
  `${compared} files`
);

// ---------------------------------------------------------------- 4. one version claim
// Delegation, not duplication: check-win-build.mjs already asserts the
// packaged version equals the repo's, and this gate must not re-claim it.
const cw = spawnSync(
  process.execPath,
  [path.join(ROOT, 'scripts', 'check-win-build.mjs'), OUT],
  { encoding: 'utf8' }
);
const cwOut = (cw.stdout || '') + (cw.stderr || '');
const cwFails = cwOut.split('\n').filter((s) => s.startsWith('FAIL '));
const cwCount = /PASS check-win-build ([^ ]+) - (\d+) assertions/.exec(cwOut);
const cwStatus = (cw === null ? undefined : cw.status ?? cw.code);
check(
  cwStatus === 0,
  'the shape gate passes on the same folder (its own assertions, not re-made here)',
  cwFails.slice(0, 3).join(' | ') || `check-win-build exited ${cwStatus === undefined ? 'spawned but did not report a status' : cwStatus}`,
  cwCount ? `${cwCount[2]} assertions on ${cwCount[1]}` : ''
);
for (const line of cwFails.slice(0, 5)) {
  console.log('  from check-win-build: ' + line);
}

console.log('');
if (fails.length) {
  console.log('FAIL boot-check: ' + fails.length + ' problem(s) in ' + OUT);
  for (const f of fails) console.log('  - ' + f);
  process.exit(1);
}
console.log(
  `PASS boot-check ${OUT} - ${parsed} shipped .js parsed, ${distParsed} from the tree, ${compared} compared byte-for-byte, plus the shape gate on the same folder`
);
console.log('Parses, not runs: a bundle that parses is a bundle the runtime can load; whether it runs on Windows is still the hand-test in START-HERE-WINDOWS.txt.');
