/** Anime4K presets and the mpv hook-format subset, over the vendored official files. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ANIME4K_MODES, anime4kChain, evalRpn, fragmentSource, parseHookShader } from '../shared/anime4k';

const DIR = path.join(import.meta.dirname, '..', 'ui', 'anime4k', 'glsl');
const read = (name: string): string => fs.readFileSync(path.join(DIR, `${name}.glsl`), 'utf8');

test('every mode, both qualities, names only vendored files (the official presets)', () => {
  for (const m of ANIME4K_MODES) {
    for (const q of ['hq', 'fast'] as const) {
      const chain = anime4kChain(m.id, q);
      assert.ok(chain.length >= 4, `${m.id} ${q}`);
      assert.equal(chain[0], 'Anime4K_Clamp_Highlights');
      for (const f of chain) assert.ok(fs.existsSync(path.join(DIR, `${f}.glsl`)), `${f}.glsl is vendored`);
    }
  }
  assert.deepEqual(anime4kChain('A', 'hq'), [
    'Anime4K_Clamp_Highlights',
    'Anime4K_Restore_CNN_VL',
    'Anime4K_Upscale_CNN_x2_VL',
    'Anime4K_AutoDownscalePre_x2',
    'Anime4K_AutoDownscalePre_x4',
    'Anime4K_Upscale_CNN_x2_M'
  ]);
  assert.deepEqual(anime4kChain('CA', 'fast'), [
    'Anime4K_Clamp_Highlights',
    'Anime4K_Upscale_Denoise_CNN_x2_M',
    'Anime4K_AutoDownscalePre_x2',
    'Anime4K_AutoDownscalePre_x4',
    'Anime4K_Restore_CNN_S',
    'Anime4K_Upscale_CNN_x2_S'
  ]);
  assert.deepEqual(anime4kChain('off', 'hq'), []);
});

test('every vendored file parses, and every size / condition evaluates', () => {
  const sizes: Record<string, { w: number; h: number }> = {
    MAIN: { w: 1920, h: 1080 },
    NATIVE: { w: 1920, h: 1080 },
    OUTPUT: { w: 3840, h: 2160 },
    HOOKED: { w: 1920, h: 1080 }
  };
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.glsl'))) {
    const passes = parseHookShader(fs.readFileSync(path.join(DIR, f), 'utf8'));
    assert.ok(passes.length > 0, f);
    for (const p of passes) {
      assert.ok(['MAIN', 'PREKERNEL'].includes(p.hook), `${f}: hook ${p.hook}`);
      assert.match(p.body, /vec4 hook\(\)/, `${f}: ${p.desc} has hook()`);
      for (const b of p.binds) if (!sizes[b] && b !== 'HOOKED') sizes[b] = { w: 1920, h: 1080 };
      for (const e of [p.width, p.height, p.when]) if (e) assert.ok(Number.isFinite(evalRpn(e, (n) => sizes[n] ?? null)), `${f}: ${e}`);
      if (p.save) sizes[p.save] = { w: 1920, h: 1080 };
      assert.match(fragmentSource(p), /^#version 300 es/);
    }
  }
});

test('RPN: sizes and conditions as mpv evaluates them', () => {
  const s = (n: string) => ({ MAIN: { w: 960, h: 540 }, OUTPUT: { w: 1920, h: 1080 }, NATIVE: { w: 960, h: 540 } } as Record<string, { w: number; h: number }>)[n] ?? null;
  assert.equal(evalRpn('MAIN.w 2 *', s), 1920);
  assert.equal(evalRpn('OUTPUT.w MAIN.w / 1.200 > OUTPUT.h MAIN.h / 1.200 > *', s), 1);
  // AutoDownscalePre x2: only when the screen is 1.2x-2x the source
  assert.equal(evalRpn('OUTPUT.w NATIVE.w / 2.0 < OUTPUT.h NATIVE.h / 2.0 < * OUTPUT.w NATIVE.w / 1.2 > OUTPUT.h NATIVE.h / 1.2 > * *', s), 0);
  assert.throws(() => evalRpn('NOPE.w', s));
  assert.throws(() => evalRpn('1 2', s));
});

test('the clamp shader: two MAIN passes into STATSMAX (read and written), then PREKERNEL', () => {
  const p = parseHookShader(read('Anime4K_Clamp_Highlights'));
  assert.deepEqual(p.map((x) => x.hook), ['MAIN', 'MAIN', 'PREKERNEL']);
  assert.equal(p[1].save, 'STATSMAX');
  assert.ok(p[1].binds.includes('STATSMAX'), 'reads what it writes: needs a fresh texture');
  assert.equal(p[0].components, 1);
  assert.match(fragmentSource(p[0]), /#define MAIN_texOff/, 'MAIN macros exist while hooking MAIN');
});

test('the upscale ends by replacing MAIN at twice the size', () => {
  const p = parseHookShader(read('Anime4K_Upscale_CNN_x2_S'));
  const last = p[p.length - 1];
  assert.equal(last.save, 'MAIN');
  assert.equal(evalRpn(last.width!, () => ({ w: 100, h: 50 })), 200);
});
