import { describe, expect, it } from 'vitest';

import { canonicalJson, CanonicalJsonError } from '../canonical-json.js';

const refusal = (value: unknown): CanonicalJsonError => {
  try {
    canonicalJson(value);
  } catch (error) {
    if (error instanceof CanonicalJsonError) return error;
    throw error;
  }
  throw new Error('the value was accepted');
};

describe('canonicalJson', () => {
  it('writes one text whatever order the keys were added in, at every depth', () => {
    const one = { b: { d: 1, c: [{ y: 1, x: 2 }] }, a: null };
    const two = { a: null, b: { c: [{ x: 2, y: 1 }], d: 1 } };

    expect(canonicalJson(one)).toBe('{"a":null,"b":{"c":[{"x":2,"y":1}],"d":1}}');
    expect(canonicalJson(two)).toBe(canonicalJson(one));
  });

  // The key order of RFC 8785 section 3.2.3, which differs from code point order.
  it('sorts keys by UTF-16 code unit, not by locale, number or code point', () => {
    const keys = ['\u20ac', '\r', '\ufb33', '1', '\ud83d\ude00', '\u0080', '\u00f6', '10', '2'];
    const value = Object.fromEntries(keys.map((key) => [key, 0]));

    expect(Object.keys(JSON.parse(canonicalJson(value)) as object)).toHaveLength(9);
    expect(canonicalJson(value)).toBe(
      '{"\\r":0,"1":0,"10":0,"2":0,"\u0080":0,"\u00f6":0,"\u20ac":0,"\ud83d\ude00":0,"\ufb33":0}',
    );
  });

  it.each([
    [-0, '0'],
    [40.0, '40'],
    [0.1, '0.1'],
    [1e-7, '1e-7'],
    [0.000001, '0.000001'],
    [5e-324, '5e-324'],
    [123456789.123, '123456789.123'],
    [Number.MAX_SAFE_INTEGER, '9007199254740991'],
  ])('writes the number %s as %s', (value, text) => {
    expect(canonicalJson(value)).toBe(text);
  });

  it.each([NaN, Infinity, -Infinity, 2 ** 53, -(2 ** 53), 1e21])(
    'refuses %s, which JSON would not carry exactly',
    (value) => {
      expect(refusal({ n: value }).path).toBe('$.n');
    },
  );

  it('keeps null and absent apart, and refuses undefined rather than dropping the key', () => {
    expect(canonicalJson({ a: null })).not.toBe(canonicalJson({}));
    expect(refusal({ rows: [{ a: undefined }] }).path).toBe('$.rows[0].a');
    expect(refusal([1, , 3]).path).toBe('$[1]'); // eslint-disable-line no-sparse-arrays
  });

  it('keeps text exactly: accents are not recomposed and control characters are escaped', () => {
    expect(canonicalJson('\u00e9')).not.toBe(canonicalJson('e\u0301'));
    expect(canonicalJson('a\u0000"\\\n\u2028/')).toBe('"a\\u0000\\"\\\\\\n\u2028/"');
    expect(canonicalJson('\ud83d\udcaa')).toBe('"\ud83d\udcaa"');
  });

  it('refuses half a surrogate pair, in a value or a key', () => {
    expect(refusal({ note: 'a\ud83d' }).path).toBe('$.note');
    expect(refusal({ '\udcaa': 1 }).path).toBe('$');
  });

  it('refuses what JSON.stringify would quietly turn into something else', () => {
    for (const value of [new Date(0), new Map(), new Uint8Array(1), 1n, () => 1, Symbol('s')]) {
      expect(refusal({ value }).path).toBe('$.value');
    }
  });

  it('never quotes a value in its error', () => {
    expect(refusal({ note: 'private words \ud83d' }).message).not.toContain('private');
  });

  it('is unchanged by being parsed and written again', () => {
    const text = canonicalJson({ b: [1.5, -0, 'x\u2029'], a: { z: false } });

    expect(canonicalJson(JSON.parse(text))).toBe(text);
  });
});
