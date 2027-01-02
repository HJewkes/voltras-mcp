// The way back from schema 56 to 55 (VW-1176), for a lifter who must run an older build.
//
// An older build reads every planned weight as one unit's setting, so a `bar_total` left in
// place would put double the planned load on the bar. Those weights are emptied BEFORE the
// column that marks them goes. Every other planned weight stays: `each_unit` and unknown rows
// already mean to the older build what they mean here.
//
// A dry run opens the store read-only. An apply copies the store file beside itself first.

import { DatabaseSync } from 'node:sqlite';

import { BUSY_TIMEOUT_MS } from './busy-timeout.js';
import { inMigrationTransaction } from './migration-transaction.js';
import { openReadOnly, readSchemaVersion } from './portable/snapshot.js';
import { backupStore } from './readings-import.js';

export interface StepBackReport {
  /** Planned weights on a shared bar that are emptied, or would be. */
  readonly emptied: number;
  /** Where the copy of the store went; null on a dry run. */
  readonly backupPath: string | null;
}

export function stepBackToV55(
  storePath: string,
  options: { readonly apply?: boolean; readonly now?: Date } = {},
): StepBackReport {
  const emptied = countBarTotals(storePath);
  if (options.apply !== true) return { emptied, backupPath: null };
  const backupPath = backupStore(storePath, options.now ?? new Date());
  const db = new DatabaseSync(storePath);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    inMigrationTransaction(db, () => dropScale(db));
  } finally {
    db.close();
  }
  return { emptied, backupPath };
}

function countBarTotals(storePath: string): number {
  const db = openReadOnly(storePath);
  try {
    const version = readSchemaVersion(db);
    if (version < 56 || version > 60) {
      throw new Error(
        `the store is at schema ${version}; this step only goes from 56, 57, 58, 59 or 60 to 55`,
      );
    }
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM planned_exercises
          WHERE target_weight_scale = 'bar_total' AND target_weight_lbs IS NOT NULL`,
      )
      .get() as { n: number };
    return row.n;
  } finally {
    db.close();
  }
}

function dropScale(db: DatabaseSync): void {
  db.exec(`UPDATE planned_exercises SET target_weight_lbs = NULL
            WHERE target_weight_scale = 'bar_total'`);
  db.exec('ALTER TABLE planned_exercises DROP COLUMN target_weight_scale');
  // An older build changes a weight and leaves these, so they would come back saying the wrong thing.
  for (const column of ['load_reason_json', 'target_load_basis']) {
    const columns = db.prepare(`PRAGMA table_xinfo('planned_exercises')`).all();
    if (!columns.some(({ name }) => name === column)) continue;
    db.exec(`ALTER TABLE planned_exercises DROP COLUMN ${column}`);
  }
  db.exec('PRAGMA user_version = 55');
}
