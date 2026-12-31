import { activeCompletedSets, type PlannedExerciseModel, type SessionModel } from './model';

export interface NextPlanned {
  lift: PlannedExerciseModel;
  /** Counted from 1, within that row of the plan. */
  setNumber: number;
  /** False for another set, or another row, of the lift in hand. */
  isNewLift: boolean;
}

/**
 * What the plan has after the sets done so far. A lift planned in several rows fills them in the
 * plan's order, so its second row is still the same lift.
 */
export function nextPlanned(session: SessionModel): NextPlanned | undefined {
  const { plannedExercises: rows } = session;
  let left = activeCompletedSets(session).length;
  let current = -1;
  for (const [index, row] of rows.entries()) {
    if (!row.active) continue;
    current = index;
    if (left < row.plannedSets) return { lift: row, setNumber: left + 1, isNewLift: false };
    left -= row.plannedSets;
    if (left === 0) break;
  }
  const lift = current === -1 ? undefined : rows[current + 1];
  return lift && { lift, setNumber: 1, isNewLift: !lift.active };
}

/** The planned lift the rest leads into, once every set of the lift in hand is done. */
export function nextNewLift(session: SessionModel): PlannedExerciseModel | undefined {
  const next = nextPlanned(session);
  return next?.isNewLift === true ? next.lift : undefined;
}
