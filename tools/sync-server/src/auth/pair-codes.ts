// The short code that pairs a device (VW-1304). Same rules as pairing a phone with the dashboard,
// whose alphabet and limits are used here: one live code, five minutes, one use, five wrong tries.
//
// The code is kept as a hash in the server's file rather than in memory, because the command that
// makes it and the server that checks it are two processes.

import { randomInt } from 'node:crypto';
import { type DatabaseSync } from 'node:sqlite';

import { assertDeviceLabel } from '../../../../src/dashboard/remote/paired-devices.js';
import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_LIFETIME_MS,
  PAIRING_CODE_MAX_WRONG_TRIES,
} from '../../../../src/dashboard/remote/pairing-codes.js';
import { type DeviceCredential } from '../../../../src/sync/device-auth.js';
import { inWriteTransaction } from '../versions/database.js';
import { addDevice, hashSecret, secretMatches } from './devices.js';

export interface IssuedCode {
  /** Show it to the owner once. Never log it. */
  readonly code: string;
  readonly expiresAt: Date;
}

/**
 * Makes a code for one device. Any earlier code stops working.
 *
 * @throws {RangeError} when the label is not a short printable name.
 */
export function issuePairCode(db: DatabaseSync, label: string, now: Date): IssuedCode {
  assertDeviceLabel(label);
  const code = Array.from(
    { length: PAIRING_CODE_LENGTH },
    () => PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)],
  ).join('');
  const expiresAt = new Date(now.getTime() + PAIRING_CODE_LIFETIME_MS);
  inWriteTransaction(db, () => {
    db.exec('DELETE FROM pair_codes');
    db.prepare(
      'INSERT INTO pair_codes (code_hash, label, issued_ms, expires_ms) VALUES (?, ?, ?, ?)',
    ).run(hashSecret(code), label, now.getTime(), expiresAt.getTime());
  });
  return { code, expiresAt };
}

/**
 * Swaps a code for a device and its key, or returns `null` for any code that does not work. The
 * code is used up in the same transaction that adds the device, so it can never pair two.
 */
export function redeemPairCode(
  db: DatabaseSync,
  submitted: unknown,
  now: Date,
): DeviceCredential | null {
  return inWriteTransaction(db, () => {
    const live = db.prepare('SELECT * FROM pair_codes').get();
    if (live === undefined) return null;
    const nowMs = now.getTime();
    // A clock set back must not give a code a longer life.
    const inTime = nowMs >= Number(live['issued_ms']) && nowMs < Number(live['expires_ms']);
    if (inTime && !secretMatches(asTyped(submitted), live['code_hash'])) {
      countWrongTry(db);
      return null;
    }
    db.exec('DELETE FROM pair_codes');
    return inTime ? addDevice(db, String(live['label']), now) : null;
  });
}

function countWrongTry(db: DatabaseSync): void {
  db.exec('UPDATE pair_codes SET wrong_tries = wrong_tries + 1');
  db.prepare('DELETE FROM pair_codes WHERE wrong_tries >= ?').run(PAIRING_CODE_MAX_WRONG_TRIES);
}

/** Case, spaces and hyphens are forgiven, because the code is typed by hand. */
const asTyped = (submitted: unknown): string =>
  typeof submitted === 'string' ? submitted.replace(/[\s-]/g, '').toUpperCase() : '';
