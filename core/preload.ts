/**
 * Preload: exposes the typed `sakuga` bridge to the renderer.
 *
 * The plain invoke methods are built from shared/bridge-channels.ts (the
 * single source of truth shared with the remote bridge in ui/remote). The
 * hand-written methods remain for event subscriptions, logging, the
 * boot-theme property, and the few invokes that wrap args or remap returns.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { TrayContinueInfo } from '../shared/ipc';
import { clampUiScale, sanitizeThemeMode } from '../shared/appearance';
import type { ThemeMode } from '../shared/appearance';
import {
  BRIDGE_EVENTS,
  BRIDGE_INVOKE_SPECIAL,
  BRIDGE_LOG_CHANNEL,
  buildPlainInvokeMethods
} from '../shared/bridge-channels';

interface BootTheme {
  accent: string;
  hover: string;
  soft: string;
  onAccent: string;
  uiScale: number;
  reduceMotion: boolean | null;
  /** Dark / light / follow-the-system, resolved from settings at boot. */
  themeMode: ThemeMode;
}

/**
 * Accent theme resolved by the main process at window creation and passed
 * via the SAKUGA_BOOT_ACCENT environment variable. Exposed synchronously so
 * ui/index.html can apply it before the first paint.
 */
function readBootTheme(): BootTheme | null {
  const raw = process.env.SAKUGA_BOOT_ACCENT;
  if (!raw) return null;
  try {
    const t = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof t.accent === 'string' &&
      typeof t.hover === 'string' &&
      typeof t.soft === 'string' &&
      typeof t.onAccent === 'string'
    ) {
      return {
        accent: t.accent,
        hover: t.hover,
        soft: t.soft,
        onAccent: t.onAccent,
        uiScale: clampUiScale(t.uiScale),
        reduceMotion:
          t.reduceMotion === true || t.reduceMotion === false
            ? t.reduceMotion
            : null,
        themeMode: sanitizeThemeMode(t.themeMode)
      };
    }
  } catch {
    /* malformed boot value: ignore */
  }
  return null;
}

const ipcInvoke = (channel: string, ...args: unknown[]): Promise<unknown> =>
  ipcRenderer.invoke(channel, ...args);

