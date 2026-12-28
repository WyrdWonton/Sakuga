/**
 * Settings view (phase 7).
 *
 * Playback preferences (default server, autoplay next, default subtitle),
 * source preference (default source), live extension enable/disable
 * management, and an HTTP cache clear. Playback + source fields persist via
 * sakuga.saveSettings (settings.json in the data dir); extension toggles go
 * through the registry immediately and take effect without a restart.
 */
import type {
  AdblockStatusInfo,
  BackupCounts,
  BackupImportMode,
  BackupSummary,
  EmbedGuardStats,
  ExtensionInfo,
  RemoteOverview,
  SettingsData
} from '../../shared/ipc';
import type { SubDubPref } from '../../shared/server-pick';
import { refreshSourceNames } from '../sources';
import { flashMessage } from '../toast';
import { renderSourceHealthRow } from '../source-health';
import { sourceSettingsNow } from './source-settings';
import { updateRow } from '../update-panel';
import {
  ACCENT_DEFAULT,
  accentTheme,
  ensureReadableText,
  sanitizeAccentColor,
  ACCENT_PRESETS
} from '../../shared/accent';
import { scheduleAccentIcons } from '../accent-icons';
import {
  THEME_SURFACE,
  clampUiScale,
  effectiveReduceMotion,
  sanitizeThemeMode
} from '../../shared/appearance';
import {
  TITLE_LANGUAGES,
  TITLE_LANGUAGE_LABELS,
  sanitizeTitleLanguage
} from '../../shared/title-language';
import { applyThemeMode, watchSystemTheme } from '../theme-mode';
import {
  WATCHED_THRESHOLD_DEFAULT,
  clampWatchedThreshold
} from '../../shared/watched';
import { PLAYER_SHORTCUTS } from '../../shared/shortcuts';
import { clampStaleThreshold } from '../../shared/stale';
import { clampRemotePort } from '../../shared/remote';
import {
  pairingCountdown,
  preferredRemoteAddress
} from '../../shared/remote-addr';
import { isPhone } from '../mobile-ui';
import { sectionIdOf } from '../../shared/settings-sections';
import { isRemote, managedNote } from '../remote/capabilities';
import { backupSummaryFromText } from '../../shared/backup-summary';

const UP_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"></path></svg>';

const DOWN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg>';

const SUBTITLE_OPTIONS = [
  { value: 'none', label: 'Off' },
  { value: 'en', label: 'English' },
  { value: 'ja', label: 'Japanese' }
];

/**
 * canonical settings section titles and ids live in
 * shared/settings-sections.ts (pure, importable from tests and the palette).
 */

export interface SettingsControlRef {
  title: string;
  hint: string;
  sectionId: string;
}

/**
 * Every labelled control the settings view has rendered so far.
 * Module-level so the command palette can offer a control from any page once
 * Settings has been opened at least once; keyed so re-rendering does not
 * duplicate entries.
 */
const controlIndex = new Map<string, SettingsControlRef>();
export function settingsControlIndex(): SettingsControlRef[] {
  return [...controlIndex.values()];
}

