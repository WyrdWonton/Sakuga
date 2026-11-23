/**
 * Remote capability helpers.
 *
 * The /api/capabilities flags are attached to the bridge at boot
 * (window.sakuga.capabilities, set by ui/remote/boot.ts) and mirror the
 * 'deny' rows in core/remote/policy.ts: on a remote client tray, desktop
 * notifications and folder-opening do not exist. Views use isRemote() to
 * hide or replace desktop-only sections, and managedNote() for the short
 * line shown where a setting is intentionally hidden.
 */
export interface RemoteCapabilities {
  remote: boolean;
  canOpenFolders: boolean;
  hasTray: boolean;
  hasNotifications: boolean;
  protection: string;
  app: { name: string; version: string };
}

/** True when the UI runs over the remote bridge (phone), not Electron. */
export function isRemote(): boolean {
  return (
    (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true
  );
}

/**
 * The "Managed on the computer" line shown where a desktop-only setting is
 * intentionally hidden on the phone.
 */
export function managedNote(): HTMLElement {
  const d = document.createElement('div');
  d.className = 'setting-hint managed-note';
  d.textContent = 'Managed on the computer.';
  return d;
}