const api = {
  // Synchronous boot-theme property (read from the env at preload time).
  bootTheme: readBootTheme(),
  // Plain invoke methods, built from the single source of truth.
  ...buildPlainInvokeMethods(ipcInvoke),
  // ---- Special invokes (arg wrapping / return handling) ----
  coverUrl: (url: string) =>
    ipcRenderer.invoke(BRIDGE_INVOKE_SPECIAL.coverUrl, url),
  malConfirm: (libraryId: number, malId: number, anilistId?: number | null) =>
    ipcRenderer.invoke(BRIDGE_INVOKE_SPECIAL.malConfirm, {
      libraryId,
      malId,
      anilistId: anilistId ?? null
    }),
  malExport: (
    includeStatuses: string[],
    updateExisting: boolean,
    includeExtras: boolean,
    media?: 'anime' | 'manga'
  ) =>
    ipcRenderer.invoke(BRIDGE_INVOKE_SPECIAL.malExport, {
      includeStatuses,
      updateExisting,
      includeExtras,
      media
    }),
  backupImportApply: (mode: string, path: string, content?: string) =>
    ipcRenderer.invoke(BRIDGE_INVOKE_SPECIAL.backupImportApply, {
      mode,
      path,
      content
    }),
  // ---- Event subscriptions (typed callbacks; channels from shared) ----
  onEmbedBlocked:
    (cb: (e: { kind: string; host: string }) => void): (() => void) => {
      const listener = (_ev: unknown, p: { kind: string; host: string }): void =>
        cb(p);
      ipcRenderer.on(BRIDGE_EVENTS.onEmbedBlocked, listener);
      return () => {
        ipcRenderer.removeListener(BRIDGE_EVENTS.onEmbedBlocked, listener);
      };
    },
  onMalMatchProgress:
    (
      cb: (p: { done: number; total: number; title: string }) => void
    ): (() => void) => {
      const listener = (
        _e: unknown,
        p: { done: number; total: number; title: string }
      ): void => cb(p);
      ipcRenderer.on(BRIDGE_EVENTS.onMalMatchProgress, listener);
      return () => {
        ipcRenderer.removeListener(BRIDGE_EVENTS.onMalMatchProgress, listener);
      };
    },
  onUpdateStatus: (cb: (s: unknown) => void): (() => void) => {
    const listener = (_e: unknown, s: unknown): void => cb(s);
    ipcRenderer.on(BRIDGE_EVENTS.onUpdateStatus, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onUpdateStatus, listener);
    };
  },
  onPlayerState: (cb: (s: unknown) => void): (() => void) => {
    const listener = (_e: unknown, s: unknown): void => cb(s);
    ipcRenderer.on(BRIDGE_EVENTS.onPlayerState, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onPlayerState, listener);
    };
  },
  onSourcesPartial: (cb: (p: unknown) => void): (() => void) => {
    const listener = (_e: unknown, p: unknown): void => cb(p);
    ipcRenderer.on(BRIDGE_EVENTS.onSourcesPartial, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onSourcesPartial, listener);
    };
  },
  onReposChanged: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on(BRIDGE_EVENTS.onReposChanged, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onReposChanged, listener);
    };
  },
  onPlayerOpen: (cb: (p: unknown) => void): (() => void) => {
    const listener = (_e: unknown, p: unknown): void => cb(p);
    ipcRenderer.on(BRIDGE_EVENTS.onPlayerOpen, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onPlayerOpen, listener);
    };
  },
  onPlayerRemote: (cb: (c: unknown) => void): (() => void) => {
    const listener = (_e: unknown, c: unknown): void => cb(c);
    ipcRenderer.on(BRIDGE_EVENTS.onPlayerRemote, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onPlayerRemote, listener);
    };
  },
  onDownloadsChanged: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on(BRIDGE_EVENTS.onDownloadsChanged, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onDownloadsChanged, listener);
    };
  },
  onNetDegraded: (cb: (show: boolean) => void): (() => void) => {
    const listener = (_e: unknown, show: boolean): void => cb(show);
    ipcRenderer.on(BRIDGE_EVENTS.onNetDegraded, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onNetDegraded, listener);
    };
  },
  onTrayContinue: (cb: (info: TrayContinueInfo) => void): (() => void) => {
    const listener = (_e: unknown, info: TrayContinueInfo): void => cb(info);
    ipcRenderer.on(BRIDGE_EVENTS.onTrayContinue, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onTrayContinue, listener);
    };
  },
  onEpisodeNotification:
    (cb: (info: { sourceId: string; animeId: string }) => void): (() => void) => {
      const listener = (
        _e: unknown,
        info: { sourceId: string; animeId: string }
      ): void => cb(info);
      ipcRenderer.on(BRIDGE_EVENTS.onEpisodeNotification, listener);
      return () => {
        ipcRenderer.removeListener(BRIDGE_EVENTS.onEpisodeNotification, listener);
      };
    },
  onTrayWindowHidden: (cb: () => void): (() => void) => {
    const listener = (_e: unknown): void => cb();
    ipcRenderer.on(BRIDGE_EVENTS.onTrayWindowHidden, listener);
    return () => {
      ipcRenderer.removeListener(BRIDGE_EVENTS.onTrayWindowHidden, listener);
    };
  },
  // ---- Logging ----
  log: (
    level: 'debug' | 'info' | 'warn' | 'error',
    component: string,
    message: string,
    fields?: Record<string, unknown>
  ): void => {
    ipcRenderer.send(BRIDGE_LOG_CHANNEL, { level, component, message, fields });
  }
};

contextBridge.exposeInMainWorld('sakuga', api);

export type Bridge = typeof api;
