// Pure read-model for the dashboard's active-exercise prescription
// (VW-41/43/46/49).
//
// `buildSessionPlanView` shapes an already-matched planned-exercise row (plus
// its template's full ordered exercise list and a pre-resolved session title)
// into the `PrescriptionView` the live page renders. It performs NO I/O: the
// caller (`server.ts`'s `fetchSessionPlan`) owns the store reads and the
// assignment/template walk, this module owns the output shape — the same
// split `read-models/plan-tree.ts` uses.
//
// Confidentiality: plan metadata and fitness units only — no protocol data (NF-07).

import { resolveTargetTempo } from '../tempo-defaults.js';
import type { LiftUnits } from '../../plan/lift-units.js';
import { eachDumbbell } from '../../plan/planned-scale.js';
import { readPlannedWeight, type PlannedWeightReading } from '../../plan/planned-weight-view.js';
import type { PlanGoalKind, StoredPlannedExercise } from '../../store/types.js';
import type { Tier, TierConfidence, TierSource } from '../../tools/tier-signal.js';

/** Narrow catalog lookup this module needs — name + movement pattern, nothing else. */
export type ExerciseCatalogLookup = {
  getById(id: string): { name?: string; movementPattern?: string } | undefined;
};

/**
 * One entry in the session's ordered planned-exercise list (VW-49). Mirrors the
 * client's `PlannedExerciseView` in `spa/adapter.ts` — the two must stay identical.
 */
export interface PlannedExerciseView {
  /** The catalog exercise id, so a consumer can match a pace suggestion to its row. */
  exerciseId: string;
  /** Display name, or the exercise id when the catalog carries no name. Never invented. */
  name: string;
  /** 0-based position within the workout template. */
  order: number;
  /** Prescribed set count. */
  sets: number;
  repsLow?: number;
  repsHigh?: number;
  weightLbs?: number;
  /** What `weightLbs` counts (VW-1176); absent when it needs no word beside it. */
  weightReading?: PlannedWeightReading;
  /** True for the exercise the live session is currently on. */
  active: boolean;
}

/** The lifter's tier signal as the wall reads it (VW-668). Mirrors `TierView` in `spa/adapter.ts`. */
export interface TierView {
  tier: Tier;
  confidence: TierConfidence;
  source: TierSource;
}

/** Targets for the active exercise: from its attached plan, else from last time (VW-642). */
export interface PrescriptionView {
  /** Where the targets come from: a plan the coach attached, or the lifter's last session of it. */
  source: 'prescribed' | 'derived';
  /**
   * Only on a derived view: when the session it was derived from started, how many local
   * days ago that was, and whether that is a break of 15+ days (VW-908).
   */
  derivedFrom?: { startedAt: string; daysAgo: number; stale: boolean };
  /** Prescribed set count. Always present — `targetSets` is required on a planned exercise. */
  sets: number;
  repsLow?: number;
  repsHigh?: number;
  weightLbs?: number;
  rpe?: number;
  /** Prescribed rest between sets, seconds. Absent when the coach left it unset. */
  restSec?: number;
  /** The row's goal (VW-448 amendment); absent when it states none. Nothing reads it during a set yet. */
  goalKind?: PlanGoalKind;
  /** The velocity-loss goal, percent; only on a `velocity_loss` row. */
  velocityLossPct?: number;
  /** Whether the system learns this row's rest (VW-445). */
  restLearning?: boolean;
  /**
   * Target tempo tuple `[eccentric, pauseBottom, concentric, pauseTop]` (seconds),
   * resolved from the coach override (VW-46) or the exercise default. Absent when
   * neither resolves — the live view then hides the tempo readout (VW-41).
   */
  tempo?: [number, number, number, number];
  /**
   * The session's FULL ordered planned-exercise list (VW-49) from the matched
   * template, so the rail can render `upcoming` rows beyond the active exercise.
   * Present whenever the prescription is; only real planned exercises, never invented.
   */
  exercises?: PlannedExerciseView[];
  /**
   * The session-block title (VW-43), composed from the attached template's name and
   * its block's focus/name, e.g. `"Push A · Hypertrophy"`. Absent when the store can't
   * resolve the full template → week → block chain (each hop optional, never invented).
   */
  title?: string;
  /** The lifter's tier signal (VW-668). Absent when the tier read failed or was not given. */
  tier?: TierView;
}

