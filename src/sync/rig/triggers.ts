// The SQLite triggers that notice a new or changed rig (VW-1304). They work like those of a workout,
// see `../workout/triggers.ts`. A rig is never deleted, so nothing here records a delete.

import { RIG_COLUMNS, RIG_KIND } from './columns.js';

const SYNCED = Object.entries(RIG_COLUMNS).flatMap(([name, rule]) =>
  rule.use === 'synced' ? [name] : [],
);

const trigger = (event: 'INSERT' | 'UPDATE', of = '') => {
  const name = `sync_rig_${event.toLowerCase()}`;
  const sql = `CREATE TRIGGER ${name} AFTER ${event}${of} ON rigs
BEGIN
  INSERT INTO sync_marks (kind, doc_id, changes) VALUES ('${RIG_KIND}', NEW.id, 1)
    ON CONFLICT (kind, doc_id) DO UPDATE SET changes = changes + 1;
END`;
  return { name, sql };
};

/** Every trigger, with the exact text a store holds for it. */
export const RIG_TRIGGERS = [trigger('INSERT'), trigger('UPDATE', ` OF ${SYNCED.join(', ')}`)];
