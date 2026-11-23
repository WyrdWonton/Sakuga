/**
 * Player view: plays one episode from one source + server.
 *
 * Stream kinds: hls (hls.js), mp4 (plain <video>), embed (<iframe>).
 * All playback state lives in the URL hash, so "switch server" and
 * "next/previous episode" simply change the hash; the hashchange handler
 * re-renders this view with the new parameters. The only in-memory state
 * is the preferred server name (see player-prefs.ts) so episode switches
 * continue on the same-named server automatically.
 */
import { PlayerUpscaler } from '../anime4k/player-upscale';
import { openDownloadMenu } from '../download-menu';
import { sourceName, missingSourceBox, sourceState } from '../sources';
import { ANIME4K_MODES, type Anime4kMode } from '../../shared/anime4k';
import { viewScope } from '../lifecycle';
import type Hls from 'hls.js';
import {
  startSession,
  addEvent,
  endSession,
  type PlaybackSession
} from '../playback-trace';
import { isExtensionError } from '../guards';
import { reportProblemButton } from '../report-problem';
import { isPhone, openSheet } from '../mobile-ui';
import type {
  Episode,
  Server,
  Stream,
  SubtitleTrack
} from '../../shared/extension-api';
import type {
  ProgressMapInfo,
  LibraryStatus,
  SettingsData
} from '../../shared/ipc';
import {
  statusAfterEpisodeFinished,
  statusAfterPlaybackStart
} from '../../shared/status-rules';
import { clampWatchedThreshold } from '../../shared/watched';
import { orderServerAttempts, orderServersForDisplay } from '../../shared/server-fallback';
import { sortServersByPriority } from '../../shared/source-priority';
import { serverVariant, startQueue } from '../../shared/server-pick';
import type { SubDubPref } from '../../shared/server-pick';
import { embedReferrerPolicy } from '../../shared/embed-referrer';
import {
  decideResume,
  unmeasurableResumeOffer,
  leftEpisodeWords
} from '../../shared/resume';
import { otherSourceOfferOf } from '../../shared/library-identity';
import { isOpenedOnly } from '../../shared/watched';
// a title's positions are keyed by the episode NUMBER the app
// showed, and what a position MEANS comes from the stream the extension
// returned — never from a source's name or a source's ids.
import type { TitleProgressRow } from '../../shared/ipc';
import { measurableStream } from '../../shared/stream-measure';
import {
  validOpening,
  inOpening,
  type OpeningRange
} from '../../shared/opening';
import { PLAYER_SHORTCUTS } from '../../shared/shortcuts';
import { playerPrefs } from './player-prefs';
import { isRemote } from '../remote/capabilities';
import { REMOTE_EMBED_SANDBOX } from '../../shared/protection-level';

const ICONS: Record<string, string> = {
  back: '<path d="m15 18-6-6 6-6"></path>',
  play: '<polygon points="5 3 19 12 5 21 5 3"></polygon>',
  pause: '<line x1="7" y1="4" x2="7" y2="20"></line><line x1="15" y1="4" x2="15" y2="20"></line>',
  prev: '<polygon points="19 20 9 12 19 4 19 20"></polygon><line x1="5" y1="19" x2="5" y2="5"></line>',
  next: '<polygon points="5 4 15 12 5 20 5 4"></polygon><line x1="19" y1="5" x2="19" y2="19"></line>',
  volume:
    '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>',
  fullscreen:
    '<path d="M8 3H5a2 2 0 0 0-2 2v3"></path><path d="M21 8V5a2 2 0 0 0-2-2h-3"></path><path d="M3 16v3a2 2 0 0 0 2 2h3"></path><path d="M16 21h3a2 2 0 0 0 2-2v-3"></path>',
  download: '<path d="M5 15v4h14v-4"></path><path d="M12 3v11"></path><path d="M8.2 10.4 12 14l3.8-3.6"></path>',
  servers:
    '<polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline>',
  pip: '<rect x="2" y="4" width="20" height="16" rx="2"></rect><rect x="13" y="11" width="6" height="6" rx="1" fill="currentColor" stroke="none"></rect>',
  cc: '<rect x="2" y="4" width="20" height="16" rx="2"></rect><line x1="6" y1="12" x2="10" y2="12"></line><line x1="14" y1="12" x2="18" y2="12"></line>',
  volmute:
    '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line>'
};

function icon(name: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
}

function iconBtn(name: string, label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = 'icon-btn';
  b.title = label;
  b.innerHTML = icon(name);
  return b;
}

