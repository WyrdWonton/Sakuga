/**
 * The player's Anime4K layer. Off by default; the choice is kept on
 * this device (a phone and a computer have different GPUs).
 *
 * On: a canvas over the <video> shows the upscaled picture; the video keeps
 * playing underneath (sound, controls and seeking are unchanged), and its
 * subtitles are drawn above the canvas here, because the video's own cue box
 * is under it. A frame the browser will not let the GPU read, a GPU without
 * WebGL2 / float images, or a shader that fails says why and stops.
 */
import { anime4kChain, type Anime4kMode, type Anime4kQuality } from '../../shared/anime4k';
import { Anime4kRenderer, anime4kUnsupported } from './runtime';

const KEY = 'sakuga.anime4k';

export interface Anime4kChoice {
  mode: Anime4kMode;
  quality: Anime4kQuality;
}

export function loadAnime4kChoice(): Anime4kChoice {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Anime4kChoice> | null;
    const modes: Anime4kMode[] = ['off', 'A', 'B', 'C', 'AA', 'BB', 'CA'];
    return {
      mode: o && modes.includes(o.mode as Anime4kMode) ? (o.mode as Anime4kMode) : 'off',
      quality: o?.quality === 'fast' ? 'fast' : 'hq'
    };
  } catch {
    return { mode: 'off', quality: 'hq' };
  }
}

function saveAnime4kChoice(c: Anime4kChoice): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(c));
  } catch {
    /* kept for this visit */
  }
}

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { presentedFrames: number }) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

export class PlayerUpscaler {
  choice: Anime4kChoice = loadAnime4kChoice();
  private canvas: HTMLCanvasElement | null = null;
  private subs: HTMLDivElement | null = null;
  private renderer: Anime4kRenderer | null = null;
  private video: FrameVideo | null = null;
  private frameId: number | null = null;
  private rafId: number | null = null;
  private resize: ResizeObserver | null = null;
  private hidden = new Set<TextTrack>();
  /** the browser's own frame counts when the current check window began */
  private dropBase: { at: number; total: number; dropped: number } | null = null;
  private hinted = false;
  private running = false;

  constructor(
    private host: HTMLElement,
    private notify: (message: string) => void,
    private onState: () => void
  ) {}

  get active(): boolean {
    return this.running;
  }

  /** The player's current <video>, or null (embeds, between episodes). */
  setVideo(v: HTMLVideoElement | null): void {
    this.stop();
    this.video = v as FrameVideo | null;
    if (v && this.choice.mode !== 'off') void this.start();
  }

  setChoice(c: Anime4kChoice): void {
    const was = this.choice;
    this.choice = c;
    saveAnime4kChoice(c);
    if (c.mode === 'off') {
      this.stop();
      return;
    }
    if (!this.video) return;
    if (this.running && this.renderer && (was.mode !== c.mode || was.quality !== c.quality)) {
      void this.renderer.setChain(anime4kChain(c.mode, c.quality)).catch((e) => this.fail(e));
      this.hinted = false;
      this.dropBase = null;
      return;
    }
    if (!this.running) void this.start();
  }

  private async start(): Promise<void> {
    const v = this.video;
    if (!v || this.running) return;
    const why = anime4kUnsupported();
    if (why) {
      this.notify(`Anime4K is off: ${why}`);
      return;
    }
    this.running = true;
    this.host.classList.add('a4k-on');
    const canvas = document.createElement('canvas');
    canvas.className = 'a4k-canvas';
    const subs = document.createElement('div');
    subs.className = 'a4k-subs';
    subs.setAttribute('aria-live', 'off');
    this.host.append(canvas, subs);
    this.canvas = canvas;
    this.subs = subs;
    try {
      this.renderer = new Anime4kRenderer(canvas);
      await this.renderer.setChain(anime4kChain(this.choice.mode, this.choice.quality));
    } catch (e) {
      this.fail(e);
      return;
    }
    if (!this.running || this.video !== v) return;
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(this.host);
    v.addEventListener('loadedmetadata', this.layoutBound);
    v.addEventListener('seeked', this.redrawBound);
    this.layout();
    this.loop();
    this.onState();
  }

  private layoutBound = (): void => this.layout();
  private redrawBound = (): void => this.redraw();

  /** Draw the current frame now: a resized canvas is blank, and a paused
   *  video sends no new frame to redraw it. */
  private redraw(): void {
    const v = this.video;
    if (!this.running || !v || !this.renderer) return;
    try {
      this.renderer.render(v);
      this.drawSubtitles();
    } catch (e) {
      this.fail(e);
    }
  }

