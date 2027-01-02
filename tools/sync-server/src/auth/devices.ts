// The devices allowed to sync (VW-1304). Each has a random 256-bit key, of which only the SHA-256
// hash is kept: a fast hash is enough for a secret that cannot be guessed.
//
// Every check reads the file, so a revoke made by the command line counts at the next request.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { type DatabaseSync, type SQLOutputValue } from 'node:sqlite';

import { type DeviceCredential } from '../../../../src/sync/device-auth.js';

const KEY_BYTES = 32;
/** How stale "last seen" may be. Each request would otherwise cost a write. */
const LAST_SEEN_STEP_MS = 60_000;

/** A device as the owner sees it: no key and no hash. Times are ISO 8601. */
export interface SyncDevice {
  readonly id: string;
  readonly label: string;
  readonly createdAt: string;
  readonly revokedAt: string | null;
  readonly lastSeenAt: string | null;
}

/**
 * Adds a device. The reply is the key's only copy.
 *
 * Call it inside the transaction that uses up the pairing code.
 */
export function addDevice(db: DatabaseSync, label: string, now: Date): DeviceCredential {
  const deviceId = randomUUID();
  const deviceKey = randomBytes(KEY_BYTES).toString('base64url');
  db.prepare('INSERT INTO devices (id, label, key_hash, created_at) VALUES (?, ?, ?, ?)').run(
    deviceId,
    label,
    hashSecret(deviceKey),
    now.toISOString(),
  );
  return { deviceId, deviceKey };
}

/** True when the key belongs to the device and the device is not revoked. */
export function isPaired(db: DatabaseSync, { deviceId, deviceKey }: DeviceCredential): boolean {
  const row = db
    .prepare('SELECT key_hash FROM devices WHERE id = ? AND revoked_at IS NULL')
    .get(deviceId);
  return row !== undefined && secretMatches(deviceKey, row['key_hash']);
}

export function noteSeen(db: DatabaseSync, deviceId: string, now: Date): void {
  const stale = new Date(now.getTime() - LAST_SEEN_STEP_MS).toISOString();
  const due = db
    .prepare('SELECT 1 FROM devices WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)')
    .get(deviceId, stale);
  if (due === undefined) return;
  db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now.toISOString(), deviceId);
}

/** Every device ever paired, oldest first. */
export function listDevices(db: DatabaseSync): SyncDevice[] {
  return db
    .prepare(
      `SELECT id, label, created_at, revoked_at, last_seen_at FROM devices
       ORDER BY created_at, id`,
    )
    .all()
    .map(toDevice);
}

/** Ends a device's key for good. False when no such device is paired. */
export function revokeDevice(db: DatabaseSync, id: string, now: Date): boolean {
  const { changes } = db
    .prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
    .run(now.toISOString(), id);
  return Number(changes) === 1;
}

export function hashSecret(secret: string): Uint8Array {
  return createHash('sha256').update(secret, 'utf8').digest();
}

/** Compares in constant time. `storedHash` is a column made by `hashSecret`. */
export function secretMatches(secret: string, storedHash: SQLOutputValue | undefined): boolean {
  return storedHash instanceof Uint8Array && timingSafeEqual(hashSecret(secret), storedHash);
}

const textOrNull = (value: SQLOutputValue | undefined): string | null =>
  typeof value === 'string' ? value : null;

const toDevice = (row: Record<string, SQLOutputValue>): SyncDevice => ({
  id: String(row['id']),
  label: String(row['label']),
  createdAt: String(row['created_at']),
  revokedAt: textOrNull(row['revoked_at']),
  lastSeenAt: textOrNull(row['last_seen_at']),
});
