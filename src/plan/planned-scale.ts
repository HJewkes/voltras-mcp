// What a planned weight counts, stamped when the row is written (VW-1176).
//
// A new number on a shared bar is both cables together; on one unit or on separate handles it is
// one unit's setting. While no card says how two units are joined it stays unmarked: a mark made
// then would pass as known once a card did say, and a total could read as each unit's. A number that did not change is not a new statement: re-sending an old row to change
// its reps must not turn "not known" into a fact, nor turn a total into one unit's setting
// because the card has changed since.

import type { KeptReason } from '../store/kept-reason.js';
import type { PlannedWeightScale, StoredPlannedExercise, TargetLoadBasis } from '../store/types.js';
import type { LiftUnits } from './lift-units.js';

type WeightedRow = Pick<
  StoredPlannedExercise,
  'exerciseId' | 'targetWeightLbs' | 'targetWeightScale'
>;

/** `next` with the scale its weight was written at. `previous` is the row it replaces. */
export function stampWeightScale<T extends WeightedRow>(
  next: T,
  previous: WeightedRow | undefined,
  lift: LiftUnits,
): T {
  const { targetWeightScale: _replaced, ...unstamped } = next;
  const scale = writtenScale(next, previous, lift);
  return { ...unstamped, ...(scale === undefined ? {} : { targetWeightScale: scale }) } as T;
}

function writtenScale(
  next: WeightedRow,
  previous: WeightedRow | undefined,
  lift: LiftUnits,
): PlannedWeightScale | undefined {
  if (next.targetWeightLbs === undefined) return undefined;
  if (previous === undefined || previous.targetWeightLbs !== next.targetWeightLbs) {
    return scaleOf(lift);
  }
  if (previous.exerciseId === next.exerciseId) return previous.targetWeightScale;
  // The same number carried to another lift says nothing about that lift. A known total stays
  // marked, because unmarked it would read as each unit's setting off a bar: double the load.
  const stillTotal = previous.targetWeightScale === 'bar_total' && lift !== 'shared_bar';
  return stillTotal ? 'bar_total' : undefined;
}

function scaleOf(lift: LiftUnits): PlannedWeightScale | undefined {
  if (lift === 'shared_bar') return 'bar_total';
  return lift === 'separate' || lift === 'one_unit' ? 'each_unit' : undefined;
}

type ReasonedRow = Pick<
  StoredPlannedExercise,
  'exerciseId' | 'targetWeightLbs' | 'targetLoadBasis' | 'loadReason'
>;

/** Whose number a written weight is, and what it counts when they said so. */
export interface Stated {
  readonly reason: KeptReason;
  readonly basis?: TargetLoadBasis | undefined;
}

/**
 * `next` with why it has its load, and for two dumbbells what its weight counts (VW-1298). The same
 * weight on the same lift is not a new statement, so what `previous` said of it stands.
 */
export function stampLoadReason<T extends ReasonedRow>(
  next: T,
  previous: ReasonedRow | undefined,
  { reason, basis }: Stated,
): T {
  const { loadReason: _reason, targetLoadBasis: _basis, ...unstamped } = next;
  const isSame =
    previous?.exerciseId === next.exerciseId && previous.targetWeightLbs === next.targetWeightLbs;
  // The same number for the pair in place of one dumbbell is another load, so it has a new reason.
  const isRestated = basis !== undefined && basis !== (previous?.targetLoadBasis ?? basis);
  // With no weight there is nothing for anybody to have set.
  const loadReason = isSame && !isRestated ? previous.loadReason : next.targetWeightLbs && reason;
  const targetLoadBasis = basis ?? (isSame ? previous.targetLoadBasis : undefined);
  return {
    ...unstamped,
    ...(loadReason ? { loadReason } : {}),
    ...(targetLoadBasis === undefined ? {} : { targetLoadBasis }),
  } as T;
}

/** A pair's weight as that of one of the two, which is how sets are logged and loads are shown. */
export function eachDumbbell<
  T extends {
    targetWeightLbs?: number | undefined;
    targetLoadBasis?: TargetLoadBasis | undefined;
  },
>(row: T): T {
  if (row.targetLoadBasis !== 'dumbbell_pair' || row.targetWeightLbs === undefined) return row;
  return { ...row, targetWeightLbs: row.targetWeightLbs / 2, targetLoadBasis: 'dumbbell_each' };
}
