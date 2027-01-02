// v58 -> v59: the store notes which training programs changed (VW-1304). Only triggers are new. No
// program is marked here: the first sync of plans marks them all.

import { installSyncTriggers } from '../../sync/triggers.js';
import type { SqlDriver } from '../driver.js';
import { inMigrationTransaction } from '../migration-transaction.js';

/** Safe to repeat. */
export function migrateV58ToV59(db: Pick<SqlDriver, 'exec'>): void {
  inMigrationTransaction(db, () => {
    installSyncTriggers(db);
    db.exec('PRAGMA user_version = 59');
  });
}
