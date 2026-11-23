/**
 * guard: a clamped text box must let long words break.
 *
 * Why this exists: `.card-title` is clamped to two lines with `overflow: hidden`
 * and no `text-overflow: ellipsis` (the clamp does the ellipsising). A title
 * containing a token wider than the box — measured with live data:
 * "Fate/kaleid liner Prisma☆Illya: Prisma☆Phantasm", where the ☆ gives no break
 * opportunity so `Prisma☆Phantasm` is one 15-character word — sticks out of a
 * 110 px box and is cut off mid-glyph with nothing to indicate it. The phone
 * harness's D3 detector caught it (scrollWidth 116 > clientWidth 110), which is
 * exactly what D3 is for.
 *
 * The lesson recorded here is structural rather than cosmetic: a clamp is only
 * safe when the text can break. Rather than patch one selector and forget the
 * next, every rule that clamps must also declare a break rule.
 *
 * The checker is exercised on synthetic CSS as well as the real stylesheets, so
 * a parser bug cannot turn this into a vacuous pass.
 */
import assert from 'node:assert';
import { test } from 'node:test';
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const SHEETS = ['ui/app.css', 'ui/mobile.css']

/** Comment/line-strip tolerant rule scanner: returns `{selector, body}` blocks. */
function blocks(css: string): { selector: string; body: string }[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: { selector: string; body: string }[] = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(clean))) {
    out.push({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] })
  }
  return out
}

/**
 * Rules that clamp to a fixed number of lines but never let a word break.
 * `-webkit-line-clamp: unset` is not a clamp, so it is ignored.
 */
function clampedWithoutBreak(css: string): string[] {
  const bad: string[] = []
  for (const b of blocks(css)) {
    const clamp = /-webkit-line-clamp:\s*(\d+)\s*(?:!important)?\s*;/.exec(b.body)
    if (!clamp) continue
    if (/overflow-wrap:|word-break:/m.test(b.body)) continue
    bad.push(b.selector)
  }
  return bad
}

test('no clamped rule clips long words', () => {
  for (const rel of SHEETS) {
    const css = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    const offenders = clampedWithoutBreak(css)
    assert.deepEqual(
      offenders,
      [],
      `${rel}: clamped text boxes must declare overflow-wrap or word-break: ${offenders.join(', ')}`
    )
  }
})

test('the scanner really sees the clamped rules it claims to police', () => {
  // Without this, a regex that matched nothing would make the test above
  // pass for the wrong reason. Counted from the real files, so the number is
  // a fact about the stylesheets rather than a guess.
  let clamped = 0
  for (const rel of SHEETS) {
    const css = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    for (const b of blocks(css)) {
      if (/-webkit-line-clamp:\s*\d+/.test(b.body)) clamped++
    }
  }
  assert.ok(clamped >= 9, `expected at least 9 clamped rules, scanner found ${clamped}`)
})

test('control: a clamp without a break rule is reported', () => {
  const css = `
    .bad { -webkit-line-clamp: 2; overflow: hidden; }
    .good { -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
    .also-good { -webkit-line-clamp: 3; word-break: break-word; }
    .not-a-clamp { -webkit-line-clamp: unset; }
  `
  assert.deepEqual(clampedWithoutBreak(css), ['.bad'])
})