/** Everything `buildSessionPlanView` needs, already resolved out of the store. */
export interface SessionPlanRows {
  /** The live session's active exercise — what `match` was matched against. */
  activeExerciseId: string;
  /** The planned-exercise row prescribing `activeExerciseId`. */
  match: StoredPlannedExercise;
  /** Every planned exercise in the matched template, unsorted. */
  planned: readonly StoredPlannedExercise[];
  /** How each planned lift uses the units, by exercise id (VW-1176). */
  liftUnits: ReadonlyMap<string, LiftUnits>;
  /** Composed via `composeSessionTitle` from the resolved template → week → block chain. */
  title: string | null;
  /** The tier signal, read by the caller; absent when that read failed. */
  tier?: TierView;
}

/**
 * Shape a matched planned-exercise row into the live page's prescription: target
 * sets/reps/load/RPE/rest, the resolved target tempo (coach override, then exercise
 * default, then none), the full ordered planned-exercise rail, and the session title.
 */
export function buildSessionPlanView(
  rows: SessionPlanRows,
  catalog: ExerciseCatalogLookup | undefined,
): PrescriptionView {
  const { match, planned, activeExerciseId, title } = rows;
  const prescription: PrescriptionView = { source: 'prescribed', sets: match.targetSets };
  if (match.targetRepsLow !== undefined) prescription.repsLow = match.targetRepsLow;
  if (match.targetRepsHigh !== undefined) prescription.repsHigh = match.targetRepsHigh;
  const weightLbs = eachDumbbell(match).targetWeightLbs;
  if (weightLbs !== undefined) prescription.weightLbs = weightLbs;
  if (match.targetRpe !== undefined) prescription.rpe = match.targetRpe;
  if (match.restSec !== undefined) prescription.restSec = match.restSec;
  if (match.goalKind !== undefined) prescription.goalKind = match.goalKind;
  if (match.targetVelocityLossPct !== undefined) {
    prescription.velocityLossPct = match.targetVelocityLossPct;
  }
  if (match.restLearning !== undefined) prescription.restLearning = match.restLearning;
  // Coach-set tempo (VW-46), when the planned exercise carries one, wins over the
  // exercise/movement-pattern default. The movement pattern, when the catalog
  // knows it, widens coverage to the per-pattern fallback; unknown exercise/
  // pattern with no coach tempo → null → tempo stays absent.
  const coachTempo = match.targetTempo;
  const tempo = resolveTargetTempo(
    activeExerciseId,
    coachTempo !== undefined
      ? [coachTempo.ecc, coachTempo.pauseBottom, coachTempo.con, coachTempo.pauseTop]
      : undefined,
    catalog?.getById(activeExerciseId)?.movementPattern,
  );
  if (tempo !== null) prescription.tempo = tempo;
  prescription.exercises = buildPlannedExerciseList(
    planned,
    activeExerciseId,
    catalog,
    rows.liftUnits,
  );
  if (title !== null) prescription.title = title;
  if (rows.tier !== undefined) prescription.tier = rows.tier;
  return prescription;
}

/**
 * The template's planned exercises as an ordered `PlannedExerciseView[]` (VW-49):
 * sorted by `orderIndex`, named from the exercise catalog (falling back to the raw
 * exercise id — a real identifier, never an invented label), with the active exercise
 * flagged. Only real planned rows; an empty template yields an empty list.
 */
export function buildPlannedExerciseList(
  planned: readonly StoredPlannedExercise[],
  activeExerciseId: string,
  catalog: ExerciseCatalogLookup | undefined,
  liftUnits: ReadonlyMap<string, LiftUnits>,
): PlannedExerciseView[] {
  return [...planned]
    .sort((a, b) => a.orderIndex - b.orderIndex)
    .map((p) => {
      const entry: PlannedExerciseView = {
        exerciseId: p.exerciseId,
        name: catalog?.getById(p.exerciseId)?.name ?? p.exerciseId,
        order: p.orderIndex,
        sets: p.targetSets,
        active: p.exerciseId === activeExerciseId,
      };
      if (p.targetRepsLow !== undefined) entry.repsLow = p.targetRepsLow;
      if (p.targetRepsHigh !== undefined) entry.repsHigh = p.targetRepsHigh;
      if (p.targetWeightLbs !== undefined) {
        entry.weightLbs = p.targetWeightLbs;
        // A lift nobody looked up is not one whose number is known.
        const reading = readPlannedWeight(p, liftUnits.get(p.exerciseId) ?? 'unreadable');
        if (reading.counts !== 'plain') entry.weightReading = reading;
      }
      return entry;
    });
}
