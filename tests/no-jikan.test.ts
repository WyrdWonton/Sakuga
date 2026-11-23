/**
 * the guard that stops the deleted provider creeping back.
 *
 * The unofficial MyAnimeList mirror that used to sit behind every Discover pane
 * was removed in this release: it added a second timeout in front of the real
 * answer and it never came back up. The app now speaks GraphQL to
 * AniList and, when a Client ID is configured, to the official MyAnimeList API.
 * Nothing in the shipped app may talk to, or address, the deleted mirror again.
 *
 * Two rules, because they protect different things:
 *
 *  A. Host and path forms (`<word>.moe`, `/v4/anime`, a `<word>Url` builder…)
 *     are banned EVERYWHERE, comments included. A comment that quotes a live
 *     URL for it is how a copy-paste reintroduction starts.
 *  B. The word itself (any case) is banned in CODE. It is allowed in a comment,
 *     because "this replaces the old breaker" is history worth keeping; it is
 *     never allowed as an identifier, a string, a channel name or a host.
 *
 * This file builds its own patterns from two fragments, so it contains zero
 * occurrences of the word it searches for — otherwise the guard would have to
 * allow-list itself, which is exactly how a guard gets weakened.
 *
 * It also carries a canary: the checker is run over synthetic sources that DO
 * mention the deleted provider, and it must report them. A guard that silently
 * walks zero files, or strips too much, is worse than no guard.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(__dirname, '..');

/** The searched word, split so this file never trips its own rule B. */
const WORD = ['ji', 'kan'].join('');

/** Source trees that ship, or that decide what ships. */
const TREES = ['core', 'shared', 'ui', 'extensions', 'scripts', 'db', 'tests'];
const SUFFIXES = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.json'
]);

/**
 * Files allowed to contain the word in CODE. Deliberately empty: every sample
 * in the test suite was replaced by an AniList sample (the redaction coverage
 * was kept, not dropped). Anything added here needs a reason.
 */
const CODE_ALLOW_LIST: string[] = [];

/** Rule A — host and path forms, banned in comments too. */
const HOST_FORMS: Array<{ re: RegExp; why: string }> = [
  { re: new RegExp(`${WORD}\\.(moe|example|test)`, 'i'), why: 'a host of the deleted mirror' },
  { re: new RegExp(`\\b${WORD}/v\\d`, 'i'), why: 'an API path of the deleted mirror' },
  {
    re: new RegExp(`\\b${WORD}(Url|Base|Fetch|Client|Request|Api)\\b`, 'i'),
    why: 'a request builder for the deleted mirror'
  }
];

/** Rule B — the bare word in executable code. */
const CODE_WORD = new RegExp(WORD, 'i');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      walk(p, out);
    } else if (SUFFIXES.has(path.extname(entry.name))) {
      out.push(p);
    }
  }
  return out;
}

/**
 * Remove line comments and block comments, keeping newlines (so reported line
 * numbers still match the file). String literals are preserved: the point is to
 * tell "a comment about the old provider" from "code that mentions it".
 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      out += c;
      i++;
      while (i < n) {
        if (src[i] === '\\') {
          out += src[i] + (src[i + 1] ?? '');
          i += 2;
          continue;
        }
        out += src[i];
        if (src[i] === quote) {
          i++;
          break;
        }
        if (src[i] === '\n' && quote !== '`') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

interface Finding {
  file: string;
  line: number;
  rule: 'host' | 'code-word';
  why: string;
  text: string;
}

function scanText(rel: string, src: string, inCodeAllowList: boolean): Finding[] {
  const findings: Finding[] = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    for (const { re, why } of HOST_FORMS) {
      if (re.test(lines[i])) {
        findings.push({ file: rel, line: i + 1, rule: 'host', why, text: lines[i].trim().slice(0, 120) });
      }
    }
  }
  if (!inCodeAllowList) {
    const code = stripComments(src).split('\n');
    for (let i = 0; i < code.length; i++) {
      if (CODE_WORD.test(code[i])) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: 'code-word',
          why: 'the deleted provider named in executable code',
          text: code[i].trim().slice(0, 120)
        });
      }
    }
  }
  return findings;
}

function scanFile(file: string, inCodeAllowList: boolean): Finding[] {
  return scanText(path.relative(ROOT, file), fs.readFileSync(file, 'utf8'), inCodeAllowList);
}

/** Scratch sample used by the canary. */
function scanSample(src: string): Finding[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-nodup-'));
  const file = path.join(dir, 'sample.ts');
  fs.writeFileSync(file, src);
  return scanFile(file, false);
}

test('canary: the checker names the deleted provider in code, strings and hosts', () => {
  const host = `https://api.${WORD}.moe/v4/seasons/now`;
  const samples: Array<{ src: string; expect: Finding['rule'] | null; note: string }> = [
    { src: `const base = '${host}';`, expect: 'host', note: 'its host in a string literal' },
    { src: `// see https://${WORD}.moe/v4/anime/1`, expect: 'host', note: 'its host in a comment' },
    { src: `async function ${WORD}Url(id: number) {}`, expect: 'host', note: 'a URL builder for it' },
    { src: `return fetch(${WORD.toUpperCase()}_BASE + '/x');`, expect: 'code-word', note: 'an identifier' },
    { src: `ch.send('mal:${WORD}Search', q);`, expect: 'code-word', note: 'a channel name' },
    { src: `// the ${WORD} mirror answered`, expect: null, note: 'a comment may remember it' },
    {
      src: "const base = 'https://graphql.anilist.co';\nmalCacheSet(seasonCacheKey(), { entries, via: 'anilist' });",
      expect: null,
      note: 'the shapes the app uses today'
    }
  ];
  for (const s of samples) {
    const f = scanSample(s.src);
    if (s.expect === null) {
      assert.deepEqual(
        f.map((x) => `${x.rule}: ${x.text}`),
        [],
        `clean sample must be clean (${s.note})`
      );
    } else {
      assert.ok(
        f.some((x) => x.rule === s.expect),
        `the guard must flag ${s.note}`
      );
    }
  }

  // The word really is absent from this file, so the guard needs no self
  // allow-list: it cannot be weakened by editing its own exception list.
  assert.equal(WORD, 'ji' + 'kan');
  assert.equal(
    scanText('self', fs.readFileSync(__filename, 'utf8'), false).length,
    0,
    'this guard must pass its own rules: no self allow-list'
  );
});

test('no trace of the deleted provider in the shipped app or its harness', () => {
  const findings: Finding[] = [];
  let files = 0;
  for (const tree of TREES) {
    const dir = path.join(ROOT, tree);
    if (!fs.existsSync(dir)) continue;
    for (const file of walk(dir)) {
      files++;
      findings.push(...scanFile(file, CODE_ALLOW_LIST.includes(path.relative(ROOT, file))));
    }
  }
  // A guard that walks nothing is a green light, not a check.
  assert.ok(files > 200, `expected to walk the source trees, walked ${files} files`);
  assert.deepEqual(
    findings.map((f) => `${f.file}:${f.line} [${f.rule}] ${f.why}: ${f.text}`),
    [],
    'the mirror is deleted; nothing may address it or name it in code'
  );
});
