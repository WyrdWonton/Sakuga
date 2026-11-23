/**
 * every require a shipped file makes must land on a
 * file the package ships.
 *
 * 's gate parsed every shipped `.js` but never followed a require, so a
 * packaged build whose main file required `../tests/fixtures/mobile-seed`
 * (excluded by `build.files`) passed it and died on Windows at launch. This
 * module follows the literal requires of compiled CommonJS:
 *
 *  - relative specifiers ("./x", "../x") must resolve (x, x.js, x.json,
 *    x/index.js) to a file that EXISTS and that the packaging config SHIPS;
 *  - bare specifiers must be a Node builtin, `electron`, or a package named in
 *    `dependencies` (devDependencies are not installed into the package).
 *
 * Pure: the caller passes how to read a file, whether a path exists and
 * whether the package ships it, so the same function checks the tree before
 * packaging and an extracted asar after it, and the unit test drives it with
 * an in-memory tree.
 */
import { builtinModules } from 'node:module';
import path from 'node:path';

const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

/** Remove block comments and whole-line `//` comments (tsc keeps comments,
 *  and comments mention paths); string contents are left alone. */
export function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
}

/** The literal specifiers of `require("...")` calls in a file. */
export function requiresOf(code) {
  const out = [];
  const re = /\brequire\(\s*(['"])([^'"\n]+)\1\s*\)/g;
  for (const m of stripComments(code).matchAll(re)) out.push(m[2]);
  return out;
}

/** The package name a bare specifier refers to ("@a/b/c" -> "@a/b"). */
export function packageNameOf(spec) {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * @param {object} o
 * @param {string[]} o.files       posix paths relative to the package root
 * @param {(rel: string) => string} o.read
 * @param {(rel: string) => boolean} o.exists
 * @param {(rel: string) => boolean} o.ships
 * @param {Set<string>|string[]} o.dependencies
 * @returns {{ checked: number, problems: Array<{ file: string, spec: string, why: string }> }}
 */
export function checkRequires({ files, read, exists, ships, dependencies }) {
  const deps = new Set(dependencies);
  const problems = [];
  let checked = 0;
  for (const file of files) {
    for (const spec of requiresOf(read(file))) {
      checked++;
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
        const candidates = [base, `${base}.js`, `${base}.json`, `${base}/index.js`];
        const hit = candidates.find((c) => exists(c));
        if (hit === undefined) problems.push({ file, spec, why: `no file at ${base}(.js|.json|/index.js)` });
        else if (!ships(hit)) problems.push({ file, spec, why: `${hit} exists but the package does not ship it` });
        continue;
      }
      if (BUILTINS.has(spec) || spec === 'electron') continue;
      const name = packageNameOf(spec);
      if (!deps.has(name)) problems.push({ file, spec, why: `"${name}" is not in package.json dependencies` });
    }
  }
  return { checked, problems };
}
