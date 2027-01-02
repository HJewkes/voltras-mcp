// Small checks a document's body is tested with (VW-1304). Each answers with what is wrong, naming
// places and never values.

import { compareText, isPlainObject } from './canonical-json.js';
import { carriedColumns, type ColumnRule } from './columns.js';

export type Check = (value: unknown, path: string) => string[];

export const check =
  (ok: (value: unknown) => boolean, expected: string): Check =>
  (value, path) =>
    ok(value) ? [] : [`${path} is not ${expected}`];

export const isText = (value: unknown): value is string => typeof value === 'string';
export const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export const TEXT = check(isText, 'text');
export const KEY = check((value) => isText(value) && value !== '', 'a key');

/** An object with exactly these fields: a missing one is a fault, and so is an unknown one. */
export const fields =
  (checks: Readonly<Record<string, Check>>): Check =>
  (value, path) => {
    if (!isPlainObject(value)) return [`${path} is not an object`];
    const unknown = Object.keys(value).filter((key) => !Object.hasOwn(checks, key));
    return [
      ...unknown.map((key) => `${path}.${key} is not a known field`),
      ...Object.entries(checks).flatMap(([key, checkField]) =>
        Object.hasOwn(value, key)
          ? checkField(value[key], `${path}.${key}`)
          : [`${path}.${key} is missing`],
      ),
    ];
  };

export const list =
  (item: Check): Check =>
  (value, path) =>
    Array.isArray(value)
      ? Array.from(value, (entry, i) => item(entry, `${path}[${i}]`)).flat()
      : [`${path} is not a list`];

/** A stored row. Numbers are not held to INTEGER, because SQLite does not hold them to it. */
export function rowCheck(
  table: Readonly<Record<string, ColumnRule>>,
  overrides: Readonly<Record<string, Check>> = {},
): Check {
  const columns = carriedColumns(table).map(({ name, type, nullable }): [string, Check] => {
    const isType = type === 'text' || type === 'json_text' ? isText : isNumber;
    const expected = `${isType === isText ? 'text' : 'a number'}${nullable ? ' or null' : ''}`;
    return [name, check((value) => isType(value) || (nullable && value === null), expected)];
  });
  return fields({ ...Object.fromEntries(columns), ...overrides });
}

/** Strictly rising keys: sorted, and none twice. */
export function orderProblems(name: string, keys: readonly string[]): string[] {
  const sorted = keys.every((key, i) => i === 0 || compareText(keys[i - 1]!, key) < 0);
  return sorted ? [] : [`body.${name} is out of order or holds a key twice`];
}

/** The rows by key, in the one order every device uses. */
export function sortBy<T>(rows: readonly T[], keyOf: (row: T) => string): T[] {
  return [...rows].sort((a, b) => compareText(keyOf(a), keyOf(b)));
}
