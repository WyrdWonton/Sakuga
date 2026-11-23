/**
 * Anime4K in the browser: a WebGL2 runtime for the part of mpv's
 * user-shader format the official Anime4K files use (shared/anime4k.ts parses
 * them; the files are vendored unchanged in ./glsl, MIT).
 *
 * Each frame: the video frame is MAIN and NATIVE; every MAIN pass runs in
 * chain order, then every PREKERNEL pass; a pass renders into a pooled RGBA16F
 * texture and becomes what it SAVEs (or the hooked image when it saves
 * nothing); the final MAIN is drawn to the canvas, whose pixel size is OUTPUT.
 */
import { evalRpn, fragmentSource, parseHookShader, type HookPass } from '../../shared/anime4k';
import { SHADER_FILES } from './files';

const VERTEX = `#version 300 es
in vec2 a_pos;
out vec2 v_pos;
void main() {
  v_pos = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const COPY = `#version 300 es
precision highp float;
in vec2 v_pos;
uniform sampler2D src;
out vec4 o;
void main() { o = vec4(clamp(texture(src, v_pos).rgb, 0.0, 1.0), 1.0); }`;

interface Tex {
  tex: WebGLTexture;
  w: number;
  h: number;
  /** used in the last frame (unused ones are freed) */
  used: boolean;
}

interface Program {
  pass: HookPass;
  prog: WebGLProgram;
  /** per bound name: its sampler and size uniforms */
  uniforms: Map<string, { raw: WebGLUniformLocation | null; size: WebGLUniformLocation | null }>;
}

/** Why Anime4K cannot run here, or null when it can. */
export function anime4kUnsupported(): string | null {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return 'This device has no WebGL2, which Anime4K needs.';
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
      return 'This GPU cannot render the floating-point images Anime4K needs.';
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  } catch {
    return 'WebGL2 could not be started.';
  }
}

export class Anime4kRenderer {
  private gl: WebGL2RenderingContext;
  private programs: Program[] = [];
  /** run order (MAIN passes, then PREKERNEL) and, per step, the saved names read for the last time */
  private order: Array<{ p: Program; release: string[] }> = [];
  private copy: WebGLProgram;
  private pool: Tex[] = [];
  private video: Tex;
  private fbo: WebGLFramebuffer;
  private vao: WebGLVertexArrayObject;
  private loadToken = 0;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('This device has no WebGL2, which Anime4K needs.');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
      throw new Error('This GPU cannot render the floating-point images Anime4K needs.');
    }
    this.gl = gl;
    this.copy = this.link(COPY);
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    if (!vao || !buf) throw new Error('WebGL2 could not be started.');
    this.vao = vao;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    // one triangle covering the viewport
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error('WebGL2 could not be started.');
    this.fbo = fbo;
    this.video = { tex: this.newTexture(gl.RGBA8, 1, 1), w: 1, h: 1, used: true };
  }

  private link(fragment: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type);
      if (!s) throw new Error('WebGL2 could not make a shader.');
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const why = gl.getShaderInfoLog(s) ?? '';
        gl.deleteShader(s);
        throw new Error(`An Anime4K shader did not compile: ${why.slice(0, 300)}`);
      }
      return s;
    };
    const p = gl.createProgram();
    if (!p) throw new Error('WebGL2 could not make a program.');
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragment));
    gl.bindAttribLocation(p, 0, 'a_pos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`An Anime4K shader did not link: ${(gl.getProgramInfoLog(p) ?? '').slice(0, 300)}`);
    }
    return p;
  }

  private newTexture(format: number, w: number, h: number): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture();
    if (!t) throw new Error('WebGL2 could not make a texture.');
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (format === gl.RGBA16F) gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    return t;
  }

  /** Load and compile a chain of shader files (names from anime4kChain). */
  async setChain(files: string[]): Promise<void> {
    const token = ++this.loadToken;
    const texts = await Promise.all(
      files.map(async (f) => {
        const load = SHADER_FILES[f];
        if (!load) throw new Error(`Anime4K shader ${f} is not in the app.`);
        return (await load()).default;
      })
    );
    if (token !== this.loadToken) return; // a newer choice won
    const programs: Program[] = [];
    for (const text of texts) {
      for (const pass of parseHookShader(text)) {
        const prog = this.link(fragmentSource(pass));
        const uniforms = new Map<string, { raw: WebGLUniformLocation | null; size: WebGLUniformLocation | null }>();
        for (const n of new Set([...pass.binds, 'HOOKED', 'MAIN'])) {
          uniforms.set(n, { raw: this.gl.getUniformLocation(prog, `${n}_raw`), size: this.gl.getUniformLocation(prog, `${n}_size`) });
        }
        programs.push({ pass, prog, uniforms });
      }
    }
    for (const p of this.programs) this.gl.deleteProgram(p.prog);
    this.programs = programs;
    // liveness: a saved image is freed after the last pass that reads it
    // (the large networks save many; keeping all of them costs hundreds of MB)
    const run = [...programs.filter((p) => p.pass.hook === 'MAIN'), ...programs.filter((p) => p.pass.hook === 'PREKERNEL')];
    const lastRead = new Map<string, number>();
    run.forEach((p, i) => {
      for (const b of p.pass.binds) if (b !== 'HOOKED' && b !== 'MAIN' && b !== 'NATIVE') lastRead.set(b, i);
    });
    this.order = run.map((p, i) => ({
      p,
      release: [...lastRead.entries()].filter(([, at]) => at === i).map(([n]) => n)
    }));
  }

  private acquire(w: number, h: number, busy: Set<WebGLTexture>): Tex {
    const free = this.pool.find((t) => t.w === w && t.h === h && !busy.has(t.tex));
    if (free) {
      free.used = true;
      return free;
    }
    const t: Tex = { tex: this.newTexture(this.gl.RGBA16F, w, h), w, h, used: true };
    this.pool.push(t);
    return t;
  }

  /**
   * Upscale the current video frame onto the canvas. Throws when the frame
   * cannot be read (a cross-site video without permission: SecurityError).
   */
  render(video: HTMLVideoElement): void {
    const gl = this.gl;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh || this.programs.length === 0) return;
    // the frame (row 0 at the bottom, like the framebuffers)
    gl.bindTexture(gl.TEXTURE_2D, this.video.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, video);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    this.video.w = vw;
    this.video.h = vh;

    for (const t of this.pool) t.used = false;
    const named = new Map<string, Tex>([
      ['MAIN', this.video],
      ['NATIVE', this.video]
    ]);
    const output = { w: this.canvas.width, h: this.canvas.height };
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);

    {
      for (const { p, release } of this.order) {
        const hooked = named.get('MAIN') as Tex;
        const sizeOf = (n: string): { w: number; h: number } | null => {
          if (n === 'OUTPUT') return output;
          if (n === 'HOOKED') return hooked;
          const t = named.get(n);
          return t ? { w: t.w, h: t.h } : null;
        };
        if (p.pass.when && !evalRpn(p.pass.when, sizeOf)) {
          for (const n of release) named.delete(n);
          continue;
        }
        const w = Math.max(1, Math.min(8192, Math.round(p.pass.width ? evalRpn(p.pass.width, sizeOf) : hooked.w)));
        const h = Math.max(1, Math.min(8192, Math.round(p.pass.height ? evalRpn(p.pass.height, sizeOf) : hooked.h)));
        // every texture still named, or read by this pass, is off limits
        const busy = new Set<WebGLTexture>([this.video.tex]);
        for (const t of named.values()) busy.add(t.tex);
        const target = this.acquire(w, h, busy);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.tex, 0);
        gl.viewport(0, 0, w, h);
        gl.useProgram(p.prog);
        let unit = 0;
        for (const [n, u] of p.uniforms) {
          const src = n === 'HOOKED' ? hooked : named.get(n);
          if (!src || (!u.raw && !u.size)) continue;
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, src.tex);
          if (u.raw) gl.uniform1i(u.raw, unit);
          if (u.size) gl.uniform2f(u.size, src.w, src.h);
          unit++;
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const name = !p.pass.save || p.pass.save === 'HOOKED' ? 'MAIN' : p.pass.save;
        named.set(name, target);
        for (const n of release) if (n !== name) named.delete(n);
      }
    }

    // the result, scaled to the canvas
    const result = named.get('MAIN') as Tex;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, output.w, output.h);
    gl.useProgram(this.copy);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, result.tex);
    gl.uniform1i(gl.getUniformLocation(this.copy, 'src'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // sizes no longer used (a resize) are freed
    const keep: Tex[] = [];
    for (const t of this.pool) {
      if (t.used) keep.push(t);
      else gl.deleteTexture(t.tex);
    }
    this.pool = keep;
  }

  dispose(): void {
    const gl = this.gl;
    for (const p of this.programs) gl.deleteProgram(p.prog);
    for (const t of this.pool) gl.deleteTexture(t.tex);
    gl.deleteTexture(this.video.tex);
    gl.deleteProgram(this.copy);
    this.programs = [];
    this.pool = [];
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
