import type { CompletedSet, PlannedExerciseModel, SessionModel } from './model';

export interface NextPlanned {
  lift: PlannedExerciseModel;
  /** Counted from 1, within that row of the plan. */
  setNumber: number;
  /** False for another set, or another row, of the lift in hand. */
  isNewLift: boolean;
}

interface PlanProgress {
  /** Sets each row still needs, in the plan's order. */
  left: number[];
  /** The row the latest set of the lift in hand counted in, or -1. */
  current: number;
}

/** The server's rule (`workingSetsForPace`): warm-up, probe and technique sets are no progress. */
const advancesPlan = (set: CompletedSet): boolean =>
  set.setPurpose === 'working' && set.repCount > 0;

/** The session's own name for the lift in hand is the one its sets carry. */
const isSetOf = (session: SessionModel, row: PlannedExerciseModel, set: CompletedSet): boolean =>
  set.exerciseName === (row.active ? session.exerciseName : row.name);

/** Every set of the session, counted into the first row of its lift that still needs one. */
function readProgress(session: SessionModel): PlanProgress {
  const rows = session.plannedExercises;
  const left = rows.map((row) => row.plannedSets);
  let current = -1;
  for (const set of session.completedSets.filter(advancesPlan)) {
    const index = rows.findIndex((row, i) => left[i]! > 0 && isSetOf(session, row, set));
    if (index === -1) continue;
    left[index]! -= 1;
    if (rows[index]!.active) current = index;
  }
  return { left, current };
}

/**
 * What the plan has after the sets done so far, or undefined when that is not clear. It is the
 * one place the page reads its position in the plan.
 */
export function nextPlanned(session: SessionModel): NextPlanned | undefined {
  const rows = session.plannedExercises;
  const { left, current } = readProgress(session);
  const isInHand = session.completedSets.at(-1)?.exerciseName === session.exerciseName;
  // Before its first set since a move, the lift in hand is what comes next, or nothing is known.
  const index =
    isInHand && current !== -1
      ? left.findIndex((sets, i) => i >= current && sets > 0)
      : rows.findIndex((row, i) => row.active && left[i]! > 0);
  const lift = rows[index];
  if (lift === undefined) return undefined;
  return { lift, setNumber: lift.plannedSets - left[index]! + 1, isNewLift: !lift.active };
}

/** The next set of a lift with a set count and no row in a plan, as when it copies last time. */
export function nextUnplannedSet(session: SessionModel): number | undefined {
  const { exerciseName, plannedSets, plannedExercises, completedSets } = session;
  if (plannedSets === null || plannedExercises.some((row) => row.active)) return undefined;
  const done = completedSets.filter((s) => advancesPlan(s) && s.exerciseName === exerciseName);
  return done.length < plannedSets ? done.length + 1 : undefined;
}

/**
 * The lift this rest leads away to, when the plan and the Next exercise button both name it. Any
 * doubt means undefined: the load card then stays, and nothing tells the lifter to move on.
 */
export function agreedNewLift(
  session: SessionModel,
  offered: { id: string } | null | undefined,
): PlannedExerciseModel | undefined {
  const next = nextPlanned(session);
  if (next === undefined || !next.isNewLift || offered == null) return undefined;
  return next.lift.exerciseId === offered.id ? next.lift : undefined;
}
