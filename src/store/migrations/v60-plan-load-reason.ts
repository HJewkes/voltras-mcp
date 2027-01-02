// v59 -> v60: why a planned row has its load, and for dumbbells whether its weight is one of them or
// the pair (VW-1298). Nothing is back-filled: no old row says either, and a wrong guess about a pair
// could double the load.

import { installSyncTriggers } from '../../sync/triggers.js';
import type { SqlDriver } from '../driver.js';
import { inMigrationTransaction } from '../migration-transaction.js';
import { TARGET_LOAD_BASES } from '../types.js';

export const LOAD_REASON_DDL = 'TEXT';
export const TARGET_LOAD_BASIS_DDL = `TEXT CHECK (target_load_basis IN (${TARGET_LOAD_BASES.map((one) => `'${one}'`).join(',')}))`;

/** Safe to repeat. The triggers name the columns they watch, so they are put in again. */
export function migrateV59ToV60(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addMissing(db, 'load_reason_json', LOAD_REASON_DDL);
    addMissing(db, 'target_load_basis', TARGET_LOAD_BASIS_DDL);
    installSyncTriggers(db);
    db.exec('PRAGMA user_version = 60');
  });
}

function addMissing(db: SqlDriver, column: string, ddl: string): void {
  const columns = db.prepare(`PRAGMA table_xinfo('planned_exercises')`).all();
  if (columns.some((one) => (one as { name: string }).name === column)) return;
  db.exec(`ALTER TABLE planned_exercises ADD COLUMN ${column} ${ddl}`);
}