  /** The canvas covers exactly the picture inside the video box (letterbox kept). */
  private layout(): void {
    const v = this.video;
    const c = this.canvas;
    if (!v || !c) return;
    const box = this.host.getBoundingClientRect();
    const vw = v.videoWidth || 16;
    const vh = v.videoHeight || 9;
    let w = box.width;
    let h = box.width * (vh / vw);
    if (h > box.height) {
      h = box.height;
      w = box.height * (vw / vh);
    }
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    c.style.left = `${(box.width - w) / 2}px`;
    c.style.top = `${(box.height - h) / 2}px`;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(w * dpr));
    const ch = Math.max(1, Math.round(h * dpr));
    const resized = c.width !== cw || c.height !== ch;
    c.width = cw;
    c.height = ch;
    if (this.subs) {
      this.subs.style.left = c.style.left;
      this.subs.style.top = c.style.top;
      this.subs.style.width = c.style.width;
      this.subs.style.height = c.style.height;
    }
    if (resized) this.redraw();
  }

  private loop(): void {
    const v = this.video;
    if (!v || !this.running) return;
    const draw = (): void => {
      if (!this.running || this.video !== v) return;
      try {
        this.renderer?.render(v);
      } catch (e) {
        this.fail(e);
        return;
      }
      this.drawSubtitles();
      this.watchDrops();
      this.loop();
    };
    if (typeof v.requestVideoFrameCallback === 'function') {
      this.frameId = v.requestVideoFrameCallback(() => draw());
    } else {
      this.rafId = requestAnimationFrame(() => draw());
    }
  }

  /**
   * Steady frame drops on HQ: suggest Fast once. Measured with the browser's
   * own counts (getVideoPlaybackQuality) over 5 s windows of playback; gaps
   * between frame callbacks are not drops (they happen with Anime4K off too).
   */
  private watchDrops(): void {
    const v = this.video;
    if (!v || v.paused || this.hinted || this.choice.quality !== 'hq' || typeof v.getVideoPlaybackQuality !== 'function') {
      this.dropBase = null;
      return;
    }
    const q = v.getVideoPlaybackQuality();
    const now = performance.now();
    if (!this.dropBase) {
      this.dropBase = { at: now, total: q.totalVideoFrames, dropped: q.droppedVideoFrames };
      return;
    }
    if (now - this.dropBase.at < 5000) return;
    const total = q.totalVideoFrames - this.dropBase.total;
    const dropped = q.droppedVideoFrames - this.dropBase.dropped;
    this.dropBase = { at: now, total: q.totalVideoFrames, dropped: q.droppedVideoFrames };
    if (total > 30 && dropped / total > 0.25) {
      this.hinted = true;
      this.notify('Anime4K is dropping frames on this GPU. Try Fast quality in the Anime4K menu.');
    }
  }

  /** The chosen subtitles, drawn above the canvas (the video's own cue box is under it). */
  private drawSubtitles(): void {
    const v = this.video;
    const box = this.subs;
    if (!v || !box) return;
    const lines: DocumentFragment[] = [];
    for (const t of Array.from(v.textTracks)) {
      if (t.mode === 'showing') {
        t.mode = 'hidden';
        this.hidden.add(t);
      }
      if (!this.hidden.has(t) || t.mode !== 'hidden') continue;
      for (const cue of Array.from(t.activeCues ?? [])) {
        const vtt = cue as VTTCue;
        if (typeof vtt.getCueAsHTML === 'function') lines.push(vtt.getCueAsHTML());
      }
    }
    const key = lines.map((f) => f.textContent).join('\n');
    if (box.dataset.text === key) return;
    box.dataset.text = key;
    box.replaceChildren();
    for (const f of lines) {
      const line = document.createElement('div');
      line.className = 'a4k-cue';
      line.appendChild(f);
      box.appendChild(line);
    }
  }

  private fail(e: unknown): void {
    const name = (e as { name?: string })?.name;
    const msg = e instanceof Error ? e.message : String(e);
    this.notify(
      name === 'SecurityError'
        ? "Anime4K can't upscale this server: the site does not let the app read its video frames. Try another server."
        : `Anime4K stopped: ${msg}`
    );
    this.stop();
  }

  stop(): void {
    const v = this.video;
    if (this.frameId !== null && v?.cancelVideoFrameCallback) v.cancelVideoFrameCallback(this.frameId);
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.frameId = null;
    this.rafId = null;
    v?.removeEventListener('loadedmetadata', this.layoutBound);
    v?.removeEventListener('seeked', this.redrawBound);
    this.resize?.disconnect();
    this.resize = null;
    this.renderer?.dispose();
    this.renderer = null;
    this.canvas?.remove();
    this.subs?.remove();
    this.canvas = null;
    this.subs = null;
    // the video's own subtitles come back
    for (const t of this.hidden) if (t.mode === 'hidden') t.mode = 'showing';
    this.hidden.clear();
    this.host.classList.remove('a4k-on');
    this.dropBase = null;
    const was = this.running;
    this.running = false;
    if (was) this.onState();
  }
}
