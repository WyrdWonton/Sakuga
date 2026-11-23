/**
 * Remote device store. Database layer for the remote access
 * device tokens: only the SHA-256 hash of each 256-bit token is persisted,
 * never the token itself. Cap is 10 devices.
 */
import { getDb } from './db';

export interface RemoteDeviceRow {
  id: string;
  label: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
  revoked: boolean;
}

export interface RemoteDeviceInput {
  id: string;
  label: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
}

function rowToDevice(r: {
  id: string;
  label: string;
  token_hash: string;
  created_at: number;
  last_seen_at: number;
  revoked: number;
}): RemoteDeviceRow {
  return {
    id: r.id,
    label: r.label,
    tokenHash: r.token_hash,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
    revoked: r.revoked === 1
  };
}

export function countRemoteDevices(revokedToo = false): number {
  const d = getDb();
  const row = d
    .prepare(
      `SELECT COUNT(*) AS n FROM remote_devices${
        revokedToo ? '' : ' WHERE revoked = 0'
      }`
    )
    .get() as { n: number };
  return row.n;
}

export function findRemoteDeviceByTokenHash(
  tokenHash: string
): RemoteDeviceRow | null {
  const d = getDb();
  const r = d
    .prepare('SELECT * FROM remote_devices WHERE token_hash = ?')
    .get(tokenHash);
  return r ? rowToDevice(r as never) : null;
}

export function insertRemoteDevice(dev: RemoteDeviceInput): void {
  const d = getDb();
  d.prepare(
    `INSERT INTO remote_devices (id, label, token_hash, created_at, last_seen_at, revoked)
     VALUES (?, ?, ?, ?, ?, 0)`
  ).run(dev.id, dev.label, dev.tokenHash, dev.createdAt, dev.lastSeenAt);
}

export function touchRemoteDevice(id: string, at: number): void {
  const d = getDb();
  d.prepare('UPDATE remote_devices SET last_seen_at = ? WHERE id = ?').run(at, id);
}

export function revokeRemoteDevice(id: string): void {
  const d = getDb();
  d.prepare('UPDATE remote_devices SET revoked = 1 WHERE id = ?').run(id);
}

export function revokeAllRemoteDevices(): void {
  const d = getDb();
  d.prepare('UPDATE remote_devices SET revoked = 1').run();
}

/** Active (non-revoked) devices, newest first. */
export function listRemoteDevices(): RemoteDeviceRow[] {
  const d = getDb();
  const rows = d
    .prepare('SELECT * FROM remote_devices WHERE revoked = 0 ORDER BY created_at DESC')
    .all() as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => rowToDevice(r as never));
}
