// v57 -> v58: gear, movements to avoid and attachments on `training_profile` (VW-1300). Additive and
// back-fills nothing: NULL means the question was never asked. It changes no table that sync
// watches, so the sync triggers stay as they are.

import type { SqlDriver } from '../driver.js';
import { inMigrationTransaction } from '../migration-transaction.js';

const COLUMNS = ['gear_json', 'avoid_json', 'attachments_json'] as const;

/** Safe to repeat. A fresh store already has the columns. */
export function migrateV57ToV58(db: Pick<SqlDriver, 'exec' | 'prepare'>): void {
  inMigrationTransaction(db, () => {
    const found = db.prepare('PRAGMA table_xinfo(training_profile)').all() as { name: string }[];
    const names = new Set(found.map(({ name }) => name));
    for (const column of COLUMNS) {
      if (!names.has(column)) db.exec(`ALTER TABLE training_profile ADD COLUMN ${column} TEXT`);
    }
    db.exec('PRAGMA user_version = 58');
  });
}
