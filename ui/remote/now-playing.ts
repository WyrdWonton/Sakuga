/**
 * Phone: "Now playing on computer" bar above the tab bar while the
 * computer's player is open, and the remote sheet it opens.
 */
import { openSheet } from '../mobile-ui';
import { flashMessage } from '../toast';
import type { PlayerState, RemoteCommand } from '../../shared/player-remote';
import { isOfflineNow, onOfflineChange } from '../offline/offline-bridge';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function fmt(s: number | undefined): string {
  const t = Math.max(0, Math.floor(s ?? 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

let state: PlayerState = { active: false };
let bar: HTMLElement | null = null;
let sheetPaint: (() => void) | null = null;
let offline = false;

function send(cmd: RemoteCommand): void {
  void window.sakuga.playerRemote(cmd).catch((e: unknown) => flashMessage(e instanceof Error ? e.message : String(e)));
}

/** Where the position is now (it moves between state messages while playing). */
function positionNow(): number {
  const p = state.position ?? 0;
  if (state.paused || !state.at) return p;
  return Math.min(state.duration ?? p, p + (Date.now() - state.at) / 1000);
}

function label(): string {
  const n = state.number != null ? ` · Episode ${state.number}` : '';
  return `${state.title ?? 'Playing'}${n}`;
}

function paintBar(): void {
  const show = state.active && !offline;
  document.body.classList.toggle('has-now-playing', show);
  if (!show) {
    bar?.remove();
    bar = null;
    return;
  }
  if (!bar) {
    bar = el('div', 'now-playing');
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Now playing on computer');
    const open = el('button', 'now-playing-open');
    open.type = 'button';
    open.addEventListener('click', openRemote);
    const words = el('span', 'now-playing-words');
    words.append(el('span', 'now-playing-kicker', 'Playing on computer'), el('span', 'now-playing-title'));
    open.appendChild(words);
    const pp = el('button', 'now-playing-toggle');
    pp.type = 'button';
    pp.addEventListener('click', () => send({ action: 'toggle' }));
    bar.append(open, pp);
    document.body.appendChild(bar);
  }
  bar.querySelector('.now-playing-title')!.textContent = label();
  const pp = bar.querySelector<HTMLButtonElement>('.now-playing-toggle')!;
  pp.textContent = state.paused ? '▶' : '❚❚';
  pp.setAttribute('aria-label', state.paused ? 'Play' : 'Pause');
  pp.hidden = state.embed === true;
}

function openRemote(): void {
  const box = el('div', 'remote-sheet');
  const title = el('p', 'remote-title');
  const seek = el('input', 'remote-seek');
  seek.type = 'range';
  seek.min = '0';
  seek.step = '1';
  seek.setAttribute('aria-label', 'Position');
  const times = el('div', 'remote-times');
  const cur = el('span');
  const dur = el('span');
  times.append(cur, dur);
  let dragging = false;
  seek.addEventListener('input', () => {
    dragging = true;
    cur.textContent = fmt(Number(seek.value));
  });
  seek.addEventListener('change', () => {
    dragging = false;
    send({ action: 'seek', value: Number(seek.value) });
  });
  const mk = (text: string, aria: string, cmd: RemoteCommand, cls = ''): HTMLButtonElement => {
    const b = el('button', `remote-btn ${cls}`.trim(), text);
    b.type = 'button';
    b.setAttribute('aria-label', aria);
    b.addEventListener('click', () => send(cmd));
    return b;
  };
  const main = el('div', 'remote-row remote-main');
  const back10 = mk('−10', 'Back 10 seconds', { action: 'skip', value: -10 });
  const toggle = mk('▶', 'Play or pause', { action: 'toggle' }, 'remote-toggle');
  const fwd10 = mk('+10', 'Forward 10 seconds', { action: 'skip', value: 10 });
  main.append(back10, toggle, fwd10);
  const eps = el('div', 'remote-row');
  const prev = mk('Previous', 'Previous episode', { action: 'prev' });
  const skipOp = mk('Skip opening', 'Skip opening', { action: 'skipOpening' });
  const next = mk('Next', 'Next episode', { action: 'next' });
  eps.append(prev, skipOp, next);
  const volRow = el('div', 'remote-row remote-vol');
  const mute = mk('Mute', 'Mute', { action: 'mute' });
  const vol = el('input', 'remote-volume');
  vol.type = 'range';
  vol.min = '0';
  vol.max = '1';
  vol.step = '0.05';
  vol.setAttribute('aria-label', 'Volume');
  vol.addEventListener('change', () => send({ action: 'volume', value: Number(vol.value) }));
  volRow.append(mute, vol);
  const more = el('div', 'remote-row');
  more.append(mk('Fullscreen', 'Fullscreen on the computer', { action: 'fullscreen' }), mk('Stop', 'Close the player on the computer', { action: 'close' }));
  const note = el('p', 'xp-hint remote-note');
  box.append(title, seek, times, main, eps, volRow, more, note);

  const paint = (): void => {
    title.textContent = label();
    const d = state.duration ?? 0;
    seek.max = String(Math.max(1, Math.floor(d)));
    if (!dragging) {
      seek.value = String(Math.floor(positionNow()));
      cur.textContent = fmt(positionNow());
    }
    dur.textContent = fmt(d);
    toggle.textContent = state.paused ? '▶' : '❚❚';
    prev.disabled = !state.hasPrev;
    next.disabled = !state.hasNext;
    skipOp.hidden = !state.canSkipOpening;
    mute.textContent = state.muted ? 'Unmute' : 'Mute';
    if (document.activeElement !== vol) vol.value = String(state.volume ?? 1);
    const embed = state.embed === true;
    for (const x of [seek, times, main, volRow]) x.hidden = embed;
    note.textContent = embed ? 'This server uses the website’s own player: only episode changes and Stop work from here.' : '';
    note.hidden = !embed;
  };
  paint();
  const tick = setInterval(paint, 1000);
  sheetPaint = paint;
  openSheet({
    title: 'Remote',
    content: box,
    onClose: () => {
      clearInterval(tick);
      sheetPaint = null;
    }
  });
}

/** Start following the computer's player (phone only). */
export function startNowPlaying(): void {
  const apply = (s: unknown): void => {
    state = (s && typeof s === 'object' ? s : { active: false }) as PlayerState;
    // the phone's clock, not the computer's: positions move from when it arrived
    state.at = Date.now();
    paintBar();
    sheetPaint?.();
  };
  try {
    window.sakuga.onPlayerState(apply);
  } catch {
    return;
  }
  const fetchNow = (): void => {
    void window.sakuga.playerStateGet().then(apply, () => {});
  };
  fetchNow();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') fetchNow();
  });
  offline = isOfflineNow();
  onOfflineChange((off) => {
    offline = off;
    paintBar();
    if (!off) fetchNow();
  });
}

// ---------------------------------------------------------------- play on computer

const PLAY_ON_KEY = 'sakuga.playOnComputer';

function playOnComputer(): boolean {
  try {
    return localStorage.getItem(PLAY_ON_KEY) === '1';
  } catch {
    return false;
  }
}

/** Open a player route here, or on the computer when the phone's switch says so. */
export function openPlayer(route: string): void {
  const remote = (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;
  if (remote && playOnComputer() && !offline) {
    void window.sakuga.playerPlayOnComputer(route).then(
      () => flashMessage('Playing on the computer.'),
      (e: unknown) => flashMessage(e instanceof Error ? e.message : String(e))
    );
    return;
  }
  location.hash = route;
}

/** The phone's "Play on computer" switch (null elsewhere). */
export function playOnComputerToggle(): HTMLElement | null {
  if ((window as unknown as { sakugaRemote?: boolean }).sakugaRemote !== true || offline) return null;
  const b = el('button', 'play-on-computer');
  b.type = 'button';
  const paint = (): void => {
    const on = playOnComputer();
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.classList.toggle('on', on);
    b.textContent = on ? 'Play on computer: on' : 'Play on computer: off';
  };
  b.addEventListener('click', () => {
    try {
      localStorage.setItem(PLAY_ON_KEY, playOnComputer() ? '0' : '1');
    } catch {
      /* kept for this page only */
    }
    paint();
  });
  paint();
  return b;
}