/** Settings views take `#/settings/<sectionId>?q=<query>`. */
export function settingsView(root: HTMLElement, params: string[] = []): HTMLElement {
  let currentSectionId = '';

  const wrap = document.createElement('div');
  wrap.className = 'settings';
  root.appendChild(wrap);

  // ---- header ----
  const head = document.createElement('div');
  head.className = 'lib-head';
  const h = document.createElement('h1');
  h.className = 'lib-title';
  h.textContent = 'Settings';
  head.appendChild(h);
  wrap.appendChild(head);

  //. The Save button used to be appended to that head
  // row - the same class the Library uses for its head row, which mobile.css
  // hides on the phone (`body.is-phone .lib-head { display: none }`). Measured
  // in 3a: on desktop the button existed at the TOP of a scroll range of
  // 5143-7898px and sat 5079-7834px out of reach once the user got to the
  // bottom of Settings; on the phone the control did not exist at all, so
  // every change the user made was collected and never written. The button now
  // lives in a bar that stays inside the scrollport, and it is the one Save
  // control - the head no longer holds a second copy.
  const saveBar = document.createElement('div');
  saveBar.className = 'settings-savebar';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'btn-primary';
  saveBtn.textContent = 'Save settings';
  const saveStatus = document.createElement('span');
  saveStatus.className = 'settings-savebar-status';
  // Until the stored settings are in the form, the form holds placeholders:
  // a save then would write those over the real settings. Save waits.
  saveBtn.disabled = true;
  saveStatus.textContent = 'Loading settings\u2026';
  saveBar.appendChild(saveBtn);
  saveBar.appendChild(saveStatus);

  // On a remote client (phone browser) desktop-only settings are
  // hidden or replaced; the deny list lives in core/remote/policy.ts.
  const remote = isRemote();

  // 5a (phone): expanding a group scrolls its header to the top and
  // remembers the position so collapsing restores it.
  const phoneSavedScroll = new Map<HTMLElement, number>();
  const phoneScrollEl = (): HTMLElement | null => {
    let el = wrap.parentElement as HTMLElement | null;
    while (el) {
      const st = window.getComputedStyle(el);
      if (/(auto|scroll)/.test(st.overflowY) && el.clientHeight > 0) return el;
      el = el.parentElement;
    }
    return null;
  };

  // ---- form state ----
  let restorePageEl: HTMLInputElement;
  let autoplayEl: HTMLInputElement;
  let subSelEl: HTMLSelectElement;
  let serverEl: HTMLInputElement;
  let thresholdEl: HTMLInputElement;
  let fallbackEl: HTMLInputElement;
  let preferAdFreeEl: HTMLInputElement;
  let autoSkipEl: HTMLInputElement;
  let autoSkipEdEl: HTMLInputElement;
  let alwaysResumeEl: HTMLInputElement;
  let favoritesFirstEl: HTMLInputElement;
  let staleDaysEl: HTMLInputElement;
  let malIdEl: HTMLInputElement;
  // the AniList registration pair. The Client ID is a token
  // (masked like the MyAnimeList one, and never written to a backup); the
  // redirect URI is an address the user's registration must name, so it is
  // shown plainly.
  let anilistIdEl: HTMLInputElement;
  let anilistRedirectEl: HTMLInputElement;
  let accentColorEl: HTMLInputElement;
  let accentHexEl: HTMLInputElement;
  let themeModeEl: HTMLSelectElement;
  let uiScaleEl: HTMLInputElement;
  let reduceMotionEl: HTMLInputElement;
  let showTrayEl: HTMLInputElement;
  let closeTrayEl: HTMLInputElement;
  let notifyNewEpEl: HTMLInputElement;
  let notifyIntervalEl: HTMLSelectElement;
  let notifyWatchingEl: HTMLInputElement;
  let notifyFavEl: HTMLInputElement;
  let trayNoteEl: HTMLElement | null = null;

  // ---- section: general ----
  const genSec = section('General');
  // app updates (ui/update-panel.ts), the computer only
  const upd = updateRow();
  if (upd) genSec.appendChild(upd);
  restorePageEl = rowCheckbox(
    genSec,
    'Restore last page on launch',
    'Open the page you were last on. A saved player page reopens as Browse.'
  );
  showTrayEl = rowCheckbox(
    genSec,
    'Show tray icon',
    'Adds a tray icon with Open Sakuga, Continue watching, and Quit. Applied immediately.'
  );
  closeTrayEl = rowCheckbox(
    genSec,
    'Close button minimizes to tray',
    'The window close button hides the app to the tray instead of quitting. Hiding pauses playback.'
  );
  // Tray options are desktop-only (tray:status is denied remotely).
  if (remote) {
    hideSettingRow(showTrayEl);
    hideSettingRow(closeTrayEl);
    genSec.appendChild(managedNote());
  }
  wrap.appendChild(genSec);

  // ---- section: playback ----
  const playSec = section('Playback');
  autoplayEl = rowCheckbox(
    playSec,
    'Autoplay next episode',
    'When an episode ends, automatically start the next one.'
  );
  subSelEl = rowSelect(
    playSec,
    'Default subtitle',
    'Subtitle language applied when a stream offers tracks.',
    SUBTITLE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))
  );
  serverEl = rowInput(
    playSec,
    'Default server',
    'Exact server name to prefer when playback starts (e.g. "Vidstream-1 (sub)"). Leave blank to use the first available server.'
  );
  thresholdEl = rowInput(
    playSec,
    'Watched threshold (%)',
    'An hls/mp4 episode is marked watched once playback passes this percent of its duration. Range 50-100, default 70.'
  );
  fallbackEl = rowCheckbox(
    playSec,
    'Automatic server fallback',
    'When a stream fails, automatically try the next server (up to 4 attempts). The last server that worked for each source is remembered.'
  );
  preferAdFreeEl = rowCheckbox(
    playSec,
    'Prefer ad-free servers',
    'Servers returning a direct hls/mp4 stream (no embedded player) are tried and shown before embed servers.'
  );
  alwaysResumeEl = rowCheckbox(
    playSec,
    'Always resume without asking',
    'Jump straight to the saved position instead of showing "Resume from mm:ss?" (positions under 30 s or over 95% still start over).'
  );
  autoSkipEdEl = rowCheckbox(
    playSec,
    'Automatically skip endings',
    'Jump past the ending credits using community times (AniSkip); an ending that runs to the end of the episode finishes it, so autoplay moves on. hls/mp4 streams only.'
  );
  autoSkipEl = rowCheckbox(
    playSec,
    'Automatically skip openings',
    'When playback enters a stored opening range (marked from the player), jump straight to its end. hls/mp4 streams only.'
  );
  wrap.appendChild(playSec);

  // ---- section: appearance ----
  const appSec = section('Appearance');
  themeModeEl = rowSelect(
    appSec,
    'Theme',
    'Dark and Light are the deep-blue palettes (Light is a blue-grey near-white, never pure white). Follow the system uses the OS light/dark preference. Applies immediately; the page reloads in the same theme.',
    [
      { value: 'dark', label: 'Dark' },
      { value: 'light', label: 'Light' },
      { value: 'auto', label: 'Follow the system' }
    ]
  );
  themeModeEl.addEventListener('change', () => {
    const mode = sanitizeThemeMode(themeModeEl.value);
    applyThemeMode(mode);
    watchSystemTheme(mode);
  });
  const accRow = document.createElement('div');
  accRow.className = 'setting-row';
  accRow.appendChild(
    labelBlock(
      'Accent color',
      'Colors buttons, links, and highlights. Text on accent buttons switches to dark automatically when the color is too light.'
    )
  );
  const accControls = document.createElement('div');
  accControls.className = 'accent-row';
  accentColorEl = document.createElement('input');
  accentColorEl.type = 'color';
  accentColorEl.className = 'accent-color';
  accentHexEl = document.createElement('input');
  accentHexEl.type = 'text';
  accentHexEl.className = 'setting-input accent-hex';
  accentHexEl.placeholder = '#rrggbb';
  accentHexEl.spellcheck = false;
  accentHexEl.autocomplete = 'off';
  accControls.appendChild(accentColorEl);
  accControls.appendChild(accentHexEl);
  const presets = document.createElement('div');
  presets.className = 'accent-presets';
  const swatchEls: HTMLButtonElement[] = [];
  for (const p of ACCENT_PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'accent-swatch';
    b.title = p.label;
    b.setAttribute('aria-label', p.label);
    b.dataset.hex = p.hex;
    b.style.background = p.hex;
    b.addEventListener('click', () => commitAccent(p.hex));
    swatchEls.push(b);
    presets.appendChild(b);
  }
  accControls.appendChild(presets);
  const accentResetBtn = document.createElement('button');
  accentResetBtn.className = 'btn-ghost';
  accentResetBtn.textContent = 'Reset to default';
  accentResetBtn.addEventListener('click', () => commitAccent(ACCENT_DEFAULT));
  accControls.appendChild(accentResetBtn);
  accRow.appendChild(accControls);
  appSec.appendChild(accRow);

  // UI scale: 80-140 percent. Applied live here and before
  // first paint by the boot script in ui/index.html.
  const scaleRow = document.createElement('div');
  scaleRow.className = 'setting-row';
  scaleRow.appendChild(
    labelBlock(
      'UI scale',
      'Scales the whole interface (80–140). Applies immediately; the saved value is also applied before the first paint on next launch.'
    )
  );
  uiScaleEl = document.createElement('input');
  uiScaleEl.type = 'number';
  uiScaleEl.min = '80';
  uiScaleEl.max = '140';
  uiScaleEl.step = '5';
  uiScaleEl.className = 'setting-input';
  uiScaleEl.value = '100';
  uiScaleEl.addEventListener('change', () => applyUiScale(uiScaleEl.value));
  scaleRow.appendChild(uiScaleEl);
  appSec.appendChild(scaleRow);

  // Reduce motion: stored value is null until the user touches
  // this control; null follows the OS prefers-reduced-motion preference.
  reduceMotionEl = rowCheckbox(
    appSec,
    'Reduce motion',
    'Turns off UI transitions and animations. Until changed, follows the OS preference (prefers-reduced-motion).'
  );
  reduceMotionEl.addEventListener('change', () =>
    applyReduceMotion(reduceMotionEl.checked)
  );
  wrap.appendChild(appSec);

  accentColorEl.addEventListener('input', () => {
    accentHexEl.value = accentColorEl.value;
    for (const b of swatchEls)
      b.classList.toggle('selected', b.dataset.hex === accentColorEl.value);
    applyAccent(accentColorEl.value);
  });
  accentHexEl.addEventListener('input', () => {
    const c = sanitizeAccentColor(accentHexEl.value);
    if (c !== null) {
      accentColorEl.value = c;
      for (const b of swatchEls) b.classList.toggle('selected', b.dataset.hex === c);
      applyAccent(c);
    }
  });
  accentHexEl.addEventListener('change', () => commitAccent(accentHexEl.value));

  // ---- section: library ----
  const libSec = section('Library');
  favoritesFirstEl = rowCheckbox(
    libSec,
    'Show favorites first',
    'Favorites sort to the top in the library, within any sort order.'
  );
  staleDaysEl = rowInput(
    libSec,
    'Stale-title threshold (days)',
    'Watching titles not watched for this many days appear in the library stale banner. 30 to 365, default 60.'
  );
  staleDaysEl.type = 'number';
  staleDaysEl.min = '30';
  staleDaysEl.max = '365';
  staleDaysEl.value = '60';
  wrap.appendChild(libSec);

  // ---- section: notifications ----
  const notifSec = section('Notifications');
  notifyNewEpEl = rowCheckbox(
    notifSec,
    'Notify me about new episodes',
    'Sakuga checks your library in the background and shows an OS notification when a new episode is available.'
  );
  notifyIntervalEl = rowSelect(
    notifSec,
    'Check interval',
    'How often to check for new episodes while the app is running.',
    [
      { value: '30', label: 'Every 30 minutes' },
      { value: '60', label: 'Every hour' },
      { value: '180', label: 'Every 3 hours' },
      { value: '360', label: 'Every 6 hours' }
    ]
  );
  notifyWatchingEl = rowCheckbox(
    notifSec,
    'Only titles with status Watching',
    'Skip titles you have completed, put on hold, or dropped.'
  );
  notifyFavEl = rowCheckbox(
    notifSec,
    'Only favorites',
    'Only notify for titles you have marked as favorites.'
  );
  // Desktop notifications cannot reach a phone browser.
  if (remote) {
    hideSettingRow(notifyNewEpEl);
    hideSettingRow(notifyIntervalEl);
    hideSettingRow(notifyWatchingEl);
    hideSettingRow(notifyFavEl);
    notifSec.appendChild(managedNote());
  }
  wrap.appendChild(notifSec);


  // ---- section: anime data providers ----
  // Two providers, one block. AniList needs no credential and answers most of
  // Discover, Details, search and library matching; the official MyAnimeList API
  // sits behind it and is also what the XML matching/export feature talks to.
  const malSec = section('Anime data');

  const anilistRow = document.createElement('div');
  anilistRow.className = 'setting-row';
  anilistRow.appendChild(
    labelBlock(
      'AniList',
      'Default provider: Discover (season, schedule, rankings, genres), Details, search and library matching. No account, key or Client ID is needed.'
    )
  );
  const anilistControls = document.createElement('div');
  anilistControls.className = 'mal-row';
  const anilistState = document.createElement('span');
  anilistState.className = 'small';
  anilistState.textContent = 'No setup needed';
  const anilistTestBtn = document.createElement('button');
  anilistTestBtn.className = 'btn-ghost';
  anilistTestBtn.textContent = 'Test connection';
  // Same inline-result rule as the Client ID test: a status line at the
  // top of a long page is off-screen by the time the button is pressed.
  const anilistTestResult = document.createElement('p');
  anilistTestResult.className = 'mal-test-result small';
  anilistTestResult.setAttribute('role', 'status');
  anilistTestBtn.addEventListener('click', () => {
    anilistTestBtn.disabled = true;
    anilistTestResult.classList.remove('error-text');
    anilistTestResult.textContent = 'Testing…';
    const started = performance.now();
    window.sakuga
      .malTestAnilist()
      .then((r) => {
        const ms =
          typeof r.ms === 'number'
            ? r.ms
            : Math.round(performance.now() - started);
        if (r.ok) {
          anilistTestResult.textContent = `Connection OK via AniList (${ms} ms).`;
        } else {
          anilistTestResult.classList.add('error-text');
          anilistTestResult.textContent = `AniList is not answering${
            r.error ? ` (${r.error})` : ''
          }. Discover falls back to the official MyAnimeList API where possible.`;
        }
      })
      .catch((e) => {
        anilistTestResult.classList.add('error-text');
        anilistTestResult.textContent = errText(e);
      })
      .finally(() => {
        anilistTestBtn.disabled = false;
      });
  });
  anilistControls.appendChild(anilistState);
  anilistControls.appendChild(anilistTestBtn);
  anilistControls.appendChild(anilistTestResult);
  anilistRow.appendChild(anilistControls);
  malSec.appendChild(anilistRow);
  // automatic AniList sync
  const anilistSyncEl = rowCheckbox(
    malSec,
    'Sync progress to AniList automatically',
    'When an episode or chapter is finished, or a status, score or notes change, that title is written to your AniList list a few seconds later (anime and manga). Needs the AniList connection on the Export page.'
  );
  // adult anime in AniList search, Discover and title pages.
  const anilistAdultEl = rowCheckbox(
    malSec,
    'Show adult titles',
    'Include anime AniList marks as adult (hentai) in search, Discover and title pages. Off by default. Manga has its own switch under Manga.'
  );
  // The title-language option: which of AniList's title variants the
  // app shows. Saved like every other field (the Save button / Ctrl+S); the
  // main process picks titles with it on the next request.
  const titleLanguageEl = rowSelect(
    malSec,
    'Title language',
    'Which language AniList titles appear in: Romaji (romanized Japanese, the default), English, or the native title. Covers the Search grid, Discover, title pages and the library. Source names — the Browse rows and source pages — keep the source’s own words, and titles AniList has no variant for keep theirs.',
    TITLE_LANGUAGES.map((l) => ({ value: l, label: TITLE_LANGUAGE_LABELS[l] }))
  );

  const malRow = document.createElement('div');
  malRow.className = 'setting-row';
  malRow.appendChild(
    labelBlock(
      'MyAnimeList Client ID',
      'Optional 32-character hex ID from MyAnimeList (see the user guide). Used for the official-API fallback behind AniList, and for title lookups in library matching and the MyAnimeList export. AniList answers everything else without it.'
    )
  );
  const malControls = document.createElement('div');
  malControls.className = 'mal-row';
  malIdEl = document.createElement('input');
  malIdEl.type = 'password';
  malIdEl.className = 'setting-input';
  malIdEl.placeholder = '32-character hex ID (optional)';
  malIdEl.autocomplete = 'off';
  const malToggle = document.createElement('button');
  malToggle.className = 'btn-ghost';
  malToggle.textContent = 'Show';
  malToggle.addEventListener('click', () => {
    malIdEl.type = malIdEl.type === 'password' ? 'text' : 'password';
    malToggle.textContent = malIdEl.type === 'password' ? 'Show' : 'Hide';
  });
  const malTestBtn = document.createElement('button');
  malTestBtn.className = 'btn-ghost';
  malTestBtn.textContent = 'Test connection';
  // the result renders INLINE next to the button, not in a status
  // line at the top of the page that is off-screen when scrolled here.
  const malTestResult = document.createElement('p');
  malTestResult.className = 'mal-test-result small';
  malTestResult.setAttribute('role', 'status');
  malTestBtn.addEventListener('click', () => {
    malTestBtn.disabled = true;
    malTestResult.classList.remove('error-text');
    malTestResult.textContent = 'Testing…';
    const started = performance.now();
    window.sakuga
      .malTest(malIdEl.value)
      .then((r) => {
        const ms =
          typeof r.ms === 'number'
            ? r.ms
            : Math.round(performance.now() - started);
        if (r.ok) {
          const provider = 'MyAnimeList';
          const saved =
            (base.malClientId ?? '').trim() === malIdEl.value.trim();
          malTestResult.textContent =
            `Connection OK via ${provider} (${ms} ms).` +
            (saved || malIdEl.value.trim() === ''
              ? ''
              : ' Click Save to keep this ID.');
        } else {
          malTestResult.classList.add('error-text');
          malTestResult.textContent = `Connection failed${r.error ? ` (${r.error})` : ''}.`;
        }
      })
      .catch((e) => {
        malTestResult.classList.add('error-text');
        malTestResult.textContent = errText(e);
      })
      .finally(() => {
        malTestBtn.disabled = false;
      });
  });
  // A stale test result would be misleading once the ID changes.
  malIdEl.addEventListener('input', () => {
    malTestResult.classList.remove('error-text');
    malTestResult.textContent = '';
  });
  malControls.appendChild(malIdEl);
  malControls.appendChild(malToggle);
  malControls.appendChild(malTestBtn);
  malRow.appendChild(malControls);
  malRow.appendChild(malTestResult);
  malSec.appendChild(malRow);

  // --- AniList export: the registration the write needs ---
  const anilistRegRow = document.createElement('div');
  anilistRegRow.className = 'setting-row';
  anilistRegRow.appendChild(
    labelBlock(
      'AniList Client ID',
      'Required for writing your list into AniList. Create an app at AniList, give it the redirect URI shown below, and paste its Client ID here. The token AniList answers with stays on this device: it is never written to a backup file and never logged.'
    )
  );
  const anilistRegControls = document.createElement('div');
  anilistRegControls.className = 'mal-row';
  anilistIdEl = document.createElement('input');
  anilistIdEl.type = 'password';
  anilistIdEl.className = 'setting-input';
  anilistIdEl.placeholder = 'AniList Client ID (optional)';
  anilistIdEl.autocomplete = 'off';
  const anilistIdToggle = document.createElement('button');
  anilistIdToggle.className = 'btn-ghost';
  anilistIdToggle.textContent = 'Show';
  anilistIdToggle.addEventListener('click', () => {
    anilistIdEl.type = anilistIdEl.type === 'password' ? 'text' : 'password';
    anilistIdToggle.textContent =
      anilistIdEl.type === 'password' ? 'Show' : 'Hide';
  });
  anilistRegControls.appendChild(anilistIdEl);
  anilistRegControls.appendChild(anilistIdToggle);
  anilistRegRow.appendChild(anilistRegControls);
  malSec.appendChild(anilistRegRow);

  const anilistRedirectRow = document.createElement('div');
  anilistRedirectRow.className = 'setting-row';
  anilistRedirectRow.appendChild(
    labelBlock(
      'AniList redirect URI',
      'The exact address AniList returns to after you agree. Copy it into your app registration at AniList; the address is a local port on the device Sakuga runs on, so it changes when that device changes.'
    )
  );
  anilistRedirectEl = document.createElement('input');
  anilistRedirectEl.type = 'text';
  anilistRedirectEl.className = 'setting-input';
  anilistRedirectEl.placeholder = 'http://localhost:<port>/callback';
  anilistRedirectEl.autocomplete = 'off';
  anilistRedirectRow.appendChild(anilistRedirectEl);
  malSec.appendChild(anilistRedirectRow);
  wrap.appendChild(malSec);

  // ---- section: manga ----
  const mangaSec = section('Manga');
  const MANGA_LANGS: Array<{ code: string; label: string }> = [
    { code: 'en', label: 'English' },
    { code: 'es-la', label: 'Spanish (Latin America)' },
    { code: 'es', label: 'Spanish' },
    { code: 'pt-br', label: 'Portuguese (Brazil)' },
    { code: 'fr', label: 'French' },
    { code: 'it', label: 'Italian' },
    { code: 'de', label: 'German' },
    { code: 'ru', label: 'Russian' },
    { code: 'id', label: 'Indonesian' },
    { code: 'vi', label: 'Vietnamese' },
    { code: 'tr', label: 'Turkish' },
    { code: 'pl', label: 'Polish' },
    { code: 'ar', label: 'Arabic' }
  ];
  const langRow = document.createElement('div');
  langRow.className = 'setting-row setting-row-stack';
  langRow.appendChild(labelBlock('Chapter languages', 'Which translations to show. At least one; English is used when none is chosen.'));
  const langBox = document.createElement('div');
  langBox.className = 'xp-toggles mg-langs';
  const langBoxes = new Map<string, HTMLInputElement>();
  for (const l of MANGA_LANGS) {
    const lab = document.createElement('label');
    lab.className = 'xp-toggle';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = l.code;
    const sp = document.createElement('span');
    sp.textContent = l.label;
    lab.append(cb, sp);
    langBox.appendChild(lab);
    langBoxes.set(l.code, cb);
  }
  langRow.appendChild(langBox);
  mangaSec.appendChild(langRow);
  const mangaAdultEl = rowCheckbox(mangaSec, 'Show adult titles', 'Include titles rated erotica or pornographic. Off by default.');
  const readerWidthEl = document.createElement('input');
  {
    const row = document.createElement('div');
    row.className = 'setting-row';
    row.appendChild(labelBlock('Reader width', 'How wide pages are in the reader on a computer (480 to 1600 px). Phones always use the full width.'));
    readerWidthEl.type = 'number';
    readerWidthEl.min = '480';
    readerWidthEl.max = '1600';
    readerWidthEl.step = '20';
    readerWidthEl.className = 'setting-input';
    row.appendChild(readerWidthEl);
    mangaSec.appendChild(row);
  }
  const readerGapEl = rowCheckbox(mangaSec, 'Gap between pages', 'A small space between pages. Off reads like the websites do, one continuous strip.');
  const mangaCacheEl = document.createElement('input');
  const mangaCacheUsage = document.createElement('p');
  {
    const row = document.createElement('div');
    row.className = 'setting-row';
    row.appendChild(labelBlock('Manga image cache', 'Pages and covers you have read, kept on this computer so they open instantly. Separate from the anime cover cache (MB).'));
    mangaCacheEl.type = 'number';
    mangaCacheEl.min = '200';
    mangaCacheEl.max = '20000';
    mangaCacheEl.step = '100';
    mangaCacheEl.className = 'setting-input';
    row.appendChild(mangaCacheEl);
    mangaSec.appendChild(row);
  }
  const mangaAutoClearEl = rowCheckbox(mangaSec, 'Clear old manga images automatically', 'When the cache gets close to its size, the oldest images are removed to make room. On by default.');
  {
    const row = document.createElement('div');
    row.className = 'setting-row';
    mangaCacheUsage.className = 'setting-hint';
    mangaCacheUsage.textContent = 'Checking…';
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'btn';
    clear.textContent = 'Clear manga cache';
    clear.addEventListener('click', async () => {
      const n = await window.sakuga.mangaCacheClear().catch(() => 0);
      flash(`Removed ${n} manga ${n === 1 ? 'image' : 'images'}.`, false);
      void refreshMangaCache();
    });
    row.append(mangaCacheUsage, clear);
    mangaSec.appendChild(row);
  }
  async function refreshMangaCache(): Promise<void> {
    try {
      const i = await window.sakuga.mangaCacheInfo();
      const mb = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;
      mangaCacheUsage.textContent = `In use: ${mb(i.sizeBytes)} in ${i.fileCount} ${i.fileCount === 1 ? 'image' : 'images'}.`;
    } catch {
      mangaCacheUsage.textContent = '';
    }
  }
  void refreshMangaCache();
  wrap.appendChild(mangaSec);


  // ---- section: data ----
  const dataSec = section('Data');

  // Cover cache: on-disk cover storage with a size cap.
  const CC_HINT_BASE =
    'Covers are stored on disk and served locally to speed up browsing. The cap is enforced automatically, least recently used first.';
  const ccRow = document.createElement('div');
  ccRow.className = 'setting-row';
  ccRow.appendChild(labelBlock('Cover cache', CC_HINT_BASE));
  const ccInput = document.createElement('input');
  ccInput.type = 'number';
  ccInput.min = '50';
  ccInput.max = '2000';
  ccInput.step = '50';
  ccInput.className = 'setting-input';
  ccInput.value = '300';
  ccRow.appendChild(ccInput);
  dataSec.appendChild(ccRow);

  async function refreshCoverCacheUsage(): Promise<void> {
    const hint = ccRow.querySelector('.setting-hint');
    if (!hint) return;
    try {
      const info = await window.sakuga.coverInfo();
      const mb = (bytes: number): string => (bytes / 1048576).toFixed(1);
      hint.textContent = `${CC_HINT_BASE} Currently ${mb(info.sizeBytes)} MB of ${mb(info.capBytes)} MB used (${info.fileCount} files).`;
    } catch {
      hint.textContent = CC_HINT_BASE;
    }
  }

  // Storage panel: sizes of the data-folder parts + safe clears
  // with confirm. Library, progress, and settings are never touched.
  const storageRow = document.createElement('div');
  storageRow.className = 'setting-row';
  storageRow.appendChild(
    labelBlock(
      'Storage',
      'What the data folder holds and how much space each part uses. Clear buttons never touch your library, progress, or settings.'
    )
  );
  const openFolderBtn = document.createElement('button');
  openFolderBtn.className = 'btn-ghost';
  openFolderBtn.textContent = 'Open data folder';
  openFolderBtn.addEventListener('click', () => {
    window.sakuga.openDataFolder().catch((e) => flash(errText(e), true));
  });
  storageRow.appendChild(openFolderBtn);
  // A browser cannot open a folder on the computer.
  if (remote) {
    openFolderBtn.style.display = 'none';
    storageRow.appendChild(managedNote());
  }
  dataSec.appendChild(storageRow);

  const storagePanel = document.createElement('div');
  storagePanel.className = 'storage-panel';
  function storageLine(
    label: string,
    clearText?: string,
    onClear?: () => void
  ): HTMLSpanElement {
    const line = document.createElement('div');
    line.className = 'storage-line';
    const nameEl = document.createElement('span');
    nameEl.className = 'storage-name';
    nameEl.textContent = label;
    const sizeEl = document.createElement('span');
    sizeEl.className = 'storage-size';
    sizeEl.textContent = '…';
    line.appendChild(nameEl);
    line.appendChild(sizeEl);
    if (clearText && onClear) {
      const btn = document.createElement('button');
      btn.className = 'btn-ghost';
      btn.textContent = clearText;
      btn.addEventListener('click', onClear);
      line.appendChild(btn);
    }
    storagePanel.appendChild(line);
    return sizeEl;
  }
  const dbSizeEl = storageLine('Database');
  const logsSizeEl = storageLine('Logs', 'Clear logs', () => void clearStorage('logs'));
  const coversSizeEl = storageLine('Cover cache', 'Clear', () => void clearStorage('covers'));
  const metaSizeEl = storageLine('Metadata cache', 'Clear', () => void clearStorage('meta'));
  const backupsSizeEl = storageLine(
    'Migration backups',
    'Clear old backups',
    () => void clearStorage('backups')
  );
  dataSec.appendChild(storagePanel);

  function fmtBytes(n: number | null): string {
    if (n === null) return '—';
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
  }

  async function refreshStorage(): Promise<void> {
    try {
      const s = await window.sakuga.storageInfo();
      dbSizeEl.textContent = fmtBytes(s.database);
      logsSizeEl.textContent = fmtBytes(s.logs);
      coversSizeEl.textContent = fmtBytes(s.coverCache);
      metaSizeEl.textContent = fmtBytes(s.metadataCache);
      backupsSizeEl.textContent =
        s.migrationBackups.count === 0
          ? fmtBytes(0)
          : `${fmtBytes(s.migrationBackups.bytes)} (${s.migrationBackups.count} files)`;
    } catch {
      for (const el of [dbSizeEl, logsSizeEl, coversSizeEl, metaSizeEl, backupsSizeEl]) {
        el.textContent = '—';
      }
    }
  }

  async function clearStorage(
    kind: 'logs' | 'covers' | 'meta' | 'backups'
  ): Promise<void> {
    const confirmations: Record<'logs' | 'covers' | 'meta' | 'backups', string> = {
      logs: 'Clear all log files? This cannot be undone.',
      covers: 'Remove all cached cover images? They are re-downloaded on demand.',
      meta: 'Clear the HTTP cache (images, manifests)? Library data is not affected.',
      backups:
        'Delete all migration backup files? They are only useful for rolling back a schema upgrade.'
    };
    if (!window.confirm(confirmations[kind])) return;
    try {
      if (kind === 'logs') {
        const r = await window.sakuga.clearLogs();
        flash(`Logs cleared (${r.removed} files).`);
      } else if (kind === 'covers') {
        const r = await window.sakuga.clearCovers();
        flash(`Cover cache cleared (${r.removed} files).`);
        void refreshCoverCacheUsage();
      } else if (kind === 'meta') {
        await window.sakuga.clearCache();
        flash('Cache cleared.');
      } else {
        const r = await window.sakuga.clearMigrationBackups();
        flash(`Removed ${r.removed} migration backup file${r.removed === 1 ? '' : 's'}.`);
      }
      await refreshStorage();
    } catch (e) {
      flash(errText(e), true);
    }
  }
  void refreshStorage();

  // ---- backup ----
  const backupRow = document.createElement('div');
  backupRow.className = 'setting-row';
  backupRow.appendChild(
    labelBlock(
      'Backup',
      'Your library, bookshelves, episode progress, MAL mappings, recent searches, and settings as one JSON file. The MAL Client ID is never included.'
    )
  );
  const backupActions = document.createElement('div');
  backupActions.className = 'backup-actions';
  const exportBtn = document.createElement('button');
  exportBtn.className = 'btn-ghost';
  exportBtn.textContent = 'Export backup';
  const importBtn = document.createElement('button');
  importBtn.className = 'btn-ghost';
  importBtn.textContent = 'Import backup';
  backupActions.appendChild(exportBtn);
  backupActions.appendChild(importBtn);
  backupRow.appendChild(backupActions);
  dataSec.appendChild(backupRow);
  const backupCard = document.createElement('div');
  backupCard.className = 'backup-card';
  backupCard.hidden = true;
  dataSec.appendChild(backupCard);

  // Remote import — backup:import:pick is denied for remote, so the
  // phone picks the file with <input type="file"> and the text goes to
  // backup:import:apply through the upload channel.
  let pendingImportContent = '';
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'application/json,.json';
  fileInput.hidden = true;
  dataSec.appendChild(fileInput);
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!f) return;
    f.text()
      .then((text) => {
        pendingImportContent = text;
        showBackupCard(backupSummaryFromText(text));
      })
      .catch((e) => {
        pendingImportContent = '';
        flash(errText(e), true);
      });
  });
  wrap.appendChild(dataSec);

  // ---- section: privacy and ads ----
  const privSec = section('Privacy and Ads');

  const blockAdsEl = rowCheckbox(
    privSec,
    'Block ads and trackers in embedded players',
    'Ad and tracker requests made by embedded players are blocked using the filter list below. Downloads and non-web schemes are always blocked and cannot be turned off.'
  );

  const blockPopupsEl = rowCheckbox(
    privSec,
    'Block popups and redirects from embedded players',
    'Stops embedded players from opening new windows or navigating the app away. Turning this off is not recommended.'
  );
  blockPopupsEl.addEventListener('change', () => {
    if (!blockPopupsEl.checked) {
      const ok = window.confirm(
        'Turn off popup and redirect blocking?\n\nEmbedded players may be able to open new windows or navigate the whole app away from the player. This is not recommended.'
      );
      if (!ok) blockPopupsEl.checked = true;
    }
  });

  const protLevelEl = rowSelect(
    privSec,
    'Embedded player protection level',
    'Standard allows normal playback. Strict sandboxes the player frame more tightly (applied by the player).',
    [
      { value: 'standard', label: 'Standard' },
      { value: 'strict', label: 'Strict' }
    ]
  );

  const clearEmbedEl = rowCheckbox(
    privSec,
    'Clear cookies and storage of embedded sites when the app closes',
    'Wipes cookies and storage for embedded player sites on exit, except what the app itself needs.'
  );

  // Filter list status + Update now
  const listRow = document.createElement('div');
  listRow.className = 'setting-row';
  listRow.appendChild(
    labelBlock(
      'Filter list',
      'Ad and tracker rules applied to embedded players. Updates happen at most once a day, or on demand.'
    )
  );
  const listActions = document.createElement('div');
  listActions.className = 'priv-actions';
  const listStatusEl = document.createElement('span');
  listStatusEl.className = 'priv-status';
  listStatusEl.textContent = 'Loading…';
  listActions.appendChild(listStatusEl);
  const updateBtn = document.createElement('button');
  updateBtn.className = 'btn-ghost';
  updateBtn.textContent = 'Update now';
  listActions.appendChild(updateBtn);
  listRow.appendChild(listActions);
  privSec.appendChild(listRow);

  // Custom filter rules (validated, size limited)
  const RULES_MAX = 10_000;
  const rulesRow = document.createElement('div');
  rulesRow.className = 'priv-col';
  rulesRow.appendChild(
    labelBlock(
      'Custom filter rules',
      'One rule per line, Adblock Plus syntax. Saved locally and applied on top of the filter list. Limited to 10,000 characters.'
    )
  );
  const rulesEl = document.createElement('textarea');
  rulesEl.className = 'priv-rules';
  rulesEl.placeholder = '||ads.example.com^';
  rulesRow.appendChild(rulesEl);
  const rulesMeta = document.createElement('div');
  rulesMeta.className = 'priv-rules-meta';
  const rulesCountEl = document.createElement('span');
  rulesCountEl.textContent = `0 / ${RULES_MAX.toLocaleString()}`;
  rulesMeta.appendChild(rulesCountEl);
  const rulesErrorEl = document.createElement('span');
  rulesErrorEl.className = 'error-text';
  rulesMeta.appendChild(rulesErrorEl);
  rulesRow.appendChild(rulesMeta);
  privSec.appendChild(rulesRow);

  function updateRulesMeta(): void {
    const len = rulesEl.value.length;
    rulesCountEl.textContent = `${len.toLocaleString()} / ${RULES_MAX.toLocaleString()}`;
    if (len > RULES_MAX) {
      rulesCountEl.classList.add('error-text');
      rulesErrorEl.textContent = 'Too long — only the first 10,000 characters are used.';
    } else {
      rulesCountEl.classList.remove('error-text');
      rulesErrorEl.textContent = '';
    }
  }
  rulesEl.addEventListener('input', updateRulesMeta);

  // Per-site "protection off" list (players that break)
  const sitesRow = document.createElement('div');
  sitesRow.className = 'priv-col';
  sitesRow.appendChild(
    labelBlock(
      'Protection off for this site',
      'Turn off protection for specific sites whose players break. Hostnames only; subdomains are covered too.'
    )
  );
  const addRow = document.createElement('div');
  addRow.className = 'priv-add-row';
  const siteInputEl = document.createElement('input');
  siteInputEl.type = 'text';
  siteInputEl.className = 'setting-input';
  siteInputEl.placeholder = 'player.example.com';
  const addSiteBtn = document.createElement('button');
  addSiteBtn.className = 'btn-ghost';
  addSiteBtn.textContent = 'Add';
  addRow.appendChild(siteInputEl);
  addRow.appendChild(addSiteBtn);
  sitesRow.appendChild(addRow);
  const siteListEl = document.createElement('div');
  siteListEl.className = 'priv-site-list';
  sitesRow.appendChild(siteListEl);
  privSec.appendChild(sitesRow);

  let offSites: string[] = [];

  function normalizeHost(raw: string): string {
    let s = raw.trim().toLowerCase();
    if (!s) return '';
    if (s.includes('://')) {
      try {
        return new URL(s).hostname;
      } catch {
        /* fall through */
      }
    }
    const host = s.split('/')[0];
    return host.split(':')[0];
  }

  function renderSites(): void {
    siteListEl.textContent = '';
    if (offSites.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-text';
      empty.style.fontSize = '12px';
      empty.textContent = 'No sites added.';
      siteListEl.appendChild(empty);
      return;
    }
    for (const h of offSites) {
      const row = document.createElement('div');
      row.className = 'priv-site-row';
      const host = document.createElement('span');
      host.className = 'priv-site-host';
      host.textContent = h;
      const rm = document.createElement('button');
      rm.className = 'btn-ghost priv-site-remove';
      rm.textContent = 'Remove';
      rm.addEventListener('click', () => {
        offSites = offSites.filter((x) => x !== h);
        renderSites();
      });
      row.appendChild(host);
      row.appendChild(rm);
      siteListEl.appendChild(row);
    }
  }

  function addSite(): void {
    const h = normalizeHost(siteInputEl.value);
    if (!h) return;
    if (!offSites.includes(h)) offSites.push(h);
    siteInputEl.value = '';
    renderSites();
  }
  addSiteBtn.addEventListener('click', addSite);
  siteInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addSite();
    }
  });
  renderSites();

  // Blocked-request counters + top hosts
  const statsRow = document.createElement('div');
  statsRow.className = 'priv-col';
  statsRow.appendChild(
    labelBlock(
      'Blocked requests',
      'Counts for this session and all time, plus the top blocked hosts.'
    )
  );
  const statsHostEl = document.createElement('div');
  statsHostEl.className = 'priv-stats';
  {
    const loading = document.createElement('div');
    loading.className = 'priv-stat-title';
    loading.textContent = 'Loading…';
    statsHostEl.appendChild(loading);
  }
  statsRow.appendChild(statsHostEl);
  privSec.appendChild(statsRow);

  // Remote: the Electron guard/adblock controls above are desktop-only
  // (a phone browser has none of them). Show the sandbox description and the
  // per-server remote list instead; the desktop-only counters stay hidden.
  if (remote) {
    hideSettingRow(blockAdsEl);
    hideSettingRow(blockPopupsEl);
    hideSettingRow(protLevelEl);
    hideSettingRow(clearEmbedEl);
    listRow.style.display = 'none';
    rulesRow.style.display = 'none';
    sitesRow.style.display = 'none';
    statsRow.style.display = 'none';

    const sandboxRow = document.createElement('div');
    sandboxRow.className = 'setting-row';
    sandboxRow.appendChild(
      labelBlock(
        'Sandbox protection',
        'Embedded players run in a sandboxed frame. Your browser blocks the pop-ups, redirects, modals and downloads that a player\u2019s ads would open. Ad blocking is not built in \u2014 a content blocker (wBlock on iOS Safari, uBlock Origin in Firefox on Android) adds that.'
      )
    );
    privSec.appendChild(sandboxRow);

    const remoteServersRow = document.createElement('div');
    remoteServersRow.className = 'priv-col';
    remoteServersRow.appendChild(
      labelBlock(
        'Protection off for this site',
        'Servers you turned protection off for from the player\u2019s \u201cPlayer not loading? Change protection\u201d control.'
      )
    );
    const remoteSitesListEl = document.createElement('div');
    remoteSitesListEl.className = 'priv-site-list';
    remoteServersRow.appendChild(remoteSitesListEl);
    privSec.appendChild(remoteServersRow);

    async function renderRemoteServers(): Promise<void> {
      try {
        const rows = await window.sakuga.serverProtectionRemoteList();
        remoteSitesListEl.textContent = '';
        if (rows.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'empty-text';
          empty.style.fontSize = '12px';
          empty.textContent = 'No sites added.';
          remoteSitesListEl.appendChild(empty);
          return;
        }
        for (const r of rows) {
          const row = document.createElement('div');
          row.className = 'priv-site-row';
          const host = document.createElement('span');
          host.className = 'priv-site-host';
          host.textContent = r.serverKey.includes('::')
            ? r.serverKey.split('::').slice(1).join('::')
            : r.serverKey;
          const state = document.createElement('span');
          state.className = 'priv-status';
          state.textContent =
            r.level === 'off' ? 'protection off' : 'sandboxed';
          row.appendChild(host);
          row.appendChild(state);
          if (r.level === 'off') {
            const rm = document.createElement('button');
            rm.className = 'btn-ghost priv-site-remove';
            rm.textContent = 'Restore sandboxed';
            rm.addEventListener('click', () => {
              void window.sakuga
                .serverProtectionSet(
                  r.serverKey,
                  'sandboxed',
                  undefined,
                  'remote'
                )
                .then(() => renderRemoteServers());
            });
            row.appendChild(rm);
          }
          remoteSitesListEl.appendChild(row);
        }
      } catch {
        remoteSitesListEl.textContent = 'Could not load the site list.';
      }
    }
    void renderRemoteServers();
  }

  function statCell(label: string, num: number): HTMLElement {
    const c = document.createElement('div');
    c.className = 'priv-stat-cell';
    const n = document.createElement('span');
    n.className = 'priv-stat-num';
    n.textContent = num.toLocaleString();
    const l = document.createElement('span');
    l.className = 'priv-stat-label';
    l.textContent = label;
    c.appendChild(n);
    c.appendChild(l);
    return c;
  }

  function renderPrivStats(ab: AdblockStatusInfo, guard: EmbedGuardStats): void {
    // Filter list status
    if (!ab.ready) {
      listStatusEl.textContent = 'Filter list not ready';
      listStatusEl.classList.add('error');
    } else {
      const srcLabel =
        ab.source === 'network'
          ? 'updated lists'
          : ab.source === 'cache'
            ? 'cached lists'
            : 'built-in seed list';
      const when = ab.lastUpdated
        ? ` · updated ${new Date(ab.lastUpdated).toLocaleDateString()}`
        : '';
      listStatusEl.textContent = `${ab.ruleCount.toLocaleString()} rules · ${srcLabel}${when}`;
      listStatusEl.classList.remove('error');
    }

    statsHostEl.textContent = '';
    const sessionBlock = document.createElement('div');
    sessionBlock.className = 'priv-stat-block';
    const sessionTitle = document.createElement('div');
    sessionTitle.className = 'priv-stat-title';
    sessionTitle.textContent = 'This session';
    sessionBlock.appendChild(sessionTitle);
    const sessionGrid = document.createElement('div');
    sessionGrid.className = 'priv-stat-grid';
    sessionGrid.appendChild(statCell('Popups', guard.counters.popup));
    sessionGrid.appendChild(statCell('Redirects', guard.counters['top-navigation']));
    sessionGrid.appendChild(statCell('Downloads', guard.counters.download));
    sessionGrid.appendChild(statCell('Permissions', guard.counters.permission));
    sessionGrid.appendChild(statCell('Ad requests', ab.sessionBlocked));
    sessionBlock.appendChild(sessionGrid);

    const allBlock = document.createElement('div');
    allBlock.className = 'priv-stat-block';
    const allTitle = document.createElement('div');
    allTitle.className = 'priv-stat-title';
    allTitle.textContent = 'All time';
    allBlock.appendChild(allTitle);
    const allGrid = document.createElement('div');
    allGrid.className = 'priv-stat-grid';
    allGrid.appendChild(statCell('Ad requests', ab.allTimeBlocked));
    allBlock.appendChild(allGrid);

    statsHostEl.appendChild(sessionBlock);
    statsHostEl.appendChild(allBlock);

    const hostsBlock = document.createElement('div');
    hostsBlock.className = 'priv-stat-block';
    const hostsTitle = document.createElement('div');
    hostsTitle.className = 'priv-hosts-title';
    hostsTitle.textContent = 'Top blocked hosts';
    hostsBlock.appendChild(hostsTitle);
    const hosts = document.createElement('div');
    hosts.className = 'priv-hosts';
    if (ab.top.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'empty-text';
      empty.style.fontSize = '12px';
      empty.textContent = 'No blocked hosts yet.';
      hosts.appendChild(empty);
    } else {
      for (const t of ab.top.slice(0, 10)) {
        const chip = document.createElement('span');
        chip.className = 'priv-host-chip';
        const c = document.createElement('b');
        c.textContent = ` ${t.count.toLocaleString()}`;
        const h = document.createElement('span');
        h.textContent = t.host;
        chip.appendChild(h);
        chip.appendChild(c);
        hosts.appendChild(chip);
      }
    }
    hostsBlock.appendChild(hosts);
    statsHostEl.appendChild(hostsBlock);
  }

  async function loadPrivStats(): Promise<void> {
    try {
      const [ab, guard] = await Promise.all([
        window.sakuga.adblockStatus(),
        window.sakuga.embedGuardStats()
      ]);
      renderPrivStats(ab, guard);
    } catch (e) {
      listStatusEl.textContent = 'Could not load filter status';
      listStatusEl.classList.add('error');
      statsHostEl.textContent = '';
      const err = document.createElement('div');
      err.className = 'priv-status error';
      err.textContent = `Could not load protection stats: ${errText(e)}`;
      statsHostEl.appendChild(err);
    }
  }

  updateBtn.addEventListener('click', async () => {
    updateBtn.disabled = true;
    listStatusEl.classList.remove('error');
    listStatusEl.textContent = 'Updating…';
    try {
      const res = await window.sakuga.adblockUpdate();
      if (res.ok) {
        flash(res.updated ? 'Filter list updated.' : 'Filter list is up to date.');
      } else {
        flash(res.reason ?? 'Update failed.', true);
      }
      void loadPrivStats();
    } catch (e) {
      flash(errText(e), true);
    } finally {
      updateBtn.disabled = false;
    }
  });

  // Always-on note
  const alwaysNote = document.createElement('div');
  alwaysNote.className = 'priv-note';
  alwaysNote.textContent =
    'Downloads and non-web schemes (file, javascript, etc.) from embedded players are always blocked and cannot be turned off.';
  privSec.appendChild(alwaysNote);

  wrap.appendChild(privSec);

  // ---- section: ad-free playback (experimental) ----
  let adFreeModeEl: HTMLSelectElement | null = null;
  let adFreeMsEl: HTMLInputElement | null = null;
  if (!remote) {
    const adFreeSec = section('Ad-free playback (experimental)');
    const adFreeDesc = document.createElement('div');
    adFreeDesc.className = 'priv-note';
    adFreeDesc.textContent =
      'Some players refuse to start inside a phone’s embedded frame. Sakuga can open the player page in a hidden window on this computer, capture the stream the player requests, and play it on your phone without ads. The embedded player is kept as the fallback.';
    adFreeSec.appendChild(adFreeDesc);
    adFreeModeEl = rowSelect(
      adFreeSec,
      'Where to use the ad-free player',
      '“Phone only” uses it for phone clients while desktop playback is unchanged. “Always” also replaces desktop playback. “Off” disables it.',
      [
        { value: 'auto', label: 'Phone only (recommended)' },
        { value: 'always', label: 'Phone and desktop' },
        { value: 'off', label: 'Off' }
      ]
    );
    adFreeMsEl = rowInput(
      adFreeSec,
      'How long to wait for the stream (ms)',
      'If the player has not started after this long, fall back to the embedded player. 5000–60000.'
    );
    const failuresRow = document.createElement('div');
    failuresRow.className = 'priv-col';
    failuresRow.appendChild(
      labelBlock(
        'Servers remembered as failing',
        'After a failure the ad-free player is skipped for that server for 6 hours. Clear one to try it again.'
      )
    );
    const failuresListEl = document.createElement('div');
    failuresListEl.className = 'priv-site-list';
    failuresRow.appendChild(failuresListEl);
    adFreeSec.appendChild(failuresRow);
    const attemptsRow = document.createElement('div');
    attemptsRow.className = 'priv-col';
    attemptsRow.appendChild(
      labelBlock(
        'Recent attempts',
        'The last 10 resolver attempts: host and path, the result, and when.'
      )
    );
    const attemptsListEl = document.createElement('div');
    attemptsListEl.className = 'priv-site-list';
    attemptsRow.appendChild(attemptsListEl);
    adFreeSec.appendChild(attemptsRow);

    let adFreeLoaded = false;
    async function renderAdFreeLists(): Promise<void> {
      if (!adFreeLoaded) {
        adFreeLoaded = true;
        for (const el of [failuresListEl, attemptsListEl]) {
          const loading = document.createElement('div');
          loading.className = 'priv-stat-title';
          loading.textContent = 'Loading…';
          el.appendChild(loading);
        }
      }
      try {
        const [failures, attempts] = await Promise.all([
          window.sakuga.resolverFailures(),
          window.sakuga.resolverAttempts()
        ]);
        failuresListEl.textContent = '';
        if (failures.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'empty-text';
          empty.style.fontSize = '12px';
          empty.textContent = 'No servers remembered as failing.';
          failuresListEl.appendChild(empty);
        }
        for (const f of failures) {
          const row = document.createElement('div');
          row.className = 'priv-site-row';
          const host = document.createElement('span');
          host.className = 'priv-site-host';
          host.textContent = f.serverKey;
          const when = document.createElement('span');
          when.className = 'priv-status';
          when.textContent = `${new Date(f.failedAt).toLocaleString()} · ${f.reason}`;
          const rm = document.createElement('button');
          rm.className = 'btn-ghost priv-site-remove';
          rm.textContent = 'Clear';
          rm.addEventListener('click', () => {
            void window.sakuga
              .resolverClearFailure(f.serverKey)
              .then(() => void renderAdFreeLists());
          });
          row.appendChild(host);
          row.appendChild(when);
          row.appendChild(rm);
          failuresListEl.appendChild(row);
        }
        attemptsListEl.textContent = '';
        if (attempts.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'empty-text';
          empty.style.fontSize = '12px';
          empty.textContent = 'No attempts yet.';
          attemptsListEl.appendChild(empty);
        }
        for (const a of attempts) {
          const row = document.createElement('div');
          row.className = 'priv-site-row';
          const host = document.createElement('span');
          host.className = 'priv-site-host';
          host.textContent = `${a.host}${a.path}`;
          const res = document.createElement('span');
          res.className = 'priv-status';
          res.textContent = a.ok ? 'success' : `failed: ${a.reason}`;
          const when = document.createElement('span');
          when.className = 'priv-status';
          when.textContent = `${new Date(a.at).toLocaleString()} · ${a.ms} ms`;
          row.appendChild(host);
          row.appendChild(res);
          row.appendChild(when);
          attemptsListEl.appendChild(row);
        }
      } catch (e) {
        flash(errText(e), true);
      }
    }
    void renderAdFreeLists();
    wrap.appendChild(adFreeSec);
  }

  // ---- section: diagnostics ----
  const diagSec = section('Diagnostics');
  const diagRow = document.createElement('div');
  diagRow.className = 'setting-row';
  diagRow.appendChild(
    labelBlock(
      'Diagnostics',
      'Environment, extensions, network checks, recent errors, playback sessions, and the live log viewer.'
    )
  );
  const diagBtn = document.createElement('button');
  diagBtn.className = 'btn-ghost';
  diagBtn.textContent = 'Open diagnostics';
  diagBtn.addEventListener('click', () => {
    location.hash = '#/diagnostics';
  });
  diagRow.appendChild(diagBtn);
  diagSec.appendChild(diagRow);
  wrap.appendChild(diagSec);

  // ---- section: help ----
  const helpSec = section('Help');
  const helpRow = document.createElement('div');
  helpRow.className = 'setting-row';
  helpRow.appendChild(
    labelBlock(
      'Help',
      'The user guide: pages, downloads, export, shortcuts and troubleshooting.'
    )
  );
  const helpBtn = document.createElement('button');
  helpBtn.className = 'btn-ghost';
  helpBtn.textContent = 'Open help';
  helpBtn.addEventListener('click', () => {
    location.hash = '#/help';
  });
  helpRow.appendChild(helpBtn);
  helpSec.appendChild(helpRow);
  const scRow = document.createElement('div');
  scRow.className = 'setting-row';
  scRow.appendChild(
    labelBlock(
      'Keyboard shortcuts (player)',
      'Press ? while playing to show this list in the player.'
    )
  );
  const scList = document.createElement('div');
  scList.className = 'shortcut-list';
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
    scList.appendChild(row);
  }
  scRow.appendChild(scList);
  helpSec.appendChild(scRow);
  wrap.appendChild(helpSec);


  // ---- section: remote access ----
  // The panel only exists on the desktop; on a remote client collect() keeps
  // the loaded values (fix for the block-scoped element bug).
  let remotePanelEls: {
    enable: HTMLInputElement;
    mode: HTMLSelectElement;
    port: HTMLInputElement;
    keepAwake: HTMLInputElement;
    control: HTMLInputElement;
  } | null = null;
  // 10 s remote poll timer (desktop branch only).
  let remotePollTimer: number | null = null;
  const remoteSec = section('Remote access');
  wrap.appendChild(remoteSec);
  if (remote) {
    const note = document.createElement('div');
    note.className = 'setting-hint';
    note.textContent =
      'Remote access is managed on the computer running Sakuga, not on this device.';
    remoteSec.appendChild(note);
  } else {
    const remoteEnableEl = rowCheckbox(
      remoteSec,
      'Allow other devices to use Sakuga',
      'A phone, tablet or another computer opens Sakuga in its browser, pairs once, and uses this library, its sources and downloads. Nothing is installed on the other device (on a phone it can be added to the Home Screen).'
    );
    const modeRow = document.createElement('div');
    modeRow.className = 'setting-row';
    modeRow.appendChild(
      labelBlock(
        'Where devices can connect from',
        'This computer only: only this machine can connect. Tailscale only: encrypted tunnel, works anywhere. Home network and Tailscale: any device on your home network, plus the tunnel.'
      )
    );
    const remoteModeEl = document.createElement('select');
    remoteModeEl.className = 'setting-select';
    for (const o of [
      { value: 'local', label: 'This computer only' },
      { value: 'tailscale', label: 'Tailscale only' },
      { value: 'lan', label: 'Home network and Tailscale' }
    ]) {
      const op = document.createElement('option');
      op.value = o.value;
      op.textContent = o.label;
      remoteModeEl.appendChild(op);
    }
    modeRow.appendChild(remoteModeEl);
    remoteSec.appendChild(modeRow);
    const httpNotice = document.createElement('div');
    httpNotice.className = 'setting-hint setting-hint--danger';
    httpNotice.textContent =
      'Plain HTTP on a home network is NOT encrypted; Tailscale traffic is encrypted by Tailscale.';
    remoteSec.appendChild(httpNotice);
    const portRow = document.createElement('div');
    portRow.className = 'setting-row';
    portRow.appendChild(
      labelBlock('Port', 'The TCP port the remote server listens on.')
    );
    const remotePortEl = document.createElement('input');
    remotePortEl.type = 'number';
    remotePortEl.className = 'setting-input';
    portRow.appendChild(remotePortEl);
    remoteSec.appendChild(portRow);
    const remoteKeepAwakeEl = rowCheckbox(
      remoteSec,
      'Keep this computer awake while remote access is on',
      'Prevents sleep so streaming is not interrupted.'
    );
    const remoteControlEl = rowCheckbox(
      remoteSec,
      'Allow devices to control playback',
      'A paired device shows what plays here and can pause, seek, change episode, or open an episode on this computer.'
    );
    const remoteRunNote = document.createElement('div');
    remoteRunNote.className = 'setting-hint';
    remoteRunNote.textContent =
      'Sakuga must keep running while a device is connected (closing to the tray keeps it running), and this computer must be awake.';
    remoteSec.appendChild(remoteRunNote);

    const statusEl = document.createElement('div');
    statusEl.className = 'setting-hint';
    remoteSec.appendChild(statusEl);

    // small indicator while a device is connected right now.
    const connDot = document.createElement('div');
    connDot.className = 'setting-hint';
    connDot.style.display = 'none';
    remoteSec.appendChild(connDot);

    const addrHead = document.createElement('div');
    addrHead.className = 'setting-label';
    addrHead.textContent = 'Addresses';
    remoteSec.appendChild(addrHead);
    const addrBox = document.createElement('div');
    addrBox.className = 'setting-hint';
    remoteSec.appendChild(addrBox);

    const qrBox = document.createElement('div');
    qrBox.className = 'setting-row';
    remoteSec.appendChild(qrBox);

    const pairBtn = document.createElement('button');
    pairBtn.className = 'btn-primary';
    pairBtn.textContent = 'Pair a new device';
    remoteSec.appendChild(pairBtn);
    const pairNote = document.createElement('div');
    pairNote.className = 'setting-hint';
    pairNote.style.display = 'none';
    remoteSec.appendChild(pairNote);
    const pairQr = document.createElement('div');
    pairQr.style.marginTop = '8px';
    remoteSec.appendChild(pairQr);

    /*
 * connection self-test. "The phone shows a white screen" can
     * mean the server is broken, or that the request never reached this
     * machine, and the app log could not tell those apart. One button answers
     * it, and answers it in the user's terms: which URL to open, whether the
     * tailnet path works, and whether `tailscale serve` forwards to this app's
     * port at all (the README used to tell people to open :47800 over the serve
     * name, which cannot work - serve terminates TLS on 443).
     */
    const checkBtn = document.createElement('button');
    checkBtn.className = 'btn-ghost';
    checkBtn.textContent = 'Check connection';
    remoteSec.appendChild(checkBtn);
    const checkBox = document.createElement('div');
    checkBox.className = 'selftest';
    checkBox.style.display = 'none';
    remoteSec.appendChild(checkBox);

    function selftestRow(cls: string, text: string): HTMLElement {
      const r = document.createElement('div');
      r.className = 'selftest-row ' + cls;
      r.textContent = text;
      checkBox.appendChild(r);
      return r;
    }

    async function runSelfTest(): Promise<void> {
      checkBox.style.display = '';
      checkBox.textContent = '';
      checkBtn.disabled = true;
      checkBtn.textContent = 'Checking…';
      let res: import('../../shared/selftest').SelfTestResult | null = null;
      try {
        res = await window.sakuga.remoteSelftest();
      } catch (e) {
        selftestRow('bad', 'The check could not run: ' + (e instanceof Error ? e.message : String(e)));
        checkBtn.disabled = false;
        checkBtn.textContent = 'Check connection';
        return;
      }
      checkBtn.disabled = false;
      checkBtn.textContent = 'Check connection';
      for (const c of res.checks) {
        const cls = c.skipped ? 'skip' : c.ok ? 'ok' : 'bad';
        selftestRow(cls, c.detail);
      }
      if (res.urls.length) {
        const h = document.createElement('div');
        h.className = 'setting-label';
        h.textContent = 'Open this address on the other device';
        checkBox.appendChild(h);
        for (const u of res.urls) {
          const line = document.createElement('div');
          line.className = 'selftest-url';
          const code = document.createElement('code');
          code.textContent = u.url;
          line.appendChild(code);
          line.appendChild(copyBtn(u.url));
          const why = document.createElement('div');
          why.className = 'setting-hint';
          why.textContent = u.label + ' — ' + u.why;
          checkBox.appendChild(line);
          checkBox.appendChild(why);
        }
      }
      if (res.rejections.length) {
        const h = document.createElement('div');
        h.className = 'setting-label';
        h.textContent = 'Recent rejected connections';
        checkBox.appendChild(h);
        for (const r of res.rejections.slice(0, 5)) {
          selftestRow(
            'skip',
            r.reason + ' from ' + r.ip + ' (' + new Date(r.at).toLocaleTimeString() + ')'
          );
        }
      }
      const stamp = document.createElement('div');
      stamp.className = 'setting-hint managed-note';
      stamp.textContent =
        'Checked ' + new Date(res.at).toLocaleTimeString() + '. If every check passes but the ' +
        'device still fails, the problem is between that device and this machine: check that its ' +
        'Tailscale is connected, and that this computer’s firewall allows traffic on the tailscale interface.';
      checkBox.appendChild(stamp);
    }

    checkBtn.addEventListener('click', () => void runSelfTest());

    const devHead = document.createElement('div');
    devHead.className = 'setting-label';
    devHead.textContent = 'Paired devices';
    remoteSec.appendChild(devHead);
    const devBox = document.createElement('div');
    remoteSec.appendChild(devBox);

    let pairTimer: number | null = null;

    function copyBtn(text: string): HTMLButtonElement {
      const b = document.createElement('button');
      b.textContent = 'Copy';
      b.addEventListener('click', () => {
        void navigator.clipboard
          ?.writeText(text)
          .catch(() => undefined);
      });
      return b;
    }

    function addrLine(
      box: HTMLElement,
      label: string,
      addr: string,
      extra: string
    ): void {
      const line = document.createElement('div');
      line.className = 'setting-row';
      const lb = document.createElement('div');
      lb.className = 'setting-label';
      lb.textContent = label + (extra ? ' (' + extra + ')' : '');
      const ad = document.createElement('span');
      ad.className = 'setting-input';
      ad.textContent = addr;
      lb.appendChild(document.createElement('br'));
      lb.appendChild(ad);
      line.appendChild(lb);
      line.appendChild(copyBtn('http://' + addr + ':' + remotePortEl.value));
      box.appendChild(line);
    }

    function fmtTs(n: number): string {
      return new Date(n).toLocaleString();
    }

    // devices arrive with the remote:overview poll.
    function renderDevices(
      devs: Array<{
        id: string;
        label: string;
        createdAt: number;
        lastSeenAt: number;
        revoked: boolean;
      }>
    ): void {
      devBox.textContent = '';
      const active = devs.filter((d) => !d.revoked);
      if (active.length === 0) {
        const e = document.createElement('div');
        e.className = 'setting-hint';
        e.textContent = 'No paired devices.';
        devBox.appendChild(e);
        return;
      }
      for (const d of active) {
        const line = document.createElement('div');
        line.className = 'setting-row';
        const lb = document.createElement('div');
        lb.className = 'setting-label';
        lb.textContent = d.label + ' — created ' + fmtTs(d.createdAt) + ' — last seen ' + fmtTs(d.lastSeenAt);
        line.appendChild(lb);
        const rb = document.createElement('button');
        rb.textContent = 'Revoke';
        rb.addEventListener('click', () => {
          void window.sakuga
            .remoteDeviceRevoke(d.id)
            .then(() => refreshRemote());
        });
        line.appendChild(rb);
        devBox.appendChild(line);
      }
      const all = document.createElement('button');
      all.textContent = 'Revoke all';
      all.addEventListener('click', () => {
        if (window.confirm('Revoke all devices?'))
          void window.sakuga
            .remoteDevicesRevokeAll()
            .then(() => refreshRemote());
      });
      devBox.appendChild(all);
    }

    // pairing data arrives with the single remote:overview
    // poll; only the QR needs its own call, and only while pairing.
    let pairingShown = '';
    async function renderPairing(
      p: { code: string; secret: string; expiresAt: number } | null,
      st: { port: number } | null,
      addrs: { tailscale: string[]; lan: string[]; magicDns: string | null } | null
    ): Promise<void> {
      // the same pairing as shown: leave the code, QR and countdown alone
      // (rebuilding them every poll made the section jump)
      const key = p && st && addrs ? JSON.stringify([p.code, p.expiresAt, st.port, addrs]) : '';
      if (key === pairingShown) return;
      pairingShown = key;
      pairNote.style.display = 'none';
      pairQr.innerHTML = '';
      if (pairTimer !== null) {
        window.clearInterval(pairTimer);
        pairTimer = null;
      }
      if (!p || !st || !addrs) return;
      pairNote.style.display = '';
      pairNote.textContent =
        'Code: ' + p.code + ' (single use). Enter it on the other device, or scan the QR code with a phone.';
      void (async () => {
        const port = st.port || Number(remotePortEl.value) || 47800;
        const pref = preferredRemoteAddress(addrs) ?? '127.0.0.1';
        const url = 'http://' + pref + ':' + port + '/pair#' + p.secret;
        try {
          const svg = await window.sakuga.remoteQr(url);
          const img = document.createElement('img');
          img.src = 'data:image/svg+xml;base64,' + btoa(svg);
          img.style.maxWidth = '220px';
          pairQr.appendChild(img);
        } catch {
          /* QR is a convenience; the code still works */
        }
        const tick = () => {
          pairNote.textContent =
            'Code: ' + p.code + ' — ' +
            pairingCountdown(p.expiresAt, Date.now()) +
            ' left (single use). Enter it on the other device, or scan the QR code with a phone.';
        };
        tick();
        pairTimer = window.setInterval(tick, 1000);
      })();
    }

    async function refreshRemote(): Promise<void> {
      // one remote:overview call replaces the four
      // remote:* panel polls; everything below renders from that payload.
      let ov: RemoteOverview | null = null;
      try {
        ov = await window.sakuga.remoteOverview();
      } catch {
        return;
      }
      const st = ov.status;
      statusEl.textContent =
        (st.running ? 'Running on port ' + st.port : 'Stopped') +
        ' — ' + st.deviceCount + ' paired device(s)' +
        (st.error ? ' — last error: ' + st.error : '');
      connDot.style.display = st.connected > 0 ? '' : 'none';
      connDot.textContent =
        '● ' + st.connected + ' device(s) connected right now';
      const addrs = ov.addresses;
      const addrKey = JSON.stringify([addrs, remotePortEl.value]);
      if (addrKey !== addrShown) {
        addrShown = addrKey;
        paintAddresses(addrs);
      }
      void renderPairing(ov.pairing, ov.status, ov.addresses);
      const devKey = JSON.stringify(ov.devices.map((d) => [d.id, d.label, d.revoked, d.lastSeenAt]));
      if (devKey !== devShown) {
        devShown = devKey;
        renderDevices(ov.devices);
      }
    }

    let addrShown = '';
    let devShown = '';
    function paintAddresses(addrs: RemoteOverview['addresses']): void {
      addrBox.textContent = '';
      if (addrs.tailscale.length === 0) {
        const e = document.createElement('div');
        e.className = 'setting-hint';
        e.textContent =
          'Tailscale not detected. See "Other devices" in the documentation for setup.';
        addrBox.appendChild(e);
      }
      for (const t of addrs.tailscale)
        addrLine(addrBox, 'Tailscale', t, addrs.magicDns ?? '');
      for (const l of addrs.lan) addrLine(addrBox, 'Home network', l, '');
      if (addrs.tailscale.length === 0 && addrs.lan.length === 0) {
        const e = document.createElement('div');
        e.className = 'setting-hint';
        e.textContent = 'No addresses found on this machine.';
        addrBox.appendChild(e);
      }
    }

    pairBtn.addEventListener('click', () => {
      void window.sakuga
        .remotePairingStart()
        .then(() => refreshRemote());
    });

    remotePanelEls = {
      enable: remoteEnableEl,
      mode: remoteModeEl,
      port: remotePortEl,
      keepAwake: remoteKeepAwakeEl,
      control: remoteControlEl
    };
    // Field values are initialized from disk in loadAll().
    void refreshRemote();
    // poll every 10 s only while the Remote section is
    // on screen (view mounted, not collapsed) and the document is visible;
    // navigating away unmounts the section and stops the polling.
    remotePollTimer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (!remoteSec.isConnected) return;
      if (remoteSec.classList.contains('collapsed')) return;
      void refreshRemote();
    }, 10000);
  }
  // ---- helpers ----
  // Hide the whole .setting-row that contains a control.
  function hideSettingRow(el: HTMLElement): void {
    const row = el.closest<HTMLElement>('.setting-row');
    (row ?? el).style.display = 'none';
  }

  function section(title: string): HTMLElement {
    const s = document.createElement('div');
    s.className = 'settings-section';
    s.dataset.name = title;
    const secId = sectionIdOf(title);
    s.dataset.section = secId;
    currentSectionId = secId;
    const t = document.createElement('h2');
    t.className = 'section-title';
    t.textContent = title;
    s.appendChild(t);
    // Phone: sections are collapsible.
    if (isPhone()) {
      const chev = document.createElement('span');
      chev.className = 'settings-chev';
      chev.innerHTML =
        '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      t.appendChild(chev);
      t.setAttribute('role', 'button');
      t.setAttribute('aria-expanded', 'true');
      t.addEventListener('click', () => {
        const sc = phoneScrollEl();
        const collapsed = s.classList.toggle('collapsed');
        t.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        if (!collapsed) {
          if (sc) phoneSavedScroll.set(s, sc.scrollTop);
          t.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (sc) {
          const prev = phoneSavedScroll.get(s);
          if (prev !== undefined) sc.scrollTop = prev;
        }
      });
    }
    return s;
  }

  function labelBlock(title: string, hint: string): HTMLElement {
    const b = document.createElement('div');
    b.className = 'setting-label-block';
    b.dataset.control = title.toLowerCase();
    if (currentSectionId) {
      controlIndex.set(`${currentSectionId}|${title}`, {
        title,
        hint,
        sectionId: currentSectionId
      });
    }
    const l = document.createElement('div');
    l.className = 'setting-label';
    l.textContent = title;
    b.appendChild(l);
    const hh = document.createElement('div');
    hh.className = 'setting-hint';
    hh.textContent = hint;
    b.appendChild(hh);
    return b;
  }

  function rowCheckbox(sec: HTMLElement, title: string, hint: string): HTMLInputElement {
    const row = document.createElement('div');
    row.className = 'setting-row setting-row-check';
    row.appendChild(labelBlock(title, hint));
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'setting-check';
    row.appendChild(cb);
    sec.appendChild(row);
    return cb;
  }

  function rowSelect(
    sec: HTMLElement,
    title: string,
    hint: string,
    options: { value: string; label: string }[]
  ): HTMLSelectElement {
    const row = document.createElement('div');
    row.className = 'setting-row';
    row.appendChild(labelBlock(title, hint));
    const sel = document.createElement('select');
    sel.className = 'setting-select';
    for (const o of options) {
      const op = document.createElement('option');
      op.value = o.value;
      op.textContent = o.label;
      sel.appendChild(op);
    }
    row.appendChild(sel);
    sec.appendChild(row);
    return sel;
  }

  function rowInput(sec: HTMLElement, title: string, hint: string): HTMLInputElement {
    const row = document.createElement('div');
    row.className = 'setting-row';
    row.appendChild(labelBlock(title, hint));
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'setting-input';
    row.appendChild(inp);
    sec.appendChild(row);
    return inp;
  }

  // Accent theme. The same pure helpers the main process uses
  // (shared/accent.ts) derive hover/soft/on-accent text from one hex value.
  function applyAccent(accent: string | null): void {
    const t = accentTheme(accent);
    const st = document.documentElement.style;
    st.setProperty('--accent', t.accent);
    st.setProperty('--accent-hover', t.hover);
    st.setProperty('--accent-soft', t.soft);
    st.setProperty('--accent-on', t.onAccent);
    // the accent used AS TEXT has to follow the pick too.
    // --accent-text is what the sidebar wordmark's "Sa", section badges and
    // accent-coloured labels paint with, and until now nothing here ever set
    // it — so the wordmark kept the theme.css default while everything else
    // moved. The surface it has to be readable on is the applied stylesheet's
    // own --surface (the theme may be dark or light), so read it back rather
    // than assume it; the mirrored THEME_SURFACE is the fallback for the
    // pre-paint window where no stylesheet value can be read yet.
    st.setProperty(
      '--accent-text',
      ensureReadableText(t.accent, appliedSurface())
    );
    // Steps 3c/3d: window + tray icons follow the accent.
    scheduleAccentIcons(t.accent);
  }

  function appliedSurface(): string {
    const token = getComputedStyle(document.documentElement)
      .getPropertyValue('--surface')
      .trim();
    if (/^#[0-9a-fA-F]{6}$/.test(token)) return token;
    return document.documentElement.dataset.theme === 'light'
      ? THEME_SURFACE.light
      : THEME_SURFACE.dark;
  }

  function paintAccentControls(hex: string): void {
    accentColorEl.value = hex;
    accentHexEl.value = hex;
    for (const b of swatchEls) b.classList.toggle('selected', b.dataset.hex === hex);
  }

  function commitAccent(raw: string): void {
    const clean = sanitizeAccentColor(raw);
    if (clean === null) {
      flash('Invalid accent color (expected #rrggbb, e.g. #17808f).', true); // theme-ok: format example, not a color
      return;
    }
    paintAccentControls(clean);
    applyAccent(clean);
  }

  // Appearance. The boot script in ui/index.html applies these
  // before first paint; these helpers apply live when the user changes the
  // controls (and when the settings load).
  function prefersReducedMotion(): boolean {
    return typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;
  }

  function applyUiScale(v: unknown): void {
    const scale = clampUiScale(v);
    uiScaleEl.value = String(scale);
    document.documentElement.style.zoom = String(scale / 100);
  }

  function applyReduceMotion(v: boolean | null): void {
    document.documentElement.classList.toggle(
      'reduce-motion',
      effectiveReduceMotion(v, prefersReducedMotion())
    );
  }

  // Settings loaded from disk; spread into collect() so fields the Settings
  // page does not render (libraryView, ...) are not wiped on save.
  let base: SettingsData = {
    defaultExtensionId: null,
    restoreLastPage: true,
    subDubPreference: 'none',
    coverCacheSizeMB: 300,
    uiScale: 100,
    reduceMotion: null,
    showTrayIcon: false,
    closeToTray: false,
    defaultServer: '',
    autoplayNext: true,
    defaultSubtitle: 'none',
    watchedThreshold: 70,
    autoServerFallback: true,
    autoSkipOpenings: false,
    alwaysResume: false,
    playerVolume: 1,
    playerMuted: false,
    playerSpeed: 1,
    showFavoritesFirst: true,
    staleThresholdDays: 60,
    notifyNewEpisodes: false,
    notificationIntervalMinutes: 60,
    notifyOnlyWatching: true,
    notifyOnlyFavorites: false
  };

  function flash(text: string, isError = false): void {
    flashMessage(text, isError);
  }

  function errText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }

  function collect(): SettingsData {
    const tRaw = thresholdEl.value.trim();
    return {
      // Spread the loaded settings so fields this view does not render
      // (libraryView, ...) survive a save from the Settings page.
      ...base,
      restoreLastPage: restorePageEl.checked,
      // the source controls live on the Extensions page, and
      // that page owns their values. Spread them here so a save from Settings
      // writes what they hold NOW (a user may have reordered sources without
      // this view reloading, and `base` would be stale).
      ...(sourceSettingsNow() ?? {}),
      coverCacheSizeMB: Number(ccInput.value),
      mangaLanguages: [...langBoxes.values()].filter((b) => b.checked).map((b) => b.value),
      mangaAdult: mangaAdultEl.checked,
      anilistAdult: anilistAdultEl.checked,
      titleLanguage: sanitizeTitleLanguage(titleLanguageEl.value),
      anilistAutoSync: anilistSyncEl.checked,
      readerWidth: Number(readerWidthEl.value),
      readerGap: readerGapEl.checked,
      mangaCacheSizeMB: Number(mangaCacheEl.value),
      mangaCacheAutoClear: mangaAutoClearEl.checked,
      uiScale: clampUiScale(Number(uiScaleEl.value)),
      reduceMotion: reduceMotionEl.checked,
      showTrayIcon: showTrayEl.checked,
      closeToTray: closeTrayEl.checked,
      notifyNewEpisodes: notifyNewEpEl.checked,
      notificationIntervalMinutes: Number(notifyIntervalEl.value),
      notifyOnlyWatching: notifyWatchingEl.checked,
      notifyOnlyFavorites: notifyFavEl.checked,
      defaultServer: serverEl.value.trim(),
      autoplayNext: autoplayEl.checked,
      defaultSubtitle: subSelEl.value,
      watchedThreshold:
        tRaw === ''
          ? WATCHED_THRESHOLD_DEFAULT
          : clampWatchedThreshold(Number(tRaw)),
      autoServerFallback: fallbackEl.checked,
      preferAdFreeServers: preferAdFreeEl.checked,
      autoSkipOpenings: autoSkipEl.checked,
      autoSkipEndings: autoSkipEdEl.checked,
      alwaysResume: alwaysResumeEl.checked,
      showFavoritesFirst: favoritesFirstEl.checked,
      staleThresholdDays: clampStaleThreshold(Number(staleDaysEl.value)),
      malClientId: malIdEl.value.trim() === '' ? null : malIdEl.value.trim(),
      // the AniList registration pair. The token AniList
      // answers with is NOT in this object - it is stored by the connect
      // handler and kept out of every backup (core/backup.ts).
      anilistClientId:
        anilistIdEl.value.trim() === ''
          ? null
          : anilistIdEl.value.trim(),
      anilistRedirect:
        anilistRedirectEl.value.trim() === ''
          ? null
          : anilistRedirectEl.value.trim(),
      accentColor: sanitizeAccentColor(accentHexEl.value),
      themeMode: sanitizeThemeMode(themeModeEl.value),
      blockAdsInEmbeds: blockAdsEl.checked,
      blockEmbedPopups: blockPopupsEl.checked,
      embedProtectionLevel:
        protLevelEl.value === 'strict' ? 'strict' : 'standard',
      clearEmbedStorageOnExit: clearEmbedEl.checked,
      customFilterRules: rulesEl.value,
      protectionOffSites: offSites,
      remoteEnabled: remotePanelEls
        ? remotePanelEls.enable.checked
        : base.remoteEnabled === true,
      remoteMode: remotePanelEls
        ? (remotePanelEls.mode.value as 'local' | 'tailscale' | 'lan')
        : (base.remoteMode ?? 'tailscale'),
      remotePort: remotePanelEls
        ? clampRemotePort(Number(remotePanelEls.port.value) || 0)
        : (base.remotePort ?? 47800),
      remoteKeepAwake: remotePanelEls
        ? remotePanelEls.keepAwake.checked
        : base.remoteKeepAwake === true,
      remoteControlPlayback: remotePanelEls ? remotePanelEls.control.checked : base.remoteControlPlayback !== false,
      embedResolver: adFreeModeEl
        ? adFreeModeEl.value === 'always' || adFreeModeEl.value === 'off'
          ? adFreeModeEl.value
          : 'auto'
        : base.embedResolver ?? 'auto',
      resolverTimeoutMs: adFreeMsEl
        ? Number(adFreeMsEl.value) || 20000
        : base.resolverTimeoutMs ?? 20000
    };
  }

  /**
 * the bar says what the form actually holds. The comparison is
   * against the last-saved snapshot rather than a per-control change hook -
   * Settings has ~60 controls and a control added next month is covered by
   * this without anyone remembering to wire it up.
   */
  let savedSnapshot = '';
  let lastSavedAt: number | null = null;
  /** the stored settings are in the form (see the save bar) */
  let formLoaded = false;

  function settingsSnapshot(): string {
    try {
      return JSON.stringify(collect());
    } catch {
      // Cannot tell: promise nothing. A bar that says "unsaved" when the form
      // is unreadable is honest; one that says "saved" may be a lie.
      return '';
    }
  }

  function clockOf(ms: number): string {
    const d = new Date(ms);
    const p = (n: number): string => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function settingsDirty(): boolean {
    if (savedSnapshot === '') return true;
    const now = settingsSnapshot();
    if (now === '') return true;
    return now !== savedSnapshot;
  }

  function syncSaveBar(): void {
    if (!formLoaded) return; // the bar says loading, or that the read failed
    if (settingsDirty()) {
      saveStatus.textContent = 'Unsaved changes';
    } else if (lastSavedAt === null) {
      saveStatus.textContent = 'Nothing changed yet';
    } else {
      saveStatus.textContent = `Saved \u00b7 ${clockOf(lastSavedAt)}`;
    }
  }

  async function save(): Promise<void> {
    // The click path cannot fire while disabled, but the keyboard shortcut can:
    // Ctrl/Cmd+S pressed twice during a slow write must be one write, not two.
    if (saveBtn.disabled) return;
    // before the stored settings are in the form there is nothing to save:
    // the placeholders would overwrite the real settings
    if (!formLoaded) return;
    const collected = collect();
    saveBtn.disabled = true;
    try {
      await window.sakuga.saveSettings(collected);
      // The saved object becomes the baseline for the next collect() and for
      // the read-out; `base` also feeds the fields this view does not render.
      base = collected;
      savedSnapshot = JSON.stringify(collected);
      lastSavedAt = Date.now();
      flash('Saved.');
      // Tray state may have just changed (enable/disable).
      void refreshTrayAvailability();
    } catch (e) {
      flash(errText(e), true);
    } finally {
      saveBtn.disabled = false;
      syncSaveBar();
    }
  }
  saveBtn.addEventListener('click', () => void save());

  /** Ctrl/Cmd+S. Registered with the view and removed in `destroy()`. */
  function onSaveShortcut(e: KeyboardEvent): void {
    if (e.defaultPrevented) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.key !== 's' && e.key !== 'S') return;
    e.preventDefault(); // the browser's own Save page dialog
    void save();
  }


  // ---- backup logic ----
  let pendingImportPath = '';

  function describeCounts(c: BackupCounts): string {
    const parts: string[] = [];
    const add = (n: number, word: string): void => {
      if (n > 0) parts.push(`${n} ${word}${n === 1 ? '' : 's'}`);
    };
    add(c.library, 'title');
    add(c.bookshelves, 'bookshelf');
    add(c.episodeProgress, 'progress row');
    add(c.watchEvents, 'watch event');
    add(c.malMap, 'MAL mapping');
    add(c.malSkip, 'MAL skip');
    add(c.recentSearches, 'recent search');
    add(c.tags, 'tag');
    add(c.libraryTags, 'tag assignment');
    return parts.length > 0 ? parts.join(', ') : 'nothing';
  }

  function showBackupCard(summary: BackupSummary): void {
    backupCard.innerHTML = '';
    const line = document.createElement('p');
    line.className = 'backup-summary small';
    const when = new Date(summary.exportedAt).toISOString().slice(0, 10);
    line.textContent = `Backup from ${when} · app ${summary.appVersion} (schema ${summary.schemaVersion}) · ${describeCounts(summary.counts)}${summary.hasSettings ? ' · settings included' : ''}`;
    backupCard.appendChild(line);
    const modes = document.createElement('div');
    modes.className = 'backup-modes';
    const repBtn = document.createElement('button');
    repBtn.className = 'btn-primary';
    repBtn.textContent = 'Replace everything';
    const mergeBtn = document.createElement('button');
    mergeBtn.className = 'btn-ghost';
    mergeBtn.textContent = 'Merge (keep existing, add new)';
    repBtn.addEventListener('click', () => void applyImport('replace'));
    mergeBtn.addEventListener('click', () => void applyImport('merge'));
    modes.appendChild(repBtn);
    modes.appendChild(mergeBtn);
    backupCard.appendChild(modes);
    backupCard.hidden = false;
  }

  async function applyImport(mode: BackupImportMode): Promise<void> {
    for (const b of backupCard.querySelectorAll('button')) b.disabled = true;
    try {
      const r = await window.sakuga.backupImportApply(
        mode,
        remote ? '' : pendingImportPath,
        remote ? pendingImportContent : undefined
      );
      if (r.ok && r.counts) {
        flash(
          mode === 'replace'
            ? `Backup imported: ${describeCounts(r.counts)}.`
            : `Backup merged: added ${describeCounts(r.counts)} (existing entries kept).`
        );
        backupCard.hidden = true;
        pendingImportPath = '';
        pendingImportContent = '';
        void loadAll(); // settings (e.g. accent) may have changed
      } else {
        flash(r.error ?? 'Import failed.', true);
      }
    } catch (e) {
      flash(errText(e), true);
    } finally {
      for (const b of backupCard.querySelectorAll('button')) b.disabled = false;
    }
  }

  exportBtn.addEventListener('click', () => {
    exportBtn.disabled = true;
    window.sakuga
      .backupExport()
      .then((r) => {
        if (r.ok && r.cancelled) flash('Export cancelled.');
        else if (r.ok && r.filename) flash(`Backup downloaded (${r.filename}).`);
        else if (r.ok && r.path) flash(`Backup saved to ${r.path}`);
        else {
          flash(r.error ?? 'Export failed.', true);
        }
      })
      .catch((e) => {
        flash(errText(e), true);
      })
      .finally(() => {
        exportBtn.disabled = false;
      });
  });

  importBtn.addEventListener('click', () => {
    if (remote) {
      fileInput.click();
      return;
    }
    importBtn.disabled = true;
    window.sakuga
      .backupImportPick()
      .then((r) => {
        if (r.ok && r.cancelled) {
          flash('Import cancelled.');
          return;
        }
        if (r.ok && r.path && r.summary) {
          pendingImportPath = r.path;
          showBackupCard(r.summary);
          return;
        }
        flash(r.error ?? 'Import failed.', true);
      })
      .catch((e) => {
        flash(errText(e), true);
      })
      .finally(() => {
        importBtn.disabled = false;
      });
  });

  // Tray support: when the desktop has no tray, say so next
  // to the controls and disable the toggles.
  async function refreshTrayAvailability(): Promise<void> {
    if (remote) return; // rows hidden; tray:status is denied remotely
    let st: { supported: boolean; active: boolean };
    try {
      st = await window.sakuga.trayStatus();
    } catch {
      return; // bridge unavailable; leave the controls as-is
    }
    if (!st.supported) {
      showTrayEl.disabled = true;
      closeTrayEl.disabled = true;
      if (!trayNoteEl) {
        trayNoteEl = document.createElement('div');
        trayNoteEl.className = 'tray-note';
        trayNoteEl.textContent = 'Tray is not supported on this desktop.';
        genSec.appendChild(trayNoteEl);
      }
    } else if (trayNoteEl) {
      trayNoteEl.remove();
      trayNoteEl = null;
      showTrayEl.disabled = false;
      closeTrayEl.disabled = false;
    }
  }

  // ---- init ----
  async function loadAll(): Promise<void> {
    try {
      const s: SettingsData = await window.sakuga.getSettings();
      base = s;
      if (adFreeModeEl && adFreeMsEl) {
        adFreeModeEl.value =
          s.embedResolver === 'always' || s.embedResolver === 'off'
            ? s.embedResolver
            : 'auto';
        adFreeMsEl.value = String(s.resolverTimeoutMs ?? 20000);
      }
      if (remotePanelEls) {
        remotePanelEls.enable.checked = s.remoteEnabled === true;
        remotePanelEls.mode.value = s.remoteMode ?? 'tailscale';
        remotePanelEls.port.value = String(clampRemotePort(s.remotePort ?? 47800));
        remotePanelEls.keepAwake.checked = s.remoteKeepAwake === true;
        remotePanelEls.control.checked = s.remoteControlPlayback !== false;
      }
      restorePageEl.checked = s.restoreLastPage !== false;
      showTrayEl.checked = s.showTrayIcon === true;
      closeTrayEl.checked = s.closeToTray === true;
      notifyNewEpEl.checked = s.notifyNewEpisodes === true;
      notifyIntervalEl.value = [30, 60, 180, 360].includes(
        s.notificationIntervalMinutes ?? 60
      )
        ? String(s.notificationIntervalMinutes ?? 60)
        : '60';
      notifyWatchingEl.checked = s.notifyOnlyWatching !== false;
      notifyFavEl.checked = s.notifyOnlyFavorites === true;
      void refreshTrayAvailability();
      autoplayEl.checked = s.autoplayNext;
      subSelEl.value = SUBTITLE_OPTIONS.some((o) => o.value === s.defaultSubtitle)
        ? s.defaultSubtitle
        : 'none';
      serverEl.value = s.defaultServer;
      // The sub/dub radios and the source controls are the Extensions page's
      //; this page has nothing to sync for them, and the
      // Extensions page reads the same document when it renders.
      thresholdEl.value = String(clampWatchedThreshold(s.watchedThreshold));
      fallbackEl.checked = s.autoServerFallback !== false;
      preferAdFreeEl.checked = s.preferAdFreeServers !== false;
      autoSkipEl.checked = s.autoSkipOpenings === true;
      autoSkipEdEl.checked = s.autoSkipEndings === true;
      alwaysResumeEl.checked = s.alwaysResume === true;
      favoritesFirstEl.checked = s.showFavoritesFirst !== false;
      staleDaysEl.value = String(clampStaleThreshold(s.staleThresholdDays));
      blockAdsEl.checked = s.blockAdsInEmbeds !== false;
      blockPopupsEl.checked = s.blockEmbedPopups !== false;
      protLevelEl.value =
        s.embedProtectionLevel === 'strict' ? 'strict' : 'standard';
      clearEmbedEl.checked = s.clearEmbedStorageOnExit !== false;
      rulesEl.value = s.customFilterRules ?? '';
      updateRulesMeta();
      offSites = [...(s.protectionOffSites ?? [])];
      renderSites();
      ccInput.value = String(s.coverCacheSizeMB);
      {
        const langs = new Set(s.mangaLanguages && s.mangaLanguages.length ? s.mangaLanguages : ['en']);
        for (const [code, b] of langBoxes) b.checked = langs.has(code);
        mangaAdultEl.checked = s.mangaAdult === true;
        anilistAdultEl.checked = s.anilistAdult === true;
        titleLanguageEl.value = sanitizeTitleLanguage(s.titleLanguage);
        anilistSyncEl.checked = s.anilistAutoSync === true;
        readerWidthEl.value = String(s.readerWidth ?? 900);
        readerGapEl.checked = s.readerGap === true;
        mangaCacheEl.value = String(s.mangaCacheSizeMB ?? 1024);
        mangaAutoClearEl.checked = s.mangaCacheAutoClear !== false;
      }
      applyUiScale(s.uiScale);
      reduceMotionEl.checked = effectiveReduceMotion(
        s.reduceMotion,
        prefersReducedMotion()
      );
      applyReduceMotion(s.reduceMotion);
      malIdEl.value = s.malClientId ?? '';
      anilistIdEl.value = s.anilistClientId ?? '';
      anilistRedirectEl.value = s.anilistRedirect ?? '';
      // Sync the Appearance controls with the saved value (the boot script
      // in index.html already applied the theme before first paint).
      paintAccentControls(
        sanitizeAccentColor(s.accentColor ?? '') ?? ACCENT_DEFAULT
      );
      applyAccent(s.accentColor ?? null);
      themeModeEl.value = sanitizeThemeMode(s.themeMode);
      applyThemeMode(themeModeEl.value);
      watchSystemTheme(themeModeEl.value);
      void refreshCoverCacheUsage();
      if (!remote) void loadPrivStats();
      // The read-out baseline: what the form shows right now is what is on
      // disk, so the bar does not open by claiming the user changed something.
      savedSnapshot = settingsSnapshot();
      formLoaded = true;
      saveBtn.disabled = false;
      syncSaveBar();
    } catch (e) {
      // Save stays off: the form holds placeholders, not the user's settings
      saveStatus.textContent = 'Settings could not be read. Reopen this page to try again.';
      flash(errText(e), true);
    }
  }
  // ---- 5a (phone): grouped settings — header summaries, collapsed by
  // default, "More" toggles for long hints ----
  const phoneSummaries: Record<string, () => string> = {
    General: () => (showTrayEl.checked ? 'Tray on' : 'Tray off'),
    Playback: () => {
      const sub = SUBTITLE_OPTIONS.find((o) => o.value === subSelEl.value)?.label ?? 'Off';
      return `${autoplayEl.checked ? 'Autoplay' : 'Manual'} · Subs ${sub}`;
    },
    Appearance: () => {
      const p = ACCENT_PRESETS.find(
        (o) => o.hex.toLowerCase() === accentColorEl.value.toLowerCase()
      );
      return `Accent ${p ? p.label.replace(' (default)', '') : accentColorEl.value}`;
    },
    Library: () =>
      `${favoritesFirstEl.checked ? 'Favorites first' : 'Library order'} · Stale ${staleDaysEl.value}d`,
    Notifications: () =>
      notifyNewEpEl.checked
        ? `New episodes · every ${notifyIntervalEl.value} min`
        : 'Off',
    'Anime data': () =>
      `${
        malIdEl.value.trim()
          ? 'AniList + MyAnimeList'
          : 'AniList only (no Client ID)'
      } · AniList write ${anilistIdEl.value.trim() ? 'ready' : 'needs a registration'}`,
    'Privacy and Ads': () =>
      `${blockAdsEl.checked ? 'Ads blocked' : 'Ads allowed'} · ${
        protLevelEl.value === 'strict' ? 'strict' : 'standard'
      } guard`,
  };

  function sectionSummary(s: HTMLElement): string {
    const custom = phoneSummaries[s.dataset.name ?? ''];
    if (custom) {
      try {
        return custom();
      } catch {
        return '';
      }
    }
    const sel = s.querySelector<HTMLSelectElement>('select.setting-select');
    if (sel && sel.selectedIndex >= 0) {
      const o = sel.options[sel.selectedIndex];
      if (o) return o.label;
    }
    const cb = s.querySelector<HTMLInputElement>('input.setting-check');
    if (cb) return cb.checked ? 'On' : 'Off';
    return '';
  }

  function refreshPhoneSummaries(w: HTMLElement, only?: HTMLElement): void {
    for (const s of Array.from(w.querySelectorAll<HTMLElement>('.settings-section'))) {
      if (only && s !== only) continue;
      const sum = s.querySelector<HTMLElement>('.settings-summary');
      if (sum) sum.textContent = sectionSummary(s);
    }
  }

  function setupHintMores(w: HTMLElement): void {
    const ro = new ResizeObserver((entries) => {
      for (const en of entries) {
        const h = en.target as HTMLElement;
        const parent = h.parentElement;
        const more = parent ? parent.querySelector<HTMLElement>('.hint-more') : null;
        const over = h.scrollHeight > h.clientHeight + 1;
        if (over && !more) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn-ghost hint-more';
          b.textContent = 'More';
          b.addEventListener('click', () => {
            const open = h.classList.toggle('hint-more');
            b.textContent = open ? 'Less' : 'More';
          });
          parent?.appendChild(b);
        } else if (!over && more && !h.classList.contains('hint-more')) {
          h.classList.remove('hint-more');
          more.remove();
        }
      }
    });
    for (const h of Array.from(w.querySelectorAll<HTMLElement>('.setting-hint'))) ro.observe(h);
  }

  /**
 * the phone shows Settings as collapsible groups, one open at a
 * time. `openId` is the deep-linked section (`#/settings/<id>`,
   * a palette hit) - that group opens instead of the first one, otherwise a
   * deep link silently lands on General.
   */
  function setupPhoneGroups(w: HTMLElement, openId: string): void {
    const secs = Array.from(w.querySelectorAll<HTMLElement>('.settings-section'));
    const wanted = openId ? secs.findIndex((x) => x.dataset.section === openId) : -1;
    const openIdx = wanted >= 0 ? wanted : 0;
    secs.forEach((s, i) => {
      const title = s.querySelector<HTMLElement>('.section-title');
      if (title) {
        const sum = document.createElement('span');
        sum.className = 'settings-summary';
        sum.textContent = '';
        const chev = title.querySelector<HTMLElement>('.settings-chev');
        title.insertBefore(sum, chev ?? null);
      }
      if (i !== openIdx) {
        s.classList.add('collapsed');
        s.querySelector<HTMLElement>('.section-title')?.setAttribute('aria-expanded', 'false');
      }
      const refresh = () => refreshPhoneSummaries(w, s);
      s.addEventListener('change', refresh);
      s.addEventListener('input', refresh);
    });
    refreshPhoneSummaries(w);
    setupHintMores(w);
  }

  // ---- desktop section navigation (two-pane) ----
  // Sections are built as a flat list above; here they move into a content
  // column next to a slim section list. On the phone the list is hidden by
  // mobile.css and the collapsible groups drive navigation instead.
  let spyHold = 0;
  const allSections = Array.from(
    wrap.querySelectorAll(':scope > .settings-section')
  ) as HTMLElement[];
  const body = document.createElement('div');
  body.className = 'settings-body';
  const navEl = document.createElement('nav');
  navEl.className = 'settings-nav';
  navEl.setAttribute('aria-label', 'Settings sections');
  const cols = document.createElement('div');
  cols.className = 'settings-cols';
  const navItems: HTMLButtonElement[] = [];
  for (const s of allSections) {
    cols.appendChild(s);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'settings-nav-item';
    b.textContent = s.dataset.name ?? '';
    b.dataset.section = s.dataset.section ?? '';
    b.title = s.dataset.name ?? '';
    b.addEventListener('click', () => gotoSection(s.dataset.section ?? ''));
    navEl.appendChild(b);
    navItems.push(b);
  }
  body.appendChild(navEl);
  body.appendChild(cols);
  wrap.appendChild(body);
  // The bar goes inside the content column, after the last section: it saves
  // that form, and on a two-pane page a full-width bar would put the Save
  // button under the section list and paint over its bottom links (measured at
  // 1024x640 by the gate). Last child of the column, so the
  // sticky bar paints above the section content it scrolls under.
  cols.appendChild(saveBar);

  function markActive(id: string): void {
    for (const b of navItems) b.classList.toggle('active', b.dataset.section === id);
  }

  function gotoSection(id: string, notify = true): void {
    const s = allSections.find((x) => x.dataset.section === id);
    if (!s) return;
    if (isPhone()) expandSection(s);
    jumpTo(s);
    markActive(id);
    if (notify) {
      window.dispatchEvent(
        new CustomEvent('sakuga:settings-section', { detail: id })
      );
    }
  }

  /**
   * Chromium's smooth scroll takes well over a second over thousands of px,
   * so a long jump (nav list to a far section) snaps instead and short jumps
   * animate.
   */
  function jumpTo(el: HTMLElement, block: 'start' | 'center' = 'start'): void {
    const host = phoneScrollEl();
    const far = host
      ? Math.abs(el.getBoundingClientRect().top - host.getBoundingClientRect().top) >
        host.clientHeight * 2
      : false;
    spyHold = Date.now() + 900;
    el.scrollIntoView({ behavior: far ? 'auto' : 'smooth', block });
  }


  // Scroll-spy: the section whose heading is in the top band of the scroll
  // container owns the highlight. (phoneScrollEl, defined above, is the same
  // nearest-scrollable-ancestor walk the phone groups use.)
  // Scroll-spy: the section whose heading sits in the top band of the scroll
  // container owns the nav highlight. The observer is only a trigger ("the
  // visible set may have changed"); the decision is made from live geometry,
  // because IntersectionObserver entries describe the past and the first
  // delivery after a mount carries the sections above the one we jumped to.
  const spySeen = new Set<HTMLElement>(allSections);
  let spyTimer = 0;

  function spyBand(): void {
    const host = phoneScrollEl();
    if (!host) return;
    const band = host.getBoundingClientRect();
    const inBand = [...spySeen]
      .filter((s) => {
        if (!s.isConnected) return false;
        const b = s.getBoundingClientRect();
        return (
          b.top >= band.top - 1 &&
          b.top <= band.top + Math.max(120, band.height * 0.2)
        );
      })
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
    if (inBand) markActive(inBand.dataset.section ?? '');
  }

  function spyCheck(): void {
    if (Date.now() >= spyHold) {
      spyBand();
      return;
    }
    // A jump owns the highlight, but re-check the moment it expires: the
    // observer will not fire again by itself after a programmatic scroll.
    if (!spyTimer) {
      spyTimer = window.setTimeout(() => {
        spyTimer = 0;
        spyBand();
      }, spyHold - Date.now() + 20);
    }
  }

  const spy = new IntersectionObserver(() => spyCheck(), {
    root: phoneScrollEl(),
    rootMargin: '0px 0px -80% 0px',
    threshold: 0
  });
  for (const s of allSections) spy.observe(s);

  // Phone: opening a group from a deep link or a palette hit.
  function expandSection(s: HTMLElement): void {
    if (!s.classList.contains('collapsed')) return;
    s.classList.remove('collapsed');
    s.querySelector('.section-title')?.setAttribute('aria-expanded', 'true');
  }

  // ---- `?q=` scrolls to and highlights matching controls ----
  const wantSection = params[0] ? decodeURIComponent(params[0]) : '';
  const wantQuery = params[1] ? decodeURIComponent(params[1]).trim().toLowerCase() : '';
  function applyQuerySearch(): void {
    let first: HTMLElement | null = null;
    for (const s of allSections) {
      const blocks = Array.from(
        s.querySelectorAll<HTMLElement>('.setting-label-block')
      );
      const hits = blocks.filter((b) => {
        const text = `${b.dataset.control ?? ''} ${b.textContent ?? ''}`.toLowerCase();
        return text.includes(wantQuery);
      });
      if (!hits.length) {
        s.classList.add('settings-nomatch');
        continue;
      }
      s.classList.add('settings-match');
      for (const h of hits) h.classList.add('control-hit');
      if (!first) first = hits[0];
    }
    if (first) {
      const host = first.closest<HTMLElement>('.settings-section');
      if (host) {
        expandSection(host);
        spyHold = Date.now() + 1500;
        markActive(host.dataset.section ?? '');
      }
      window.setTimeout(() => {
        jumpTo(first, 'center');
      }, 60);
    }
  }
  function applySectionLink(): void {
    const s = allSections.find((x) => x.dataset.section === wantSection);
    if (s) {
      // Hold the scroll-spy before it can fire: the first IntersectionObserver
      // delivery after observe carries the sections that were on screen at the
      // top of a freshly mounted page, which would otherwise mark the first
      // section instead of the one the link asked for.
      spyHold = Date.now() + 1500;
      markActive(wantSection);
      if (isPhone()) expandSection(s);
      window.setTimeout(() => {
        jumpTo(s, 'start');
      }, 60);
    }
  }

  // A palette jump while Settings is already open: main.ts reuses the mounted
  // view, so the request arrives as an event instead of a route change.
  const onJump = (ev: Event): void => {
    const detail = (ev as CustomEvent<{ section?: string; q?: string }>).detail;
    if (detail?.q !== undefined) {
      for (const s of allSections) {
        for (const b of s.querySelectorAll<HTMLElement>('.setting-label-block')) {
          const text = `${b.dataset.control ?? ''} ${b.textContent ?? ''}`.toLowerCase();
          b.classList.toggle('control-hit', text.includes(detail.q.toLowerCase()));
        }
        s.classList.toggle('settings-match', !!s.querySelector('.control-hit'));
        s.classList.toggle('settings-nomatch', !s.querySelector('.control-hit'));
      }
      const first = cols.querySelector<HTMLElement>('.control-hit');
      if (first) {
        const host = first.closest<HTMLElement>('.settings-section');
        if (host) expandSection(host);
        jumpTo(first, 'center');
      }
      return;
    }
    if (detail?.section) gotoSection(detail.section, false);
  };
  window.addEventListener('sakuga:settings-jump', onJump);

  // ordering: the phone grouping pass collapses every group, so it
  // has to run BEFORE the deep link is applied (it ran after, and silently
  // re-collapsed the group the link asked for - the phone landed on General).
  if (isPhone()) setupPhoneGroups(wrap, wantSection);
  if (wantQuery) applyQuerySearch();
  if (wantSection) applySectionLink();
  else markActive(allSections[0]?.dataset.section ?? '');
  const loadP: Promise<void> = loadAll();
  if (isPhone()) void loadP.then(() => refreshPhoneSummaries(wrap));
  void loadP;

  // one pair of edit listeners for the whole form (capture phase, so a
  // control that stops propagation cannot hide itself from the read-out), and
  // the Ctrl/Cmd+S shortcut. All three are removed in destroy() - a leaked
  // shortcut that saves Settings from another view would write the form the
  // view no longer shows.
  const onSettingEdited = (): void => syncSaveBar();
  wrap.addEventListener('input', onSettingEdited, true);
  wrap.addEventListener('change', onSettingEdited, true);
  window.addEventListener('keydown', onSaveShortcut);

  wrap.destroy = () => {
    spy.disconnect();
    if (spyTimer) window.clearTimeout(spyTimer);
    window.removeEventListener('sakuga:settings-jump', onJump);
    wrap.removeEventListener('input', onSettingEdited, true);
    wrap.removeEventListener('change', onSettingEdited, true);
    window.removeEventListener('keydown', onSaveShortcut);
    if (remotePollTimer !== null) {
      window.clearInterval(remotePollTimer);
      remotePollTimer = null;
    }
    /* nothing async in flight needs cancelling; view is torn down with DOM */
  };
  return wrap;
}
