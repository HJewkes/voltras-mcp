// The sync engine's rigs, on the real store (VW-1304). A rig is one row, and nothing is worked out
// from it ahead of time: whoever shows a bar's weight reads the rig then.

import { type SqlDriver } from '../../store/driver.js';
import { carriedColumns } from '../document/columns.js';
import { type ApplyOutcome, type OwnedElsewhere, type PulledDocument } from '../engine/ports.js';
import { RIG_COLUMNS, RIG_KIND } from '../rig/columns.js';
import { type RigBody } from '../rig/schema.js';
import { KindSyncStore } from './kind-store.js';
import { withoutMarking } from './sync-state.js';
import { type EffortRows } from './workout-reader.js';

const COLUMNS = carriedColumns(RIG_COLUMNS).map(({ name }) => name as keyof RigBody);

export class RigSyncStore extends KindSyncStore<RigBody> {
  protected readonly kind = RIG_KIND;

  tidyUp(): void {
    // Nothing is kept that depends on a rig.
  }

  protected idsIn(db: SqlDriver): string[] {
    return rigIds(db);
  }

  protected bodyIn(db: SqlDriver, _effort: EffortRows, docId: string): RigBody | null {
    return readRig(db, docId);
  }

  protected applyIn(
    db: SqlDriver,
    _effort: EffortRows,
    pulled: PulledDocument<RigBody>,
  ): ApplyOutcome {
    withoutMarking(db, () => writeRig(db, pulled.docId, pulled.body));
    this.recordApplied(db, pulled);
    return 'applied';
  }

  protected ownersIn(): OwnedElsewhere[] {
    return [];
  }
}

export function rigIds(db: SqlDriver): string[] {
  const rows = db.prepare('SELECT id FROM rigs ORDER BY rowid').all() as { id: string }[];
  return rows.map(({ id }) => id);
}

export function readRig(db: SqlDriver, docId: string): RigBody | null {
  const row = db.prepare(`SELECT ${COLUMNS.join(', ')} FROM rigs WHERE id = ?`).get(docId);
  return row === undefined ? null : ({ ...(row as object) } as RigBody);
}

export function writeRig(db: SqlDriver, docId: string, body: RigBody): void {
  const updates = COLUMNS.map((name) => `${name} = excluded.${name}`);
  db.prepare(
    `INSERT INTO rigs (id, ${COLUMNS.join(', ')}) VALUES (?, ${COLUMNS.map(() => '?').join(', ')})
     ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}`,
  ).run(docId, ...COLUMNS.map((name) => body[name]));
}
