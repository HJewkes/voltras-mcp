// The sync engine's plans, on the real store (VW-1304). See `kind-store.ts` for what it does like any
// other kind.

import { type SqlDriver } from '../../store/driver.js';
import { type ApplyOutcome, type OwnedElsewhere, type PulledDocument } from '../engine/ports.js';
import { datesIn, hasRoom, type Calendars } from '../plan/calendars.js';
import {
  livePlanKeys,
  PLAN_KIND,
  PLAN_PART_NAMES,
  planRowKey,
  type PlanBody,
} from '../plan/schema.js';
import { programOf } from '../plan/triggers.js';
import { KindSyncStore } from './kind-store.js';
import { planIds, readPlan, readPlanDates } from './plan-reader.js';
import { writePlan } from './plan-writer.js';
import { parkedDocuments, withoutMarking } from './sync-state.js';
import { type EffortRows } from './workout-reader.js';

export class PlanSyncStore extends KindSyncStore<PlanBody> {
  protected readonly kind = PLAN_KIND;

  tidyUp(): void {
    // Workouts that wait for a plan row are joined to it when the workouts tidy up.
  }

  /** The dates of every program here. */
  calendars(): Promise<Calendars> {
    return this.run(calendarsIn);
  }

  /** Adds a program made here, unless it is there already. It is sent like any other change. */
  add(docId: string, body: PlanBody): Promise<void> {
    return this.run((db) => {
      if (readPlanDates(db, docId) === null) writePlan(db, docId, body);
    });
  }

  /** Puts programs away, as an edit made here. `at` is an ISO instant. */
  archive(docIds: readonly string[], at: string): Promise<void> {
    return this.run((db) => {
      const archive = db.prepare(
        'UPDATE training_programs SET archived_at = ? WHERE id = ? AND archived_at IS NULL',
      );
      for (const id of docIds) archive.run(at, id);
    });
  }

  protected idsIn(db: SqlDriver): string[] {
    return planIds(db);
  }

  protected bodyIn(db: SqlDriver, _effort: EffortRows, docId: string): PlanBody | null {
    return readPlan(db, docId);
  }

  protected applyIn(
    db: SqlDriver,
    _effort: EffortRows,
    pulled: PulledDocument<PlanBody>,
  ): ApplyOutcome {
    const { docId, body } = pulled;
    if (this.ownersIn(db, docId, [...livePlanKeys(body)]).length > 0) return 'owned_elsewhere';
    if (!hasRoom(docId, body, calendarsIn(db), waitingIn(db))) return 'overlaps';
    withoutMarking(db, () => writePlan(db, docId, body));
    this.recordApplied(db, pulled);
    return 'applied';
  }

  protected ownersIn(db: SqlDriver, docId: string, ids: readonly string[]): OwnedElsewhere[] {
    return ids.flatMap((key) => {
      const part = PLAN_PART_NAMES.find((name) => key.startsWith(planRowKey(name, '')))!;
      const id = key.slice(planRowKey(part, '').length);
      const row = db.prepare(`SELECT ${programOf(part, '?')} AS docId`).get(id);
      const owner = (row as { docId: string | null }).docId;
      return owner === null || owner === docId ? [] : [{ id: key, docId: owner }];
    });
  }
}

const calendarsIn = (db: SqlDriver): Calendars =>
  new Map(planIds(db).map((id) => [id, readPlanDates(db, id)!]));

/** Plans that arrived and found their dates taken. */
const waitingIn = (db: SqlDriver): Calendars =>
  new Map(
    parkedDocuments(db)
      .filter(({ kind, reason }) => kind === PLAN_KIND && reason === 'overlaps')
      .map(({ docId, question }) => [docId, datesIn(question!.versions[0]!)]),
  );
