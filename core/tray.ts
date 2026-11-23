/**
 * System tray controller: placeholder icon generated in code
 * (shared/tray-icon.ts) and a menu that is rebuilt on every open so
 * "Continue watching" is always fresh. Only this module (plus main.ts)
 * touches Electron's Tray API.
 */
import {
  Menu,
  Tray,
  nativeImage,
  type MenuItemConstructorOptions,
  type NativeImage
} from 'electron';
import { trayMenu, type TrayMenuEntry } from '../shared/tray';
import { trayIconPng } from './tray-icon';
import type { TrayContinueInfo, TrayStatus } from '../shared/ipc';
import { currentEnv, traySupportHint } from './platform';
import type { Logger } from './log/logger';

export interface TrayHooks {
  logger: Logger;
  /** Current accent hex or null; the icon is re-rendered on enable. */
  accentColor: () => string | null;
  /** Top "watching" library entry, or null. */
  continueEntry: () => TrayContinueInfo | null;
  /** Show + focus the main window. */
  reveal: () => void;
  /** Open the app at the given continue entry (renderer navigates). */
  continueClicked: (info: TrayContinueInfo) => void;
  /** Current remote access state for the tray item label. */
  remoteEnabled: () => boolean;
  /** Toggle and persist the remoteEnabled setting. */
  remoteToggled: () => void;
  /** Copy the preferred phone address URL to the clipboard. */
  copyPhoneAddress: () => void;
  /** Hard quit, bypassing close-to-tray. */
  quit: () => void;
}

export class TrayManager {
  private tray: Tray | null = null;
  /** Assumed supported until creation proves the desktop has no tray. */
  private supported = true;
  private hooks: TrayHooks;

  constructor(hooks: TrayHooks) {
    this.hooks = hooks;
  }

  status(): TrayStatus {
    return { supported: this.supported, active: this.tray !== null };
  }

  /** Called after every settings save with the saved toggle value. */
  applySettings(enabled: boolean): void {
    if (enabled) this.enable();
    else this.disable();
  }

  enable(): void {
    if (this.tray) {
      // The accent may have changed; refresh the icon in place.
      try {
        this.tray.setImage(this.icon());
      } catch {
        /* tray already gone */
      }
      return;
    }
    try {
      const tray = new Tray(this.icon());
      tray.setToolTip('Sakuga');
      tray.setContextMenu(this.buildMenu());
      tray.on('click', () => this.hooks.reveal());
      this.tray = tray;
      this.hooks.logger.info('tray', 'tray icon created');
    } catch (e) {
      // The desktop has no usable tray (e.g. no StatusNotifier host).
      this.tray = null;
      this.supported = false;
      this.hooks.logger.warn('tray', 'tray is not supported on this desktop', {
        hint: traySupportHint(currentEnv().platform),
        error: e instanceof Error ? e.message : String(e)
      });
    }
  }

  disable(): void {
    if (!this.tray) return;
    try {
      this.tray.destroy();
    } catch {
      /* already gone */
    }
    this.tray = null;
    this.hooks.logger.info('tray', 'tray icon removed');
  }

  /**
   * Step 3d: last accent icon produced by the renderer pipeline
   * (recolorSvg + canvas rasterization), so a (re)created tray is already
   * correct; falls back to the in-code placeholder (shared/tray-icon.ts).
   */
  private lastIcon: NativeImage | null = null;

  setIcon(img: NativeImage): void {
    this.lastIcon = img;
    if (this.tray) {
      try {
        this.tray.setImage(img);
      } catch {
        /* tray already gone */
      }
    }
  }

  private icon(): NativeImage {
    return (
      this.lastIcon ?? nativeImage.createFromBuffer(trayIconPng(this.hooks.accentColor()))
    );
  }

  /** Fresh menu on every open so "Continue watching" reflects the DB. */
  private buildMenu(): Menu {
    const self = this;
    const make = (): Menu => {
      const info = self.hooks.continueEntry();
      const opts: MenuItemConstructorOptions[] = trayMenu(info !== null, self.hooks.remoteEnabled()).map(
        (entry) => self.entryToOption(entry, info)
      );
      return Menu.buildFromTemplate(opts);
    };
    const menu = make();
    let updating = false;
    menu.on('menu-will-show', () => {
      if (updating) return;
      updating = true;
      try {
        self.tray?.setContextMenu(make());
      } finally {
        updating = false;
      }
    });
    return menu;
  }

  private entryToOption(
    entry: TrayMenuEntry,
    info: TrayContinueInfo | null
  ): MenuItemConstructorOptions {
    switch (entry.id) {
      case 'separator':
        return { type: 'separator' };
      case 'continue': {
        const target = info;
        return {
          label: entry.label,
          enabled: target !== null,
          click: () => {
            if (!target) return;
            this.hooks.reveal();
            this.hooks.continueClicked(target);
          }
        };
      }
      case 'remote':
        return { label: entry.label, click: () => this.hooks.remoteToggled() };
      case 'copy-address':
        return { label: entry.label, click: () => this.hooks.copyPhoneAddress() };
      case 'open':
        return { label: entry.label, click: () => this.hooks.reveal() };
      case 'quit':
        return { label: entry.label, click: () => this.hooks.quit() };
    }
  }
}
