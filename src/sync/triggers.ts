// The change triggers of every kind that syncs, for a migration or an import (VW-1304).

import { PLAN_TRIGGERS } from './plan/triggers.js';
import { RIG_TRIGGERS } from './rig/triggers.js';
import { type Trigger, WORKOUT_TRIGGERS } from './workout/triggers.js';

export const SYNC_TRIGGERS: readonly Trigger[] = [
  ...WORKOUT_TRIGGERS,
  ...RIG_TRIGGERS,
  ...PLAN_TRIGGERS,
];

interface SqlRunner {
  exec(sql: string): void;
}

/**
 * For rebuilding a watched table, or for loading a whole store as it was, sync tables included.
 * Install them again afterwards.
 */
export function dropSyncTriggers(db: SqlRunner): void {
  for (const { name } of SYNC_TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
}

/** Puts this build's triggers in place of whatever a store has. Needs the schema 57 tables. */
export function installSyncTriggers(db: SqlRunner): void {
  dropSyncTriggers(db);
  for (const { sql } of SYNC_TRIGGERS) db.exec(sql);
}
