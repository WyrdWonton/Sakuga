/**
 * Anime4K: the official presets and the part of mpv's user-shader
 * ("hook") format the official shader files use. Pure; the WebGL2 runtime is
 * ui/anime4k/runtime.ts. Anime4K: github.com/bloc97/Anime4K (MIT).
 */

export type Anime4kMode = 'off' | 'A' | 'B' | 'C' | 'AA' | 'BB' | 'CA';
export type Anime4kQuality = 'hq' | 'fast';

export const ANIME4K_MODES: Array<{ id: Exclude<Anime4kMode, 'off'>; label: string; hint: string }> = [
  { id: 'A', label: 'Mode A', hint: 'for 1080p sources' },
  { id: 'B', label: 'Mode B', hint: 'for 720p sources' },
  { id: 'C', label: 'Mode C', hint: 'for 480p sources' },
  { id: 'AA', label: 'Mode A+A', hint: 'stronger A, slower' },
  { id: 'BB', label: 'Mode B+B', hint: 'stronger B, slower' },
  { id: 'CA', label: 'Mode C+A', hint: 'stronger C, slower' }
];

const ADS = ['Anime4K_AutoDownscalePre_x2', 'Anime4K_AutoDownscalePre_x4'];
const CLAMP = 'Anime4K_Clamp_Highlights';

/**
 * The shader files of a mode, in order — the official presets
 * (md/Template/GLSL_*_High-end and _Low-end input.conf, CTRL+1..6).
 */
export function anime4kChain(mode: Anime4kMode, quality: Anime4kQuality): string[] {
  if (mode === 'off') return [];
  const hq = quality === 'hq';
  const big = hq ? 'VL' : 'M';
  const small = hq ? 'M' : 'S';
  const up1 = `Anime4K_Upscale_CNN_x2_${big}`;
  const up2 = `Anime4K_Upscale_CNN_x2_${small}`;
  const restore = `Anime4K_Restore_CNN_${big}`;
  const soft = `Anime4K_Restore_CNN_Soft_${big}`;
  const denoise = `Anime4K_Upscale_Denoise_CNN_x2_${big}`;
  switch (mode) {
    case 'A':
      return [CLAMP, restore, up1, ...ADS, up2];
    case 'B':
      return [CLAMP, soft, up1, ...ADS, up2];
    case 'C':
      return [CLAMP, denoise, ...ADS, up2];
    case 'AA':
      return [CLAMP, restore, up1, `Anime4K_Restore_CNN_${small}`, ...ADS, up2];
    case 'BB':
      return [CLAMP, soft, up1, ...ADS, `Anime4K_Restore_CNN_Soft_${small}`, up2];
    case 'CA':
      return [CLAMP, denoise, ...ADS, `Anime4K_Restore_CNN_${small}`, up2];
  }
}

export interface HookPass {
  desc: string;
  hook: string;
  binds: string[];
  save: string | null;
  width: string | null;
  height: string | null;
  when: string | null;
  components: number;
  /** GLSL that defines `vec4 hook()` (and its helpers). */
  body: string;
}

/** Split an mpv user-shader file into its passes. */
export function parseHookShader(text: string): HookPass[] {
  const passes: HookPass[] = [];
  let cur: HookPass | null = null;
  let bodyLines: string[] = [];
  const flush = (): void => {
    if (cur) {
      cur.body = bodyLines.join('\n');
      passes.push(cur);
    }
  };
  let inHeader = false;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\/\/!(\w+)\s*(.*)$/.exec(line.trim());
    if (m) {
      const [, key, rest] = m;
      if (!inHeader) {
        flush();
        cur = { desc: '', hook: '', binds: [], save: null, width: null, height: null, when: null, components: 4, body: '' };
        bodyLines = [];
        inHeader = true;
      }
      const c = cur as HookPass;
      const v = rest.trim();
      switch (key) {
        case 'DESC':
          c.desc = v;
          break;
        case 'HOOK':
          c.hook = v;
          break;
        case 'BIND':
          c.binds.push(v);
          break;
        case 'SAVE':
          c.save = v;
          break;
        case 'WIDTH':
          c.width = v;
          break;
        case 'HEIGHT':
          c.height = v;
          break;
        case 'WHEN':
          c.when = v;
          break;
        case 'COMPONENTS':
          c.components = Number(v) || 4;
          break;
        default:
          throw new Error(`Unsupported shader directive //!${key}`);
      }
      continue;
    }
    if (cur) {
      inHeader = false;
      bodyLines.push(line);
    }
  }
  flush();
  return passes.filter((p) => p.hook !== '');
}

/** Evaluate mpv's RPN size / condition expression ("OUTPUT.w MAIN.w / 1.2 >"). */
export function evalRpn(expr: string, size: (name: string) => { w: number; h: number } | null): number {
  const stack: number[] = [];
  const pop = (): number => {
    if (stack.length === 0) throw new Error(`Bad expression: ${expr}`);
    return stack.pop() as number;
  };
  for (const tok of expr.trim().split(/\s+/)) {
    if (tok === '') continue;
    const num = Number(tok);
    if (!Number.isNaN(num)) {
      stack.push(num);
      continue;
    }
    const ref = /^([A-Za-z_][\w]*)\.(w|h|width|height)$/.exec(tok);
    if (ref) {
      const s = size(ref[1]);
      if (!s) throw new Error(`Unknown texture ${ref[1]} in: ${expr}`);
      stack.push(ref[2].startsWith('w') ? s.w : s.h);
      continue;
    }
    if (tok === '!') {
      stack.push(pop() ? 0 : 1);
      continue;
    }
    const b = pop();
    const a = pop();
    switch (tok) {
      case '+':
        stack.push(a + b);
        break;
      case '-':
        stack.push(a - b);
        break;
      case '*':
        stack.push(a * b);
        break;
      case '/':
        stack.push(a / b);
        break;
      case '>':
        stack.push(a > b ? 1 : 0);
        break;
      case '<':
        stack.push(a < b ? 1 : 0);
        break;
      case '=':
        stack.push(a === b ? 1 : 0);
        break;
      default:
        throw new Error(`Unsupported token ${tok} in: ${expr}`);
    }
  }
  if (stack.length !== 1) throw new Error(`Bad expression: ${expr}`);
  return stack[0];
}

/** The GLSL ES 3.00 fragment shader for one pass. */
export function fragmentSource(pass: HookPass): string {
  const names = new Set<string>();
  for (const b of pass.binds) names.add(b === 'HOOKED' ? 'HOOKED' : b);
  // HOOKED always exists; while hooking MAIN, MAIN is the hooked image too
  names.add('HOOKED');
  if (pass.hook === 'MAIN' || pass.hook === 'PREKERNEL') names.add('MAIN');
  const lines: string[] = [
    '#version 300 es',
    'precision highp float;',
    'precision highp int;',
    'precision highp sampler2D;',
    'in vec2 v_pos;',
    'out vec4 a4k_out;'
  ];
  for (const n of names) {
    lines.push(
      `uniform sampler2D ${n}_raw;`,
      `uniform vec2 ${n}_size;`,
      `#define ${n}_pos v_pos`,
      `#define ${n}_pt (vec2(1.0) / ${n}_size)`,
      `#define ${n}_mul 1.0`,
      `#define ${n}_tex(pos) texture(${n}_raw, (pos))`,
      `#define ${n}_texOff(off) ${n}_tex(${n}_pos + ${n}_pt * vec2(off))`
    );
  }
  lines.push(pass.body, 'void main() { a4k_out = hook(); }');
  return lines.join('\n');
}
