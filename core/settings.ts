/**
 * Simple JSON settings store in the data dir.
 * (SQLite is used for library/progress from phase 5; settings are tiny and
 * benefit from immediate persistence, so they stay in a JSON file.)
 */
import fs from 'node:fs';
import path from 'node:path';
import type { SettingsData } from '../shared/ipc';
import { sanitizeThemeMode } from '../shared/appearance';
import { sanitizeTitleLanguage } from '../shared/title-language';

const DEFAULTS: SettingsData = {
  defaultExtensionId: null,
  sourcePriority: [],
  subDubPreference: 'none',
  coverCacheSizeMB: 300,
  restoreLastPage: true,
  uiScale: 100,
  reduceMotion: null,
  showTrayIcon: false,
  closeToTray: false,
  notifyNewEpisodes: false,
  notificationIntervalMinutes: 60,
  notifyOnlyWatching: true,
  notifyOnlyFavorites: false,
  defaultServer: '',
  autoplayNext: true,
  defaultSubtitle: 'none',
  watchedThreshold: 70,
  autoServerFallback: true,
  preferAdFreeServers: true,
  autoSkipOpenings: false,
  autoSkipEndings: false,
  alwaysResume: false,
  playerVolume: 1,
  playerMuted: false,
  playerSpeed: 1,
  showFavoritesFirst: true,
  malClientId: null,
  accentColor: null,
  themeMode: 'auto',
  staleThresholdDays: 60,
  staleDismissals: null,
  blockAdsInEmbeds: true,
  blockEmbedPopups: true,
  embedProtectionLevel: 'standard',
  clearEmbedStorageOnExit: true,
  customFilterRules: '',
  protectionOffSites: [],
  embedResolver: 'auto',
  resolverTimeoutMs: 20000,
  remoteEnabled: false,
  remoteMode: 'tailscale',
  remotePort: 47800,
  remoteKeepAwake: false,
  remoteControlPlayback: true,
  extensionRepos: [],
  extensionAutoUpdate: false,
  sourcesPromptDismissed: false,
  remoteExtraHosts: [],
  // manga
  mangaLanguages: ['en'],
  mangaAdult: false,
  // AniList adult anime titles (Settings > Anime data)
  anilistAdult: false,
  titleLanguage: 'romaji',
  // automatic AniList sync (needs the AniList connection)
  anilistAutoSync: false,
  // auto bookshelves by genre (Library), per media
  autoShelvesAnime: false,
  autoShelvesManga: false,
  // downloads
  downloadFolders: [],
  downloadDefaultFolder: null,
  downloadConcurrency: 2,
  downloadQuality: 'highest',
  downloadAudio: 'none',
  downloadPlayChoice: 'ask',
  autoDownloadsPaused: false,
  mangaCacheSizeMB: 1024,
  mangaCacheAutoClear: true,
  readerWidth: 900,
  readerGap: false
};

export function loadSettings(dataDirPath: string): SettingsData {
  const file = path.join(dataDirPath, 'settings.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const merged = { ...DEFAULTS, ...raw };
    // themeMode is the one setting whose value must be validated here: a
    // corrupt/hand-edited file must not leave the renderer with a mode it
    // cannot resolve.
    merged.themeMode = sanitizeThemeMode(merged.themeMode);
    // titleLanguage gets the same treatment: an unknown value falls back to
    // the default rather than leaving every AniList title untranslated.
    merged.titleLanguage = sanitizeTitleLanguage(merged.titleLanguage);
    return merged;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(
  dataDirPath: string,
  settings: SettingsData
): void {
  const file = path.join(dataDirPath, 'settings.json');
  fs.mkdirSync(dataDirPath, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2));
}