function fmtTime(t: number): string {
  if (!isFinite(t) || t < 0) return '0:00';
  const s = Math.floor(t % 60);
  const m = Math.floor(t / 60) % 60;
  const h = Math.floor(t / 3600);
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

/** the remote sandbox notice is shown at most once per session. */
let remoteNoticeDismissed = false;
/** computer players open now (an episode switch re-renders the view) */
let livePlayers = 0;

export function playerView(root: HTMLElement, params?: string[]): HTMLElement {
  const remote = isRemote();
  const sourceId = (params && params[0]) || '';
  const animeId = (params && params[1]) || '';
  const episodeId = (params && params[2]) || '';
  const startServerId = (params && params[3]) || null;

  const wrap = document.createElement('div');
  wrap.className = 'player';
  root.appendChild(wrap);

  // ---- top bar: back | title | prev / next / switch-server ----
  const top = document.createElement('div');
  top.className = 'player-top';
  const back = iconBtn('back', 'Back to details');
  back.addEventListener('click', () => {
    location.hash = `#/detail/${encodeURIComponent(sourceId)}/${encodeURIComponent(animeId)}`;
  });
  const titleEl = document.createElement('div');
  titleEl.className = 'player-title';
  titleEl.textContent = 'Loading…';
  const prevBtn = iconBtn('prev', 'Previous episode');
  prevBtn.classList.add('ep-prev');
  const nextBtn = iconBtn('next', 'Next episode');
  nextBtn.classList.add('ep-next');
  const switchBtn = iconBtn('servers', 'Switch server');
  switchBtn.classList.add('server-switch');
  top.appendChild(back);
  top.appendChild(titleEl);
  // download this episode (or the next ones) from this source
  const dlBtn = iconBtn('download', 'Download');
  dlBtn.classList.add('player-download');
  dlBtn.hidden = sourceId === 'local';
  dlBtn.addEventListener('click', () => {
    const ep = epIndex >= 0 ? episodes[epIndex] : null;
    const n = ep ? Number(ep.number) : null;
    const done = titleRows.filter((r) => r.completed).reduce((m, r) => Math.max(m, Number(r.episodeNumber) || 0), 0);
    void openDownloadMenu({
      media: 'anime',
      sources: [{ sourceId, sourceName: sourceName(sourceId), animeId }],
      title: animeTitle || 'Untitled',
      anilistId: Number(currentLibEntry?.anilistId ?? 0) > 0 ? Number(currentLibEntry!.anilistId) : null,
      cover: libCover,
      picked: n !== null && Number.isFinite(n) ? n : null,
      lastWatched: Math.max(done, n ?? 0),
      episodesOf: async () => episodes.map((e) => ({ number: Number(e.number), episodeId: e.id })).filter((e) => Number.isFinite(e.number))
    });
  });
  top.appendChild(prevBtn);
  top.appendChild(nextBtn);
  top.appendChild(dlBtn);
  top.appendChild(switchBtn);
  wrap.appendChild(top);

  // ---- stage: media + busy overlay + error/picker panel ----
  const stage = document.createElement('div');
  stage.className = 'player-stage';
  const mediaHost = document.createElement('div');
  mediaHost.className = 'player-media';
  const busy = document.createElement('div');
  busy.className = 'player-busy';
  busy.hidden = true;
  busy.textContent = 'Loading stream…';
  const panel = document.createElement('div');
  panel.className = 'player-error';
  panel.hidden = true;
  const toast = document.createElement('div');
  toast.className = 'player-toast';
  toast.hidden = true;
  const skipOpBtn = document.createElement('button');
  skipOpBtn.className = 'skip-op-btn';
  skipOpBtn.textContent = 'Skip opening';
  skipOpBtn.hidden = true;
  const shortOv = document.createElement('div');
  shortOv.className = 'player-shortcuts';
  shortOv.hidden = true;
  // ---- ad-free resolving overlay: while the desktop
  // resolver runs, show a spinner, an elapsed-seconds counter, and a way
  // to bail out to the player page (iframe) immediately.
  const resolvingOv = document.createElement('div');
  resolvingOv.className = 'player-busy player-resolving';
  resolvingOv.hidden = true;
  const resolvingText = document.createElement('div');
  resolvingText.className = 'resolving-text';
  const resolvingMsg = document.createElement('span');
  resolvingMsg.className = 'resolving-msg';
  resolvingMsg.textContent = 'Preparing an ad-free stream…';
  const resolvingSpin = document.createElement('span');
  resolvingSpin.className = 'resolving-spin';
  const resolvingElapsed = document.createElement('span');
  resolvingElapsed.className = 'resolving-elapsed';
  resolvingElapsed.textContent = '0s';
  resolvingText.appendChild(resolvingMsg);
  resolvingText.appendChild(resolvingSpin);
  resolvingText.appendChild(resolvingElapsed);
  const resolvingSkip = document.createElement('button');
  resolvingSkip.className = 'resolving-skip';
  resolvingSkip.textContent = 'Use the player page instead';
  resolvingSkip.addEventListener('click', () => {
    // Cancelling makes the in-flight getStream return the embed fallback
    // stream right away, so the iframe loads immediately.
    userSkippedResolve = true;
    if (currentServerId) {
      void window.sakuga.cancelStream(sourceId, currentServerId).catch(() => {});
    }
  });
  resolvingOv.appendChild(resolvingText);
  resolvingOv.appendChild(resolvingSkip);
  stage.appendChild(mediaHost);
  stage.appendChild(busy);
  stage.appendChild(panel);
  stage.appendChild(toast);
  stage.appendChild(skipOpBtn);
  // skip the ending (times from AniSkip)
  const skipEdBtn = document.createElement('button');
  skipEdBtn.className = 'skip-op-btn skip-ed-btn';
  skipEdBtn.textContent = 'Skip ending';
  skipEdBtn.hidden = true;
  stage.appendChild(skipEdBtn);
  stage.appendChild(shortOv);
  stage.appendChild(resolvingOv);
  wrap.appendChild(stage);

  // (E6): while a video plays, the cursor hides over the stage after
  // 2.5 s without movement; any movement brings it back. Embeds (iframes) get
  // no events here, so they are unaffected.
  let idleTimer = 0;
  const wakeStage = (): void => {
    stage.classList.remove('idle');
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      const v = mediaHost.querySelector('video');
      if (v && !v.paused && !destroyed) stage.classList.add('idle');
    }, 2500);
  };
  stage.addEventListener('mousemove', wakeStage);
  stage.addEventListener('mouseleave', () => {
    window.clearTimeout(idleTimer);
    stage.classList.remove('idle');
  });
  viewScope().onDispose(() => window.clearTimeout(idleTimer));

  // ---- control bar (local transport; hidden for embed streams) ----
  const bar = document.createElement('div');
  bar.className = 'player-bar';
  const playBtn = iconBtn('play', 'Play / pause (space)');
  playBtn.classList.add('play');
  const seek = document.createElement('input');
  seek.type = 'range';
  seek.className = 'seek';
  seek.min = '0';
  seek.max = '0';
  seek.step = '0.5';
  seek.value = '0';
  const seekWrap = document.createElement('div');
  seekWrap.className = 'seek-wrap';
  const seekBubble = document.createElement('span');
  seekBubble.className = 'seek-bubble';
  seekBubble.hidden = true;
  const timeEl = document.createElement('span');
  timeEl.className = 'time';
  timeEl.textContent = '0:00 / 0:00';
  const subSel = document.createElement('select');
  subSel.className = 'sub-select';
  subSel.hidden = true;
  const speedWrap = document.createElement('div');
  speedWrap.className = 'speed-wrap';
  const speedBtn = document.createElement('button');
  speedBtn.className = 'speed-btn';
  speedBtn.textContent = '1x';
  speedBtn.title = 'Playback speed (- / + to step)';
  const speedMenu = document.createElement('div');
  speedMenu.className = 'speed-menu';
  speedMenu.hidden = true;
  for (const r of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
    const b = document.createElement('button');
    b.className = 'speed-opt';
    b.dataset.rate = String(r);
    b.textContent = `${r}x`;
    if (r === 1) b.classList.add('active');
    b.addEventListener('click', () => {
      setSpeed(r);
      speedMenu.hidden = true;
    });
    speedMenu.appendChild(b);
  }
  speedWrap.appendChild(speedBtn);
  speedWrap.appendChild(speedMenu);
  // ---- Anime4K upscaling (off by default; kept per device) ----
  const a4kWrap = document.createElement('div');
  a4kWrap.className = 'speed-wrap a4k-wrap';
  const a4kBtn = document.createElement('button');
  a4kBtn.type = 'button';
  a4kBtn.className = 'speed-btn a4k-btn';
  a4kBtn.textContent = 'A4K';
  const a4kMenu = document.createElement('div');
  a4kMenu.className = 'speed-menu a4k-menu';
  a4kMenu.hidden = true;
  a4kWrap.append(a4kBtn, a4kMenu);
  const upscaler = new PlayerUpscaler(
    mediaHost,
    (m) => showToast(m),
    () => paintA4k()
  );
  function paintA4k(): void {
    const c = upscaler.choice;
    const on = c.mode !== 'off';
    a4kBtn.classList.toggle('active', on && upscaler.active);
    const label = ANIME4K_MODES.find((m) => m.id === c.mode)?.label ?? 'Off';
    a4kBtn.title = on ? `Anime4K upscaling: ${label} (${c.quality === 'hq' ? 'HQ' : 'Fast'})` : 'Anime4K upscaling: off';
    a4kBtn.setAttribute('aria-label', a4kBtn.title);
    fillA4kOptions(a4kMenu, true);
  }

  /** the Anime4K choices, in the desktop menu or the phone's sheet. */
  function fillA4kOptions(into: HTMLElement, withHead: boolean): void {
    const c = upscaler.choice;
    const repaint = (): void => {
      paintA4k();
      if (into !== a4kMenu) fillA4kOptions(into, withHead);
    };
    into.replaceChildren();
    if (withHead) {
      const head = document.createElement('div');
      head.className = 'a4k-head';
      head.textContent = 'Anime4K upscaling';
      into.appendChild(head);
    }
    const opt = (text: string, hint: string, mode: Anime4kMode): void => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'speed-opt a4k-opt' + (c.mode === mode ? ' active' : '');
      b.textContent = text;
      if (hint) {
        const h = document.createElement('span');
        h.className = 'a4k-hint';
        h.textContent = hint;
        b.appendChild(h);
      }
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        upscaler.setChoice({ ...upscaler.choice, mode });
        repaint();
      });
      into.appendChild(b);
    };
    opt('Off', '', 'off');
    for (const m of ANIME4K_MODES) opt(m.label, m.hint, m.id);
    const q = document.createElement('div');
    q.className = 'a4k-quality';
    for (const [id, text] of [['hq', 'HQ'], ['fast', 'Fast']] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'speed-opt a4k-q' + (c.quality === id ? ' active' : '');
      b.textContent = text;
      b.title = id === 'hq' ? 'Best picture; needs a strong GPU' : 'Lighter: for laptops, phones and frame drops';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        upscaler.setChoice({ ...upscaler.choice, quality: id });
        repaint();
      });
      q.appendChild(b);
    }
    into.appendChild(q);
    const note = document.createElement('p');
    note.className = 'a4k-note';
    note.textContent = video ? 'Direct streams only.' : 'Not available for this server (it plays in its own player).';
    into.appendChild(note);
  }
  a4kBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    paintA4k();
    if (isPhone()) {
      // the phone's bar has no room for a pop-up: a sheet, like Playback speed
      const box = document.createElement('div');
      box.className = 'a4k-sheet';
      fillA4kOptions(box, false);
      openSheet({ title: 'Anime4K upscaling', content: box });
      return;
    }
    a4kMenu.hidden = !a4kMenu.hidden;
  });
  a4kMenu.addEventListener('click', (e) => e.stopPropagation());
  const opWrap = document.createElement('div');
  opWrap.className = 'op-wrap';
  const opBtn = document.createElement('button');
  opBtn.className = 'op-btn';
  opBtn.textContent = 'OP';
  opBtn.title = 'No opening marked yet';
  const opMenu = document.createElement('div');
  opMenu.className = 'op-menu';
  opMenu.hidden = true;
  opWrap.appendChild(opBtn);
  opWrap.appendChild(opMenu);
  const vol = document.createElement('input');
  vol.type = 'range';
  vol.className = 'vol';
  vol.min = '0';
  vol.max = '1';
  vol.step = '0.05';
  vol.value = '1';
  const fsBtn = iconBtn('fullscreen', 'Fullscreen (f)');
  fsBtn.classList.add('fs');
  const muteBtn = iconBtn('volume', 'Mute');
  muteBtn.classList.add('mute');
  const pipBtn = iconBtn('pip', 'Picture-in-picture');
  pipBtn.classList.add('pip');
  pipBtn.addEventListener('click', () => void togglePip());
  if (isPhone() && !document.pictureInPictureEnabled) {
    pipBtn.style.display = 'none';
  }
  const embedNote = document.createElement('span');
  embedNote.className = 'embed-note';
  embedNote.textContent =
    'This server plays in its own player — use the top buttons for episodes and servers. ' +
    "Exact resume position isn't tracked for embed servers; the episode is recorded as opened.";
  // ---- protection chip + "change protection" control ----
  const protChip = document.createElement('span');
  protChip.className = 'prot-chip';
  protChip.textContent = 'Protected';
  const protBtn = document.createElement('button');
  protBtn.className = 'prot-change';
  protBtn.textContent = 'Player not loading? Change protection';
  protBtn.hidden = true;
  // ---- "Ad-free" chip: a resolved stream is playing
  // through the normal player path (native HLS on iPhone).
  const adFreeChip = document.createElement('span');
  adFreeChip.className = 'adfree-chip';
  adFreeChip.textContent = 'Ad-free';
  adFreeChip.hidden = true;
  // ---- per-server ad-free control: in the embed view a
  // cycling "Ad-free: auto/on/off" chip (true = force the resolver, false =
  // keep the player page, auto = follow the global setting) plus the
  // remembered-failure state and a "Try again" that clears it and retries.
  const adFreeCtrl = document.createElement('button');
  adFreeCtrl.className = 'adfree-ctrl';
  adFreeCtrl.hidden = true;
  const adFreeFailNote = document.createElement('span');
  adFreeFailNote.className = 'adfree-fail';
  adFreeFailNote.hidden = true;
  const adFreeTryBtn = document.createElement('button');
  adFreeTryBtn.className = 'adfree-try-btn';
  adFreeTryBtn.textContent = 'Try again';
  adFreeTryBtn.hidden = true;
  bar.appendChild(playBtn);
  seekWrap.appendChild(seek);
  seekWrap.appendChild(seekBubble);
  bar.appendChild(seekWrap);
  bar.appendChild(timeEl);
  bar.appendChild(subSel);
  bar.appendChild(speedWrap);
  bar.appendChild(a4kWrap);
  bar.appendChild(opWrap);
  bar.appendChild(vol);
  bar.appendChild(muteBtn);
  bar.appendChild(fsBtn);
  bar.appendChild(embedNote);
  bar.appendChild(protChip);
  bar.appendChild(adFreeChip);
  bar.appendChild(adFreeCtrl);
  bar.appendChild(adFreeFailNote);
  bar.appendChild(adFreeTryBtn);
  bar.appendChild(protBtn);
  wrap.appendChild(bar);

  // on the phone the "use the player page instead"
  // button sits below the player controls (outside the stage), full width,
  // and is visible only while the resolver runs. The in-stage copy is
  // hidden on the phone (CSS) so the stage holds one overlay only.
  const resolvingSkipPhone = document.createElement('button');
  resolvingSkipPhone.className = 'btn-secondary resolving-skip-phone';
  resolvingSkipPhone.textContent = 'Use the player page instead';
  resolvingSkipPhone.hidden = true;
  resolvingSkipPhone.addEventListener('click', () => {
    userSkippedResolve = true;
    if (currentServerId) {
      void window.sakuga.cancelStream(sourceId, currentServerId).catch(() => {});
    }
  });
  if (isPhone()) wrap.appendChild(resolvingSkipPhone);

  // ---- phone two-row control bar. Row 1 = current
  // time, full-width seek, duration. Row 2 = grid of 44px icon buttons.
  // Desktop bar is untouched: everything below runs only when isPhone().
  const phoneBar = isPhone();
  let durEl: HTMLSpanElement | null = null;
  let prevPhone: HTMLButtonElement | null = null;
  let nextPhone: HTMLButtonElement | null = null;
  let subPhone: HTMLButtonElement | null = null;
  let openSpeedSheet: (() => void) | null = null;
  if (phoneBar) {
    const seekRow = document.createElement('div');
    seekRow.className = 'seek-row';
    durEl = document.createElement('span');
    durEl.className = 'time-dur';
    durEl.textContent = '0:00';
    seekRow.appendChild(timeEl);
    seekRow.appendChild(seekWrap);
    seekRow.appendChild(durEl);
    prevPhone = iconBtn('prev', 'Previous episode');
    nextPhone = iconBtn('next', 'Next episode');
    prevPhone.addEventListener('click', () => switchEpisode(epIndex - 1));
    nextPhone.addEventListener('click', () => switchEpisode(epIndex + 1));
    subPhone = iconBtn('cc', 'Subtitles');
    subPhone.classList.add('sub');
    subPhone.hidden = true;
    subPhone.addEventListener('click', () => {
      if (!video || subSel.options.length === 0) return;
      const box = document.createElement('div');
      box.className = 'player-sheet-opts';
      for (const o of Array.from(subSel.options)) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'speed-opt';
        b.textContent = o.textContent || o.value;
        b.classList.toggle('active', o.value === subSel.value);
        b.addEventListener('click', () => {
          subSel.value = o.value;
          void persistPlayerPrefs({ defaultSubtitle: subSel.value });
          if (video) applySubtitles(video);
          subSheet.close();
        });
        box.appendChild(b);
      }
      const subSheet = openSheet({ title: 'Subtitles', content: box });
    });
    openSpeedSheet = () => {
      const box = document.createElement('div');
      box.className = 'player-sheet-opts';
      for (const r of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'speed-opt';
        b.textContent = `${r}x`;
        b.classList.toggle('active', video ? Math.abs(video.playbackRate - r) < 0.001 : r === 1);
        b.addEventListener('click', () => {
          setSpeed(r);
          speedSheet.close();
        });
        box.appendChild(b);
      }
      const speedSheet = openSheet({ title: 'Playback speed', content: box });
    };
    const btnRow = document.createElement('div');
    btnRow.className = 'btn-row';
    btnRow.appendChild(playBtn);
    btnRow.appendChild(prevPhone);
    btnRow.appendChild(nextPhone);
    btnRow.appendChild(speedBtn);
    btnRow.appendChild(subPhone);
    btnRow.appendChild(a4kWrap);
    btnRow.appendChild(pipBtn);
    btnRow.appendChild(fsBtn);
    btnRow.appendChild(muteBtn);
    bar.appendChild(seekRow);
    bar.appendChild(btnRow);
  }

  let destroyed = false;
  let video: HTMLVideoElement | null = null;
  let hls: Hls | null = null;
  let session: PlaybackSession | null = null;
  let stopTrayHidden: (() => void) | null = null;

  function safeHost(u: string): string {
    try {
      return new URL(u).host;
    } catch {
      return '';
    }
  }
  let episodes: Episode[] = [];
  let epIndex = -1;
  let servers: Server[] = [];
  let animeTitle = '';
  let autoplayNext = true;
  let defaultSubtitle = 'none';
  let defaultServer = '';
  let subDubPref: SubDubPref = 'none';
  let draggingSeek = false;
  let progressMap: ProgressMapInfo = {};
  // the positions this TITLE has, by the episode number the
  // app showed. A matched entry's position is read from here, so the position
  // measured while playing through one source is honoured when the same title
  // is opened through another — no source's ids are involved.
  let titleRows: TitleProgressRow[] = [];
  let libCover = '';
  // The library entry this row belongs to (set once init has loaded it); the
  // failure panel reads it to offer the entry's other sources (this
  // was referenced but never declared at view scope — a ReferenceError the
  // moment every server failed).
  let currentLibEntry: Awaited<ReturnType<typeof window.sakuga.getLibraryEntry>> = null;
  let lastSaveAt = 0;
  let resumed = false;
  let watchedThreshold = 70;

  // ---- automatic server fallback ----
  let autoFallback = true;
  let preferAdFree = true;
  let lastGoodServerId: string | null = null;
  let currentServerId: string | null = null;
  /** Attempt order for the current episode; qi = current attempt index. */
  let queue: Server[] = [];
  let qi = 0;
  /** Servers observed to serve embed streams (embed-ness is only known
   *  after a getStream call). */
  let knownEmbed = new Set<string>();
  let firstFrameTimer: number | null = null;
  let toastTimer: number | null = null;
  let phoneUiTimer: number | null = null;
  let seekBubbleTimer: number | null = null;
  let wakeLock: { release: () => Promise<void> } | null = null;
  let wakeLockReleased = false;

  // ---- embed protection ----
  let embedUnsub: (() => void) | null = null;
  /** Blocked-event counts by guard kind for this view instance. */
  let blockedCounts: Record<string, number> = {};
  let firstBlockNoted = false;
  let lastBlockToastAt = 0;
  /** The embed stream currently rendered (for the "change protection" reload). */
  let lastEmbedStream: Stream | null = null;
  /** ad-free resolve in flight (overlay + skip button). */
  let resolveTimer: number | null = null;
  let resolveStartedAt = 0;
  let userSkippedResolve = false;
  /** the per-server override the control last showed. */
  let adFreeState: boolean | null = null;
  /** Fatal playback errors on the current resolved stream (max 1 retry). */
  let resolvedFailCount = 0;
  /** Set by resolvedStreamFailed(): the next embed render is the fallback. */
  let fellBackPending = false;
  /** Stream in the <video> element, if any (embeds keep it null). */
  let currentStream: Stream | null = null;
  /** Effective protection level of the current embed (for cycling). */
  let protLevel: 'standard' | 'strict' | 'off' | 'sandboxed' = 'standard';
  let protChanging = false;
  /** "Black screen? Try without sandbox" recovery. */
  let recoverTimer: number | null = null;
  let recoverBtn: HTMLButtonElement | null = null;
  let recoverInteractionBound = false;

  // ---- remembered playback prefs ----
  let alwaysResume = false;
  let rememberedVolume = 1;
  let rememberedMuted = false;
  let rememberedSpeed = 1;
  let settingsCache: SettingsData | null = null;
  let resumeOv: HTMLElement | null = null;

  // ---- opening skip ----
  /** Stored opening range for this anime (all episodes), or null. */
  let opening: OpeningRange | null = null;
  /** Setting: jump to the end of the opening automatically (default off). */
  let autoSkip = false;
  /** community times for this episode (AniSkip), or none known. */
  let skipTimes: { op: OpeningRange | null; ed: OpeningRange | null } | null = null;
  /** Setting: skip endings automatically (default off). */
  let autoSkipEd = false;
  /** The MyAnimeList id AniSkip is asked with (from the library or AniList). */
  let titleMalId: number | null = null;
  /** Local edit state for the mark start/end controls. */
  let opStart: number | null = null;
  let opEnd: number | null = null;

  // Hiding the window to the tray pauses playback.
  stopTrayHidden = window.sakuga.onTrayWindowHidden(() => {
    video?.pause();
  });

  // Blocked-event feed from the embed guard: chip counter plus a
  // throttled toast; the first event carries the ad-overlay hint.
  embedUnsub = window.sakuga.onEmbedBlocked((e) => {
    if (destroyed) return;
    blockedCounts[e.kind] = (blockedCounts[e.kind] ?? 0) + 1;
    updateProtChip();
    const now = Date.now();
    if (now - lastBlockToastAt < 1500) return;
    lastBlockToastAt = now;
    const kind =
      e.kind === 'top-navigation'
        ? 'redirect'
        : e.kind === 'popup'
          ? 'popup'
          : e.kind;
    const extra = firstBlockNoted
      ? ''
      : ' If the player did not react, click once more; an ad overlay may have caught the click.';
    firstBlockNoted = true;
    showToast(`Blocked a ${kind} from ${e.host || 'the embed'}.${extra}`);
  });

  wrap.destroy = () => {
    destroyed = true;
    stopRemote?.();
    stopRemote = null;
    upscaler.stop();
    // leaving the player (episode/server switches re-render
    // this view via hashchange) cancels the in-flight ad-free resolve so
    // its hidden capture window is destroyed.
    if (currentServerId) {
      void window.sakuga.cancelStream(sourceId, currentServerId).catch(() => {});
    }
    stopTrayHidden?.();
    stopTrayHidden = null;
    embedUnsub?.();
    embedUnsub = null;
    void window.sakuga.embedSetCurrent(null).catch(() => {});
    if (session) endSession(session, 'player closed');
    destroyHls();
    disarmFirstFrame();
    disarmRecover();
    hideRecoverBtn();
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (resolveTimer !== null) {
      window.clearInterval(resolveTimer);
      resolveTimer = null;
    }
    if (phoneUiTimer !== null) {
      window.clearTimeout(phoneUiTimer);
      phoneUiTimer = null;
    }
    if (seekBubbleTimer !== null) {
      window.clearTimeout(seekBubbleTimer);
      seekBubbleTimer = null;
    }
    releaseWakeLock();
    document.removeEventListener('visibilitychange', onPhoneVisibility);
    document.removeEventListener('fullscreenchange', onPhoneFullscreen);
    window.removeEventListener('keydown', onKey);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  };

  function destroyHls(): void {
    if (hls) {
      try {
        hls.destroy();
      } catch {
        /* already gone */
      }
      hls = null;
    }
  }

  function clearMedia(): void {
    upscaler.setVideo(null);
    disarmRecover();
    hideRecoverBtn();
    destroyHls();
    mediaHost.innerHTML = '';
    video = null;
    lastEmbedStream = null;
    currentStream = null;
    adFreeChip.hidden = true;
    adFreeCtrl.hidden = true;
    adFreeFailNote.hidden = true;
    adFreeTryBtn.hidden = true;
    protBtn.hidden = true;
    subSel.innerHTML = '';
    subSel.hidden = true;
    updatePlayIcon();
    updatePipBtn();
    updateMuteBtn();
    skipOpBtn.hidden = true;
    skipEdBtn.hidden = true;
    skipTimes = null;
    opMenu.hidden = true;
    shortOv.hidden = true;
    if (resumeOv) {
      resumeOv.remove();
      resumeOv = null;
    }
    disarmFirstFrame();
  }

  // ---- fallback engine ----
  function showToast(message: string): void {
    toast.textContent = message;
    toast.hidden = false;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toast.hidden = true;
      toastTimer = null;
    }, 5000);
  }

  /** Protection chip text from the blocked-event counts. */
  function updateProtChip(): void {
    if (remote) {
      // no Electron guard counters exist for remote clients; the
      // chip shows the sandbox state instead.
      protChip.textContent =
        protLevel === 'off' ? 'No protection' : 'Sandboxed';
      protChip.classList.remove('has-blocks');
      return;
    }
    const popups = blockedCounts['popup'] ?? 0;
    const total = Object.values(blockedCounts).reduce((a, b) => a + b, 0);
    if (popups > 0) {
      protChip.textContent = `Protected: ${popups} ${popups === 1 ? 'popup' : 'popups'} blocked`;
    } else if (total > 0) {
      protChip.textContent = `Protected: ${total} blocked`;
    } else {
      protChip.textContent = 'Protected';
    }
    protChip.classList.toggle('has-blocks', total > 0);
  }

  /**
 * refresh the per-server ad-free control in the embed
   * view. The chip cycles auto (follow the app setting) -> on (force the
   * ad-free player) -> off (keep the player page) -> auto; the failure note
   * + "Try again" appear while the server is remembered as failing.
   */
  function adFreeLabel(v: boolean | null): string {
    return v === true ? 'Ad-free: on' : v === false ? 'Ad-free: off' : 'Ad-free: auto';
  }

  async function updateAdFreeControls(serverKey: string): Promise<void> {
    adFreeCtrl.hidden = true;
    adFreeFailNote.hidden = true;
    adFreeTryBtn.hidden = true;
    try {
      const [ov, fail] = await Promise.all([
        window.sakuga.resolverOverrideGet(serverKey),
        window.sakuga.resolverFailure(serverKey)
      ]);
      if (destroyed) return;
      adFreeState = ov;
      adFreeCtrl.textContent = adFreeLabel(ov);
      adFreeCtrl.title =
        'Ad-free for this server: auto follows the app setting, on forces the ad-free player, off keeps the player page. Click to change.';
      adFreeCtrl.hidden = false;
      if (fail) {
        adFreeFailNote.textContent = `The ad-free player failed here on ${new Date(
          fail.failedAt
        ).toLocaleString()} — skipped for 6 h.`;
        adFreeFailNote.hidden = false;
        adFreeTryBtn.hidden = false;
      }
    } catch {
      /* keep the control hidden on error */
    }
  }

  adFreeCtrl.addEventListener('click', () => {
    if (!currentServerId) return;
    const key = `${sourceId}::${currentServerId}`;
    // auto (null) -> on (true) -> off (false) -> auto
    const next: boolean | null =
      adFreeState === null ? true : adFreeState === true ? false : null;
    adFreeState = next;
    adFreeCtrl.textContent = adFreeLabel(next);
    void window.sakuga.resolverOverrideSet(key, next).catch(() => {});
  });

  adFreeTryBtn.addEventListener('click', () => {
    if (!currentServerId) return;
    const key = `${sourceId}::${currentServerId}`;
    adFreeTryBtn.hidden = true;
    adFreeFailNote.hidden = true;
    void window.sakuga
      .resolverClearFailure(key)
      .then(() => {
        // Re-run the fetch now that the failure is cleared, so the
        // resolver runs again immediately instead of on the next episode.
        if (!destroyed && currentServerId) void loadStream(currentServerId);
      })
      .catch(() => {
        if (destroyed) return;
        adFreeTryBtn.hidden = false;
        adFreeFailNote.hidden = false;
      });
  });

  /**
 * "Player not loading? Change protection": cycle
   * standard -> strict -> off for this site -> standard, persist the choice
   * per server in the DB, and reload the embed at the new level.
   */
  /** one-time notice for remote embeds (once per session). */
  function showRemoteSandboxNotice(): void {
    if (remoteNoticeDismissed) return;
    const n = document.createElement('div');
    n.className = 'embed-remote-notice';
    n.textContent =
      'Pop-up blocking on the phone relies on the sandbox and on your browser. A content blocker such as wBlock (iOS Safari) or Firefox with uBlock Origin (Android) adds ad blocking.';
    const x = document.createElement('button');
    x.className = 'embed-remote-notice-close';
    x.setAttribute('aria-label', 'Dismiss');
    x.textContent = '\u00d7';
    x.addEventListener('click', () => {
      remoteNoticeDismissed = true;
      n.remove();
    });
    n.appendChild(x);
    wrap.insertBefore(n, stage);
  }

  async function changeProtection(): Promise<void> {
    const s = lastEmbedStream;
    if (!s || s.type !== 'embed' || !currentServerId || protChanging) return;
    protChanging = true;
    protBtn.disabled = true;
    if (remote) {
      // the phone offers two states — Sandboxed (default) and No
      // protection — remembered in a table separate from the desktop.
      const next: 'sandboxed' | 'off' =
        protLevel === 'off' ? 'sandboxed' : 'off';
      const serverKey = `${sourceId}::${currentServerId}`;
      try {
        const res = await window.sakuga.serverProtectionSet(
          serverKey,
          next,
          undefined,
          'remote'
        );
        if (res && res.ok) {
          protLevel = next;
          showToast(
            next === 'off'
              ? 'No protection for this site — reloading'
              : 'Sandboxed — reloading'
          );
          void renderStream(s);
        } else {
          showToast('Could not change protection.');
        }
      } catch {
        showToast('Could not change protection.');
      }
      protChanging = false;
      protBtn.disabled = false;
      return;
    }
    const next: 'standard' | 'strict' | 'off' =
      protLevel === 'standard' ? 'strict' : protLevel === 'strict' ? 'off' : 'standard';
    const host = safeHost(s.url);
    try {
      const res = await window.sakuga.serverProtectionSet(
        `${sourceId}::${currentServerId}`,
        next,
        host || undefined
      );
      if (res && res.ok) {
        protLevel = next;
        showToast(
          next === 'off'
            ? 'Protection off for this site — reloading'
            : `Protection: ${next === 'strict' ? 'Strict' : 'Standard'} — reloading`
        );
        void renderStream(s);
      } else {
        showToast('Could not change protection.');
      }
    } catch {
      showToast('Could not change protection.');
    }
    protChanging = false;
    protBtn.disabled = false;
  }

  protBtn.addEventListener('click', () => void changeProtection());

  // ---- black-screen recovery for remote embeds ----
  /**
   * Remote embeds can go solid black on phones (embed host vs browser
   * sandbox/referrer interaction). When the embed
   * has been open for 8 s without any user interaction, offer to reload it
   * without the sandbox attribute; the choice is remembered per server
   * (serverProtectionSet, scope 'remote').
   */
  function disarmRecover(): void {
    if (recoverTimer !== null) {
      window.clearTimeout(recoverTimer);
      recoverTimer = null;
    }
  }
  function hideRecoverBtn(): void {
    recoverBtn?.remove();
  }
  function showRecoverBtn(): void {
    if (!remote) return;
    let b = recoverBtn;
    if (!b || b.isConnected === false) {
      b = document.createElement('button');
      b.type = 'button';
      b.className = 'embed-recover-btn';
      b.textContent = 'Black screen? Try without sandbox';
      b.addEventListener('click', () => {
        hideRecoverBtn();
        // The button is only shown while sandboxed, so the cycle goes to
        // 'off' (persisted per server, scope 'remote').
        void changeProtection();
      });
      recoverBtn = b;
    }
    b.hidden = false;
    stage.appendChild(b);
  }
  function armRecoverTimer(): void {
    if (!remote) return;
    disarmRecover();
    recoverTimer = window.setTimeout(() => {
      recoverTimer = null;
      if (!destroyed) showRecoverBtn();
    }, 8000);
    if (!recoverInteractionBound) {
      recoverInteractionBound = true;
      // Any interaction in the first 8 s means the user is engaged with the
      // player; the button is only for the hands-off black-screen case.
      const cancel = (): void => {
        if (recoverTimer !== null) {
          window.clearTimeout(recoverTimer);
          recoverTimer = null;
        }
      };
      wrap.addEventListener('pointerdown', cancel, true);
      wrap.addEventListener('keydown', cancel, true);
    }
  }

  function disarmFirstFrame(): void {
    if (firstFrameTimer !== null) {
      window.clearTimeout(firstFrameTimer);
      firstFrameTimer = null;
    }
  }

  /** Arm the 15 s no-first-frame watchdog for the current attempt. */
  function armFirstFrameTimer(): void {
    disarmFirstFrame();
    firstFrameTimer = window.setTimeout(() => {
      firstFrameTimer = null;
      handleStreamFailure('No first frame within 15 seconds.');
    }, 15000);
  }

  /** First frame arrived: the current server counts as good. */
  function markFirstFrame(): void {
    disarmFirstFrame();
    recordLastGood();
  }

  function recordLastGood(): void {
    const id = currentServerId;
    if (!id || id === lastGoodServerId) return;
    lastGoodServerId = id;
    if (session) addEvent(session, 'last good server', id);
    void window.sakuga.setLastGoodServer(sourceId, id).catch(() => {});
  }

  /**
   * A stream attempt failed. If automatic fallback is on and attempts
   * remain, show a non-blocking toast and try the next server; otherwise
   * fall back to the existing error panel with the manual picker and the
   * "Report a problem" button.
   */
  function handleStreamFailure(message: string): void {
    if (destroyed) return;
    disarmFirstFrame();
    const next = queue[qi + 1];
    const failed = queue[qi];
    if (autoFallback && next) {
      qi += 1;
      const failedId = failed ? failed.id : currentServerId ?? 'unknown';
      if (session) addEvent(session, 'server fallback', `${failedId} -> ${next.id}`);
      showToast(`${failed ? failed.name : 'Stream'} failed, trying ${next.name}…`);
      void loadStream(next.id);
    } else {
      if (session) addEvent(session, 'stream failed', message);
      // one entry is one title at more than one
      // source, and the row being watched is not the only one that can play
      // it. A resume or a playback that cannot be answered here is not a dead
      // end: shared/library-identity.ts names the other row’s detail page,
      // which is the app’s existing surface that asks for a source and a
      // server. An entry with one row has nothing to offer, and the panel
      // stays exactly as it was — a control that answers nothing is not
      // rendered.
      const offer =
        currentLibEntry === null
          ? null
          : otherSourceOfferOf(currentLibEntry, String(sourceId), String(animeId));
      if (offer) {
        showPanel(
          message,
          {
            extra: {
              label: offer.label,
              run: () => {
                location.hash = offer.hash;
              }
            }
          }
        );
      } else {
        showPanel(message);
      }
    }
  }

  /**
 * fatal playback error on the current stream. A resolved
   * stream gets one automatic retry; a second error marks the server as
   * failing (6 h) and offers the player page. Everything else keeps the
   * normal failure path (server queue / panel).
   */
  function onPlaybackError(detail: string): void {
    const st = currentStream;
    if (st === null || st.resolved !== true) {
      handleStreamFailure(detail);
      return;
    }
    resolvedFailCount += 1;
    if (resolvedFailCount < 2) {
      if (session) addEvent(session, 'resolver playback error (retrying)', detail);
      showToast('Stream error, retrying…');
      void renderStream(st);
      return;
    }
    resolvedStreamFailed(st, detail);
  }

  /**
 * a resolved stream failed to play (fatal manifest or
   * segment error twice). Mark the server as failing for 6 h and offer the
   * original player page (iframe) as the fallback.
   */
  function resolvedStreamFailed(stream: Stream, detail: string): void {
    if (destroyed) return;
    disarmFirstFrame();
    if (session) addEvent(session, 'resolver playback failed', detail);
    const id = currentServerId;
    if (id) {
      void window.sakuga.resolverMarkFailure(sourceId, id).catch(() => {});
      if (session) addEvent(session, 'resolver server marked failing', id);
    }
    const embedUrl = stream.embedUrl;
    fellBackPending = true;
    showPanel('This ad-free stream could not be played.', {
      extra: {
        label: 'Try the player page',
        run: () => {
          if (!embedUrl) return;
          if (session) addEvent(session, 'resolver fell back');
          void renderStream({
            ...stream,
            url: embedUrl,
            type: 'embed',
            resolved: false,
            subtitles: undefined
          });
        }
      }
    });
  }

  // ---- remembered playback prefs ----
  /** Best-effort: fold a patch into settings.json (volume/mute/speed/subs). */
  async function persistPlayerPrefs(patch: Partial<SettingsData>): Promise<void> {
    try {
      const s = settingsCache ?? (await window.sakuga.getSettings());
      await window.sakuga.saveSettings({ ...s, ...patch });
      settingsCache = { ...s, ...patch };
    } catch {
      /* best-effort; the value still applies to this session */
    }
  }

  function updateMuteBtn(): void {
    const m = video ? video.muted : rememberedMuted;
    muteBtn.innerHTML = icon(m ? 'volmute' : 'volume');
    muteBtn.title = m ? 'Unmute' : 'Mute';
  }

  function setSpeed(r: number): void {
    const rate = Math.min(2, Math.max(0.5, Math.round(r * 4) / 4));
    rememberedSpeed = rate;
    if (video) video.playbackRate = rate;
    speedBtn.textContent = `${rate}x`;
    for (const b of Array.from(speedMenu.children)) {
      const el = b as HTMLElement;
      el.classList.toggle('active', Number(el.dataset.rate) === rate);
    }
    void persistPlayerPrefs({ playerSpeed: rate });
  }

  speedBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (phoneBar && openSpeedSheet) {
      openSpeedSheet();
      return;
    }
    speedMenu.hidden = !speedMenu.hidden;
  });
  wrap.addEventListener('click', (e) => {
    if (!speedMenu.hidden && !speedWrap.contains(e.target as Node)) {
      speedMenu.hidden = true;
    }
    if (!opMenu.hidden && !opWrap.contains(e.target as Node)) {
      opMenu.hidden = true;
    }
    if (!a4kMenu.hidden && !a4kWrap.contains(e.target as Node)) {
      a4kMenu.hidden = true;
    }
  });

  // ---- opening skip ----
  function fmtRange(r: OpeningRange): string {
    return `${fmtTime(r.start)} – ${fmtTime(r.end)}`;
  }

  function updateOpBtnLabel(): void {
    opBtn.title = opening
      ? `Opening: ${fmtRange(opening)} — press o while playing to skip`
      : 'No opening marked yet';
  }

  /** Rebuild the OP menu contents from the current edit state. */
  function rebuildOpMenu(): void {
    opMenu.innerHTML = '';
    const status = document.createElement('div');
    status.className = 'op-status';
    status.textContent =
      opStart != null || opEnd != null
        ? `Marked: ${opStart != null ? fmtTime(opStart) : '…'} – ${
            opEnd != null ? fmtTime(opEnd) : '…'
          }`
        : opening
          ? `Opening: ${fmtRange(opening)}`
          : 'No opening marked yet.';
    opMenu.appendChild(status);
    const bStart = document.createElement('button');
    bStart.className = 'op-opt';
    bStart.textContent = 'Mark start at current time';
    bStart.addEventListener('click', () => {
      markOpeningPart('start');
      opMenu.hidden = true;
    });
    const bEnd = document.createElement('button');
    bEnd.className = 'op-opt';
    bEnd.textContent = 'Mark end at current time';
    bEnd.addEventListener('click', () => {
      markOpeningPart('end');
      opMenu.hidden = true;
    });
    if (opening) {
      const bClear = document.createElement('button');
      bClear.className = 'op-opt op-clear';
      bClear.textContent = 'Clear opening';
      bClear.addEventListener('click', () => {
        clearOpening();
        opMenu.hidden = true;
      });
      opMenu.appendChild(bClear);
    }
    opMenu.appendChild(bStart);
    opMenu.appendChild(bEnd);
    const hint = document.createElement('div');
    hint.className = 'op-hint';
    hint.textContent = 'Press o in the player to skip while playing.';
    opMenu.appendChild(hint);
  }

  opBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (opBtn.disabled) return;
    if (!opMenu.hidden) {
      opMenu.hidden = true;
    } else {
      rebuildOpMenu();
      opMenu.hidden = false;
    }
  });
  skipOpBtn.addEventListener('click', () => skipOpeningNow());
  skipEdBtn.addEventListener('click', () => skipEndingNow());

  /**
   * Mark the start or end of the opening using the current playback time.
   * The stored (and skip-active) range only updates once both parts form a
   * valid pair; invalid partial edits keep the previously stored range.
   */
  function markOpeningPart(which: 'start' | 'end'): void {
    const v = video;
    if (!v) return;
    const t = Number(v.currentTime);
    if (!Number.isFinite(t) || t < 0) return;
    if (which === 'start') opStart = t;
    else opEnd = t;
    if (validOpening(opStart ?? Number.NaN, opEnd ?? Number.NaN)) {
      opening = { start: opStart as number, end: opEnd as number };
      if (session) addEvent(session, 'opening marked', fmtRange(opening));
      void window.sakuga
        .setAnimeOpening(sourceId, animeId, opening.start, opening.end)
        .catch(() => {});
    }
    updateOpBtnLabel();
  }

  function clearOpening(): void {
    opening = null;
    opStart = null;
    opEnd = null;
    skipOpBtn.hidden = true;
    updateOpBtnLabel();
    if (session) addEvent(session, 'opening cleared');
    void window.sakuga.clearAnimeOpening(sourceId, animeId).catch(() => {});
  }

  /** The opening to skip: one marked by hand wins, else AniSkip's. */
  function openingNow(): OpeningRange | null {
    return opening ?? skipTimes?.op ?? null;
  }

  function skipOpeningNow(): void {
    const v = video;
    const op = openingNow();
    if (!v || !op) return;
    try {
      v.currentTime = op.end;
    } catch {
      /* not seekable yet */
    }
    skipOpBtn.hidden = true;
    if (session) addEvent(session, 'opening skipped', fmtRange(op));
  }

  /** past the ending. One that runs to the end finishes the episode
   *  (so autoplay moves on); otherwise playback jumps past it. */
  function skipEndingNow(): void {
    const v = video;
    const ed = skipTimes?.ed;
    if (!v || !ed) return;
    skipEdBtn.hidden = true;
    try {
      const d = Number.isFinite(v.duration) ? v.duration : 0;
      v.currentTime = d > 0 && ed.end >= d - 5 ? d : ed.end;
    } catch {
      /* not seekable yet */
    }
    if (session) addEvent(session, 'ending skipped', fmtRange(ed));
  }

  function checkEnding(v: HTMLVideoElement): void {
    const ed = skipTimes?.ed;
    if (!ed) {
      skipEdBtn.hidden = true;
      return;
    }
    if (inOpening(ed, v.currentTime)) {
      skipEdBtn.hidden = false;
      if (autoSkipEd && !draggingSeek) skipEndingNow();
    } else {
      skipEdBtn.hidden = true;
    }
  }

  /** ask AniSkip for this episode's times (needs the MAL id). */
  async function loadSkipTimes(v: HTMLVideoElement): Promise<void> {
    const ep = epNumberNow();
    if (ep == null) return;
    if (titleMalId === null) {
      const fromLib = Number(currentLibEntry?.malId ?? 0);
      if (fromLib > 0) titleMalId = fromLib;
      else if (Number(currentLibEntry?.anilistId ?? 0) > 0) {
        const meta = await window.sakuga.getTitleMeta(Number(currentLibEntry!.anilistId)).catch(() => null);
        titleMalId = meta && Number(meta.malId ?? 0) > 0 ? Number(meta.malId) : 0;
      } else titleMalId = 0;
    }
    if (!titleMalId) return;
    const forEp = episodeId;
    const got = await window.sakuga.getSkipTimes(titleMalId, ep, Number.isFinite(v.duration) ? v.duration : 0).catch(() => null);
    if (destroyed || forEp !== episodeId || !got) return;
    skipTimes = got;
    updateOpBtnLabel();
  }

  /**
   * Called on every timeupdate (hls/mp4 only): show the "Skip opening"
   * button while playback is inside the stored range, and seek to the end
   * automatically when "Automatically skip openings" is on.
   */
  function checkOpening(v: HTMLVideoElement): void {
    checkEnding(v);
    const op = openingNow();
    if (!op) {
      skipOpBtn.hidden = true;
      return;
    }
    const t = v.currentTime;
    if (inOpening(op, t)) {
      skipOpBtn.hidden = false;
      if (autoSkip && !draggingSeek) {
        v.currentTime = op.end;
        if (session)
          addEvent(session, 'opening auto-skipped', fmtRange(op));
      }
    } else {
      skipOpBtn.hidden = true;
    }
  }

  /** "Resume from mm:ss?" overlay. Video stays paused until chosen. */
  function showResumePrompt(v: HTMLVideoElement, pos: number): void {
    if (destroyed) return;
    if (session) addEvent(session, 'resume prompt', fmtTime(pos));
    v.pause();
    updatePlayIcon();
    const ov = document.createElement('div');
    ov.className = 'player-resume';
    const card = document.createElement('div');
    card.className = 'resume-card';
    const p = document.createElement('p');
    p.textContent = `Resume from ${fmtTime(pos)}?`;
    const actions = document.createElement('div');
    actions.className = 'resume-actions';
    const bResume = document.createElement('button');
    bResume.className = 'btn-primary';
    bResume.textContent = 'Resume';
    bResume.addEventListener('click', () => {
      ov.remove();
      if (resumeOv === ov) resumeOv = null;
      try {
        v.currentTime = pos;
      } catch {
        /* not seekable yet */
      }
      v.play().catch(() => {});
      updatePlayIcon();
    });
    const bStart = document.createElement('button');
    bStart.className = 'btn-ghost';
    bStart.textContent = 'Start over';
    bStart.addEventListener('click', () => {
      ov.remove();
      if (resumeOv === ov) resumeOv = null;
      v.play().catch(() => {});
      updatePlayIcon();
    });
    actions.appendChild(bResume);
    actions.appendChild(bStart);
    card.appendChild(p);
    card.appendChild(actions);
    ov.appendChild(card);
    stage.appendChild(ov);
    resumeOv = ov;
  }

  // ---- picture-in-picture ----
  function pipAvailable(): boolean {
    return (
      !!video &&
      typeof video.requestPictureInPicture === 'function' &&
      document.pictureInPictureEnabled
    );
  }

  function updatePipBtn(): void {
    if (!pipAvailable()) {
      pipBtn.disabled = true;
      pipBtn.classList.remove('active');
      pipBtn.title = 'Picture-in-picture is not available for this stream';
      return;
    }
    pipBtn.disabled = false;
    const inPip = document.pictureInPictureElement === video;
    pipBtn.classList.toggle('active', inPip);
    pipBtn.title = inPip ? 'Exit picture-in-picture' : 'Picture-in-picture';
  }

  async function togglePip(): Promise<void> {
    const v = video;
    if (!v || typeof v.requestPictureInPicture !== 'function') return;
    try {
      if (document.pictureInPictureElement === v) {
        await document.exitPictureInPicture();
      } else {
        await v.requestPictureInPicture();
      }
    } catch {
      /* quiet: PiP can fail (e.g. while the window is in fullscreen) */
    }
  }

  // ---- phone controls ----
  /** Keep the screen on while playing on the phone (fail silently). */
  async function acquireWakeLock(): Promise<void> {
    if (!isPhone()) return;
    if (wakeLock && !wakeLockReleased) return;
    try {
      const nav = navigator as Navigator & {
        wakeLock?: {
          request: (type: 'screen') => Promise<{ release: () => Promise<void> }>;
        };
      };
      if (!nav.wakeLock) return;
      wakeLock = await nav.wakeLock.request('screen');
      wakeLockReleased = false;
    } catch {
      /* secure contexts only; fail silently */
    }
  }

  function releaseWakeLock(): void {
    if (wakeLock && !wakeLockReleased) {
      try {
        void wakeLock.release();
      } catch {
        /* ignore */
      }
      wakeLockReleased = true;
    }
    wakeLock = null;
  }

  /** Best-effort landscape lock for phone fullscreen. */
  function lockPhoneOrientation(): void {
    try {
      const o = screen.orientation as unknown as {
        lock?: (o: 'landscape') => Promise<void>;
        lockOrientation?: (o: 'landscape') => Promise<void>;
      } | null;
      if (!o) return;
      if (typeof o.lock === 'function') o.lock('landscape').catch(() => {});
      else if (typeof o.lockOrientation === 'function')
        o.lockOrientation('landscape').catch(() => {});
    } catch {
      /* unsupported (e.g. insecure context) */
    }
  }

  function unlockPhoneOrientation(): void {
    try {
      const o = screen.orientation as unknown as { unlock?: () => void } | null;
      o?.unlock?.();
    } catch {
      /* ignore */
    }
  }

  function onPhoneFullscreen(): void {
    if (!document.fullscreenElement) unlockPhoneOrientation();
  }

  function onPhoneVisibility(): void {
    if (document.visibilityState === 'visible' && video && !video.paused) {
      void acquireWakeLock();
    }
  }

  /** Show / hide the phone control bar; re-arm the 3 s auto-hide. */
  function setPhoneControls(show: boolean): void {
    wrap.classList.toggle('phone-controls-hidden', !show);
    if (phoneUiTimer !== null) {
      window.clearTimeout(phoneUiTimer);
      phoneUiTimer = null;
    }
    if (show) armPhoneControlsHide();
  }

  function armPhoneControlsHide(): void {
    if (phoneUiTimer !== null) window.clearTimeout(phoneUiTimer);
    phoneUiTimer = window.setTimeout(() => {
      phoneUiTimer = null;
      if (video && !video.paused) wrap.classList.add('phone-controls-hidden');
    }, 3000);
  }

  function togglePhoneControls(): void {
    setPhoneControls(wrap.classList.contains('phone-controls-hidden'));
  }

  /** Time bubble above the seek thumb while touch-scrubbing (phone). */
  function showSeekBubble(): void {
    const max = Number(seek.max);
    const val = Number(seek.value);
    const frac = max > 0 ? Math.min(1, Math.max(0, val / max)) : 0;
    seekBubble.textContent = fmtTime(val);
    seekBubble.style.left = `${frac * 100}%`;
    seekBubble.hidden = false;
  }

  function hideSeekBubbleSoon(): void {
    if (seekBubbleTimer !== null) window.clearTimeout(seekBubbleTimer);
    seekBubbleTimer = window.setTimeout(() => {
      seekBubbleTimer = null;
      seekBubble.hidden = true;
    }, 500);
  }

  /** Tap = toggle controls; double-tap left / right third = seek -/+ 10 s. */
  function bindPhoneVideoGestures(v: HTMLVideoElement): void {
    let downAt = 0;
    let downX = 0;
    let downY = 0;
    let lastTapAt = 0;
    let lastTapX = 0;
    let singleTap: number | null = null;
    v.addEventListener('pointerdown', (e) => {
      downAt = Date.now();
      downX = e.clientX;
      downY = e.clientY;
    });
    v.addEventListener('pointerup', (e) => {
      const moved =
        Math.abs(e.clientX - downX) > 12 || Math.abs(e.clientY - downY) > 12;
      if (moved || Date.now() - downAt > 500) return; // drag or long-press
      const now = Date.now();
      const dbl = now - lastTapAt < 300 && Math.abs(e.clientX - lastTapX) < 60;
      lastTapAt = now;
      lastTapX = e.clientX;
      if (dbl) {
        if (singleTap !== null) {
          window.clearTimeout(singleTap);
          singleTap = null;
        }
        const rect = v.getBoundingClientRect();
        const fracX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
        const delta = fracX < 1 / 3 ? -10 : fracX > 2 / 3 ? 10 : 0;
        if (delta !== 0) {
          v.currentTime = Math.min(
            Math.max(0, v.currentTime + delta),
            v.duration || 0
          );
          showToast(`${delta > 0 ? '+' : '-'}10 s`);
        }
        setPhoneControls(true);
      } else {
        if (singleTap !== null) window.clearTimeout(singleTap);
        singleTap = window.setTimeout(() => {
          singleTap = null;
          togglePhoneControls();
        }, 300);
      }
    });
  }

  function setBusy(show: boolean): void {
    busy.hidden = !show;
  }

  /** show the resolving overlay (spinner + elapsed + skip). */
  function startResolvingUi(): void {
    resolveStartedAt = Date.now();
    resolvingElapsed.textContent = '0s';
    resolvingOv.hidden = false;
    // phone — the resolving overlay is the ONLY overlay
    // in the stage (hide the generic "Loading stream…" text) and the skip
    // button moves below the controls.
    if (isPhone()) busy.hidden = true;
    resolvingSkipPhone.hidden = false;
    if (resolveTimer !== null) window.clearInterval(resolveTimer);
    resolveTimer = window.setInterval(() => {
      const secs = Math.floor((Date.now() - resolveStartedAt) / 1000);
      resolvingElapsed.textContent = `${secs}s`;
    }, 1000);
  }

  function stopResolvingUi(): void {
    resolvingOv.hidden = true;
    resolvingSkipPhone.hidden = true;
    if (resolveTimer !== null) {
      window.clearInterval(resolveTimer);
      resolveTimer = null;
    }
  }

  /** Error / server-picker panel. message=null means "plain picker". */
  function showPanel(
    message: string | null,
    opts?: { extra?: { label: string; run: () => void } }
  ): void {
    clearMedia();
    panel.hidden = false;
    panel.innerHTML = '';
    const p = document.createElement('p');
    p.className = message ? 'error-text' : 'picker-hint';
    p.textContent = message ?? 'Choose a server:';
    panel.appendChild(p);
    // primary action button (e.g. "Try the player page").
    if (opts && opts.extra) {
      const extra = opts.extra;
      const b = document.createElement('button');
      b.className = 'server-btn adfree-try';
      b.textContent = extra.label;
      b.addEventListener('click', () => extra.run());
      panel.appendChild(b);
    }
    if (message) panel.appendChild(reportProblemButton(sourceId, animeId, episodeId));
    const list = document.createElement('div');
    list.className = 'server-switch';
    // "Prefer ad-free servers": known embed servers go to the
    // back of the picker when the setting is on.
    const shown = orderServersForDisplay(servers, [...knownEmbed], preferAdFree);
    for (const s of shown) {
      const b = document.createElement('button');
      b.className = 'server-btn' + (s.id === startServerId ? ' active' : '');
      b.textContent = s.name;
      b.addEventListener('click', () => gotoServer(s.id));
      list.appendChild(b);
    }
    panel.appendChild(list);
    if (servers.length === 0) {
      const b = document.createElement('button');
      b.className = 'server-btn';
      b.textContent = 'Back to details';
      b.addEventListener('click', () => {
        location.hash = `#/detail/${encodeURIComponent(sourceId)}/${encodeURIComponent(animeId)}`;
      });
      panel.appendChild(b);
    }
  }

  function hidePanel(): void {
    panel.hidden = true;
    panel.innerHTML = '';
  }

  function gotoServer(id: string): void {
    if (session) addEvent(session, 'server switch', id);
    if (!episodeId) return;
    location.hash =
      `#/play/${encodeURIComponent(sourceId)}/${encodeURIComponent(animeId)}` +
      `/${encodeURIComponent(episodeId)}/${encodeURIComponent(id)}`;
  }

  function updateTitle(): void {
    const ep = epIndex >= 0 ? episodes[epIndex] : null;
    const base = animeTitle || 'Playback';
    titleEl.textContent = ep ? `${base} — Ep ${ep.number}` : base;
    titleEl.title = titleEl.textContent;
  }

  function updateNavButtons(): void {
    prevBtn.disabled = epIndex <= 0;
    nextBtn.disabled = epIndex < 0 || epIndex >= episodes.length - 1;
    if (prevPhone) prevPhone.disabled = epIndex <= 0;
    if (nextPhone) nextPhone.disabled = epIndex < 0 || epIndex >= episodes.length - 1;
  }

  function updatePlayIcon(): void {
    const playing = !!video && !video.paused;
    playBtn.innerHTML = icon(playing ? 'pause' : 'play');
  }

  /**
   * Episode switches are hash-driven: the hashchange handler re-renders
   * this view, which re-fetches the new episode's servers and (via
   * playerPrefs) auto-continues on the same-named server when possible.
   */
  function switchEpisode(idx: number): void {
    if (idx < 0 || idx >= episodes.length) return;
    const ep = episodes[idx];
    location.hash =
      `#/play/${encodeURIComponent(sourceId)}/${encodeURIComponent(animeId)}` +
      `/${encodeURIComponent(ep.id)}`;
  }

  async function loadStream(id: string): Promise<void> {
    // switching server (auto-fallback, manual pick) cancels
    // the in-flight ad-free resolve of the previous server so its hidden
    // capture window is destroyed instead of running to its timeout. A
    // retry of the SAME server (fatal-error retry, "Try again") must not
    // cancel itself, hence the !== id guard.
    if (currentServerId && currentServerId !== id) {
      void window.sakuga.cancelStream(sourceId, currentServerId).catch(() => {});
    }
    const name = servers.find((s) => s.id === id)?.name;
    if (name) playerPrefs.serverName = name;
    currentServerId = id;
    setBusy(true);
    hidePanel();
    userSkippedResolve = false;
    resolvedFailCount = 0;
    fellBackPending = false;
    // show the resolving overlay for clients the resolver
    // actually serves: mode 'always' = every client, mode 'auto' = remote
    // (phone) clients only. If the server is remembered as failing the call
    // returns fast and the overlay hides right away; the phone cannot query
    // the failure memory, so a brief flash in that case is accepted.
    const mode = settingsCache?.embedResolver;
    if (mode === 'always' || (mode === 'auto' && remote)) {
      startResolvingUi();
      if (session) addEvent(session, 'resolver start', id);
    }
    // the bridge rejects on a main/remote error (bad ids,
    // extension crash); loadStream is called as `void loadStream(...)`, so
    // a rejection would be an unhandled one. Convert it to the same error
    // value the handler throws for extension errors.
    let res: unknown;
    try {
      res = await window.sakuga.getStream(sourceId, id);
    } catch (e) {
      res = {
        error: true,
        message: e instanceof Error ? e.message : String(e)
      };
    }
    if (destroyed) return;
    stopResolvingUi();
    setBusy(false);
    if (isExtensionError(res)) {
      if (session) addEvent(session, 'getStream error', `${id}: ${res.message}`);
      handleStreamFailure(res.message || 'Stream could not be resolved.');
      return;
    }
    const st = res as Stream;
    if (st.resolved === true) {
      if (session) addEvent(session, 'resolver captured', id);
    } else if (st.resolverFailed) {
      // Fallback (automatic, or the user's skip): the iframe loads now.
      if (session) addEvent(session, 'resolver failed', `${id}: ${st.resolverFailed}`);
      if (!userSkippedResolve) {
        showToast('Could not extract the stream, using the player page.');
      }
      if (session) addEvent(session, 'resolver fell back');
    }
    if (session) {
      session.serverId = id;
      session.streamType = st.type;
      addEvent(session, 'stream done');
    }
    void renderStream(st);
  }

  async function renderStream(stream: Stream): Promise<void> {
    clearMedia();
    hidePanel();
    if (stream.type === 'embed' && currentServerId) {
      knownEmbed.add(currentServerId);
    }
    // what the app can measure comes from the stream the
    // extension returned (hls/mp4 → a clock; embed → none), never from which
    // source it came from. An extension a user installs that returns direct
    // files gets resume across sources on the first try, with no core change.
    if (!measurableStream(stream)) {
      wrap.classList.add('mode-embed');
      speedBtn.disabled = true;
      speedBtn.title = 'Not available for embed servers';
      opBtn.disabled = true;
      opBtn.title = 'Not available for embed servers';
      skipOpBtn.hidden = true;
      // Iframes hide playback time from the app, so all we can record is
      // that the episode was opened (no exact resume position). Skip when a
      // real position for this episode is already stored.
      // The clock is hidden by an iframe, so all the app can record is that
      // the episode was opened — and only when no real position for this
      // episode is already stored, on either ledger. The record never clears a
      // measured position: an "opened" row is position 0, and the reader
      // ignores it (`shared/watched.ts` isOpenedOnly).
      if (!savedFor(episodeId, epNumberNow())) {
        void window.sakuga
          .saveProgress(sourceId, animeId, episodeId, 0, 0, false, epNumberNow())
          .catch(() => {});
      }
      // one entry can be played through another
      // source, and an embed's player has no position to seek to. The
      // timestamp the user left IS kept — it is what the record holds — but
      // it is not applied here, and it is not dropped in silence either:
      // shared/resume.ts states what was left and that this player starts
      // from the beginning, because restarting with no word would read as a
      // watch with no record.
      const left = savedFor(episodeId, epNumberNow());
      if (left) {
        const offer = unmeasurableResumeOffer(Number(left.position));
        if (offer.worthSaying) {
          showToast(
            leftEpisodeWords(
              animeTitle || 'This episode',
              epNumberNow(),
              offer.positionSeconds
            )
          );
        }
      }
      const f = document.createElement('iframe');
      f.className = 'player-embed';
      if (session) addEvent(session, 'embed opened');
      armFirstFrameTimer();
      f.allowFullscreen = true;
      // phones send their origin when the source says the
      // embed needs a Referer (shared/embed-referrer.ts).
      const refPolicy = embedReferrerPolicy(remote, stream);
      if (refPolicy) f.referrerPolicy = refPolicy;
      f.setAttribute(
        'allow',
        'autoplay; fullscreen; picture-in-picture; encrypted-media'
      );
      f.addEventListener('load', () => {
        if (session) addEvent(session, 'embed loaded');
        markFirstFrame();
      });
      f.addEventListener('error', () => {
        if (session) addEvent(session, 'embed error');
        handleStreamFailure('Embed failed to load.');
      });
      mediaHost.appendChild(f);
      lastEmbedStream = stream;
      if (fellBackPending) {
        fellBackPending = false;
        showToast('Using the player page.');
      }
      protBtn.hidden = false;
      updateProtChip();
      const serverKey = `${sourceId}::${currentServerId}`;
      void updateAdFreeControls(serverKey);
      if (remote) {
        // the Electron guard never runs for remote clients — the
        // browser enforces the iframe sandbox instead. The level must be
        // known BEFORE f.src is set so the sandbox attribute is in place
        // for the initial navigation.
        void window.sakuga
          .embedSetCurrent({ url: stream.url, serverKey })
          .then(() => window.sakuga.embedGetProtection())
          .then((st) => {
            if (destroyed) return;
            protLevel = st && st.level === 'off' ? 'off' : 'sandboxed';
            if (protLevel === 'sandboxed') {
              f.setAttribute('sandbox', REMOTE_EMBED_SANDBOX);
            }
            f.src = stream.url;
            updateProtChip();
            showRemoteSandboxNotice();
            if (protLevel === 'sandboxed') armRecoverTimer();
          })
          .catch(() => {
            if (destroyed) return;
            protLevel = 'sandboxed';
            f.setAttribute('sandbox', REMOTE_EMBED_SANDBOX);
            f.src = stream.url;
            updateProtChip();
            showRemoteSandboxNotice();
            armRecoverTimer();
          });
        updatePipBtn();
        return;
      }
      // The main process must know the current embed BEFORE the document
      // request is issued, so the awaited IPC completes before f.src is set
      // (the Strict sandbox header is applied to that document's response).
      void window.sakuga
        .embedSetCurrent({ url: stream.url, serverKey })
        .then(() => {
          if (destroyed) return;
          f.src = stream.url;
          return window.sakuga.embedGetProtection();
        })
        .then((st) => {
          if (st && (st.level === 'strict' || st.level === 'off')) {
            protLevel = st.level;
          } else {
            protLevel = 'standard';
          }
        })
        .catch(() => {});
      updatePipBtn();
      return;
    }
    wrap.classList.remove('mode-embed');
    speedBtn.disabled = false;
    speedBtn.title = 'Playback speed (- / + to step)';
    opBtn.disabled = false;
    updateOpBtnLabel();
    const v = document.createElement('video');
    v.className = 'player-video';
    // track the stream in the <video> element (the error
    // handlers need it) and show the "Ad-free" chip for resolved streams.
    currentStream = stream;
    adFreeChip.hidden = stream.resolved !== true;
    v.playsInline = true;
    v.volume = rememberedVolume;
    v.muted = rememberedMuted;
    v.playbackRate = rememberedSpeed;
    vol.value = String(rememberedVolume);
    mediaHost.appendChild(v);
    video = v;
    upscaler.setVideo(v); // Anime4K, when it is on
    updatePipBtn();
    updateMuteBtn();
    bindVideoEvents(v);
    if (isPhone()) {
      bindPhoneVideoGestures(v);
      setPhoneControls(true);
    }
    attachSubtitles(v, stream.subtitles);
    if (stream.type === 'hls') {
      if (v.canPlayType('application/vnd.apple.mpegurl')) {
        // Native HLS (Safari / iOS): play the .m3u8 straight on the
        // <video> element so the hls.js module is never loaded there
        //. Custom stream headers are not sent for native
        // playback.
        v.src = stream.url;
      } else {
        const hlsMod = await import('hls.js');
        if (destroyed) return;
        if (hlsMod.default.isSupported()) {
          const h = new hlsMod.default({
            xhrSetup: (xhr: XMLHttpRequest) => {
              if (!stream.headers) return;
              for (const [k, val] of Object.entries(stream.headers)) {
                try {
                  xhr.setRequestHeader(k, val);
                } catch {
                  /* browser-forbidden headers (e.g. Referer) are skipped */
                }
              }
            }
          });
          h.on(hlsMod.default.Events.MANIFEST_LOADING, () => {
            if (session) addEvent(session, 'manifest requested');
          });
          h.on(hlsMod.default.Events.MANIFEST_LOADED, () => {
            if (session) addEvent(session, 'manifest loaded');
          });
          h.on(hlsMod.default.Events.LEVEL_SWITCHED, (_evt, data) => {
            if (session) addEvent(session, 'quality switch', `level ${data.level}`);
          });
          h.on(hlsMod.default.Events.ERROR, (_evt, data) => {
            if (!data) return;
            if (session) {
              const code = data.response?.code;
              addEvent(
                session,
                'hls error',
                `${data.type}/${data.details}${data.fatal ? ' (fatal)' : ''}` +
                  `${code ? ` ${code}` : ''} ${safeHost(stream.url)}`
              );
            }
            if (data.fatal) {
              onPlaybackError(
                `Stream error (${data.type ?? 'unknown'}). Try another server.`
              );
            }
          });
          h.loadSource(stream.url);
          h.attachMedia(v);
          hls = h;
        } else {
          handleStreamFailure(
            'HLS playback is not supported in this browser. Try another server.'
          );
          return;
        }
      }
    } else {
      // a download (computer: sakugalocal://, phone: /local/ or the
      // phone's own copy) is asked for with CORS so Anime4K may read frames.
      if (/^sakugalocal:|^\/local\/|\/offline-media\//.test(stream.url)) v.crossOrigin = 'anonymous';
      v.src = stream.url;
    }
    armFirstFrameTimer();
    v.play().catch(() => {
      /* autoplay may be blocked; the user can press play */
    });
    updatePlayIcon();
  }

  /** The position the app holds for an episode of THIS title. A matched entry
   *  answers from the title's own ledger, keyed by the number the app showed —
 * that is what survives a source change; an unmatched row, and an
   *  episode the title ledger has nothing for, keeps the per-source ledger the
   *  player already had. An "opened" record (position 0) is never treated as a
   *  position: it is what the app records when an iframe hides the clock. */
  function savedFor(
    episodeId: string,
    epNumber: number | null
  ): { position: number; duration: number; completed: boolean } | null {
    const legacy = progressMap[episodeId];
    const want = Number(epNumber ?? 0);
    const byTitle =
      want > 0
        ? titleRows.filter((r) => Number(r.episodeNumber) === want)[0]
        : null;
    if (byTitle && (byTitle.completed || Number(byTitle.position) > 0)) {
      return {
        position: Number(byTitle.position),
        duration: Number(byTitle.duration),
        completed: byTitle.completed
      };
    }
    if (legacy && !isOpenedOnly(legacy)) return legacy;
    if (legacy && !byTitle) return legacy;
    return byTitle ?? legacy ?? null;
  }

  function epNumberNow(): number | null {
    return epIndex >= 0 && epIndex < episodes.length
      ? episodes[epIndex].number
      : null;
  }

  function saveNow(v: HTMLVideoElement, completed: boolean): void {
    if (!v.duration) return;
    void window.sakuga
      .saveProgress(
        sourceId,
        animeId,
        episodeId,
        v.currentTime,
        v.duration,
        completed,
        epNumberNow()
      )
      .catch(() => {});
  }

  function bindVideoEvents(v: HTMLVideoElement): void {
    let watched = false;
    let firstPlaying = false;
    v.addEventListener('loadeddata', () => {
      if (session) addEvent(session, 'first frame');
      markFirstFrame();
    });
    v.addEventListener('waiting', () => {
      if (session) addEvent(session, 'stall');
    });
    v.addEventListener('playing', () => {
      if (isPhone()) void acquireWakeLock();
      if (firstPlaying) return;
      firstPlaying = true;
      if (session) addEvent(session, 'playing');
    });
    v.addEventListener('loadedmetadata', () => {
      void loadSkipTimes(v);
      if (resumed) return;
      resumed = true;
      const p = savedFor(episodeId, epNumberNow());
      if (!p) return;
      const decision = decideResume(p.position, v.duration, alwaysResume);
      if (decision === 'resume') {
        try {
          v.currentTime = p.position;
        } catch {
          /* not seekable yet */
        }
      } else if (decision === 'prompt') {
        showResumePrompt(v, p.position);
      }
      // 'start-over' / 'none': play from 0.
    });
    v.addEventListener('timeupdate', () => {
      if (!draggingSeek) seek.value = String(v.currentTime);
      if (phoneBar && durEl) {
        timeEl.textContent = fmtTime(v.currentTime);
        durEl.textContent = fmtTime(v.duration || 0);
      } else {
        timeEl.textContent = `${fmtTime(v.currentTime)} / ${fmtTime(v.duration || 0)}`;
      }
      checkOpening(v);
      if (
        !watched &&
        v.duration > 0 &&
        v.currentTime >= v.duration * (watchedThreshold / 100)
      ) {
        // Reached the watched threshold: mark this episode watched.
        watched = true;
        lastSaveAt = Date.now();
        saveNow(v, true);
      } else if (v.duration > 0 && Date.now() - lastSaveAt >= 5000) {
        lastSaveAt = Date.now();
        saveNow(v, false);
      }
    });
    v.addEventListener('durationchange', () => {
      seek.max = String(v.duration || 0);
    });
    v.addEventListener('play', () => {
      updatePlayIcon();
      if (isPhone()) armPhoneControlsHide();
    });
    v.addEventListener('pause', () => {
      updatePlayIcon();
      saveNow(v, false);
      if (isPhone()) {
        setPhoneControls(true);
        releaseWakeLock();
      }
    });
    v.addEventListener('enterpictureinpicture', updatePipBtn);
    v.addEventListener('leavepictureinpicture', updatePipBtn);
    v.addEventListener('ended', () => {
      if (session) addEvent(session, 'video ended');
      saveNow(v, true);
      if (isPhone()) {
        setPhoneControls(true);
        releaseWakeLock();
      }
      const epNo = epNumberNow();
      if (epNo != null && autoStatus != null) {
        const total = episodes.length > 0 ? episodes.length : null;
        const next = statusAfterEpisodeFinished(autoStatus, epNo, total);
        if (next !== autoStatus) {
          autoStatus = next;
          void window.sakuga
            .setLibraryStatus(sourceId, animeId, next)
            .catch(() => {});
        }
      }
      if (autoplayNext && epIndex < episodes.length - 1) {
        switchEpisode(epIndex + 1);
      }
    });
    v.addEventListener('error', () => {
      if (!v.error) return;
      if (session) addEvent(session, 'media error', `code=${v.error.code} ${v.error.message}`);
      onPlaybackError(
        `Playback failed on this server (media error ${v.error.code}).`
      );
    });
  }

  /**
   * Auto-add the anime to the library the first time the user plays it.
   * (Title/cover are snapshotted into the DB so the library page does not
   * depend on live source data.) Best-effort: failures are ignored.
 * Also applies the automatic status rule for playback start.
   */
  let autoStatus: LibraryStatus | null = null;

  async function ensureLibrary(): Promise<void> {
    if (!animeTitle) return;
    try {
      const existing = await window.sakuga.getLibraryEntry(sourceId, animeId);
      if (!existing) {
        await window.sakuga.addLibrary(
          sourceId,
          animeId,
          animeTitle,
          libCover
        );
        autoStatus = 'watching';
        return;
      }
      const next = statusAfterPlaybackStart(existing.status);
      if (next !== existing.status) {
        await window.sakuga.setLibraryStatus(sourceId, animeId, next);
      }
      autoStatus = next;
    } catch {
      /* library bookkeeping is best-effort */
    }
  }

  function attachSubtitles(v: HTMLVideoElement, subs?: SubtitleTrack[]): void {
    if (!subs || subs.length === 0) {
      subSel.hidden = true;
      if (subPhone) subPhone.hidden = true;
      return;
    }
    subSel.innerHTML = '';
    const off = document.createElement('option');
    off.value = 'none';
    off.textContent = 'Off';
    subSel.appendChild(off);
    for (const s of subs) {
      const t = document.createElement('track');
      t.kind = 'subtitles';
      t.label = s.label || s.lang;
      t.srclang = s.lang;
      t.src = s.url;
      v.appendChild(t);
      const o = document.createElement('option');
      o.value = s.lang;
      o.textContent = s.label || s.lang;
      subSel.appendChild(o);
    }
    subSel.hidden = false;
    if (subPhone) subPhone.hidden = false;
    const def = defaultSubtitle || 'none';
    subSel.value = subs.some((s) => s.lang === def) ? def : 'none';
    applySubtitles(v);
  }

  function applySubtitles(v: HTMLVideoElement): void {
    const chosen = subSel.value;
    for (const t of Array.from(v.querySelectorAll('track'))) {
      t.track.mode = t.srclang === chosen ? 'showing' : 'disabled';
    }
  }

  // ---- shortcut reference overlay ----
  function buildShortcuts(): void {
    shortOv.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'shortcuts-card';
    const h = document.createElement('h3');
    h.textContent = 'Keyboard shortcuts';
    card.appendChild(h);
    const list = document.createElement('div');
    list.className = 'shortcuts-list';
    for (const s of PLAYER_SHORTCUTS) {
      const row = document.createElement('div');
      row.className = 'shortcut-row';
      const k = document.createElement('span');
      k.className = 'shortcut-keys';
      k.textContent = s.keys;
      const a = document.createElement('span');
      a.className = 'shortcut-action';
      a.textContent = s.action;
      row.appendChild(k);
      row.appendChild(a);
      list.appendChild(row);
    }
    card.appendChild(list);
    const hint = document.createElement('p');
    hint.className = 'shortcuts-hint';
    hint.textContent = 'Press ? or Esc to close.';
    card.appendChild(hint);
    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn-ghost';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => {
      shortOv.hidden = true;
    });
    card.appendChild(closeBtn);
    shortOv.appendChild(card);
  }

  function toggleShortcuts(): void {
    if (!shortOv.hidden) {
      shortOv.hidden = true;
      return;
    }
    buildShortcuts();
    shortOv.hidden = false;
  }

  shortOv.addEventListener('click', (e) => {
    if (e.target === shortOv) shortOv.hidden = true;
  });

  // ---- control wiring ----
  playBtn.addEventListener('click', () => {
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  });
  seek.addEventListener('pointerdown', () => {
    draggingSeek = true;
    if (isPhone()) showSeekBubble();
  });
  seek.addEventListener('pointerup', () => {
    draggingSeek = false;
    if (isPhone()) hideSeekBubbleSoon();
  });
  seek.addEventListener('pointercancel', () => {
    draggingSeek = false;
    if (isPhone()) hideSeekBubbleSoon();
  });
  seek.addEventListener('input', () => {
    if (video) video.currentTime = Number(seek.value);
    if (isPhone()) showSeekBubble();
  });
  vol.addEventListener('input', () => {
    if (video) video.volume = Number(vol.value);
  });
  vol.addEventListener('change', () => {
    const n = Number(vol.value);
    if (video) video.volume = n;
    rememberedVolume = n;
    void persistPlayerPrefs({ playerVolume: n });
  });
  muteBtn.addEventListener('click', () => {
    if (video) {
      video.muted = !video.muted;
      rememberedMuted = video.muted;
    } else {
      rememberedMuted = !rememberedMuted;
    }
    updateMuteBtn();
    void persistPlayerPrefs({ playerMuted: rememberedMuted });
  });
  subSel.addEventListener('change', () => {
    if (video) applySubtitles(video);
    // Remember the chosen track/language across sessions.
    void persistPlayerPrefs({ defaultSubtitle: subSel.value });
  });
  fsBtn.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      unlockPhoneOrientation();
      return;
    }
    const v = video;
    if (isPhone() && v) {
      const wv = v as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
      if (typeof wv.webkitEnterFullscreen === 'function') {
        // iPhone: the standard fullscreen API is not supported for <video>;
        // use the WebKit-specific API instead.
        try {
          wv.webkitEnterFullscreen();
          lockPhoneOrientation();
        } catch {
          wrap.requestFullscreen().catch(() => {});
        }
        return;
      }
      // fullscreen the whole player (not just the stage) so the
      // top bar and the control bar can overlay the video (see mobile.css).
      void wrap.requestFullscreen().catch(() => {});
      lockPhoneOrientation();
      return;
    }
    stage.requestFullscreen().catch(() => {});
  });
  switchBtn.addEventListener('click', () => {
    if (servers.length > 0) showPanel('Switch server:');
  });
  prevBtn.addEventListener('click', () => switchEpisode(epIndex - 1));
  nextBtn.addEventListener('click', () => switchEpisode(epIndex + 1));

  function onKey(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement | null)?.tagName || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.key === ' ') {
      if (!video) return;
      e.preventDefault();
      if (video.paused) video.play().catch(() => {});
      else video.pause();
    } else if (e.key === 'ArrowLeft' && video) {
      e.preventDefault();
      video.currentTime = Math.max(0, video.currentTime - 5);
    } else if (e.key === 'ArrowRight' && video) {
      e.preventDefault();
      video.currentTime = Math.min(video.duration || 0, video.currentTime + 5);
    } else if (e.key === 'f' || e.key === 'F') {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else stage.requestFullscreen().catch(() => {});
    } else if (e.key === 'ArrowUp' && video) {
      e.preventDefault();
      video.volume = Math.min(1, video.volume + 0.1);
      vol.value = String(video.volume);
    } else if (e.key === 'ArrowDown' && video) {
      e.preventDefault();
      video.volume = Math.max(0, video.volume - 0.1);
      vol.value = String(video.volume);
    } else if (e.key === '-' && video) {
      e.preventDefault();
      setSpeed(rememberedSpeed - 0.25);
    } else if ((e.key === '+' || e.key === '=') && video) {
      e.preventDefault();
      setSpeed(rememberedSpeed + 0.25);
    } else if ((e.key === 'o' || e.key === 'O') && video && opening) {
      if (inOpening(opening, video.currentTime)) {
        e.preventDefault();
        skipOpeningNow();
      }
    } else if (e.key === '?') {
      e.preventDefault();
      toggleShortcuts();
    } else if (e.key === 'Escape' && !shortOv.hidden) {
      shortOv.hidden = true;
    }
  }
  window.addEventListener('keydown', onKey);
  document.addEventListener('fullscreenchange', onPhoneFullscreen);
  document.addEventListener('visibilitychange', onPhoneVisibility);

  // ---- the phone remote (computer only): publish the state, follow commands ----
  let stopRemote: (() => void) | null = null;
  if (!remote) {
    livePlayers++;
    let lastSent = 0;
    let pending: ReturnType<typeof setTimeout> | null = null;
    const stateNow = () => {
      const v = video;
      return {
        active: true,
        title: animeTitle || titleEl.textContent || '',
        number: epNumberNow(),
        position: v ? v.currentTime : 0,
        duration: v && Number.isFinite(v.duration) ? v.duration : 0,
        paused: v ? v.paused : true,
        volume: v ? v.volume : 1,
        muted: v ? v.muted : false,
        canSkipOpening: !!(v && opening && inOpening(opening, v.currentTime)),
        hasPrev: epIndex > 0,
        hasNext: epIndex >= 0 && epIndex < episodes.length - 1,
        source: sourceName(sourceId),
        fullscreen: !!document.fullscreenElement,
        embed: !v
      };
    };
    const publish = (): void => {
      if (destroyed) return;
      if (pending) return;
      const wait = Math.max(0, 400 - (Date.now() - lastSent));
      pending = setTimeout(() => {
        pending = null;
        if (destroyed) return;
        lastSent = Date.now();
        void window.sakuga.playerState(stateNow()).catch(() => {});
      }, wait);
    };
    const tick = setInterval(() => {
      if (video && !video.paused) publish();
    }, 2000);
    const evs = ['play', 'pause', 'seeked', 'volumechange', 'durationchange', 'ended', 'loadedmetadata'];
    let watchedVideo: HTMLVideoElement | null = null;
    const follow = setInterval(() => {
      // the video element changes with servers; listen on the current one
      if (video !== watchedVideo) {
        for (const e of evs) watchedVideo?.removeEventListener(e, publish);
        watchedVideo = video;
        for (const e of evs) watchedVideo?.addEventListener(e, publish);
        publish();
      }
    }, 500);
    document.addEventListener('fullscreenchange', publish);
    const offCmd = window.sakuga.onPlayerRemote((c) => {
      const v = video;
      switch (c.action) {
        case 'toggle':
          if (v) (v.paused ? v.play().catch(() => {}) : v.pause());
          break;
        case 'play':
          v?.play().catch(() => {});
          break;
        case 'pause':
          v?.pause();
          break;
        case 'seek':
          if (v && c.value !== undefined) v.currentTime = Number.isFinite(v.duration) && v.duration > 0 ? Math.min(v.duration, c.value) : c.value;
          break;
        case 'skip':
          if (v && c.value !== undefined) {
            const to = Math.max(0, v.currentTime + c.value);
            // no known length yet (a stream still loading): only clamp at 0
            v.currentTime = Number.isFinite(v.duration) && v.duration > 0 ? Math.min(v.duration, to) : to;
          }
          break;
        case 'volume':
          if (v && c.value !== undefined) {
            v.volume = c.value;
            v.muted = false;
            vol.value = String(v.volume);
          }
          break;
        case 'mute':
          if (v) v.muted = !v.muted;
          break;
        case 'skipOpening':
          if (v && opening && inOpening(opening, v.currentTime)) skipOpeningNow();
          break;
        case 'next':
          if (epIndex >= 0 && epIndex < episodes.length - 1) switchEpisode(epIndex + 1);
          break;
        case 'prev':
          if (epIndex > 0) switchEpisode(epIndex - 1);
          break;
        case 'fullscreen':
          if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
          else stage.requestFullscreen().catch(() => {});
          break;
        case 'close':
          back.click();
          break;
      }
      publish();
    });
    stopRemote = () => {
      clearInterval(tick);
      clearInterval(follow);
      if (pending) clearTimeout(pending);
      for (const e of evs) watchedVideo?.removeEventListener(e, publish);
      document.removeEventListener('fullscreenchange', publish);
      offCmd();
      livePlayers--;
      // an episode switch opens a new player at once: only say "stopped"
      // when none followed
      setTimeout(() => {
        if (livePlayers === 0) void window.sakuga.playerState({ active: false }).catch(() => {});
      }, 1500);
    };
  }

  // ---- init ----
  async function init(): Promise<void> {
    if (!sourceId || !animeId || !episodeId) {
      titleEl.textContent = 'Playback';
      showPanel('Invalid playback link.');
      return;
    }
    setBusy(true);
    const [
      det,
      eps,
      settings,
      prog,
      lastGood,
      openingRes,
      // the entry this row belongs to. A matched entry's
      // positions are keyed by the title; an unmatched row has none and keeps
      // the per-source ledger it already has (stated in the library).
      libEntry
    ] = await Promise.all([
      window.sakuga.getDetails(sourceId, animeId).catch(() => null),
      window.sakuga.getEpisodes(sourceId, animeId).catch(() => null),
      window.sakuga.getSettings().catch(() => null),
      window.sakuga.getProgress(sourceId, animeId).catch(() => ({})),
      window.sakuga.getLastGoodServer(sourceId).catch(() => null),
      window.sakuga.getAnimeOpening(sourceId, animeId).catch(() => null),
      window.sakuga
        .getLibraryEntry(sourceId, animeId)
        .catch(() => null)
    ]);
    if (destroyed) return;
    currentLibEntry = libEntry ?? null;
    setBusy(false);
    lastGoodServerId =
      typeof lastGood === 'string' && lastGood !== '' ? lastGood : null;
    if (openingRes && validOpening(openingRes.start, openingRes.end)) {
      opening = { start: openingRes.start, end: openingRes.end };
      opStart = opening.start;
      opEnd = opening.end;
    }
    if (det && !isExtensionError(det)) {
      animeTitle = det.title;
      libCover = det.cover;
    }
    if (eps === null || isExtensionError(eps)) {
      const st = await sourceState(sourceId);
      if (destroyed) return;
      if (st !== 'ok') {
        titleEl.textContent = animeTitle || 'Playback';
        stage.appendChild(missingSourceBox(sourceId, st)).classList.add('player-missing-source');
        return;
      }
      showPanel(
        eps !== null && isExtensionError(eps) ? eps.message : 'Could not load episodes.'
      );
      return;
    }
    episodes = eps;
    progressMap = (prog && typeof prog === 'object' ? prog : {}) as ProgressMapInfo;
    titleRows =
      libEntry && Number(libEntry.anilistId ?? 0) > 0
        ? await window.sakuga
            .titleProgressGet(Number(libEntry.id))
            .catch(() => [] as TitleProgressRow[])
        : [];
    if (settings) {
      autoplayNext = settings.autoplayNext;
      defaultSubtitle = settings.defaultSubtitle;
      defaultServer = settings.defaultServer || '';
      subDubPref = settings.subDubPreference ?? 'none';
      watchedThreshold = clampWatchedThreshold(settings.watchedThreshold);
      autoFallback = settings.autoServerFallback !== false;
      preferAdFree = settings.preferAdFreeServers !== false;
      autoSkip = settings.autoSkipOpenings === true;
      autoSkipEd = settings.autoSkipEndings === true;
      alwaysResume = settings.alwaysResume === true;
      rememberedVolume = Math.min(1, Math.max(0, settings.playerVolume ?? 1));
      rememberedMuted = settings.playerMuted === true;
      rememberedSpeed = Math.min(2, Math.max(0.5, settings.playerSpeed ?? 1));
      vol.value = String(rememberedVolume);
      settingsCache = settings;
    }
    updateMuteBtn();
    speedBtn.textContent = `${rememberedSpeed}x`;
    updateOpBtnLabel();
    const idx = episodes.findIndex((e) => e.id === episodeId);
    if (idx === -1) {
      showPanel(`Episode not found on this source (${episodes.length} available).`);
      return;
    }
    epIndex = idx;
    updateTitle();
    updateNavButtons();
    void ensureLibrary();

    const srvRes = await window.sakuga.getServers(sourceId, episodeId);
    if (destroyed) return;
    session = startSession(sourceId, animeId, episodeId);
    if (isExtensionError(srvRes)) {
      addEvent(session, 'getServers error', srvRes.message);
      endSession(session, 'getServers error');
      showPanel(srvRes.message);
      return;
    }
    servers = srvRes;
    addEvent(session, 'servers done', String(servers.length));
    // Learned server name priority: reorder the base list so
    // names Sakuga has seen before come first, most preferred first.
    let learned: string[] = [];
    try {
      learned = await window.sakuga.serverNamePriority();
    } catch {
      learned = [];
    }
    if (destroyed) return;
    servers = sortServersByPriority(servers, learned);
    // Fallback queue: last good server for this source, then the
    // preferred server, then listed order, embeds last — capped at 4.
    // An explicit server in the hash (manual pick / continue row) goes
    // first; same-name continuation across episodes stays ahead of the
    // rest when there is no explicit pick.
    // the full order first (not cut to 4), so the Sub / dub
    // preference can reach a server further down the list (Anikoto lists its
    // four sub servers before its four dub servers).
    let ordered = orderServerAttempts({
      servers,
      lastGoodServerId,
      preferredServerName: defaultServer,
      embedServerIds: [...knownEmbed],
      preferAdFree,
      maxAttempts: servers.length
    });
    if (startServerId) {
      const i = ordered.findIndex((s) => s.id === startServerId);
      if (i >= 0) {
        // a server the user picked by hand leads, and if it fails the
        // fallback stays on the audio they picked (a Dub pick falls back to
        // other dub servers before any sub one).
        const pick = ordered[i];
        const rest = ordered.filter((_, j) => j !== i);
        ordered = [pick, ...startQueue(rest, { prefs: serverVariant(pick) ?? subDubPref, max: rest.length })];
      }
      // i === -1: stale server id in the hash — fall back to the list.
    } else {
      // Sub / dub preference + same server as last episode, in one pure
      // step (shared/server-pick.ts startQueue): the preferred variant
      // first, the last episode's server (or its preferred-variant twin)
      // first within it; with no preference the last server simply leads.
      ordered = startQueue(ordered, {
        prefs: subDubPref,
        lastName: playerPrefs.serverName ?? undefined,
        max: ordered.length
      });
    }
    queue = ordered.slice(0, 4);
    qi = 0;
    if (queue.length > 0) await loadStream(queue[0].id);
    else showPanel('This episode has no servers.');
  }

  void init();
  return wrap;
}
