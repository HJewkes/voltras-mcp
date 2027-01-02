// One text for one value, so that two devices holding the same content hash the same bytes
// (VW-1304). The rules are those of RFC 8785: keys sorted by UTF-16 code unit, no spaces, numbers
// written the way ECMAScript writes them.
//
// Everything JSON would change without saying so is refused instead. A value that cannot make the
// round trip exactly must fail on the device that holds it, never arrive altered on another one.

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | JsonObject;
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/** Why a value has no canonical text. Names the place, never the value: logs hold no contents. */
export class CanonicalJsonError extends Error {
  constructor(
    /** Where in the value, as `$.sets[2].row.weight_lbs`. */
    readonly path: string,
    readonly problem: string,
  ) {
    super(`${path}: ${problem}`);
    this.name = 'CanonicalJsonError';
  }
}

/**
 * The canonical JSON text of `value`.
 *
 * - **Key order** never matters. Array order does: arrange rows before calling.
 * - **Absent is not null.** `{a: null}` and `{}` have different texts, and a key whose value is
 *   `undefined` throws. Leave the key out or write `null`.
 * - **Text** is kept exactly. Composed and decomposed accents are different texts. Half of a
 *   surrogate pair throws, because SQLite would store a different character.
 * - **Numbers**: `-0` is written `0`, as SQLite stores it. NaN, infinities and whole numbers past
 *   2^53 throw, because the digits may already be wrong.
 * - Only plain objects, arrays, strings, numbers, booleans and null are accepted.
 *
 * @throws {CanonicalJsonError}
 */
export function canonicalJson(value: unknown): string {
  return write(value, '$');
}

/** Orders text by UTF-16 code unit, the same on every device. Never use `localeCompare` here. */
export function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** True for an object literal or a parsed JSON object; false for arrays, dates, maps and null. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

function write(value: unknown, path: string): string {
  if (value === null || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return writeText(value, path);
  if (typeof value === 'number') return writeNumber(value, path);
  if (Array.isArray(value)) {
    // `Array.from` turns a hole into undefined, which is then refused; `map` would skip it.
    return `[${Array.from(value, (item, i) => write(item, `${path}[${i}]`)).join(',')}]`;
  }
  if (isPlainObject(value)) return writeObject(value, path);
  throw new CanonicalJsonError(path, `a value of type ${describe(value)} has no JSON form`);
}

function writeObject(value: Record<string, unknown>, path: string): string {
  const members = Object.keys(value)
    .sort(compareText)
    .map((key) => `${writeText(key, path)}:${write(value[key], `${path}.${key}`)}`);
  return `{${members.join(',')}}`;
}

function writeNumber(value: number, path: string): string {
  if (!Number.isFinite(value)) throw new CanonicalJsonError(path, 'the number is not finite');
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
    throw new CanonicalJsonError(path, 'the whole number is too large to carry exactly');
  }
  return JSON.stringify(value);
}

const LONE_SURROGATE = /\p{Surrogate}/u;

function writeText(value: string, path: string): string {
  if (LONE_SURROGATE.test(value)) {
    throw new CanonicalJsonError(path, 'the text holds half of a surrogate pair');
  }
  return JSON.stringify(value);
}

function describe(value: unknown): string {
  return typeof value === 'object' ? 'object with a class' : typeof value;
}
