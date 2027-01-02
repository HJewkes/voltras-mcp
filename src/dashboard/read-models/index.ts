// Read-models: pure, I/O-free query projectors for the dashboard data layer.
//
// Each read-model takes plain, already-gathered state and returns a view shape,
// with no HTTP / BLE / store / socket dependency. `server.ts` stays a thin
// adapter that gathers state and calls these. See the dashboard data-layer
// architecture note (§3, "Read-models (query projectors)").

export {
  buildSnapshotView,
  recordWithEffort,
  resolveCompletedSetName,
  resolveActiveExerciseMuscles,
  resolveSessionView,
  REPLAY_UNKNOWN_FIELDS,
  replayedOpenSet,
  replayedRecord,
  toSnapshotBarRig,
  withEffort,
  type SnapshotBarRig,
  type DeviceEntry,
  type RestEffort,
  type SnapshotCompletedSet,
  type SnapshotRest,
  type SnapshotReplay,
  type SnapshotSet,
  type ActiveExerciseMuscles,
  type SnapshotResponse,
  type ExerciseMeta,
  type SnapshotInput,
} from './snapshot.js';

export type { DashboardCatalogEntry } from './catalog-entry.js';

export type { MesocycleView, MesocycleWeek } from './mesocycle.js';

export { composeSessionTitle, type SessionTitleInput } from './session-title.js';

export type {
  SessionSummaryExercise,
  SessionSummaryProgression,
  SessionSummarySet,
  SessionSummaryView,
} from './session-summary-view.js';

export {
  buildPlanTreeView,
  nextOrderIndex,
  type ExerciseNameLookup,
  type NextWorkoutScope,
  type PlanBlockView,
  type PlanExerciseView,
  type PlanProgramSummary,
  type PlanProgramView,
  type PlanTemplateView,
  type PlanTreeRows,
  type PlanTreeView,
  type PlanWeekView,
} from './plan-tree.js';

export {
  buildSessionSummary,
  resolveSummarySessionId,
  type DashboardSessionStore,
} from './session-summary.js';

export {
  buildPlannedExerciseList,
  buildSessionPlanView,
  type ExerciseCatalogLookup,
  type PlannedExerciseView,
  type PrescriptionView,
  type SessionPlanRows,
  type TierView,
} from './session-plan.js';

export {
  buildDerivedPrescriptionView,
  deriveExerciseTargets,
  lastTimeEfforts,
  type DerivableSet,
  type DerivedPrescriptionRows,
  type DerivedTargets,
} from './derived-prescription.js';

export { buildHistoryView, type HistoryRows } from './history.js';

export {
  addDays,
  daysBetween,
  evidenceOf,
  historyTrainingDays,
  type HistoryEvidence,
  type HistoryEvidenceKind,
  type HistorySetRow,
} from './history-rows.js';

export {
  buildHistoryWeeksView,
  LIVE_SEGMENT_RULE,
  type HistorySource,
  type HistoryWeekView,
  type HistoryWeeksInput,
  type HistoryWeeksView,
} from './history-weeks.js';

export {
  blockLength,
  blockSpans,
  BOUNDARY_CHOICES,
  bridgedGapWeeks,
  buildHistoryBlocksView,
  HISTORY_BLOCK_CONSTANTS,
  progressionBlocks,
  restartKind,
  type BlockLength,
  type BoundaryChoice,
  type HistoryBlockSpan,
  type HistoryBlockView,
  type HistoryBlocksInput,
  type HistoryBlocksView,
  type HistoryBoundary,
  type HistoryGapSpan,
  type HistoryRestartRung,
  type RestartKind,
} from './history-blocks.js';

export {
  buildHistoryLiftsView,
  HISTORY_LIFT_CONSTANTS,
  plateauWindows,
  trendRead,
  type HistoryChapter,
  type HistoryLiftChapterView,
  type HistoryLiftPoint,
  type HistoryLiftSlope,
  type HistoryLiftsInput,
  type HistoryLiftsView,
  type HistoryPeriod,
  type HistoryPlateauWindow,
  type HistoryTrendRead,
} from './history-lifts.js';

