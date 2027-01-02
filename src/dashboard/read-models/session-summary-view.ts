// Wire shape of `GET /api/session-summary/:sessionId` (VW-120).
//
// Type-only, and deliberately free of any store / node import so BOTH sides of
// the boundary can import it: the server builder (`dashboard/session-summary.ts`)
// and the SPA page that renders it. The dashboard's older contracts
// (`PrescriptionView`, `LiveFatigueModel`) are hand-mirrored on each side, and
// optional fields have drifted across that seam with zero tsc signal — one
// shared declaration removes the failure mode entirely.
//
// Confidentiality: fitness units and plan metadata only — no protocol data (NF-07).

import type { FatigueVerdict } from '@voltras/workout-analytics';
import type { LoadDriftFlag } from '../../analytics/load-drift.js';
// Type-only: erased at build, so this stays free of a runtime store dependency
// (see the file banner) — mirrors the store's four-value set-purpose enum, the
// same treatment `dashboard/spa/live-page/model.ts`'s `CompletedSet` gives it.
import type { SetPurpose, StoredSide } from '../../store/types.js';
// Type-only, and itself store/node-free (see its own file banner) — the VW-301
// expected-rep-range shape.
import type { RepsToThresholdRange } from '../../analytics/reps-to-threshold-range.js';

/** The other unit's side of a set on a bar two units share. */
export interface SessionSummaryBarLoad {
  /** Null when the other unit's set, or its load, is not on record. */
  otherUnitLbs: number | null;
  /** Both loads added, at the bar's one count. Null when `otherUnitLbs` is. */
  effort: { weightLbs: number; repCount: number } | null;
}

/** One completed set, as the summary screen lists it. */
export interface SessionSummarySet {
  id: string;
  /** 1-based ordinal within the session. */
  index: number;
  startedAt: string;
  endedAt: string;
  /** One unit's setting, also on a bar two units share. */
  weightLbs: number | null;
  /** Present only on a shared bar, where `weightLbs` is not the whole load. */
  barLoad?: SessionSummaryBarLoad;
  /**
   * Truthful load label for the set, by its own `trainingMode` setting
   * (VMCP-02.74) — `damper 6` / `band` / `iso` for a Damper, Band or
   * Isokinetic set that has no `weightLbs` to fall back on. See
   * `describeLoad` in `state/set-capture.ts`, the one place this is decided.
   */
  loadLabel: string;
  /** Present only when `weightLbs` is one dumbbell of a pair, as the lifter logged it. */
  isPerHand?: true;
  repCount: number;
  /** Why this set was performed — the same enum `CompletedSet.setPurpose` carries (VW-283). */
  setPurpose: SetPurpose;
  /** Peak-to-last concentric velocity loss within the set, %. Null with no velocity telemetry. */
  velocityLossPct: number | null;
  bestRepVelocity: number | null;
  /**
   * Each rep's mean concentric speed in m/s, in order: the numbers `bestRepVelocity` and
   * `velocityLossPct` are read from. Empty when the set has no velocity telemetry (VW-1177).
   */
  repVelocities: number[];
  /**
   * Expected rep range for a velocity-loss-terminated set at this load, from
   * this lifter's own history (VW-301) — never a point estimate, because
   * Jukic et al. 2023 found reps-to-a-fixed-VL-threshold carry 95% limits of
   * agreement of roughly -5.4/+5.5 reps between sessions at the same
   * threshold and load. Null below the module's minimum qualifying history.
   */
  expectedRepRange: RepsToThresholdRange | null;
  /** The limb, when the set is one side of a bilateral pair or otherwise sided. */
  side: StoredSide | null;
  /** Shared by the two sides of one live-paired bilateral effort (VW-951). */
  bilateralGroupId: string | null;
}

/** The `plan.suggest_progression` recommendation, per exercise. */
export interface SessionSummaryProgression {
  /** Load delta in lbs. On a bar two units share, both units together (VW-1176). */
  delta: number;
  /**
   * The next load, by the rules the tool applies (VW-1212): both units together on a shared bar,
   * one unit's on any other lift. Null when none is known.
   */
  nextLoadLbs: number | null;
  /** What each unit is set to for `nextLoadLbs`; null unless two units share a bar. */
  nextPerUnitLbs: number | null;
  reasoning: string;
  basedOnSessionId: string | null;
  /** The planned row the recommendation was scored against. */
  targetSets: number;
  targetRepsLow: number | null;
  targetRepsHigh: number | null;
  /** What the plan sets one unit to, like `topWeightLbs`. Null when that is not known (VW-1186). */
  targetWeightLbs: number | null;
}

