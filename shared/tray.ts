/**
 * System tray model: menu structure only,
 * no Electron. The main process maps these specs to Electron Menu items;
 * the pure ordering rules live here so they are unit-testable offline.
 */

export interface TrayMenuItemSpec {
  id: 'continue' | 'open' | 'remote' | 'copy-address' | 'quit';
  label: string;
}

export type TrayMenuEntry = TrayMenuItemSpec | { id: 'separator' };

/**
 * Menu order per spec: "Continue watching" is the top item when a continue
 * entry exists; the remote access items are always present so the
 * setting can be toggled from the tray; Quit is always last.
 */
export function trayMenu(
  hasContinue: boolean,
  remoteEnabled: boolean
): TrayMenuEntry[] {
  const entries: TrayMenuEntry[] = [];
  if (hasContinue) entries.push({ id: 'continue', label: 'Continue watching' });
  entries.push({ id: 'open', label: 'Open Sakuga' });
  entries.push({
    id: 'remote',
    label: 'Remote access: ' + (remoteEnabled ? 'On' : 'Off')
  });
  entries.push({ id: 'copy-address', label: 'Copy phone address' });
  entries.push({ id: 'separator' });
  entries.push({ id: 'quit', label: 'Quit' });
  return entries;
}
