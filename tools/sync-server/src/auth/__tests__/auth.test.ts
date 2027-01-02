import { type DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readDeviceAuth, writeDeviceAuth } from '../../../../../src/sync/device-auth.js';
import { openVersionsDatabase } from '../../versions/database.js';
import { addDevice, isPaired, listDevices, noteSeen, revokeDevice } from '../devices.js';
import { issuePairCode, redeemPairCode } from '../pair-codes.js';

const NOW = new Date('2026-03-02T12:00:00.000Z');
const later = (ms: number): Date => new Date(NOW.getTime() + ms);
const FIVE_MINUTES = 5 * 60_000;

let db: DatabaseSync;
beforeEach(() => void (db = openVersionsDatabase(':memory:')));
afterEach(() => db.close());

describe('a pairing code', () => {
  it('is 8 easily read characters and gives a working key', () => {
    const { code, expiresAt } = issuePairCode(db, 'iPad', NOW);
    const device = redeemPairCode(db, code, NOW);

    expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
    expect(expiresAt).toEqual(later(FIVE_MINUTES));
    expect(isPaired(db, device!)).toBe(true);
    expect(listDevices(db)).toMatchObject([{ id: device!.deviceId, label: 'iPad' }]);
  });

  it('may be typed in lower case, with spaces and hyphens', () => {
    const { code } = issuePairCode(db, 'iPad', NOW);
    const typed = ` ${code.slice(0, 4)}-${code.slice(4)} `.toLowerCase();
    expect(redeemPairCode(db, typed, NOW)).not.toBeNull();
  });

  it('works once', () => {
    const { code } = issuePairCode(db, 'iPad', NOW);
    redeemPairCode(db, code, NOW);
    expect(redeemPairCode(db, code, NOW)).toBeNull();
    expect(listDevices(db)).toHaveLength(1);
  });

  it('still works after four wrong tries, and not after five', () => {
    const wrong = [undefined, 42, '', '22222222', { code: 1 }];
    const first = issuePairCode(db, 'iPad', NOW);
    for (const code of wrong.slice(0, 4)) expect(redeemPairCode(db, code, NOW)).toBeNull();
    expect(redeemPairCode(db, first.code, NOW)).not.toBeNull();

    const second = issuePairCode(db, 'Mac', NOW);
    for (const code of wrong) expect(redeemPairCode(db, code, NOW)).toBeNull();
    expect(redeemPairCode(db, second.code, NOW)).toBeNull();
  });

  it('works up to five minutes, and not when the clock has gone back', () => {
    const lastMoment = issuePairCode(db, 'iPad', NOW);
    expect(redeemPairCode(db, lastMoment.code, later(FIVE_MINUTES - 1))).not.toBeNull();
    for (const at of [later(FIVE_MINUTES), later(-1)]) {
      const { code } = issuePairCode(db, 'iPad', NOW);
      expect(redeemPairCode(db, code, at)).toBeNull();
      expect(redeemPairCode(db, code, NOW)).toBeNull();
    }
  });

  it('stops working when another is made', () => {
    const first = issuePairCode(db, 'iPad', NOW);
    const second = issuePairCode(db, 'Mac', NOW);
    expect(redeemPairCode(db, first.code, NOW)).toBeNull();
    expect(redeemPairCode(db, second.code, NOW)).not.toBeNull();
  });

  it('needs a short printable label', () => {
    for (const label of ['', '  ', 'x'.repeat(41), 'two\nlines']) {
      expect(() => issuePairCode(db, label, NOW)).toThrow(RangeError);
    }
  });
});

describe('a device', () => {
  it('has its own 256-bit key, and the file holds neither keys nor codes', () => {
    const { code } = issuePairCode(db, 'iPad', NOW);
    const a = addDevice(db, 'iPad', NOW);
    const b = addDevice(db, 'iPad', NOW);

    expect(Buffer.from(a.deviceKey, 'base64url')).toHaveLength(32);
    expect(a.deviceKey).not.toBe(b.deviceKey);
    expect(isPaired(db, { ...a, deviceKey: b.deviceKey })).toBe(false);
    const stored = ['devices', 'pair_codes']
      .flatMap((table) => db.prepare(`SELECT * FROM ${table}`).all())
      .flatMap((row) => Object.values(row))
      .map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString() : value));
    expect(stored).toHaveLength(2 * 6 + 5);
    for (const secret of [code, a.deviceKey, b.deviceKey]) {
      expect(stored.join('\n')).not.toContain(secret);
    }
  });

  it('is refused once revoked, for good', () => {
    const device = addDevice(db, 'iPad', NOW);
    expect(revokeDevice(db, device.deviceId, NOW)).toBe(true);
    expect(isPaired(db, device)).toBe(false);
    expect(revokeDevice(db, device.deviceId, later(1))).toBe(false);
    expect(listDevices(db)[0]?.revokedAt).toBe(NOW.toISOString());
  });

  it('is noted as seen at most once a minute', () => {
    const { deviceId } = addDevice(db, 'iPad', NOW);
    const seen = (): string | null | undefined => listDevices(db)[0]?.lastSeenAt;
    noteSeen(db, deviceId, NOW);
    noteSeen(db, deviceId, later(59_000));
    expect(seen()).toBe(NOW.toISOString());
    noteSeen(db, deviceId, later(61_000));
    expect(seen()).toBe(later(61_000).toISOString());
  });
});

describe('the header a device sends', () => {
  it('reads back what it wrote, and nothing of another form', () => {
    const credential = addDevice(db, 'iPad', NOW);
    expect(readDeviceAuth(writeDeviceAuth(credential))).toEqual(credential);
    for (const header of [undefined, '', 'Bearer ', 'Bearer a', 'Bearer a.', 'Bearer .b', 'a.b']) {
      expect(readDeviceAuth(header)).toBeNull();
    }
  });
});
