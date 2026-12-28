// Pairing codes (VW-854).
//
// MUTATIONS (pairing-codes.test.mutations.json):
// - Not counting a wrong try fails "refuses the correct code after five wrong tries".
// - Not counting a try that is not a string fails "counts a try that is not even a string".
// - Leaving the code live after a success fails "lets exactly one of two simultaneous tries
//   succeed".

import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { PAIRING_CODE_ALPHABET, PAIRING_CODE_LIFETIME_MS, PairingCodes } from '../pairing-codes.js';

const OFFER = { kind: 'phone', label: 'Example phone' } as const;
/** `0` is not in the alphabet, so this can never be the real code. */
const WRONG = '00000000';

function tryWrong(codes: PairingCodes, times: number): void {
  for (let i = 0; i < times; i += 1) expect(codes.redeem(WRONG)).toBeNull();
}

describe('a pairing code', () => {
  it('is eight characters from an alphabet of 30 without look-alikes', () => {
    expect(new Set(PAIRING_CODE_ALPHABET).size).toBe(30);
    expect(PAIRING_CODE_ALPHABET).not.toMatch(/[01OILU]/);
    const codes = new PairingCodes();
    const drawn = Array.from({ length: 500 }, () => codes.issue(OFFER).code);
    for (const code of drawn) expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
    expect(new Set(drawn.join('')).size).toBe(30);
    expect(new Set(drawn).size).toBe(500);
  });

  it('gives back what the owner chose, once', () => {
    const codes = new PairingCodes();
    const { code } = codes.issue(OFFER);
    expect(codes.redeem(code)).toEqual(OFFER);
    expect(codes.redeem(code)).toBeNull();
  });

  it('forgives case, spaces and hyphens', () => {
    const codes = new PairingCodes();
    const { code } = codes.issue(OFFER);
    const typed = ` ${code.slice(0, 4)}-${code.slice(4)} `.toLowerCase();
    expect(codes.redeem(typed)).toEqual(OFFER);
  });

  it('lets exactly one of two simultaneous tries succeed', async () => {
    const codes = new PairingCodes();
    const { code } = codes.issue(OFFER);
    const post = async () => {
      await Promise.resolve();
      return codes.redeem(code);
    };
    const results = await Promise.all([post(), post()]);
    expect(results.filter((result) => result !== null)).toHaveLength(1);
  });

  it('still works after four wrong tries', () => {
    const codes = new PairingCodes();
    const { code } = codes.issue(OFFER);
    tryWrong(codes, 4);
    expect(codes.redeem(code)).toEqual(OFFER);
  });

  it('refuses the correct code after five wrong tries', () => {
    const codes = new PairingCodes();
    const { code } = codes.issue(OFFER);
    tryWrong(codes, 5);
    expect(codes.redeem(code)).toBeNull();
  });

  it('counts a try that is not even a string', () => {
    const codes = new PairingCodes();
    const { code } = codes.issue(OFFER);
    for (const junk of [undefined, null, 7, [code], {}]) expect(codes.redeem(junk)).toBeNull();
    expect(codes.redeem(code)).toBeNull();
  });

  it('expires after five minutes', () => {
    let now = Date.parse('2026-01-01T00:00:00.000Z');
    const codes = new PairingCodes(() => now);
    const first = codes.issue(OFFER);
    expect(first.expiresAt).toBe('2026-01-01T00:05:00.000Z');
    now += PAIRING_CODE_LIFETIME_MS;
    expect(codes.redeem(first.code)).toBeNull();
    const second = codes.issue(OFFER);
    now += PAIRING_CODE_LIFETIME_MS - 1;
    expect(codes.redeem(second.code)).toEqual(OFFER);
  });

  it('is replaced by the next one, which starts with a fresh count', () => {
    const codes = new PairingCodes();
    const first = codes.issue(OFFER);
    tryWrong(codes, 4);
    const second = codes.issue({ kind: 'ipad', label: 'Example tablet' });
    expect(codes.redeem(first.code)).toBeNull();
    expect(codes.redeem(second.code)).toEqual({ kind: 'ipad', label: 'Example tablet' });
  });

  it('is refused when none was issued', () => {
    expect(new PairingCodes().redeem(WRONG)).toBeNull();
  });

  it('does not appear when the holder is printed', () => {
    const codes = new PairingCodes();
    const { code } = codes.issue(OFFER);
    expect(inspect(codes, { showHidden: true, depth: 5 })).not.toContain(code);
    expect(JSON.stringify(codes)).not.toContain(code);
  });

  it('is not issued for a blank label', () => {
    expect(() => new PairingCodes().issue({ kind: 'phone', label: ' ' })).toThrow(RangeError);
  });
});
