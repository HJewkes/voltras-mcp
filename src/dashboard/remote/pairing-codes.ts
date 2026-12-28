// The short code that pairs a phone or tablet with this server (VW-854).
//
// The owner makes a code on the Mac and types it into the device. One code is live at a
// time, in memory only. The first correct try consumes it; five wrong tries, or five
// minutes, destroy it. `redeem` is synchronous, so two requests arriving together cannot
// both succeed.
//
// Only a digest of the code is kept, and every failure returns the same `null`: a caller
// has no reason to log or to leak in its answer.

import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

import { assertDeviceLabel, type DeviceKind } from './paired-devices.js';

/** 30 characters, without the look-alikes 0/O/U and 1/I/L. */
export const PAIRING_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const PAIRING_CODE_LENGTH = 8;
export const PAIRING_CODE_LIFETIME_MS = 5 * 60 * 1000;
export const PAIRING_CODE_MAX_WRONG_TRIES = 5;

/** What the owner chose on the Mac. The device never supplies either value. */
export interface PairingOffer {
  kind: DeviceKind;
  label: string;
}

export interface IssuedPairingCode {
  /** Shown to the owner once. Never log it. */
  code: string;
  /** ISO-8601. */
  expiresAt: string;
}

interface LiveCode {
  digest: Buffer;
  offer: PairingOffer;
  expiresAtMs: number;
  wrongTries: number;
}

export class PairingCodes {
  #live: LiveCode | null = null;
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Make a new code. Any earlier code stops working. */
  issue(offer: PairingOffer): IssuedPairingCode {
    assertDeviceLabel(offer.label);
    const code = randomCode();
    const expiresAtMs = this.#now() + PAIRING_CODE_LIFETIME_MS;
    this.#live = { digest: digest(code), offer: { ...offer }, expiresAtMs, wrongTries: 0 };
    return { code, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  /** ISO-8601 end of the live code, or `null` when there is none. */
  liveUntil(): string | null {
    const live = this.#live;
    if (live === null || this.#now() >= live.expiresAtMs) return null;
    return new Date(live.expiresAtMs).toISOString();
  }

  /**
   * Try a submitted code. Returns the offer and consumes the code, or returns `null`.
   * Anything that is not the code counts as a wrong try, whatever its type or length.
   */
  redeem(submitted: unknown): PairingOffer | null {
    const live = this.#live;
    if (live === null) return null;
    if (this.#now() >= live.expiresAtMs) {
      this.#live = null;
      return null;
    }
    if (!matches(submitted, live.digest)) {
      live.wrongTries += 1;
      if (live.wrongTries >= PAIRING_CODE_MAX_WRONG_TRIES) this.#live = null;
      return null;
    }
    this.#live = null;
    return live.offer;
  }
}

/** `randomInt` rejects out-of-range draws, so every character is equally likely. */
function randomCode(): string {
  return Array.from(
    { length: PAIRING_CODE_LENGTH },
    () => PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)],
  ).join('');
}

/** Case, spaces and hyphens are forgiven, because the code is typed by hand. */
function matches(submitted: unknown, expected: Buffer): boolean {
  if (typeof submitted !== 'string') return false;
  return timingSafeEqual(digest(submitted.replace(/[\s-]/g, '').toUpperCase()), expected);
}

function digest(code: string): Buffer {
  return createHash('sha256').update(code, 'utf8').digest();
}
