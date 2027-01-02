// Pure "last time" targets for one exercise (VW-642, slice S2 of VW-442).
//
// `deriveExerciseTargets` reads one past session's sets of one exercise, already
// scoped to the lifter, and returns the set count, rep range and load that work
// showed. It carries no RPE, rest, intent, tempo or title: last time's numbers
// say nothing about coaching intent, so none is invented. No I/O and no open
// session, so a caller can run it per exercise before any session exists.
//
// Confidentiality: fitness units only, no protocol data (NF-07).

import { classifyBreak, daysBetween } from '../../analytics/re-entry.js';
import { localDate } from '../../analytics/training-days.js';
import type { PlannedWeightReading } from '../../plan/planned-weight-view.js';
import { asBarEfforts, readsAsBarRow } from '../../store/bar-efforts.js';
import type {
  SetPurpose,
  StoredLimb,
  StoredSet,
  StoredSide,
  UnitCoupling,
} from '../../store/types.js';
import type { ExerciseCatalogLookup, PrescriptionView } from './session-plan.js';
import { rowOrLoggedReps } from '../../store/rep-count.js';
import { bodySideOf } from '../../store/body-side.js';

/** The slice of a stored set the derivation reads. */
export interface DerivableSet {
  reps: readonly unknown[];
  loggedReps?: number;
  setPurpose?: SetPurpose;
  side?: StoredSide;
  limb?: StoredLimb;
  weightLbs?: number;
  /** `rigid` on a row that already holds a shared bar's total: {@link lastTimeEfforts}. */
  coupling?: UnitCoupling;
}

/** Targets last time's working sets showed. `repsHigh` is present only for a real range. */
export interface DerivedTargets {
  sets: number;
  repsLow: number;
  repsHigh?: number;
  weightLbs?: number;
  /** Set when `weightLbs` is both cables of a shared bar together (VW-1176). */
  weightReading?: PlannedWeightReading;
}

/**
 * Last time's rows as the lifter did them (VW-1176): a shared bar's two units as one effort at
 * the total. With no whole pair the rows stay, without their load, since one unit's number
 * would read as the bar's.
 */
export function lastTimeEfforts(
  sets: readonly StoredSet[],
  card: UnitCoupling | undefined,
): DerivableSet[] {
  const efforts = asBarEfforts(sets, card).sets;
  if (efforts.some(isWorkingSet)) return efforts;
  return sets.map((set) => {
    if (!readsAsBarRow(set, card)) return set;
    const { weightLbs: _oneUnit, ...rest } = set;
    return rest;
  });
}

/** A working set with at least one rep: the rule the rail and the pace read already use. */
function isWorkingSet(set: DerivableSet): boolean {
  return rowOrLoggedReps(set) > 0 && (set.setPurpose === undefined || set.setPurpose === 'working');
}

/** The largest per-side count, with side-unknown sets as their own group, so "3 per side" is not 6. */
function perSideSetCount(sets: readonly DerivableSet[]): number {
  const counts = new Map<StoredSide | undefined, number>();
  for (const set of sets) {
    const side = bodySideOf(set);
    counts.set(side, (counts.get(side) ?? 0) + 1);
  }
  return Math.max(...counts.values());
}

/**
 * Last time's targets from its working sets, or null when it logged none. A bar's rows must
 * already be merged: a `rigid` row's load is read as the total.
 */
export function deriveExerciseTargets(sets: readonly DerivableSet[]): DerivedTargets | null {
  const working = sets.filter(isWorkingSet);
  if (working.length === 0) return null;
  const repCounts = working.map(rowOrLoggedReps);
  const repsLow = Math.min(...repCounts);
  const repsHigh = Math.max(...repCounts);
  const loaded = working.filter((set) => set.weightLbs !== undefined);
  const loads = loaded.map((set) => set.weightLbs!);
  const isBarTotal = loaded.some((set) => set.coupling === 'rigid');
  return {
    sets: perSideSetCount(working),
    repsLow,
    ...(repsHigh > repsLow && { repsHigh }),
    ...(loads.length > 0 && { weightLbs: Math.max(...loads) }),
    ...(isBarTotal && { weightReading: { counts: 'total' as const } }),
  };
}

/** What `buildDerivedPrescriptionView` wraps: the targets and the session they came from. */
export interface DerivedPrescriptionRows {
  activeExerciseId: string;
  targets: DerivedTargets;
  derivedFromStartedAt: string;
  /** The lifter's local calendar date now, 'YYYY-MM-DD': the day "last time" is aged against. */
  today: string;
}

/** Whole local training days since `startedAt`, and whether that is a break (VW-851 rule 1). */
function ageOfLastTime(startedAt: string, today: string): { daysAgo: number; stale: boolean } {
  const daysAgo = daysBetween(localDate(startedAt), today);
  return { daysAgo, stale: classifyBreak(daysAgo) !== 'none' };
}

/** A labelled `derived` prescription with a one-row rail, so the page finds the rep target. */
export function buildDerivedPrescriptionView(
  rows: DerivedPrescriptionRows,
  catalog: ExerciseCatalogLookup | undefined,
): PrescriptionView {
  const { activeExerciseId, targets } = rows;
  // What the load counts belongs to the row that shows it.
  const { weightReading: _reading, ...prescribed } = targets;
  return {
    source: 'derived',
    derivedFrom: {
      startedAt: rows.derivedFromStartedAt,
      ...ageOfLastTime(rows.derivedFromStartedAt, rows.today),
    },
    ...prescribed,
    exercises: [
      {
        exerciseId: activeExerciseId,
        name: catalog?.getById(activeExerciseId)?.name ?? activeExerciseId,
        order: 0,
        ...targets,
        active: true,
      },
    ],
  };
}
