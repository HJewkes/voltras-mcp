// What a new device checks before a first copy becomes its store (VW-1304). Nothing here needs Node,
// so the app runs the same checks.

import { type FirstCopyManifest } from '../../sync/protocol.js';
import { type SqlDriver } from '../driver.js';
import { STAYING_TABLES } from './tables.js';

/**
 * Why a first copy was not made or not used. Nothing was changed.
 *
 * - `workout_open`: a workout is being recorded on the sending device.
 * - `update_app`: the file is from a newer build than this one.
 * - `has_workouts`: this device has a history of its own, which ordinary sync must merge instead.
 * - `damaged`: the file is not the one the manifest describes. Fetch it again.
 * - `target_exists`: there is a file where the copy was to go.
 */
export type FirstCopyProblem =
  | 'workout_open'
  | 'update_app'
  | 'has_workouts'
  | 'damaged'
  | 'target_exists';

export class FirstCopyError extends Error {
  constructor(
    readonly code: FirstCopyProblem,
    message: string,
  ) {
    super(message);
    this.name = 'FirstCopyError';
  }
}

type Reader = Pick<SqlDriver, 'prepare'>;

/** Ask before fetching the file. @throws {FirstCopyError} `update_app` */
export function needReadableSchema({ storeSchema }: FirstCopyManifest, ownSchema: number): void {
  if (storeSchema <= ownSchema) return;
  throw new FirstCopyError('update_app', `schema ${storeSchema} is newer than ${ownSchema}`);
}

/** Ask before fetching the file, and again before using it. @throws {FirstCopyError} */
export function needNoWorkouts(store: Reader): void {
  const has = (table: string): boolean =>
    store.prepare(`SELECT 1 FROM sqlite_master WHERE name = '${table}'`).get() !== undefined &&
    store.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined;
  if (has('sessions') || has('sets')) {
    throw new FirstCopyError('has_workouts', 'this device already has workouts');
  }
}

/**
 * Compares the file, before it is upgraded, with its manifest. Check its SHA-256 and size first.
 *
 * @throws {FirstCopyError} `damaged`
 */
export function needManifestContents(file: Reader, manifest: FirstCopyManifest): void {
  const schema = readOne(file, 'PRAGMA user_version');
  if (schema !== manifest.storeSchema) throw damaged('it has another schema');
  const found = countRows(file);
  const names = new Set([...Object.keys(found), ...Object.keys(manifest.rowCounts)]);
  const differing = [...names].filter((name) => found[name] !== manifest.rowCounts[name]);
  if (differing.length > 0) throw damaged(`rows differ in ${differing.sort().join(', ')}`);
  if (STAYING_TABLES.some((name) => (found[name] ?? 0) > 0)) {
    throw damaged('it holds what belongs to another device');
  }
}

export const damaged = (how: string): FirstCopyError =>
  new FirstCopyError('damaged', `the first copy is not what was sent: ${how}`);

export const TABLE_NAMES_SQL = `SELECT name FROM sqlite_master
  WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`;

/** Rows in every table. Names come from the schema, never from a manifest. */
function countRows(file: Reader): Record<string, number> {
  const tables = file.prepare(TABLE_NAMES_SQL).all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [name, Number(readOne(file, `SELECT count(*) FROM "${name}"`))]),
  );
}

function readOne(file: Reader, sql: string): unknown {
  return Object.values((file.prepare(sql).get() ?? {}) as Record<string, unknown>)[0];
}