/** One working set of the session before, as the "Last:" line reads it (VW-930). */
export interface SessionSummaryPreviousSet {
  weightLbs: number | null;
  /** Same label rule as {@link SessionSummarySet.loadLabel}. */
  loadLabel: string;
  /** Same rule as {@link SessionSummarySet.isPerHand}. */
  isPerHand?: true;
  repCount: number;
  side: StoredSide | null;
  /** `weightLbs` is both units' settings added, for a bar they share (VW-1106). */
  isBarTotal: boolean;
}

export interface SessionSummaryPrevious {
  startedAt: string;
  /** Working sets in the order lifted; never empty. */
  sets: SessionSummaryPreviousSet[];
}

export interface SessionSummaryExercise {
  /** Catalog id, or null for sets that recorded no exercise. */
  exerciseId: string | null;
  /** Catalog name, the raw id when the catalog has no entry, or `'Unattributed'` for null. */
  name: string;
  /** Sets as the lifter did them: a set on two units is one, whichever unit's session this is. */
  setCount: number;
  /** Count from the shared `selectWorkingSets` predicate (VW-283). */
  workingSetCount: number;
  totalReps: number;
  /** Σ weight × reps, both units' work on a pair. Null when no set gives one: a gap, never a 0. */
  volumeLbs: number | null;
  /** Sets with reps and no load, which `volumeLbs` leaves out. */
  unloadedSetCount: number;
  /** Sets `volumeLbs` leaves out because the other unit's row, load or reps are not on record. */
  oneUnitMissingCount: number;
  topWeightLbs: number | null;
  bestRepVelocity: number | null;
  /**
   * Worst within-set velocity loss across the exercise's WORKING sets, %.
   * The verdict below reads the same set this number comes from — see
   * `scoreVerdictSet` in `session-summary.ts` for why one basis, not two.
   */
  maxVelocityLossPct: number | null;
  /** Fatigue verdict of the exercise's WORST working set (by velocity loss). */
  verdict: FatigueVerdict | null;
  /** 1-based session ordinal of the set `verdict`/`maxVelocityLossPct` read. */
  verdictSetIndex: number | null;
  sets: SessionSummarySet[];
  /** Null when the exercise isn't prescribed in the current program. */
  progression: SessionSummaryProgression | null;
  /** Why `progression` is null, when it is. */
  progressionNote: string | null;
  /** The lift was trained on a later day, which sets its next load: this page names none. */
  trainedSince: boolean;
  /**
   * VW-300: set when a WORKING set at this exercise's programmed absolute
   * load implies a %1RM that has drifted materially from the programmed one,
   * per the lifter's own load-velocity profile. Null when nothing is
   * prescribed, no set matched the planned setting for one unit, that setting
   * is not known, or the drift (if any) is under threshold. See `analytics/load-drift.ts`.
   */
  loadDrift: LoadDriftFlag | null;
  /**
   * The most recent comparable training session of this exercise before this one
   * (VW-930), or null when there is none. See `session-previous.ts`.
   */
  previous: SessionSummaryPrevious | null;
}

/** A session's stored check-in, and whether the week-one questions may be asked yet (VW-1131). */
export interface SessionCheckinView {
  /** The latest answer per question code, so a correction replaces what it corrects. */
  answers: Record<string, string>;
  notes: string | null;
  /** False until the lifter has a training day before today: the write withholds those answers. */
  gatedOpen: boolean;
}

export interface SessionSummaryView {
  /** Absent when no check-in applies: a guest's session, or one still open (VW-1131). */
  checkin?: SessionCheckinView;
  session: {
    id: string;
    startedAt: string;
    endedAt: string | null;
    exerciseId: string | null;
    exerciseName: string | null;
  };
  /** One card per exercise the session touched, in first-set order. */
  exercises: SessionSummaryExercise[];
}
