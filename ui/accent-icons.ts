/**
 * Accent-following window/tray icons.
 *
 * The renderer is the only place with a canvas: fetch the bundled SVG text
 * over IPC, recolor it (shared/recolor.ts), rasterize with Image + canvas,
 * and send the PNG data URL back to main, where it is validated and applied
 * to the window / tray. Debounced so dragging the color picker does not
 * spam the IPC channel.
 */
import { recolorSvg } from '../shared/recolor';
import { isRemote } from './remote/capabilities';

const DEBOUNCE_MS = 300;

let timer: number | null = null;

/** Schedule a (debounced) recolor of the window + tray icons. */
export function scheduleAccentIcons(accent: string): void {
  // 2g: the window/tray icons live on the machine running Sakuga; a remote
  // client can't restyle them (window:set-icon / window:set-tray-icon are
  // denied by the remote policy), so skip the whole pipeline there.
  if (isRemote()) return;
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    timer = null;
    void pushAccentIcons(accent);
  }, DEBOUNCE_MS);
}

function rasterizeLogo(
  file: string,
  size: number,
  color: string
): Promise<string | null> {
  return window.sakuga.logoSvg(file).then((svg) => {
    if (typeof svg !== 'string' || svg === '') return null;
    const recolored = recolorSvg(svg, color);
    return new Promise<string | null>((resolve) => {
      const img = new Image();
      let settled = false;
      const watchdog = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 3000);
      const done = (value: string | null): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(watchdog);
        resolve(value);
      };
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = size;
          c.height = size;
          const ctx = c.getContext('2d');
          if (!ctx) return done(null);
          ctx.drawImage(img, 0, 0, size, size);
          done(c.toDataURL('image/png'));
        } catch {
          done(null);
        }
      };
      img.onerror = () => done(null);
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(recolored);
    });
  });
}

async function pushAccentIcons(accent: string): Promise<void> {
  try {
    const [icon, mark] = await Promise.all([
      rasterizeLogo('sakuga-icon.svg', 256, accent),
      rasterizeLogo('sakuga-mark-small.svg', 32, accent)
    ]);
    if (icon !== null) void window.sakuga.setWindowIcon(icon);
    if (mark !== null) void window.sakuga.setTrayIcon(mark);
  } catch {
    /* cosmetic only — never break the settings page over icons */
  }
}