export {
  buildHistoryMuscleWeeksView,
  HISTORY_MUSCLE_WEEK_CONSTANTS,
  type HistoryMuscleWeek,
  type HistoryMuscleWeekRow,
  type HistoryMuscleWeeksInput,
  type HistoryMuscleWeeksView,
} from './history-muscle-weeks.js';

export {
  historyInputsFromRetroData,
  type RetroData,
  type RetroHistoryInputs,
  type RetroLiftSeries,
} from './history-fixtures.js';

export {
  buildMuscleStrengthView,
  MUSCLE_STRENGTH_CONSTANTS,
  type MuscleStrengthAgreement,
  type MuscleStrengthBestE1rm,
  type MuscleStrengthExerciseInput,
  type MuscleStrengthExerciseRow,
  type MuscleStrengthInput,
  type MuscleStrengthMuscle,
  type MuscleStrengthRecency,
  type MuscleStrengthSetRow,
  type MuscleStrengthSide,
  type MuscleStrengthSideKey,
  type MuscleStrengthTrend,
  type MuscleStrengthView,
} from './muscle-strength.js';

export {
  buildSessionPaceView,
  classifyPace,
  DEFAULT_SET_WORK_SECONDS,
  PACE_ADD_MAX_SETS,
  PACE_TOLERANCE_FLOOR_SECONDS,
  PACE_TOLERANCE_FRACTION,
  suggestPaceAdjustment,
  type CompletedWorkingSet,
  type PaceState,
  type PaceSuggestion,
  type PaceTrimCut,
  type SessionPaceInput,
  type SessionPaceView,
} from './session-pace.js';

export {
  GOAL_PROGRESS_CONSTANTS,
  buildGoalProgressView,
  buildPriorityRollup,
  type GoalActual,
  type GoalActualView,
  type GoalAdvisory,
  type GoalCalibrationEvidence,
  type GoalBodyweightRateView,
  type GoalBodyweightView,
  type GoalCalibrationView,
  type GoalConfounder,
  type GoalDietPhaseView,
  type GoalE1RMContextView,
  type GoalE1RMInput,
  type GoalFatigueContext,
  type GoalMesoWeek,
  type GoalMilestone,
  type GoalPlateauVerdict,
  type GoalPraise,
  type GoalProgressDirection,
  type GoalProgressInput,
  type GoalProgressStatus,
  type GoalProgressView,
  type GoalRecalibrationView,
  type GoalSessionWindowInput,
  type GoalSessionsView,
  type PriorityRollupView,
} from './goal-progress.js';
export {
  type GoalMesoLoadTarget,
  type GoalMesoMilestone,
  type GoalMesoMilestoneState,
  type GoalMesoReading,
  type GoalMesoTarget,
  type GoalMesoValueTarget,
  type GoalReach,
  type GoalWeekOutcome,
  type GoalWeekOutcomeEntry,
} from './goal-milestone.js';

export {
  endOfCalendarWeekIso,
  isEligibleWorkingSet,
  startOfCalendarWeekIso,
  titanMusclesFor,
  type MuscleCatalogLookup,
} from './muscle-set-scope.js';

export {
  buildMusclePlanView,
  type MusclePlanFrequency,
  type MusclePlanMuscleView,
  type MusclePlanRemainingExercise,
  type MusclePlanRows,
  type MusclePlanTemplateRow,
  type MusclePlanView,
} from './muscle-plan.js';

export {
  buildFatigueAxesLookup,
  type FatigueAxesKey,
  type FatigueAxesLookup,
} from './muscle-recovery-fatigue.js';

export {
  buildMuscleRecoveryView,
  type MuscleRecoveryEntryDepression,
  type MuscleRecoveryMuscleView,
  type MuscleRecoveryReason,
  type MuscleRecoveryRows,
  type MuscleRecoveryView,
} from './muscle-recovery.js';

export {
  buildMuscleWeekView,
  classifyWeeklyVolume,
  POPULATION_VOLUME_LANDMARKS,
  type MuscleWeekMuscleView,
  type MuscleWeekRows,
  type MuscleWeekView,
  type VolumeLandmarks,
  type VolumeStatus,
} from './muscle-week.js';
