/**
 * A copy of plain data that shares nothing with it, as `structuredClone` makes, which a phone's
 * engine does not have. For objects, arrays, dates and simple values only.
 */
export function copyData<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copyData) as T;
  if (value instanceof Date) return new Date(value) as T;
  if (typeof value !== 'object' || value === null) return value;
  const copied = Object.entries(value).map(([key, item]) => [key, copyData(item)] as const);
  return Object.fromEntries(copied) as T;
}
