// SqliteSessionStore — the only built-in implementation of `SessionStore`.
//
// Runs on any `SqlDriver` (`driver.ts`); `open` uses the host's own. Schema is embedded as a
// constant and versioned via `PRAGMA user_version`; mismatched DBs are
// rejected with `SCHEMA_INCOMPATIBLE` (R17, no automatic migration in v1).
// On open, a small write probe (`BEGIN IMMEDIATE` / `COMMIT`) acquires and
// releases a transient write lock so that concurrent processes contesting
// the same `VMCP_DB_PATH` are detected up-front (R8); the resulting error
// surfaces the env-var name and "already in use" hint expected by the
// concurrency note in site/start/launch-options.md.
//
// The `Rep` type from `@voltras/workout-analytics` carries nested `Phase`
// objects with sample arrays, so each rep is persisted as a JSON-serialised
// payload rather than a wide flat row. The `id`/`setId`/`index` columns
// (StoredRep's own additions) remain queryable.
//
// Set persistence is atomic: `putSet` runs a transaction that upserts the
// set row and replaces the entire rep array, so retries (e.g. force-end on
// disconnect followed by an explicit re-end) never leave stale reps behind.

import { UserFacingError } from '../user-facing-error.js';
import { openDriver } from '../host/database.js';
import { randomUUID } from '../host/ids.js';
import { onNextTurn, quietTimer } from '../host/timers.js';
import type { BaselineKey, Rep } from '@voltras/workout-analytics';
import { log } from '../logger.js';
import {
  evaluateFailureCandidate,
  FAILURE_FILTER_VERSION,
  type FailureCandidateContext,
  type FailureCandidateEvaluation,
  type FailureVerdict,
} from './failure-harvest.js';
import { resistanceFamilyOf } from '../analytics/resistance-family.js';
import {
  fitRirVelocityModel,
  RIR_VELOCITY_MODEL_VERSION,
  type RirVelocityFit,
} from '../analytics/rir-velocity.js';
import {
  constantLoadSets,
  referenceOneRepMax,
  toRirVelocityObservations,
  type RirAnchorRow,
} from './rir-velocity-candidates.js';
import { RIR_FOUR_OR_MORE, type ReportedRir, type TrainingIntent } from '../schemas/set.js';
import type { AccountabilityState, ProactiveSend } from '../accountability/types.js';
import { fitOptimalMvt } from '../analytics/optimal-mvt.js';
import { BODY_FAT_SOURCES, isBodyFatSource } from '../analytics/body-fat-sources.js';
import { BUSY_TIMEOUT_MS } from './busy-timeout.js';
import { isThenable, type SqlDriver, type SqlStatement } from './driver.js';
import { inMigrationTransaction } from './migration-transaction.js';
import { migrateV56ToV57 } from './migrations/v57-sync-state.js';
import { migrateV57ToV58 } from './migrations/v58-draft-answers.js';
import { migrateV58ToV59 } from './migrations/v59-plan-sync.js';
import {
  LOAD_REASON_DDL,
  migrateV59ToV60,
  TARGET_LOAD_BASIS_DDL,
} from './migrations/v60-plan-load-reason.js';
import { keptReasonFromJson } from './kept-reason.js';
import { isLeannessBand, LEANNESS_BANDS } from './leanness-band.js';
import {
  BODY_METRIC_DATE_PRECISIONS,
  BODY_METRIC_SOURCES,
  IMPORTED_BODY_METRIC_SOURCES,
  isBodyMetricDatePrecision,
  isBodyMetricSource,
  WEIGHT_MILESTONE_KINDS,
  type WeightMilestoneKind,
} from './body-metric-source.js';
import { readDraftAnswers } from '../profile/draft-answers.js';
import { isReturnClearanceAnswer } from '../profile/return-clearance.js';
import { isRecompMode, RECOMP_MODES } from './diet-phase.js';
import { ASYMMETRY_EQUATION } from '../state/isometric-protocol.js';
import { isSetPurpose, setPurposeOf } from './set-purpose.js';
import { bodySideField, bodySideOf } from './body-side.js';
import {
  isSessionKind,
  sessionKindPredicate,
  type SessionKind,
  type SessionKindFilter,
} from './session-kind.js';
import {
  baselineRowId,
  deriveBaselineState,
  selectSetupAnchors,
  summarizeSets,
  toBaselineRow,
  toMvtObservations,
  type AnchorObservation,
  type AnchorSelection,
  type AnchorSelectionReport,
  type BaselineObservations,
} from './exercise-baselines.js';
import { scheduleProblem } from '../plan/block-calendar.js';
import { defaultGoalKind } from '../plan/goal-kind.js';
import { DEFAULT_LEARNED_REST_CONTEXT } from './learned-rest-context.js';
import {
  BLOCK_SCHEDULE_CHANGED_BY,
  BLOCK_SCHEDULE_KINDS,
  LEARNED_REST_BASE_SOURCES,
  LEARNED_REST_INTENTS,
  LEARNED_REST_STATES,
  LOCAL_USER_ID,
  RIR_AT_LEAST,
  RIR_REPORT_KIND,
  PLAN_GOAL_KINDS,
  UI_ACTION_ACTORS,
  UI_ACTION_STATUSES,
  UI_ACTION_SURFACES,
  type AdvisoryAnswer,
  type AdvisoryAnswerRetire,
  type ListActivityFilter,
  type ClaimUiActionInput,
  type ClaimUiActionOutcome,
  type CompleteUiActionInput,
  type StoredUiAction,
  type UiActionStatus,
  type AppendBlockScheduleInput,
  type BaselineState,
  type BlockScheduleChangedBy,
  type BlockScheduleKind,
  type BlockScheduleSkip,
  type StoredBlockSchedule,
  type DerivedBlockSchedules,
  type ScheduledBlock,
  type CommitmentDay,
  type DeclareCommitmentInput,
  type DeclaredCommitment,
  type DeclareDietPhaseInput,
  type ExerciseSetsFilter,
  type ExerciseSetupFilter,
  type FailureHarvestCounts,
  type RirVelocityRefitCounts,
  type GoalTargetAcceptance,
  type GoalTargetAcceptOutcome,
  type GoalTargetOfferClaim,
  type GoalTargetSelector,
  type ListAdvisoryDecisionsFilter,
  type ListBodyMetricsFilter,
  type ListGoalTargetsOptions,
  type JsonObject,
  type ListPrioritiesOptions,
  type MarkExerciseChapterInput,
  type PutAdvisoryDecisionInput,
  type AdvisoryDerivation,
  type AdvisoryDerived,
  type PutBodyMetricInput,
  type SessionCountFilter,
  type SessionDateSpan,
  type SessionReviewKindFilter,
  type SessionReviewRow,
  type SessionKindWrite,
  type ImportWeeksInput,
  type ImportWeeksResult,
  type SessionListFilter,
  type SessionPatch,
  type SessionStore,
  type SetCountFilter,
  type SetHead,
  type SetHeadsFilter,
  type SetupCard,
  type SetupCardAnchor,
  type StoredIdleRep,
  type IsometricHistoryFilter,
  type IsometricMeasurementHistory,
  type StoredIsometricMeasurement,
  type StoredIsometricSideMeasurement,
  type StoredIsometricTrial,
  type PlanImportCounts,
  type PlanImportExercise,
  type PlanImportResult,
  type PlanImportTemplate,
  type PlanGoalKind,
  type StoredPlannedExercise,
  isTargetLoadBasis,
  PLANNED_WEIGHT_SCALES,
  type PlannedWeightScale,
  type StoredTargetTempo,
  type StoredAdvisoryDecision,
  type StoredAdvisoryResponse,
  type StoredBodyMetric,
  type StoredCommitment,
  type StoredDietPhase,
  type StoredWeightMilestone,
  type NewWeightMilestone,
  type StoredExerciseBaseline,
  type StoredExerciseChapter,
  type StoredExerciseSetup,
  type StoredFailureAnchor,
  type StoredGoalBandBasis,
  type StoredGoalInfoLevel,
  type StoredGoalMetric,
  type StoredGoalTarget,
  type StoredGoalTargetAcceptedBy,
  type StoredGoalTargetOutcome,
  type StoredPriority,
  type StoredPriorityKind,
  type StoredPriorityLevel,
  type StoredProgramAssignment,
  type StoredRep,
  type StoredPreSessionCarbs,
  type StoredRirVelocityModel,
  type StoredSelfReport,
  type StoredSession,
  type StoredRig,
  type StoredSet,
  type StoredSide,
  type StoredLimb,
  type UnitCoupling,
  type StoredTrainingBlock,
  type EffortTolerance,
  type StoredInjury,
  type StoredTrainingProfile,
  type StoredTrainingProgram,
  type StoredTrainingWeek,
  type StoredWorkoutTemplate,
  SESSION_CLOSERS,
  type SessionCloser,
  isLoadBasis,
  LOGGED_DAY_SESSION_NAME,
  type LoggedDayRange,
  type LoggedSetRemoval,
  type WorkingLoad,
  type StoredLoadRecord,
} from './types.js';

export const SCHEMA_VERSION = 60;

// `LOCAL_USER_ID` moved to `types.ts` (VMCP-01.72b, N12) so the tool layer
// can import the constant from the persistence CONTRACT rather than this
// implementation file; re-exported here for existing call sites.
export { LOCAL_USER_ID };

/**
 * Page size `listIdleReps` falls back to when the caller names none. Idle reps
 * accrue at telemetry pace during long rests, so an unbounded default would
 * hand a caller an unbounded result set; matching `listSessions`, the bound is
 * explicit rather than absent.
 */
const IDLE_REP_LIST_DEFAULT_LIMIT = 100;

/**
 * The coach's protocol position for one user (VW-286). One row per user: this
 * is a CURRENT-STATE record, not a log. The two JSON columns hold the send
 * history the cadence ceilings are counted against — `ghost_sends_json` is the
 * current ghost episode only (any inbound reply clears it), and
 * `last_proactive_sends_json` is the recent proactive sends the rolling 7-day
 * ceiling reads.
 *
 * Shared with `migrateV19ToV20` so the fresh-DB shape and the migrated shape
 * cannot drift apart.
 */
const ACCOUNTABILITY_STATE_DDL = `
  CREATE TABLE IF NOT EXISTS accountability_state (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    state TEXT NOT NULL,
    entered_at TEXT NOT NULL,
    consecutive_misses INTEGER NOT NULL DEFAULT 0,
    ghost_sends_json TEXT,
    last_inbound_at TEXT,
    last_proactive_sends_json TEXT,
    holding_until TEXT
  );
`;

/**
 * One fitted RIR-velocity curve per lifter per exercise (VW-298, v24).
 *
 * COMPOSITE PRIMARY KEY, not a generated `id`. Neither column is nullable, so
 * the pair is a real identity and `ON CONFLICT(user_id, exercise_id)` fires —
 * unlike `exercise_baselines`, whose UNIQUE constraint includes nullable
 * columns and therefore needed a separate synthetic key.
 *
 * `model_json` holds the whole fitted model rather than one column per
 * coefficient, because the FORM of the model is part of what is stored: a
 * later version with a different parameterisation must be readable beside this
 * one, and `version` inside the JSON says which rules produced it.
 *
 * Shared with `migrateV23ToV24` so the fresh-DB shape and the migrated shape
 * cannot drift apart.
 */
const RIR_VELOCITY_MODELS_DDL = `
  CREATE TABLE IF NOT EXISTS rir_velocity_models (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exercise_id TEXT NOT NULL,
    model_json TEXT NOT NULL,
    fitted_at TEXT NOT NULL,
    sample_size INTEGER NOT NULL,
    fit_quality REAL,
    PRIMARY KEY (user_id, exercise_id)
  );
`;

/**
 * What the human declared they want (VW-349, v27). One row per priority per
 * block; `training_profile.goal` keeps their sentence verbatim and is untouched.
 *
 * `mesos_held` lives here rather than being counted on read because the count
 * is over BLOCK BOUNDARIES the lifter crossed while holding this declaration,
 * and a boundary leaves no row of its own to count.
 *
 * Shared with `migrateV26ToV27` so the fresh-DB shape and the migrated shape
 * cannot drift apart.
 */
const PRIORITIES_DDL = `
  CREATE TABLE IF NOT EXISTS priorities (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    block_id TEXT REFERENCES training_blocks(id) ON DELETE SET NULL,
    horizon_weeks INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('muscle','lift')),
    ref TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('specialize','maintain','deprioritize')),
    declared_at TEXT NOT NULL,
    retired_at TEXT,
    mesos_held INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_priorities_user ON priorities(user_id, declared_at);
`;

/**
 * The coach's derived band for one metric of one priority (VW-349, v27).
 *
 * `ON DELETE CASCADE` off `priorities` is the LAST RESORT, not the normal
 * path: retiring a priority MARKS its targets (see `retirePriority`), and the
 * cascade only fires if a priority row is ever genuinely deleted, so an orphan
 * target — a band with nothing to explain why it was set — cannot exist.
 *
 * `committed_value` and `stretch_value` carry no CHECK relating them: the
 * committed edge is the CONSERVATIVE one, not the smaller number, so for a
 * fat-loss bodyweight goal it is numerically the greater of the two.
 *
 * `diet_phase_at_derivation` is free TEXT on purpose — recomposition is coming
 * as a fourth phase, and a CHECK here would reject a phase `diet_phases`
 * already accepts.
 *
 * Shared with `migrateV26ToV27` so the fresh-DB shape and the migrated shape
 * cannot drift apart.
 */
const GOAL_TARGETS_DDL = `
  CREATE TABLE IF NOT EXISTS goal_targets (
    id TEXT PRIMARY KEY,
    priority_id TEXT NOT NULL REFERENCES priorities(id) ON DELETE CASCADE,
    metric TEXT NOT NULL CHECK (metric IN (
      'top_load_at_reps','reps_at_load','e1rm_trend','sessions_28d',
      'bodyweight','composite_strength'
    )),
    exercise_id TEXT,
    anchor_reps INTEGER,
    -- v31 (VW-399): the fixed load a reps_at_load target is counted at; NULL elsewhere.
    anchor_load REAL,
    -- v33 (VW-473): the block this target was set for; NULL on older and unbound targets.
    block_id TEXT REFERENCES training_blocks(id) ON DELETE SET NULL,
    start_value REAL NOT NULL,
    start_measured_at TEXT NOT NULL,
    band_low_pct_per_week REAL NOT NULL,
    band_high_pct_per_week REAL NOT NULL,
    committed_value REAL NOT NULL,
    stretch_value REAL NOT NULL,
    basis TEXT NOT NULL CHECK (basis IN ('execution_ramp','rp_ramp','own_slope')),
    info_level TEXT NOT NULL CHECK (info_level IN ('cold','ramp','own')),
    tier_used TEXT NOT NULL,
    tier_provisional INTEGER NOT NULL DEFAULT 0,
    diet_phase_at_derivation TEXT NOT NULL,
    -- NULL means proposed but not yet accepted, which is the only state in
    -- which committed_value and stretch_value may still move.
    accepted_by TEXT CHECK (accepted_by IS NULL OR accepted_by IN ('coach-default','user')),
    acknowledged_stretch INTEGER NOT NULL DEFAULT 0,
    derived_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    retired_at TEXT,
    outcome TEXT CHECK (outcome IS NULL OR outcome IN ('met','missed','abandoned')),
    new_chapter_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_goal_targets_priority
    ON goal_targets(priority_id, derived_at);
`;

/**
 * Where one exercise's comparable history restarts (VW-361, v29). The same
 * event-row shape as `diet_phases` and `disruption_windows`: user-declared,
 * `started_at` / `ended_at` / `declared_at` / `reason`, retroactively
 * correctable, and additive — no set, rep or baseline is touched by a row here.
 *
 * `retired_at` rather than a DELETE, because the declaration itself is history:
 * a lifter who decides the reform did not happen should be able to see that
 * they once said it did.
 *
 * `ended_at` HAS NO READER ON PURPOSE. The deliberate exception to the
 * "no DDL without a reader" rule the `disruption_windows` precedent warns
 * about: RP's reform is a cycle, and the column is here for the consumer that
 * eventually wants the window rather than a migration later.
 *
 * NO INDEX. One row per declared reform per exercise is a table of dozens over
 * a training lifetime, and the only read is a `user_id`/`exercise_id` scan for
 * the latest live row. An index would also have to survive `SCHEMA_SQL`
 * running BEFORE `applyMigrations` on every open.
 *
 * Shared with `migrateV28ToV29` so the fresh-DB shape and the migrated shape
 * cannot drift apart.
 */
const EXERCISE_CHAPTERS_DDL = `
  CREATE TABLE IF NOT EXISTS exercise_chapters (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exercise_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    declared_at TEXT NOT NULL,
    reason TEXT,
    retired_at TEXT
  );
`;

/**
 * v33 (VW-473): `block_schedules`, the dated history of each block's calendar (VW-447 model C).
 *
 * APPEND-ONLY. Every row is a complete snapshot, never a delta; the live schedule is the
 * block's highest `seq`. The trigger refuses any UPDATE, and the block FK is RESTRICT, so a
 * block with schedule history cannot be deleted until a tool decides what that should mean.
 * UNIQUE (block_id, seq) is both the race guard and the index the live-row read uses.
 *
 * Shared with `migrateV32ToV33` so the fresh-DB shape and the migrated shape cannot drift.
 */
const BLOCK_SCHEDULES_DDL = `
  CREATE TABLE IF NOT EXISTS block_schedules (
    id TEXT PRIMARY KEY,
    block_id TEXT NOT NULL REFERENCES training_blocks(id) ON DELETE RESTRICT,
    seq INTEGER NOT NULL CHECK (seq >= 1),
    starts_on TEXT CHECK (starts_on IS NULL OR starts_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    weeks_count INTEGER NOT NULL CHECK (weeks_count >= 1),
    skips_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(skips_json)),
    kind TEXT NOT NULL CHECK (kind IN (${sqlList(BLOCK_SCHEDULE_KINDS)})),
    reason TEXT,
    changed_by TEXT NOT NULL CHECK (changed_by IN (${sqlList(BLOCK_SCHEDULE_CHANGED_BY)})),
    declared_at TEXT NOT NULL,
    CHECK ((kind = 'cleared') = (starts_on IS NULL)),
    UNIQUE (block_id, seq)
  );
  CREATE TRIGGER IF NOT EXISTS block_schedules_append_only
    BEFORE UPDATE ON block_schedules
    BEGIN SELECT RAISE(ABORT, 'block_schedules is append-only: write a new row'); END;
`;

/**
 * v36 (VW-502): one row per action submitted through the dashboard's action
 * layer.
 *
 * `action_id` is the client's own UUID and the PRIMARY KEY, which is the whole
 * idempotency mechanism: two racing submits of the same id collide on the
 * insert, so exactly one of them runs the handler.
 *
 * A row is CLAIMED as `pending` and COMPLETED to `ok` or `error`. The trigger
 * allows exactly that one transition and refuses every other update, and a
 * second trigger refuses deletes: an audit trail that can be edited after the
 * fact is not one. A row left `pending` is a run that died between its
 * handler and its completion; nothing rewrites it, because `error` would
 * assert an outcome nobody knows.
 *
 * v39 (VW-521) adds `device_id`: which display sent the row, when the client named one.
 * Nullable with no back-fill, because no earlier row knows. Free text validated in code
 * (`ui-action-device-id.ts`), a LABEL exactly as `surface` is, and pinned by the
 * completion trigger so a device id cannot be rewritten after the fact.
 */
/**
 * Which display sent what, without scanning the trail (VW-521).
 *
 * NOT in `SCHEMA_SQL`, and neither is the trigger below: both name `device_id`, and
 * `SCHEMA_SQL` runs BEFORE the migrations on every open, when a pre-v39 file has no such
 * column. The v39 step owns them instead and runs on a fresh store too, which is where a
 * fresh store gets them. Same placement as `COMMITMENT_REVISION_INDEX_SQL`.
 */
/**
 * One link per session and plan target (VW-536): `putProgramAssignmentIfAbsent` checks before
 * it inserts, and these refuse any other writer that does not. A link names one target and
 * leaves the other column NULL, and NULLs never collide in a unique index.
 *
 * NOT in `SCHEMA_SQL`: that runs BEFORE the migrations, so on a file already holding a
 * duplicate it would fail with SQLite's bare constraint error instead of the count the v41
 * step reports. The step owns them, and runs on a fresh store too.
 */
const ASSIGNMENT_UNIQUE_INDEX_SQL = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_program_assignments_session_template_unique
    ON program_assignments(session_id, workout_template_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_program_assignments_session_planned_unique
    ON program_assignments(session_id, planned_exercise_id);`;

const UI_ACTION_DEVICE_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_ui_actions_device
    ON ui_actions(device_id, created_at DESC);`;

/**
 * The v39 shape of the trigger, frozen: the v39 step runs it against a table that has no
 * `reason`, `summary_json` or `session_id` yet, and the v42 step replaces it. The one legal
 * update: `pending` -> `ok` or `error`, with every column that records WHO
 * submitted and WHAT they submitted held fixed.
 *
 * The v39 step DROPS and recreates it rather than relying on `IF NOT EXISTS`: a store
 * migrated from v36 already carries the v36 trigger, which would otherwise survive and
 * leave `device_id` the one column an out-of-band UPDATE could rewrite.
 */
const UI_ACTIONS_COMPLETE_ONCE_V39_TRIGGER_SQL = `
  CREATE TRIGGER IF NOT EXISTS ui_actions_complete_once
    BEFORE UPDATE ON ui_actions
    WHEN NOT (
      OLD.result_status = 'pending'
      AND NEW.result_status IN ('ok','error')
      AND NEW.action_id = OLD.action_id
      AND NEW.action_name = OLD.action_name
      AND NEW.actor = OLD.actor
      AND NEW.surface = OLD.surface
      AND NEW.device_id IS OLD.device_id
      AND NEW.input_hash = OLD.input_hash
      AND NEW.created_at = OLD.created_at
    )
    BEGIN SELECT RAISE(ABORT, 'ui_actions rows complete once: pending -> ok or error'); END;`;

/**
 * The one legal update: `pending` -> `ok` or `error`, with every column that records WHO
 * submitted and WHAT they submitted held fixed.
 *
 * The v39 step DROPS and recreates it rather than relying on `IF NOT EXISTS`: a store
 * migrated from v36 already carries the v36 trigger, which would otherwise survive and
 * leave `device_id` the one column an out-of-band UPDATE could rewrite. The v42 step does the
 * same to hold `reason`, `summary_json` and `session_id` fixed, and the v43 step to hold the
 * hidden `rowid` fixed: an `UPDATE OR REPLACE` that moves a row onto another row's rowid
 * deletes that row without firing `ui_actions_no_delete` (VW-903).
 */
const UI_ACTIONS_COMPLETE_ONCE_TRIGGER_SQL = `
  CREATE TRIGGER IF NOT EXISTS ui_actions_complete_once
    BEFORE UPDATE ON ui_actions
    WHEN NOT (
      OLD.result_status = 'pending'
      AND NEW.result_status IN ('ok','error')
      AND NEW.rowid = OLD.rowid
      AND NEW.action_id = OLD.action_id
      AND NEW.action_name = OLD.action_name
      AND NEW.actor = OLD.actor
      AND NEW.surface = OLD.surface
      AND NEW.device_id IS OLD.device_id
      AND NEW.reason IS OLD.reason
      AND NEW.summary_json IS OLD.summary_json
      AND NEW.session_id IS OLD.session_id
      AND NEW.input_hash = OLD.input_hash
      AND NEW.created_at = OLD.created_at
    )
    BEGIN SELECT RAISE(ABORT, 'ui_actions rows complete once: pending -> ok or error'); END;`;

/** Owned by the v42 step, not `SCHEMA_SQL`: it names `session_id`, absent from a v41 table. */
const UI_ACTION_SESSION_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_ui_actions_session
    ON ui_actions(session_id, created_at DESC);`;

/**
 * The insert half of the audit trail's no-delete guarantee (VW-903). `REPLACE INTO` and
 * `INSERT OR REPLACE` remove a conflicting row without firing `ui_actions_no_delete`, because
 * SQLite runs no DELETE trigger for a REPLACE unless `recursive_triggers` is on, and a pragma on
 * this process's connection would not cover any other connection. A BEFORE INSERT trigger fires
 * before the conflict is resolved, so it refuses any insert whose id is already taken, however
 * it resolves conflicts. That includes `ON CONFLICT DO NOTHING`, so `claimUiAction` reads first.
 *
 * The table has a second unique key, the hidden `rowid`, and an insert that names one can
 * REPLACE the row holding it, so the trigger checks that too. In a BEFORE INSERT trigger an
 * auto-assigned rowid reads as -1, which is why -1 is skipped; the AFTER INSERT trigger keeps
 * every rowid at 1 or above, so no row can sit at -1 for a named one to replace.
 *
 * Owned by the v43 step, not `SCHEMA_SQL`: an older binary claims with `DO NOTHING`, and the
 * version bump is what keeps one from opening a store whose trigger would refuse its replays.
 */
const UI_ACTIONS_NO_REPLACE_TRIGGER_SQL = `
  CREATE TRIGGER IF NOT EXISTS ui_actions_no_replace
    BEFORE INSERT ON ui_actions
    WHEN EXISTS (
      SELECT 1 FROM ui_actions
       WHERE action_id = NEW.action_id OR (NEW.rowid <> -1 AND rowid = NEW.rowid)
    )
    BEGIN SELECT RAISE(ABORT, 'ui_actions is an audit trail: rows are never replaced'); END;
  CREATE TRIGGER IF NOT EXISTS ui_actions_positive_rowid
    AFTER INSERT ON ui_actions
    WHEN NEW.rowid < 1
    BEGIN SELECT RAISE(ABORT, 'ui_actions is an audit trail: rows are never replaced'); END;`;

/**
 * The activity feed's keyset order (VW-910). `listActivity` sorts on `created_at DESC, action_id
 * DESC` and pages from a cursor over the same pair; with only `idx_ui_actions_created` the
 * tiebreak forced a temp B-tree over every matching row, about 0.4 s a page at 1.5M rows. Owned
 * by the v44 step so the index exists on a migrated and a fresh store alike.
 */
const UI_ACTIONS_ACTIVITY_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_ui_actions_activity
    ON ui_actions(created_at DESC, action_id DESC);`;

const uiActionsTableSql = (name: string): string => `
  CREATE TABLE IF NOT EXISTS ${name} (
    action_id TEXT PRIMARY KEY,
    action_name TEXT NOT NULL,
    actor TEXT NOT NULL CHECK (actor IN (${sqlList(UI_ACTION_ACTORS)})),
    surface TEXT NOT NULL CHECK (surface IN (${sqlList(UI_ACTION_SURFACES)})),
    device_id TEXT,
    flow_id TEXT,
    flow_step TEXT,
    reason TEXT,
    summary_json TEXT,
    session_id TEXT,
    input_hash TEXT NOT NULL,
    result_status TEXT NOT NULL CHECK (result_status IN (${sqlList(UI_ACTION_STATUSES)})),
    result_code TEXT,
    result_json TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT
  );`;

const UI_ACTIONS_DDL = `${uiActionsTableSql('ui_actions')}
  CREATE INDEX IF NOT EXISTS idx_ui_actions_created
    ON ui_actions(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ui_actions_flow
    ON ui_actions(flow_id, created_at DESC);
  CREATE TRIGGER IF NOT EXISTS ui_actions_no_delete
    BEFORE DELETE ON ui_actions
    BEGIN SELECT RAISE(ABORT, 'ui_actions is an audit trail: rows are never deleted'); END;
`;

/** One row per revision of one week, so a correction can never overwrite what it corrects. */
const COMMITMENT_REVISION_INDEX_SQL = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_commitments_user_week_revision
    ON commitments(user_id, effective_from, revision);`;

/**
 * `effective_to` is the one derived column and the one exception: it is re-derived from the
 * user's other rows, so an UPDATE of it carries no lifter-authored content.
 */
const COMMITMENTS_APPEND_ONLY_TRIGGER_SQL = `
  CREATE TRIGGER IF NOT EXISTS commitments_append_only
    BEFORE UPDATE OF id, user_id, effective_from, sessions_per_week, days_json,
                     declared_at, lifter_if_then, lifter_wording, revision
    ON commitments
    BEGIN SELECT RAISE(ABORT, 'commitments is append-only: write the next revision'); END;`;

/**
 * v37 (VW-505): the lifter's own weekly commitment — which days, the named fallback for each,
 * the if-then sentence and the commitment in the lifter's own words.
 *
 * APPEND-ONLY PER REVISION, the same way `block_schedules` keeps complete snapshots: a
 * correction for a week already committed to inserts a new row at `revision` + 1 and the
 * superseded wording stays readable. Reads take the greatest revision of the week. The trigger
 * refuses every UPDATE except `effective_to`, which is re-derived across the user's rows after
 * each insert so the timeline holds whatever order weeks arrive in.
 *
 * `sessions_per_week` is `days.length`, a denormalisation of the day list and NOT a second
 * target: how many sessions a week is the attendance goal target's to state (VW-498).
 *
 * The delete guard rides here, so a fresh store and a migrated one get it from the same
 * statement. The index and the update trigger name `revision` and cannot: a pre-migration
 * table still lacks that column, and `migrateV36ToV37` installs those two instead.
 */
const COMMITMENTS_DDL = `
  -- Adherence means adherence TO A COMMITMENT. Without one it degrades to an
  -- observed-regularity proxy that is wrong in both directions.
  CREATE TABLE IF NOT EXISTS commitments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    effective_from TEXT NOT NULL,
    effective_to TEXT,
    sessions_per_week INTEGER NOT NULL,
    days_json TEXT,
    declared_at TEXT NOT NULL,
    lifter_if_then TEXT,
    lifter_wording TEXT,
    revision INTEGER NOT NULL DEFAULT 1
  );
  -- An append-only record a DELETE can empty is not one: without this, every superseded
  -- revision the UPDATE trigger protects is one statement away from gone. Nothing in this
  -- repo deletes a commitment or a user; the FK's ON DELETE CASCADE would abort here rather
  -- than discard the lifter's own words, which is the outcome to want if a purge is ever
  -- written. Same stance as ui_actions_no_delete (VW-502).
  CREATE TRIGGER IF NOT EXISTS commitments_no_delete
    BEFORE DELETE ON commitments
    BEGIN SELECT RAISE(ABORT, 'commitments is append-only: rows are never deleted'); END;
`;

/**
 * The goal-kind column's shape, shared by `SCHEMA_SQL` and the v38 step so a fresh store
 * and a migrated one carry the same CHECK. NULL is a stated answer — the row names no goal.
 */
const PLANNED_GOAL_KIND_DDL = `TEXT CHECK (goal_kind IS NULL OR goal_kind IN (${sqlList(
  PLAN_GOAL_KINDS,
)}))`;

/**
 * The two v40 JSON columns on `sets`, shared by `SCHEMA_SQL` and the v40 step so a fresh
 * store and a migrated one carry the same CHECK. NULL is the ordinary case: nothing filled it.
 */
const SET_EFFORT_CONTEXT_DDL = `TEXT CHECK (effort_context_json IS NULL OR json_valid(effort_context_json))`;
const SET_CUE_RECORD_DDL = `TEXT CHECK (cue_record_json IS NULL OR json_valid(cue_record_json))`;
const SET_CAPTURE_DDL = `TEXT CHECK (capture IN ('logged'))`;
const SET_LOGGED_REPS_DDL = `INTEGER CHECK (logged_reps >= 0)`;
const SET_STATED_RIR_DDL = `INTEGER CHECK (stated_rir >= 0)`;
const SET_LOAD_BASIS_DDL = `TEXT CHECK (load_basis IN ('bar_and_plates','dumbbell_each','machine_plates','stack'))`;
const SET_PURPOSE_STATED_DDL = 'INTEGER CHECK (purpose_stated = 1)';
const SET_LIMB_DDL = `TEXT CHECK (limb IN ('left','right','both'))`;
const COUPLING_DDL = `TEXT CHECK (coupling IN ('rigid','independent'))`;
/**
 * v55 (VW-1107): the rig a card names and a set was done on. Unknown is NULL. No FK: rigs are
 * never deleted, and `exercise.confirm_setup` refuses an id `rigs` does not hold.
 */
const RIG_ID_DDL = 'TEXT';
/**
 * v56 (VW-1176): what `target_weight_lbs` counts. `bar_total` is both cables of a shared bar
 * together, without the bar's own weight; `each_unit` is one unit's setting. NULL is not known,
 * and an unknown weight on a shared bar never yields a load.
 */
const TARGET_WEIGHT_SCALE_DDL = `TEXT CHECK (target_weight_scale IN (${sqlList(PLANNED_WEIGHT_SCALES)}))`;

/**
 * v55 (VW-1107): `rigs`, a bar and its fittings and what they add to the load. An unweighed
 * rig holds no number at all: a mass, its method and when it was found come together, and
 * friction and uncertainty only with a mass. Shared by `SCHEMA_SQL` and `migrateV54ToV55`.
 */
const RIGS_DDL = `
  CREATE TABLE IF NOT EXISTS rigs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    moving_mass_lbs REAL,
    friction_lbs REAL,
    uncertainty_lbs REAL CHECK (uncertainty_lbs >= 0),
    method TEXT CHECK (method IN ('bar_lift_test','stated','maker')),
    measured_at TEXT,
    created_at TEXT NOT NULL,
    CHECK ((moving_mass_lbs IS NULL) = (method IS NULL)),
    CHECK ((moving_mass_lbs IS NULL) = (measured_at IS NULL)),
    CHECK (moving_mass_lbs IS NOT NULL OR (friction_lbs IS NULL AND uncertainty_lbs IS NULL))
  );
`;

/**
 * v49 (VW-1009): where each `body_metrics` reading came from. Shared by `SCHEMA_SQL` and the
 * v49 migration so a fresh store and a migrated one carry the same CHECKs. Every row written
 * before v49 was hand-logged, so the source defaults to `manual` and `day_only` to 0.
 */
const BODY_METRIC_SOURCE_DDL = `TEXT NOT NULL DEFAULT 'manual' CHECK (source IN (${sqlList(BODY_METRIC_SOURCES)}))`;
const BODY_METRIC_BATCH_DDL = 'TEXT REFERENCES import_batches(id) ON DELETE SET NULL';
const BODY_METRIC_DAY_ONLY_DDL = 'INTEGER NOT NULL DEFAULT 0 CHECK (day_only IN (0,1))';
/** v54 (VW-1101): every row before v54 has an exact day, so the default is `day`. */
const BODY_METRIC_DATE_PRECISION_DDL = `TEXT NOT NULL DEFAULT 'day' CHECK (date_precision IN (${sqlList(BODY_METRIC_DATE_PRECISIONS)}))`;

const importBatchesTableSql = (name: string): string => `
  -- v49 (VW-1009): one row per import run. The rows it wrote carry its id, so an undo can
  -- remove exactly them and stamp undone_at; the batch row itself is kept as the record.
  CREATE TABLE IF NOT EXISTS ${name} (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN (${sqlList(IMPORTED_BODY_METRIC_SOURCES)})),
    file_sha256 TEXT,
    created_at TEXT NOT NULL,
    counts_json TEXT NOT NULL CHECK (json_valid(counts_json)),
    undone_at TEXT
  );
`;
const IMPORT_BATCHES_DDL = importBatchesTableSql('import_batches');

/** Shared by SCHEMA_SQL and the v54 rebuild, so a fresh store and a migrated one match. */
const bodyMetricsTableSql = (name: string): string => `
  CREATE TABLE IF NOT EXISTS ${name} (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recorded_at TEXT NOT NULL,
    bodyweight_lbs REAL,
    height_in REAL,
    notes TEXT,
    leanness_band TEXT
      CHECK (leanness_band IS NULL OR
             leanness_band IN ('high','moderate','lean','very-lean')),
    waist_in REAL,
    body_fat_pct REAL,
    body_fat_source TEXT
      CHECK (body_fat_source IS NULL OR
             body_fat_source IN ('mri','ct','dexa','bodpod','hydrostatic_measured_rv',
                                 'hydrostatic_predicted_rv','mf_bia','consumer_bia',
                                 'skinfold_7site','skinfold_3_4_site','navy_tape',
                                 'scan_3d','ultrasound','other')),
    measurement_protocol TEXT,
    -- v49 (VW-1009): where the reading came from. The unique index over
    -- (user_id, recorded_at, source) is created by the v49 migration. source_ref
    -- is the source's own key for the reading, batch_id the import that wrote it,
    -- and day_only is 1 when the source gave a date but no time.
    -- v54 (VW-1101): date_precision is month when the source knew only the month.
    source ${BODY_METRIC_SOURCE_DDL},
    source_ref TEXT,
    batch_id ${BODY_METRIC_BATCH_DDL},
    day_only ${BODY_METRIC_DAY_ONLY_DDL},
    date_precision ${BODY_METRIC_DATE_PRECISION_DDL}
  );
`;

const WEIGHT_MILESTONES_DDL = `
  -- v49 (VW-1009): the lifter's own weight milestones. The values are personal, so they
  -- live here and never in code. window_days and min_readings apply to held_below only.
  CREATE TABLE IF NOT EXISTS weight_milestones (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN (${sqlList(WEIGHT_MILESTONE_KINDS)})),
    value_lbs REAL NOT NULL CHECK (value_lbs > 0),
    window_days INTEGER CHECK (window_days IS NULL OR window_days > 0),
    min_readings INTEGER CHECK (min_readings IS NULL OR min_readings > 0),
    starts_on TEXT NOT NULL,
    declared_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_weight_milestones_user ON weight_milestones(user_id, starts_on);
`;

/**
 * v38 (VW-445 s.3.2): one learned rest per lifter, exercise, intent and superset context.
 *
 * The key is four parts because each one changes the quantity: the signal and the target
 * differ by intent, and rest inside a superset is elapsed time containing another
 * exercise's work. Version 1 writes `straight` only; the column carries `interleaved` from
 * the start so a later rule needs no migration and cannot pollute straight-set values.
 * Slot is NOT part of the key — one lifter has one value per exercise whichever side
 * recorded the set.
 *
 * `context` carries NO enumerated CHECK on purpose (OWNER, VW-525): each resistance family
 * will later learn its own rest and the family goes in this column. Widening a CHECK is a
 * migration; widening a code-side validator is not. `learned-rest-context.ts` holds the
 * vocabulary and the predicate every write path into this table must ask first — the schema
 * cannot answer it, so nothing here may be read as though it did.
 *
 * `base_source`, `plan_base_sec`, `policy_version` and `history_json` together answer "why
 * is this number what it is" without reading a single set.
 *
 * Nothing reads or writes this table yet. It lands with the columns so the store step is
 * one migration rather than two.
 */
const LEARNED_REST_DDL = `
  CREATE TABLE IF NOT EXISTS learned_rest (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exercise_id TEXT NOT NULL,
    intent TEXT NOT NULL CHECK (intent IN (${sqlList(LEARNED_REST_INTENTS)})),
    context TEXT NOT NULL DEFAULT '${DEFAULT_LEARNED_REST_CONTEXT}',
    value_sec INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN (${sqlList(LEARNED_REST_STATES)})),
    base_sec INTEGER NOT NULL,
    base_source TEXT NOT NULL CHECK (base_source IN (${sqlList(LEARNED_REST_BASE_SOURCES)})),
    plan_base_sec INTEGER,
    run_started_on TEXT NOT NULL,
    last_evaluated_on TEXT,
    last_step_on TEXT,
    days_evaluated INTEGER NOT NULL DEFAULT 0,
    informative_pairs INTEGER NOT NULL DEFAULT 0,
    history_json TEXT NOT NULL CHECK (json_valid(history_json)),
    policy_version TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, exercise_id, intent, context)
  );
`;

const SCHEMA_SQL = `
  -- ── Identity (v6) ────────────────────────────────────────────────────
  -- Declared before everything that references it. SQLite resolves foreign
  -- keys at DML time rather than DDL time, so the order is for readers.

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    display_name TEXT,
    created_at TEXT NOT NULL,
    -- Exactly one row carries is_default=1: the implicit local user every
    -- pre-v6 row is attributed to. Seeded by seedLocalUser.
    is_default INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    exercise_id TEXT,
    exercise_name TEXT,
    notes TEXT,
    -- v6 additions. sessions is an FK parent (program_assignments cascades
    -- off it), so it takes ADD COLUMN only and is never rebuilt.
    user_id TEXT REFERENCES users(id),
    bilateral_group_id TEXT,
    source TEXT NOT NULL DEFAULT 'local',
    -- The exercise→muscle map lives in the WA catalog, outside this DB. Without
    -- the catalog version a re-classification silently rewrites every
    -- historical per-muscle rollup and old charts stop reproducing.
    catalog_version TEXT,
    -- Denormalized from diet_phases, stamped at write. The table is the
    -- source of truth and is retroactively correctable; this column is what
    -- filters cheaply.
    diet_phase TEXT,
    -- v14 (VW-169): the session's default lifter label. NULL = the owner.
    lifter TEXT,
    -- v25 (VW-307): optional self-reported pre-session carb context, set at
    -- session.start or corrected via session.checkin. NULL = never reported,
    -- never defaulted. No index: nothing filters or sorts by it.
    pre_session_carbs_level TEXT,
    pre_session_carbs_hours_since_meal REAL,
    -- v35 (VW-489): test or training. NULL = never reviewed, and unreviewed is
    -- excluded from every lifter-facing read. See store/session-kind.ts for why
    -- there is no stored cut-over instant.
    kind TEXT CHECK (kind IN ('training','test')),
    -- v45 (VW-919): what ended the session. NULL = open, or no closer recorded.
    -- No CHECK: sessions is never rebuilt, so a CHECK could never grow a closer.
    closed_by TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_started_at ON sessions(started_at);
  -- NOTE: indexes over v6-only columns are NOT declared here. SCHEMA_SQL runs
  -- before applyMigrations, so on an existing DB the CREATE TABLE above is a
  -- no-op and the v6 columns do not exist yet — an index naming one fails the
  -- whole open. They are created in migrateV6ToV7, after the ALTERs.

  -- ── sets (rebuilt in v7 — see migrateV6ToV7) ─────────────────────────
  -- Conventions for every v6 column:
  --   * timestamps are ISO-8601 TEXT, matching v1.
  --   * every *_version column is TEXT <component>@<semver>.
  --   * NULLABLE unless a default is genuinely correct. A gap is detectable
  --     downstream; a silent default is not — which is the whole reason
  --     training_mode and weight_lbs stopped being NOT NULL here.

  -- No comma in a comment above the last column: DROP COLUMN cuts at the nearest one.
  CREATE TABLE IF NOT EXISTS sets (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    -- Denormalised from the parent session, deliberately: every per-user
    -- analytics query filters sets directly and would otherwise join.
    user_id TEXT REFERENCES users(id),
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    partial INTEGER NOT NULL,
    partial_reason TEXT,

    -- v6: the two silent defaults are gone. 'Unknown' and 0 were sentinels
    -- that read as measurements — a rendered "0 lb" could be a missing
    -- snapshot or a real unloaded set, and nothing downstream could tell.
    training_mode TEXT,
    weight_lbs REAL,

    -- Structure. Set-level exercise identity is what makes per-exercise
    -- analysis possible at all; the session-level column stays as a hint.
    exercise_id TEXT,
    set_purpose TEXT NOT NULL DEFAULT 'working'
      CHECK (set_purpose IN ('working','warmup','probe','technique')),
    -- Generated, never written: is_warmup and set_purpose cannot drift because
    -- there is only one stored value. Reads keep working unchanged.
    is_warmup INTEGER GENERATED ALWAYS AS (set_purpose = 'warmup') VIRTUAL,
    -- Physical configuration (bench height, attachment, stance), INFERRED by
    -- ROM clustering. Distinct from the settings context below, which is
    -- readable device config. Conflating the two breaks like-vs-like matching.
    setup_id TEXT REFERENCES exercise_setups(id) ON DELETE SET NULL,
    set_index_in_session INTEGER,

    -- Identity triple (v5, retained verbatim). device_id = ground truth and
    -- the ONLY join key; side = what per-side analytics reads, resolved at
    -- write time; slot = diagnostic only, a position at a moment in time.
    -- See migrateV4ToV5 and StoredSet in types.ts.
    device_id TEXT,
    side TEXT CHECK (side IN ('left','right')),
    slot TEXT,
    bilateral_group_id TEXT,
    -- 'live' = the two sides were paired as they happened. 'inferred' exists
    -- only so a heuristically-paired row could be rendered differently from an
    -- observed one; no inference backfill is run (see migrateV6ToV7).
    group_source TEXT CHECK (group_source IN ('live','inferred')),

    -- Device settings context: an OBSERVATION of readable device config.
    -- Individually queryable, and hashed for like-vs-like matching. A chains
    -- set and a constant-load set are indistinguishable without this.
    chains_lbs REAL,
    damper_level INTEGER,
    eccentric_pct REAL,
    -- A WEIGHT IN POUNDS, NOT A FLAG. v7 modelled this as INTEGER 0/1; the
    -- device takes setInverseChains(lbs) over 0-100. Retyped in v8→v9 while
    -- the column was still empty. Mechanically the opposite of chains_lbs:
    -- inverse chains shed resistance through the concentric and add it
    -- through the eccentric, so two sets differing only in which one is set
    -- are NOT like-for-like.
    inverse_chains_lbs REAL,
    assist_mode TEXT,
    settings_json TEXT,
    -- 'v1:<hash>' over the whole context. The version prefix is load-bearing:
    -- without it, adding a tenth settings dimension makes old hashes match new
    -- ones wrongly and the mismatch is undetectable.
    settings_hash TEXT,

    -- Firmware ground truth. firmware_rep_count is canonical for COUNTING and
    -- is written verbatim — never max()'d against the derived array length.
    firmware_rep_count INTEGER,
    firmware_peak_force_lbs REAL,
    firmware_peak_power REAL,
    firmware_time_to_peak_ms INTEGER,
    -- The duration field on the set-summary frame. NAMED FOR ITS PROVENANCE,
    -- not its meaning, because the meaning is not settled: the SDK types it as
    -- "duration of the final rep", and the archived captures refute that — the
    -- value scales with rep count (an 11-rep set reports ~11 s while its final
    -- rep took ~1.4 s). It is a SET-level quantity, most consistent with
    -- cumulative concentric time / time-under-tension, but the cross-mode fit
    -- ranges 0.45–1.24× against BLE-timestamped spans, which is not tight
    -- enough to name it TUT. Renamed from firmware_rep_duration_ms in v8
    -- while still empty; do NOT read it as wall-clock set duration or as a
    -- per-rep figure until one instrumented set pins the semantics.
    firmware_summary_duration_ms INTEGER,
    firmware_reps_json TEXT,

    -- Capture provenance. Both of these are markers rather than fixes: they
    -- record what scale and what resolution a row was captured at, so a later
    -- conversion or rate change splits the corpus cleanly instead of blending
    -- two incompatible populations into one untellable mix.
    sample_rate_hz REAL,
    position_units TEXT CHECK (position_units IN ('device_native','meters')),
    velocity_units TEXT CHECK (velocity_units IN ('device_native','meters_per_second')),
    derive_version TEXT,

    -- How the set came to exist (v13 / VW-180). NULL is an explicit
    -- set.start; 'guided_load' and 'idle_rep' name the two server paths that
    -- open a set on the lifter's behalf. upgraded marks one of those that a
    -- later set.start claimed, which is what makes its is_warmup /
    -- exercise_id stated intent rather than inference.
    auto_created_by TEXT CHECK (auto_created_by IN ('guided_load','idle_rep')),
    upgraded INTEGER,

    -- Who performed the set (v14 / VW-169). A short free-text label, NULL for
    -- the owner. Not an identity: user_id stays 'local' on a guest's set, and
    -- every owner-scoped read filters lifter IS NULL.
    lifter TEXT,

    -- Context.
    battery_pct INTEGER,
    -- ACHIEVED rest before this set, not prescribed rest.
    rest_before_sec REAL,
    -- VOLTRA_ADAPTER=mock writes into the same store as real hardware. Without
    -- this marker any corpus fit silently ingests synthetic rows.
    source TEXT NOT NULL DEFAULT 'local'
      CHECK (source IN ('local','imported','mock')),

    -- Denormalised from the session (v35 / VW-489), exactly as lifter is:
    -- the set-level reads behind baselines and the RIR fit filter here rather
    -- than joining back to the sessions table. NULL = never reviewed.
    kind TEXT CHECK (kind IN ('training','test')),

    -- v40 (VW-539): the effort context pinned at set start and the cue record
    -- written at set end. NULL = not recorded. Every pre-v40 set reads NULL.
    effort_context_json ${SET_EFFORT_CONTEXT_DDL},
    cue_record_json ${SET_CUE_RECORD_DDL},

    -- v48 (VW-1038): a set the lifter logged with no device. NULL capture = recorded by a
    -- device. logged_reps is the count the lifter stated, stated_rir the reps in reserve
    -- they stated, load_basis what weight_lbs measures (a dumbbell load is per hand).
    capture ${SET_CAPTURE_DDL},
    logged_reps ${SET_LOGGED_REPS_DDL},
    stated_rir ${SET_STATED_RIR_DDL},
    load_basis ${SET_LOAD_BASIS_DDL},

    -- v51 (VW-1053): 1 when a caller stated set_purpose and NULL when it is the default.
    -- A stated working set is listed in the report even below the top load.
    purpose_stated ${SET_PURPOSE_STATED_DDL},

    -- v52 (VW-1055): the arm or leg that did the set, when a caller stated it; both means
    -- both limbs together on one unit. NULL means not stated; per-side reads then fall back
    -- to side, the side of the unit.
    limb ${SET_LIMB_DDL},

    -- v53 (VW-1097): how a two-unit set's units were joined, frozen at close: rigid on one
    -- bar or handle, independent on their own handles. NULL means not recorded.
    coupling ${COUPLING_DDL},

    -- v55 (VW-1107): the rig the set was done on, frozen at close from the card. The rig row
    -- holds the weight, so re-measuring it restates this set. NULL means unknown, never 0.
    rig_id ${RIG_ID_DDL}
  );
  CREATE INDEX IF NOT EXISTS idx_sets_session_id ON sets(session_id, started_at);
  -- The four v7 sets indexes are created by the rebuild in migrateV6ToV7, for
  -- the same ordering reason noted on sessions above.

  CREATE TABLE IF NOT EXISTS reps (
    id TEXT PRIMARY KEY,
    set_id TEXT NOT NULL,
    rep_index INTEGER NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_reps_set_id ON reps(set_id, rep_index);

  -- v3: block-periodization workout planning. Six tables modelling a
  -- program → block → week → workout-template → planned-exercise tree,
  -- plus a program_assignments join that links completed sessions back
  -- to the prescribed exercise. ON DELETE CASCADE walks the planning
  -- tree; ON DELETE SET NULL on assignments preserves session history
  -- when a plan row is removed.

  CREATE TABLE IF NOT EXISTS training_programs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    created_at TEXT NOT NULL,
    archived_at TEXT
  );

  CREATE TABLE IF NOT EXISTS training_blocks (
    id TEXT PRIMARY KEY,
    program_id TEXT NOT NULL REFERENCES training_programs(id) ON DELETE CASCADE,
    order_index INTEGER NOT NULL,
    name TEXT NOT NULL,
    focus TEXT,
    weeks_count INTEGER NOT NULL,
    notes TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_training_blocks_program
    ON training_blocks(program_id, order_index);

  CREATE TABLE IF NOT EXISTS training_weeks (
    id TEXT PRIMARY KEY,
    block_id TEXT NOT NULL REFERENCES training_blocks(id) ON DELETE CASCADE,
    order_index INTEGER NOT NULL,
    name TEXT,
    -- v6. PRESCRIBED phase — what the plan says this week is. The observed
    -- counterpart lives in diet_phases; the two are different claims and
    -- collapsing them loses the ability to compare plan against reality.
    phase_type TEXT,
    is_deload INTEGER NOT NULL DEFAULT 0,
    -- Mesocycle week index. order_index is position within the block, which
    -- is not the same thing once a block is edited.
    week_index INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_training_weeks_block
    ON training_weeks(block_id, order_index);

  CREATE TABLE IF NOT EXISTS workout_templates (
    id TEXT PRIMARY KEY,
    week_id TEXT NOT NULL REFERENCES training_weeks(id) ON DELETE CASCADE,
    day_label TEXT,
    name TEXT NOT NULL,
    notes TEXT,
    order_index INTEGER NOT NULL DEFAULT 0,
    -- v14. Stable key from whatever system authored the row (tc:workout:<id>
    -- for a TrueCoach import). NULL for anything created locally, and SQLite
    -- treats NULLs as distinct in a UNIQUE index, so the uniqueness constraint
    -- costs locally-authored rows nothing. The index lives in migrateV13ToV14.
    external_id TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_workout_templates_week
    ON workout_templates(week_id, order_index);

  CREATE TABLE IF NOT EXISTS planned_exercises (
    id TEXT PRIMARY KEY,
    workout_template_id TEXT NOT NULL REFERENCES workout_templates(id) ON DELETE CASCADE,
    exercise_id TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    target_sets INTEGER NOT NULL,
    target_reps_low INTEGER,
    target_reps_high INTEGER,
    target_weight_lbs REAL,
    target_rpe REAL,
    rest_sec INTEGER,
    notes TEXT,
    -- v6. The canonical tempo 4-tuple is [ecc, pauseBottom, con, pauseTop] and
    -- the ordering is a known footgun that has already been shipped wrong once.
    -- Store it as a NAMED OBJECT, never a bare array:
    --   {"ecc":3,"pause_bottom":1,"con":1,"pause_top":0}
    -- A named object cannot be silently mis-ordered by a consumer; a tuple can.
    target_tempo_json TEXT,
    target_rom_m REAL,
    target_rir REAL,
    -- v18. Why this exercise is programmed: strength | hypertrophy | power.
    -- Feeds the velocity-loss stop threshold (VW-266). NULL where the coach
    -- did not say, which is a gap, never an implied 'strength'.
    training_intent TEXT,
    -- v38 (VW-448 amendment). What the row states as its goal. NULL means it
    -- states none, which is an answer: nothing infers a goal from an intent.
    -- The other effort fields become the stated kind's guards.
    goal_kind ${PLANNED_GOAL_KIND_DDL},
    -- v38. The velocity-loss goal, 1 to 95. Only meaningful under
    -- goal_kind = 'velocity_loss'; the validator that enforces that is the
    -- plan tools' (VW-448 task B), never a CHECK here.
    target_velocity_loss_pct REAL,
    -- v38 (VW-445). Whether the system probes and learns this row's rest.
    -- With rest_sec: that number is the base the staircase starts from.
    -- Without it: the learned value replaces today's population default.
    -- Off with no rest_sec falls back at READ time, by the owner's ruling —
    -- there is deliberately no CHECK pairing the two columns.
    rest_learning INTEGER NOT NULL DEFAULT 1,
    -- v14. tc:item:<id> for a TrueCoach import; see workout_templates above.
    external_id TEXT,
    -- v56 (VW-1176). What target_weight_lbs counts; NULL means not known.
    target_weight_scale ${TARGET_WEIGHT_SCALE_DDL},
    -- v60 (VW-1298). Why the row has its load, as a code and its data; NULL means not known.
    load_reason_json ${LOAD_REASON_DDL},
    -- v60. For two dumbbells, what target_weight_lbs counts; NULL means not known.
    target_load_basis ${TARGET_LOAD_BASIS_DDL}
  );
  CREATE INDEX IF NOT EXISTS idx_planned_exercises_template
    ON planned_exercises(workout_template_id, order_index);

  CREATE TABLE IF NOT EXISTS program_assignments (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    planned_exercise_id TEXT REFERENCES planned_exercises(id) ON DELETE SET NULL,
    workout_template_id TEXT REFERENCES workout_templates(id) ON DELETE SET NULL,
    assigned_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_program_assignments_session
    ON program_assignments(session_id);
  CREATE INDEX IF NOT EXISTS idx_program_assignments_planned
    ON program_assignments(planned_exercise_id);
  CREATE INDEX IF NOT EXISTS idx_program_assignments_template
    ON program_assignments(workout_template_id);
  -- v41 (VW-536): one link per (session, template) and per (session, planned exercise),
  -- created by the v41 step: see ASSIGNMENT_UNIQUE_INDEX_SQL.

  -- v6 (VMCP-04.11): isometric assessments. One isometric_measurements row
  -- per run of isometric.measure_imbalance, with one isometric_trials row per
  -- trial per limb. Per-trial numbers are the durable record; every side- and
  -- pair-level statistic (mean plateau of the best 2, CV, inferred working
  -- weight, asymmetry %, the flagged/meaningful thresholds) is recomputed on
  -- read. analysis_version versions the trial-analysis algorithm that
  -- produced the stored numbers.
  --
  -- device_id lives on the TRIAL row and is the join key; side is the limb as
  -- declared for the run; slot is diagnostic only (see the v5 note on sets).
  --
  -- v21 (VW-280): user_id / exercise_id / session_id say WHO was tested, on
  -- WHAT, and during which session. Without them every test on the rig fell
  -- into one series. All three are nullable and none carries a REFERENCES
  -- clause: user_id holds the session's lifter LABEL when a guest was working
  -- (see sessions.lifter), which has no users row, and a pre-v21 row has no
  -- key at all. Callers exclude the unkeyed rows rather than guessing.
  -- The (user_id, exercise_id, measured_at) index is created in
  -- migrateV20ToV21, not here — it names columns a pre-v21 table lacks at the
  -- moment this SQL runs.
  --
  -- v22 (VW-295): asymmetry_equation names the equation a row's asymmetry
  -- percentage was computed under, fixed per test type (see
  -- asymmetryEquationFor). Nullable and additive, same posture as the v21
  -- keys: a measure_max row computes no comparison at all, and a pre-v22
  -- row never named one. A read that pools across rows excludes one whose
  -- equation is SET and differs from the current one.

  CREATE TABLE IF NOT EXISTS isometric_measurements (
    id TEXT PRIMARY KEY,
    measured_at TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    first_side_tested TEXT,
    duration_ms INTEGER NOT NULL,
    trials_requested INTEGER NOT NULL,
    rest_ms INTEGER NOT NULL,
    between_sides_rest_ms INTEGER,
    user_id TEXT,
    exercise_id TEXT,
    session_id TEXT,
    asymmetry_equation TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_isometric_measurements_measured_at
    ON isometric_measurements(measured_at);

  CREATE TABLE IF NOT EXISTS isometric_trials (
    id TEXT PRIMARY KEY,
    measurement_id TEXT NOT NULL
      REFERENCES isometric_measurements(id) ON DELETE CASCADE,
    device_id TEXT,
    side TEXT,
    slot TEXT,
    trial_index INTEGER NOT NULL,
    peak_force_lbs REAL NOT NULL,
    plateau_force_lbs REAL NOT NULL,
    plateau_start_ms INTEGER NOT NULL,
    plateau_end_ms INTEGER NOT NULL,
    valid INTEGER NOT NULL,
    invalid_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_isometric_trials_measurement
    ON isometric_trials(measurement_id, side, trial_index);
  CREATE INDEX IF NOT EXISTS idx_isometric_trials_device
    ON isometric_trials(device_id);
  -- ═══════════════════════════════════════════════════════════════════════
  -- v6: identity, capture and state.
  --
  -- Every table below is created with no writer in this release. That is
  -- deliberate and it is what makes v6 cheap: an empty column costs nothing,
  -- whereas a column added later is a second migration against data that has
  -- meanwhile accumulated. The expensive thing is not the DDL, it is doing
  -- the DDL twice.
  -- ═══════════════════════════════════════════════════════════════════════

  CREATE TABLE IF NOT EXISTS training_profile (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    declared_tier TEXT,
    declared_at TEXT,
    years_training REAL,
    history_consistent INTEGER,
    ever_plateaued INTEGER,
    reported_sets_per_muscle REAL,
    goal TEXT,
    goal_set_at TEXT,
    days_available INTEGER,
    days_reliable INTEGER,
    onboarded_at TEXT,
    -- v16 (VMCP-06.04): the three things RP keeps distinct and intake used to
    -- collapse into one goal string — where the lifter is now, how hard they
    -- are willing to be pushed, and where they want to end up.
    current_baseline TEXT,
    effort_tolerance TEXT,
    target TEXT,
    -- v17 (VW-148): the two session-0 answers intake had nowhere to put — the
    -- injury/limitation list (B42) and the named program the reported set
    -- count came from (B36). injuries_json is a JSON array; the whole list is
    -- replaced on write, because a merge cannot express a removal.
    injuries_json TEXT,
    named_program_history TEXT,
    -- v34: how many months the lifter's most recent break from consistent
    -- training lasted, self-reported; NULL means never asked.
    last_break_months REAL,
    -- v46 (VW-976): the latest answer to the return clearance question, one
    -- of three words, and the local date it was given. No column holds what
    -- a limit is.
    return_clearance TEXT,
    return_clearance_on TEXT,
    -- v47 (VW-1003): how many months the break the lifter is coming back from
    -- right now lasted, self-reported; NULL means not returning from one.
    return_break_months REAL,
    -- v58 (VW-1300): what a block draft asks. Each is NULL until it was
    -- answered: an avoid_json of [] means asked, nothing to avoid, and a key
    -- missing from attachments_json means that one was never asked.
    gear_json TEXT,
    avoid_json TEXT,
    attachments_json TEXT,
    -- Per-field {field: 'user'|'llm'|'default'}: which answers the user
    -- actually gave and which we assumed on their behalf.
    provenance_json TEXT,
    updated_at TEXT NOT NULL
  );

  -- Migrates ~/.voltras/slot-bindings.json into the DB. A JSON file cannot
  -- express per-user bindings, and two people sharing a wall have two
  -- different notions of "left".
  CREATE TABLE IF NOT EXISTS device_bindings (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    side TEXT NOT NULL CHECK (side IN ('left','right')),
    bound_at TEXT NOT NULL,
    last_seen TEXT,
    PRIMARY KEY (user_id, device_id)
  );

  -- Physical setup, INFERRED from ROM clustering rather than declared.
  -- setup_anchor/mount_hole/cable_length_setting_json/mode (v19, VW-275) are
  -- the DECLARED setup card, written only by exercise.confirm_setup, same as
  -- label/confirmed_at. setup_anchor is named for the mount landmark, not the
  -- unrelated failure-anchor concept in exercise_baselines below.
  -- units/unit_slot (v50, VW-1054) are the card's unit count and, for one
  -- unit, its slot. NULL units means the count was never stated.
  CREATE TABLE IF NOT EXISTS exercise_setups (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exercise_id TEXT NOT NULL,
    label TEXT,
    detected_at TEXT NOT NULL,
    confirmed_at TEXT,
    cluster_version TEXT,
    retired_at TEXT,
    setup_anchor TEXT CHECK (setup_anchor IN ('low','mid','chest','high')),
    mount_hole INTEGER,
    cable_length_setting_json TEXT,
    mode TEXT,
    units INTEGER CHECK (units IN (1, 2)),
    unit_slot TEXT CHECK (unit_slot IN ('left', 'right')),
    coupling ${COUPLING_DDL},
    rig_id ${RIG_ID_DDL}
  );
  CREATE INDEX IF NOT EXISTS idx_exercise_setups_user_exercise
    ON exercise_setups(user_id, exercise_id);

  -- STATE, plus ONE fitted value. Median ROM, tempo mean and decay slope are
  -- still computed from stored reps rather than cached, because a value
  -- persisted from a formula that later changes becomes a silent lie.
  -- optimal_mvt (v23, VW-299) is the exception and carries its own audit with
  -- it: the error it achieved, the sample it was measured over, and the
  -- observed V1RM it replaced, all rewritten by the same recalc that writes
  -- the state. A fit is a search over the whole history, not a formula over
  -- one set, which is why it is stored at all.
  CREATE TABLE IF NOT EXISTS exercise_baselines (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exercise_id TEXT NOT NULL,
    setup_id TEXT REFERENCES exercise_setups(id) ON DELETE SET NULL,
    side TEXT CHECK (side IN ('left','right')),
    state TEXT NOT NULL
      CHECK (state IN ('COLD','SHAPE_ONLY','PROVISIONAL','CALIBRATED','STALE')),
    confidence REAL,
    -- DISTINCT sessions, not sets: promotion requires observations separated
    -- in time, not repeated within one bout.
    observed_sessions INTEGER NOT NULL DEFAULT 0,
    anchor_count INTEGER NOT NULL DEFAULT 0,
    anchor_spread REAL,
    -- When the most recent counting anchor landed (v12). Count alone cannot
    -- distinguish three anchors from last spring from three from last week.
    last_anchor_at TEXT,
    first_observed_at TEXT,
    updated_at TEXT NOT NULL,
    invalidated_at TEXT,
    invalidation_reason TEXT,
    algorithm_version TEXT NOT NULL,
    -- v23 (VW-299): the error-minimising MVT and its audit. NULL throughout
    -- when the history cannot support a fit.
    optimal_mvt REAL,
    optimal_mvt_error_pct REAL,
    optimal_mvt_sample_size INTEGER,
    optimal_mvt_observed_v1rm REAL,
    UNIQUE (user_id, exercise_id, setup_id, side)
  );

  -- Stores the label's INPUTS, not only its verdict, so a changed filter can
  -- re-derive past verdicts instead of stranding them.
  CREATE TABLE IF NOT EXISTS failure_anchors (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    set_id TEXT REFERENCES sets(id) ON DELETE SET NULL,
    exercise_id TEXT NOT NULL,
    setup_id TEXT REFERENCES exercise_setups(id) ON DELETE SET NULL,
    side TEXT CHECK (side IN ('left','right')),
    -- v14 (VW-169): the lifter label of the set this verdict is about. NULL =
    -- the owner, and selectAnchors reads owner anchors only.
    lifter TEXT,
    observed_at TEXT NOT NULL,
    -- 'harvested' = observed in ordinary training; 'prescribed' = deliberately
    -- taken to failure. Named to avoid colliding with set_purpose='probe',
    -- which is a different risk class entirely.
    source TEXT NOT NULL CHECK (source IN ('harvested','prescribed')),
    terminal_velocity_mps REAL,
    load_lbs REAL,
    rep_count INTEGER,
    -- Set index and session position are recorded so the selection bias in
    -- harvested anchors can be corrected for later.
    set_index_in_session INTEGER,
    session_position_sec REAL,
    filter_inputs_json TEXT NOT NULL,
    filter_verdict TEXT NOT NULL,
    filter_version TEXT NOT NULL,
    self_reported_rir REAL
  );
  CREATE INDEX IF NOT EXISTS idx_failure_anchors_key
    ON failure_anchors(user_id, exercise_id, setup_id, side, observed_at);
  -- One verdict per (set, filter version) — the identity putFailureAnchor
  -- upserts on (v12). Re-evaluating a set under the same filter rewrites its
  -- verdict; a filter-version bump adds a row beside the old one, so history
  -- is re-scorable rather than overwritten.
  CREATE UNIQUE INDEX IF NOT EXISTS idx_failure_anchors_set_filter
    ON failure_anchors(set_id, filter_version);

  -- Persisting inputs AND the thresholds in force at issue time is what lets a
  -- changed threshold be re-scored against history — the mechanism by which an
  -- over-firing guard eventually gets settled with evidence instead of taste.
  CREATE TABLE IF NOT EXISTS advisory_decisions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    set_id TEXT REFERENCES sets(id) ON DELETE SET NULL,
    code TEXT NOT NULL,
    issued_at TEXT NOT NULL,
    inputs_json TEXT NOT NULL,
    thresholds_json TEXT NOT NULL,
    algorithm_version TEXT NOT NULL,
    verdict TEXT NOT NULL,
    user_response TEXT CHECK (user_response IN ('accepted','declined','ignored')),
    responded_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_advisory_user_code
    ON advisory_decisions(user_id, code, issued_at);

  CREATE TABLE IF NOT EXISTS cue_state (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exercise_id TEXT,
    fault_code TEXT NOT NULL,
    escalation_rung INTEGER NOT NULL DEFAULT 0,
    sessions_persisted INTEGER NOT NULL DEFAULT 0,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    resolved_at TEXT,
    UNIQUE (user_id, exercise_id, fault_code)
  );

  -- Check-ins, RIR self-reports and "that was hard" are one table, not three.
  -- muscle_group is not optional in practice: recovery autoregulation is
  -- per-muscle, and a session-scoped check-in cannot answer "are your quads
  -- recovered".
  CREATE TABLE IF NOT EXISTS self_reports (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    set_id TEXT REFERENCES sets(id) ON DELETE SET NULL,
    muscle_group TEXT,
    kind TEXT NOT NULL,
    question_code TEXT,
    value_num REAL,
    value_text TEXT,
    recorded_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_self_reports_user
    ON self_reports(user_id, kind, recorded_at);

  CREATE TABLE IF NOT EXISTS device_events (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    device_id TEXT,
    slot TEXT,
    kind TEXT NOT NULL,
    at TEXT NOT NULL,
    detail_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_device_events_session ON device_events(session_id, at);
  CREATE INDEX IF NOT EXISTS idx_device_events_at ON device_events(at);

  -- Reps performed outside an open set. Real work that currently leaves no
  -- durable trace, so recorded volume under-counts by an unknown amount.
  CREATE TABLE IF NOT EXISTS idle_reps (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    device_id TEXT,
    slot TEXT,
    side TEXT CHECK (side IN ('left','right')),
    observed_at TEXT NOT NULL,
    weight_lbs REAL,
    payload TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_idle_reps_session ON idle_reps(session_id, observed_at);

  -- NOTE: isometric imbalance persistence is deliberately NOT here. The
  -- migration design called for an imbalance_measurements table holding the
  -- pair-level result (left/right peak, imbalance %). v6 shipped a better
  -- shape first: isometric_measurements + isometric_trials keeps the
  -- PER-TRIAL numbers as the durable record and recomputes every side- and
  -- pair-level statistic on read. That is the correct side of the
  -- persist-observations / compute-conclusions line — the design here would
  -- have stored a derived asymmetry % that a changed analysis version turns
  -- into a silent lie. Superseded on purpose; do not re-add.

  -- ACTUAL (observed) diet phase, time-ranged and retroactively correctable.
  -- Distinct from training_weeks.phase_type, which is the PRESCRIBED phase.
  -- v30 (VW-378) adds recomp_mode: the bodyweight target a recomposition is
  -- run against, declared by the lifter and never inferred. NULL on every
  -- other phase and on every range declared before v30. The CHECK list is a
  -- transcription of RECOMP_MODES, pinned against it by
  -- sqlite-store-diet-phase.test.ts.
  CREATE TABLE IF NOT EXISTS diet_phases (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    phase TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    declared_at TEXT NOT NULL,
    recomp_mode TEXT CHECK (recomp_mode IS NULL OR recomp_mode IN ('hold','slow-loss'))
  );
  CREATE INDEX IF NOT EXISTS idx_diet_phases_user ON diet_phases(user_id, started_at);

${COMMITMENTS_DDL}

  -- v28 (VW-364) adds the four leanness columns below bodyweight. Each is
  -- SELF-REPORTED and independently optional: a row may carry a weigh-in and
  -- nothing else, which is every row written before v28. The CHECK lists are
  -- transcriptions of LEANNESS_BANDS and BODY_FAT_SOURCES, pinned against
  -- those consts by sqlite-store-body-composition.test.ts.
  --
  -- waist_in NEVER BECOMES A PERCENTAGE. It is a raw trend leg, kept raw
  -- because every circumference-to-%fat conversion is off its fitted
  -- population here (VW-346 §2b, VW-370 §5), and no reader may convert it.
  -- measurement_protocol is FREE TEXT on purpose: at extreme height every
  -- scan is a two-scan or stitched protocol, and modelling that as an enum
  -- would invent a taxonomy the literature does not agree on (VW-370 §11.2).
${IMPORT_BATCHES_DDL}

${bodyMetricsTableSql('body_metrics')}
${WEIGHT_MILESTONES_DDL}

  -- The cardiovascular hard-gate is a fixed rule in code, never a model
  -- decision, and is never softened by anything in this table.
  CREATE TABLE IF NOT EXISTS limitations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    body_region TEXT,
    pain_class TEXT,
    severity TEXT,
    declared_at TEXT NOT NULL,
    -- Undiagnosed constraints loosen over weeks rather than persisting forever.
    loosens_at TEXT,
    resolved_at TEXT,
    notes TEXT
  );

  -- Without a log we cannot tell whether a swap helped, cannot honour "don't
  -- re-suggest what I declined", and cannot rate-limit churn.
  CREATE TABLE IF NOT EXISTS exercise_substitutions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    from_exercise_id TEXT NOT NULL,
    to_exercise_id TEXT NOT NULL,
    reason_code TEXT,
    rationale_text TEXT,
    proposed_by TEXT CHECK (proposed_by IN ('user','system','llm')),
    accepted INTEGER,
    at TEXT NOT NULL
  );

  -- "Don't count the two weeks they told us they'd be travelling."
  CREATE TABLE IF NOT EXISTS disruption_windows (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    declared_at TEXT NOT NULL,
    reason TEXT
  );
${ACCOUNTABILITY_STATE_DDL}
${RIR_VELOCITY_MODELS_DDL}
${PRIORITIES_DDL}
${GOAL_TARGETS_DDL}
${EXERCISE_CHAPTERS_DDL}
${RIGS_DDL}
${BLOCK_SCHEDULES_DDL}
${UI_ACTIONS_DDL}
${LEARNED_REST_DDL}`;

/**
 * Drops the obsolete `chains_lbs` and `eccentric_percent` columns from the
 * `sets` table. Phase 0.5.1 cleanup — those fields were never read by any
 * consumer (per `inventory-bridge.md`) and the in-memory `DeviceSnapshot`
 * never carried them. Idempotent: pre-v2 schemas have the columns and need
 * the drop; v2 schemas already lack them and the `IF EXISTS`-equivalent
 * `pragma_table_info` guard skips the work.
 */
const MIGRATE_V1_TO_V2_SQL = `
  ALTER TABLE sets DROP COLUMN chains_lbs;
  ALTER TABLE sets DROP COLUMN eccentric_percent;
`;

/**
 * v2→v3: introduce the block-periodization planning tables. All `CREATE TABLE`
 * statements live in `SCHEMA_SQL` with `IF NOT EXISTS` guards, so a v2 DB
 * picks them up the moment `db.exec(SCHEMA_SQL)` runs at open time. This
 * stub exists for symmetry and to make the version bump explicit; the actual
 * DDL is shared with fresh-DB creation to avoid drift.
 */
const MIGRATE_V2_TO_V3_SQL = `-- v2→v3 schema additions are folded into SCHEMA_SQL via CREATE IF NOT EXISTS.`;

/**
 * v3→v4: add the `is_warmup` marker to `sets`. Unlike v2→v3 (all `CREATE
 * TABLE IF NOT EXISTS`), this is an `ALTER TABLE ADD COLUMN`, which SQLite has
 * no `IF NOT EXISTS` form for — and `applyMigrations` runs the v3→v4 body on a
 * fresh DB too (its `SCHEMA_SQL` already has the column). So the column-exists
 * probe below is load-bearing, not defensive: it keeps the migration a no-op
 * when `sets` already carries `is_warmup`. `DEFAULT 0` backfills every existing
 * row as a working set.
 */
function migrateV3ToV4(db: SqlDriver): void {
  // `columnNames` reads `table_xinfo`, not `table_info`. That distinction is
  // load-bearing as of v6: `is_warmup` became a GENERATED column, and
  // `table_info` omits generated columns entirely — so a `table_info` probe
  // would miss it on a fresh v6 DB and try to ADD a column that already exists.
  if (columnNames(db, 'sets').has('is_warmup')) return;
  db.exec(`ALTER TABLE sets ADD COLUMN is_warmup INTEGER NOT NULL DEFAULT 0`);
}

/**
 * v4→v5 (VMCP-04.08): persist per-unit identity on `sets`. It already flowed
 * through the live path (`meta.slot` on channel events, the slot-stamped SSE
 * payloads, per-slot snapshot data) but was dropped on write, so which arm
 * performed a bilateral set was unrecoverable afterwards.
 *
 * THREE COLUMNS, THREE DISTINCT JOBS — this split is the whole point of the
 * migration, so keep them distinct:
 *
 *   device_id  ground truth. Stable physical identity. The ONLY join key.
 *   side       nullable, resolved from the `deviceId → physicalSide` binding
 *              at WRITE time. What per-side analytics reads.
 *   slot       DIAGNOSTIC ONLY. Never a join key, never the durable side.
 *
 * Why `slot` cannot be the durable identity: `slot.swap` exchanges clients
 * between slot keys, so a slot id names a position at a moment in time, not a
 * device or a limb. Were an L/R series keyed on `slot`, every historical row
 * would silently change meaning the first time a user swaps slots and the
 * series would flip sign with nothing erroring. Storing it is still useful for
 * debugging which position a set came from; depending on it is not.
 *
 * Three nullable `ALTER TABLE ADD COLUMN`s, per-column probed for the same
 * reason `migrateV3ToV4` probes: SQLite has no `ADD COLUMN IF NOT EXISTS`, and
 * `applyMigrations` runs this body on a fresh DB whose `SCHEMA_SQL` already
 * declares all three.
 *
 * NULLABLE WITH NO DEFAULT AND NO BACKFILL IS DELIBERATE. Every pre-v5 row
 * reads back with `slot`/`deviceId`/`side` absent, which is the truth: those
 * sets were recorded before identity was captured and are genuinely
 * unattributable. `device_id` was discarded at write time, so their side is
 * permanently unknowable — there is nothing left to infer it from, and an
 * inferred side would manufacture data that looks real. A gap is detectable
 * downstream; a plausible wrong value is not. Existing rows are otherwise
 * untouched — `ADD COLUMN` rewrites no row data.
 */
function migrateV4ToV5(db: SqlDriver): void {
  const names = columnNames(db, 'sets');
  if (!names.has('slot')) db.exec(`ALTER TABLE sets ADD COLUMN slot TEXT`);
  if (!names.has('device_id')) db.exec(`ALTER TABLE sets ADD COLUMN device_id TEXT`);
  if (!names.has('side')) db.exec(`ALTER TABLE sets ADD COLUMN side TEXT`);
}

/**
 * v5→v6 (VMCP-04.11): add the `isometric_measurements` / `isometric_trials`
 * pair. `isometric.measure_imbalance` computed a real left/right asymmetry and
 * then discarded it; these tables are the write that was missing.
 *
 * PURELY ADDITIVE — TWO NEW TABLES, NO CHANGE TO ANY EXISTING ONE. Unlike
 * v3→v4 and v4→v5 there is no `ALTER TABLE` to probe for, because nothing
 * existing is touched: no column is added to `sets`, no row anywhere is
 * rewritten, and no pre-v6 data is read, backfilled or reinterpreted. The
 * `CREATE TABLE IF NOT EXISTS` guards in `SCHEMA_SQL` do the whole job the
 * moment `db.exec(SCHEMA_SQL)` runs at open time, so this migration is the same
 * documented stub as v2→v3 rather than a per-column probe.
 *
 * NO BACKFILL, DELIBERATELY. There is no historical imbalance data to recover:
 * every assessment run before v6 was computed in memory and dropped, and the
 * force samples behind it were never persisted either. A DB that upgrades to v6
 * starts with an empty assessment history, which is the truth.
 */
const MIGRATE_V5_TO_V6_SQL = `-- v5→v6 schema additions are folded into SCHEMA_SQL via CREATE TABLE IF NOT EXISTS.`;

/**
 * Column names currently present on `table`, GENERATED COLUMNS INCLUDED.
 *
 * `table_xinfo` rather than `table_info` deliberately: `table_info` omits
 * generated columns, so probing with it would report v7's generated
 * `sets.is_warmup` as missing and every `ADD COLUMN` guard keyed on it would
 * fire against a column that is already there.
 */
function columnNames(db: SqlDriver, table: string): Set<string> {
  const columns = db.prepare(`PRAGMA table_xinfo(${table})`).all() as { name: string }[];
  return new Set(columns.map((c) => c.name));
}

/**
 * Add `column` to `table` when it is absent. SQLite has no
 * `ADD COLUMN IF NOT EXISTS`, and every migration body also runs against fresh
 * DBs whose `SCHEMA_SQL` already declares the column, so the probe is
 * load-bearing rather than defensive.
 */
function addColumnIfMissing(db: SqlDriver, table: string, column: string, ddl: string): void {
  if (columnNames(db, table).has(column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

/**
 * Seed the implicit local user. Idempotent, and safe to run on every open:
 * v6 attributes every pre-existing row to this id, so it must exist before any
 * backfill references it.
 */
function seedLocalUser(db: SqlDriver): void {
  db.prepare(
    `INSERT INTO users (id, display_name, created_at, is_default)
     VALUES (?, ?, ?, 1)
     ON CONFLICT(id) DO NOTHING`,
  ).run(LOCAL_USER_ID, 'Local', new Date().toISOString());
}

/**
 * v5→v6: the consolidated data-layer migration. Identity (a user dimension),
 * capture provenance on `sets`, and the state tables that record decisions.
 *
 * WHY ONE MIGRATION RATHER THAN A SEQUENCE. A column with no writer is inert
 * and costs nothing; a column added later is a second migration against data
 * that has meanwhile accumulated. More pointedly, the `sets` rebuild below
 * MUST happen before anything foreign-keys into `sets`, and this same
 * migration introduces three such children (`failure_anchors`,
 * `advisory_decisions`, `self_reports`). Splitting the work would mean either
 * rebuilding later with children present, or relying on an ordering the code
 * has no way to enforce.
 *
 * THE REBUILD IS THE ONLY NON-ADDITIVE OPERATION. `training_mode` and
 * `weight_lbs` must lose their `NOT NULL`, and SQLite has no `ALTER COLUMN`,
 * so a 12-step table rebuild is unavoidable. Since we are rebuilding anyway it
 * absorbs every new `sets` column in one pass rather than ~25 separate
 * `ALTER`s. This is the one seam that must not be split across two releases:
 * every other cut in this plan is column-fill or new tables, neither of which
 * re-migrates live data.
 *
 * `sessions` takes `ADD COLUMN` ONLY and is deliberately not rebuilt — it is
 * an FK parent (`program_assignments` cascades off it), which makes a rebuild
 * a data-loss hazard rather than merely slower.
 */
function migrateV6ToV7(db: SqlDriver): void {
  seedLocalUser(db);

  addColumnIfMissing(db, 'sessions', 'user_id', 'TEXT REFERENCES users(id)');
  addColumnIfMissing(db, 'sessions', 'bilateral_group_id', 'TEXT');
  addColumnIfMissing(db, 'sessions', 'source', `TEXT NOT NULL DEFAULT 'local'`);
  addColumnIfMissing(db, 'sessions', 'catalog_version', 'TEXT');
  addColumnIfMissing(db, 'sessions', 'diet_phase', 'TEXT');

  addColumnIfMissing(db, 'training_weeks', 'phase_type', 'TEXT');
  addColumnIfMissing(db, 'training_weeks', 'is_deload', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'training_weeks', 'week_index', 'INTEGER');

  addColumnIfMissing(db, 'planned_exercises', 'target_tempo_json', 'TEXT');
  addColumnIfMissing(db, 'planned_exercises', 'target_rom_m', 'REAL');
  addColumnIfMissing(db, 'planned_exercises', 'target_rir', 'REAL');

  // Declared here rather than in SCHEMA_SQL: it names a column the ALTERs above
  // have only just added.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, started_at)`);

  db.exec(`UPDATE sessions SET user_id = '${LOCAL_USER_ID}' WHERE user_id IS NULL`);
  // `order_index` is position within a block; `week_index` is the mesocycle
  // week. They coincide today, which makes this backfill exactly right now and
  // keeps them free to diverge later.
  db.exec(`UPDATE training_weeks SET week_index = order_index WHERE week_index IS NULL`);

  rebuildSetsForV7(db);
  // Also runs for the fresh-DB case, where the rebuild is a no-op and
  // SCHEMA_SQL deliberately did not declare these.
  createV7SetsIndexes(db);
}

/**
 * v7→v8: rename `sets.firmware_rep_duration_ms` to `firmware_summary_duration_ms`.
 *
 * A NAMING FIX, done while the column is still empty and therefore free. v7
 * created the column from the SDK's own label for the field — "duration of the
 * final rep" — and nothing ever wrote to it. The archived captures then showed
 * that label is wrong: the value scales with rep count (an 11-rep set reports
 * ~11 s while its final rep took ~1.4 s), so it is a set-level aggregate, not a
 * per-rep duration.
 *
 * Renamed rather than filled as-is because a column name is read far more often
 * than its doc comment, and `firmware_rep_duration_ms` would have taught every
 * future consumer a wrong meaning that only a capture analysis could unteach.
 * The replacement name describes the field's PROVENANCE — the duration on the
 * summary frame — rather than asserting semantics nobody has pinned down yet.
 *
 * Probed twice, because `applyMigrations` runs on fresh DBs whose `SCHEMA_SQL`
 * already declares the new name, and on v6 DBs whose v6→v7 rebuild creates the
 * old one. `ALTER TABLE ... RENAME COLUMN` needs SQLite 3.25+, which the
 * generated columns already in use comfortably exceed.
 */
function migrateV7ToV8(db: SqlDriver): void {
  const names = columnNames(db, 'sets');
  if (!names.has('firmware_rep_duration_ms')) return;
  if (names.has('firmware_summary_duration_ms')) return;
  db.exec(
    `ALTER TABLE sets RENAME COLUMN firmware_rep_duration_ms TO firmware_summary_duration_ms`,
  );
}

/**
 * v8→v9: rename `sets.inverse_chains` to `sets.inverse_chains_lbs`.
 *
 * A TYPE FIX, done while the column is still empty and therefore free. v7
 * created it as `INTEGER` and `StoredSet` typed it `boolean`, modelling inverse
 * chains as on/off. The device does not work that way: `setInverseChains(lbs)`
 * takes a magnitude in pounds over 0-100.
 * Under the boolean model a 5 lb and a 40 lb inverse-chains set were the same
 * configuration, which they are not.
 *
 * SQLite's declared type is advisory (column affinity), so the rename alone
 * would leave the old INTEGER affinity in place and silently truncate a
 * fractional value. The column name carries the unit for readers; the REAL
 * affinity in `SCHEMA_SQL` covers fresh DBs, and the affinity change is not
 * worth a full table rebuild for a column with zero rows written — the values
 * the device offers are whole pounds.
 *
 * Probed in BOTH directions, because `applyMigrations` also runs on fresh DBs
 * whose `SCHEMA_SQL` already declares the new name, and on older DBs whose
 * v6→v7 rebuild created the old one. `columnNames` reads `table_xinfo`, which
 * matters here: `sets` carries a generated column that `table_info` omits.
 */
function migrateV8ToV9(db: SqlDriver): void {
  const names = columnNames(db, 'sets');
  if (!names.has('inverse_chains')) return;
  if (names.has('inverse_chains_lbs')) return;
  db.exec(`ALTER TABLE sets RENAME COLUMN inverse_chains TO inverse_chains_lbs`);
}

/**
 * VMCP-01.72b (S4): `listSessions({ exerciseId })` gained a subquery over
 * `sets` (`WHERE id IN (SELECT DISTINCT session_id FROM sets WHERE
 * exercise_id = ?)`) so a session is found by what its SETS actually
 * recorded, not just the session row's own (last-write-wins) column. That
 * subquery has no `user_id` predicate, so it can't seek the existing
 * `idx_sets_user_exercise(user_id, exercise_id, started_at)` — its leading
 * column is unconstrained — and falls back to a full scan of `sets` on
 * every `session.list?exerciseId=` call. This index leads with
 * `exercise_id` (what the subquery actually filters on) and covers
 * `session_id` (what it selects), so the whole subquery is answered from
 * the index without touching the table.
 *
 * Purely additive — no data change, safe to add at any schema version —
 * but versioned rather than folded into `createV7SetsIndexes` because that
 * function's contract is specifically "indexes naming v6-only columns".
 */
function migrateV9ToV10(db: SqlDriver): void {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_sets_exercise_session ON sets(exercise_id, session_id)`);
}

/**
 * v10→v11 (VW-160): add `sets.velocity_units` and stamp every existing row
 * `'device_native'`.
 *
 * The exact shape `position_units` took in v7, for the exact same reason. Until
 * this schema version the bridge passed `frame.velocity` through unconverted
 * while converting position and force, so every absolute velocity persisted so
 * far — per-sample `velocity`, per-phase `peakVelocity` — is device-native
 * mm/s, roughly 1000× the m/s `WorkoutSample.velocity` is documented as. Rows
 * written from here on are m/s.
 *
 * A MARKER, NOT A FIX. Nothing rewrites the stored numbers: the reads
 * normalise on the way out (`normaliseVelocityToMps`), so a device-native row
 * and a metres-per-second row answer the same question identically without
 * either being silently rescaled on disk. Ratio outputs (velocity loss %,
 * `vbt.rir`) were always scale-invariant and were never wrong.
 *
 * Backfilling `'device_native'` for every existing row is safe because it is
 * true BY DEFINITION — no conversion has ever run on those rows. The column is
 * left nullable so the CHECK constraint, not a DEFAULT, is what a future
 * writer has to satisfy; `putSet` binds the value explicitly.
 *
 * Probed with `columnNames` (which reads `table_xinfo`, so it sees the
 * generated `is_warmup` column) because `applyMigrations` also runs on fresh
 * DBs whose `SCHEMA_SQL` already declares the column.
 */
function migrateV10ToV11(db: SqlDriver): void {
  if (columnNames(db, 'sets').has('velocity_units')) return;
  db.exec(`
    ALTER TABLE sets ADD COLUMN velocity_units TEXT
      CHECK (velocity_units IN ('device_native','meters_per_second'))
  `);
  db.exec(`UPDATE sets SET velocity_units = 'device_native'`);
}

/**
 * v11→v12 (VW-174): give `failure_anchors` the identity its first writer
 * upserts on, and `exercise_baselines` a `last_anchor_at` column.
 *
 * ADDITIVE ONLY, in the shape v10→v11 took. The unique index is creatable on
 * any existing file because the table has never had a writer: every DB on disk
 * has zero anchor rows, so there is nothing for it to conflict with. Nothing
 * is backfilled — `last_anchor_at` is null until the next recalc derives it
 * from anchors that do not exist yet either.
 *
 * Probed with `columnNames` because `applyMigrations` also runs on fresh DBs
 * whose `SCHEMA_SQL` already declares both.
 */
function migrateV11ToV12(db: SqlDriver): void {
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_failure_anchors_set_filter
      ON failure_anchors(set_id, filter_version)
  `);
  if (columnNames(db, 'exercise_baselines').has('last_anchor_at')) return;
  db.exec(`ALTER TABLE exercise_baselines ADD COLUMN last_anchor_at TEXT`);
}

/**
 * v12→v13 (VW-180): record on each set how it came to exist, and whether a
 * later `set.start` claimed it.
 *
 * ADDITIVE ONLY, in the shape v10→v11 and v11→v12 took. Nothing is
 * backfilled: an existing row genuinely does not know which path opened it —
 * the tag was not captured when it was written — and stamping every historical
 * row 'explicit' would manufacture a fact. NULL reads as "not recorded", which
 * is the truth.
 *
 * Probed with `columnNames` because `applyMigrations` also runs on fresh DBs
 * whose `SCHEMA_SQL` already declares both columns.
 */
function migrateV12ToV13(db: SqlDriver): void {
  const columns = columnNames(db, 'sets');
  if (!columns.has('auto_created_by')) {
    db.exec(`
      ALTER TABLE sets ADD COLUMN auto_created_by TEXT
        CHECK (auto_created_by IN ('guided_load','idle_rep'))
    `);
  }
  if (!columns.has('upgraded')) {
    db.exec(`ALTER TABLE sets ADD COLUMN upgraded INTEGER`);
  }
}

/**
 * v13→v14 (TrueCoach pull): give a planned row a stable key from the system
 * that authored it, so a re-import updates in place instead of duplicating.
 *
 * ADDITIVE ONLY, in the shape v10→v11 through v12→v13 took. Nothing is
 * backfilled: every existing planning row was authored locally and genuinely
 * has no external id, which is what NULL says.
 *
 * The two UNIQUE indexes live here rather than in `SCHEMA_SQL` because that is
 * where the v11→v12 unique index went, and `applyMigrations` runs on fresh DBs
 * too — so a brand-new file gets them from this body.
 *
 * Probed with `columnNames` because `applyMigrations` also runs on fresh DBs
 * whose `SCHEMA_SQL` already declares both columns.
 */
function migrateV13ToV14(db: SqlDriver): void {
  if (!columnNames(db, 'workout_templates').has('external_id')) {
    db.exec(`ALTER TABLE workout_templates ADD COLUMN external_id TEXT`);
  }
  if (!columnNames(db, 'planned_exercises').has('external_id')) {
    db.exec(`ALTER TABLE planned_exercises ADD COLUMN external_id TEXT`);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_workout_templates_external
      ON workout_templates(external_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_planned_exercises_external
      ON planned_exercises(external_id);
  `);
}

/**
 * v14→v15 (VW-169): record who performed a set, when it was not the owner.
 *
 * ADDITIVE ONLY, in the shape every migration since v10→v11 has taken.
 * NOTHING IS BACK-FILLED, and that is the whole point: NULL reads as "the
 * owner", which is true of every row written before a second lifter could be
 * named. Stamping anything else would manufacture a fact and, worse, would
 * move rows out of the owner's own baselines.
 *
 * Probed with `columnNames` because `applyMigrations` also runs on fresh DBs
 * whose `SCHEMA_SQL` already declares all three columns.
 */
function migrateV14ToV15(db: SqlDriver): void {
  for (const table of ['sets', 'sessions', 'failure_anchors']) {
    if (columnNames(db, table).has('lifter')) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN lifter TEXT`);
  }
}

/**
 * v15→v16 (VMCP-06.04): split intake's conflated `goal` into the three things
 * RP keeps distinct — current baseline, effort tolerance, and target.
 *
 * ADDITIVE ONLY, and NOTHING IS BACK-FILLED. `goal` stays exactly where it is:
 * an existing free-text goal may be any of the three, and guessing which would
 * manufacture a self-report the lifter never gave.
 */
function migrateV15ToV16(db: SqlDriver): void {
  const existing = columnNames(db, 'training_profile');
  for (const column of ['current_baseline', 'effort_tolerance', 'target']) {
    if (existing.has(column)) continue;
    db.exec(`ALTER TABLE training_profile ADD COLUMN ${column} TEXT`);
  }
}

/**
 * v16→v17 (VW-148): the injury/limitation list (B42) and the named program the
 * reported set count came from (B36).
 *
 * ADDITIVE ONLY, and NOTHING IS BACK-FILLED. An absent `injuries_json` means
 * "never asked", not "no injuries" — the two are different answers and
 * `profile.get_onboarding_gaps` reports the first as a gap.
 */
function migrateV16ToV17(db: SqlDriver): void {
  const existing = columnNames(db, 'training_profile');
  for (const column of ['injuries_json', 'named_program_history']) {
    if (existing.has(column)) continue;
    db.exec(`ALTER TABLE training_profile ADD COLUMN ${column} TEXT`);
  }
}

/**
 * v17 -> v18: `planned_exercises.training_intent` (VW-266). Pre-v18 rows read
 * as no intent stated, which is what they are — nothing asked the coach.
 */
function migrateV17ToV18(db: SqlDriver): void {
  addColumnIfMissing(db, 'planned_exercises', 'training_intent', 'TEXT');
}

/**
 * v18 -> v19: the declared setup card (VW-275) — `exercise_setups.setup_anchor`
 * / `.mount_hole` / `.cable_length_setting_json` / `.mode`. Pre-v19 rows read
 * as no card recorded, which is what they are: nothing asked for one before
 * `exercise.confirm_setup` grew the `card` argument.
 */
function migrateV18ToV19(db: SqlDriver): void {
  const existing = columnNames(db, 'exercise_setups');
  if (!existing.has('setup_anchor')) {
    db.exec(
      `ALTER TABLE exercise_setups ADD COLUMN setup_anchor TEXT ` +
        `CHECK (setup_anchor IN ('low','mid','chest','high'))`,
    );
  }
  for (const [column, ddl] of [
    ['mount_hole', 'INTEGER'],
    ['cable_length_setting_json', 'TEXT'],
    ['mode', 'TEXT'],
  ] as const) {
    addColumnIfMissing(db, 'exercise_setups', column, ddl);
  }
}

/**
 * v19 -> v20: `accountability_state` (VW-286). ADDITIVE TABLE, nothing
 * back-filled — a user with no row has never been through the protocol, which
 * is not the same as having been through it and come out `planned`. The
 * reducer seeds the first row itself.
 */
function migrateV19ToV20(db: SqlDriver): void {
  db.exec(ACCOUNTABILITY_STATE_DDL);
}

/**
 * v20 -> v21: identity on `isometric_measurements` (VW-280) — `user_id`,
 * `exercise_id` and `session_id`. ADDITIVE COLUMNS, nothing back-filled: a
 * pre-v21 row records a test whose lifter and joint were never written down,
 * and attributing it to the owner would invent the very fact that is missing.
 * Reads that aggregate across runs exclude those rows and count them.
 *
 * The index lives here rather than in `SCHEMA_SQL` because `SCHEMA_SQL` runs
 * BEFORE the migrations: on an existing v20 database the columns it names do
 * not exist yet at that point. Same reason `idx_sets_exercise_session` sits in
 * `migrateV9ToV10`.
 */
function migrateV20ToV21(db: SqlDriver): void {
  for (const column of ['user_id', 'exercise_id', 'session_id'] as const) {
    addColumnIfMissing(db, 'isometric_measurements', column, 'TEXT');
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_isometric_measurements_keyed
       ON isometric_measurements(user_id, exercise_id, measured_at)`,
  );
}

/**
 * v21 -> v22: `asymmetry_equation` on `isometric_measurements` (VW-295) — the
 * equation label a row's asymmetry percentage was computed under, fixed by
 * test type (see `asymmetryEquationFor`). ADDITIVE, nothing back-filled: a
 * pre-v22 row never named an equation, and a `measure_max` row names none by
 * design (no comparison), so both read back the same as "no equation" — the
 * exclusion a caller applies is on a MISMATCHED equation, not an absent one.
 * No index: nothing filters or sorts by this column.
 */
function migrateV21ToV22(db: SqlDriver): void {
  addColumnIfMissing(db, 'isometric_measurements', 'asymmetry_equation', 'TEXT');
}

/**
 * v22 -> v23: the fitted MVT and its audit on `exercise_baselines` (VW-299).
 * ADDITIVE, nothing back-filled: a pre-v23 row was never fitted, and the next
 * recalc of that key writes all four columns or leaves them NULL together. A
 * NULL `optimal_mvt` reads as "no fit", which is what every consumer already
 * falls back from. No index: nothing filters or sorts by a threshold.
 */
function migrateV22ToV23(db: SqlDriver): void {
  addColumnIfMissing(db, 'exercise_baselines', 'optimal_mvt', 'REAL');
  addColumnIfMissing(db, 'exercise_baselines', 'optimal_mvt_error_pct', 'REAL');
  addColumnIfMissing(db, 'exercise_baselines', 'optimal_mvt_sample_size', 'INTEGER');
  addColumnIfMissing(db, 'exercise_baselines', 'optimal_mvt_observed_v1rm', 'REAL');
}

/**
 * v23 -> v24: the `rir_velocity_models` table (VW-298). PURELY ADDITIVE — a new
 * table, no existing column touched and nothing back-filled: a fit is an
 * optimisation over a selected corpus, so the only honest way to populate a row
 * is to run the fit, which `rir_velocity.fit` does on demand.
 */
function migrateV23ToV24(db: SqlDriver): void {
  db.exec(RIR_VELOCITY_MODELS_DDL);
}

/**
 * v24 -> v25: optional self-reported pre-session carb context on `sessions`
 * (VW-307). ADDITIVE, nothing back-filled: a pre-v25 row was never asked, and
 * a manufactured 'normal' would read as a real answer, so absent stays
 * absent. No index: nothing filters or sorts by it.
 */
function migrateV24ToV25(db: SqlDriver): void {
  addColumnIfMissing(db, 'sessions', 'pre_session_carbs_level', 'TEXT');
  addColumnIfMissing(db, 'sessions', 'pre_session_carbs_hours_since_meal', 'REAL');
}

/**
 * v25 -> v26: a unique index on `body_metrics(user_id, recorded_at)` (VW-327),
 * giving the first writer a natural key to upsert on. Creatable on any
 * existing file because the table has never had a writer — like
 * `migrateV11ToV12`'s `idx_failure_anchors_set_filter`, every DB on disk has
 * zero rows here, so there is nothing for it to conflict with.
 */
function migrateV25ToV26(db: SqlDriver): void {
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_body_metrics_user_recorded
      ON body_metrics(user_id, recorded_at)
  `);
}

/**
 * v26 -> v27: the `priorities` and `goal_targets` tables (VW-349). PURELY
 * ADDITIVE — two new tables, no existing column touched and NOTHING
 * back-filled. A pre-v27 database reads as zero priorities, which is the true
 * answer: the lifter never declared one, and manufacturing a default would put
 * words in their mouth and then track them against it.
 *
 * Order matters here in a way it does not in `SCHEMA_SQL`: `goal_targets`
 * references `priorities`, and while SQLite resolves foreign keys at DML time,
 * creating the parent first keeps the file readable by anyone dumping it.
 */
function migrateV26ToV27(db: SqlDriver): void {
  db.exec(PRIORITIES_DDL);
  db.exec(GOAL_TARGETS_DDL);
}

/**
 * v27 -> v28: the five leanness columns on `body_metrics` (VW-364). ADDITIVE,
 * and NOTHING IS BACK-FILLED — a pre-v28 row recorded a weigh-in and nothing
 * else, so every new column reads NULL, which is the true answer. Defaulting
 * any of them would manufacture a self-report the lifter never made, and a
 * manufactured `leanness_band` would then be read as a real one.
 *
 * The two enum columns carry their CHECK inline. SQLite permits a CHECK on
 * `ALTER TABLE ADD COLUMN` (only PRIMARY KEY and UNIQUE are refused), and
 * because every existing row gets NULL there is nothing for the constraint to
 * reject on the way in. Each CHECK is written `IS NULL OR IN (...)` rather
 * than relying on SQL's NULL semantics, so the intent survives a reader who
 * does not have that rule in their head.
 *
 * The lists here and in `SCHEMA_SQL` must stay identical to `LEANNESS_BANDS`
 * and `BODY_FAT_SOURCES`; `sqlite-store-body-composition.test.ts` pins all
 * three against each other.
 */
function migrateV27ToV28(db: SqlDriver): void {
  addColumnIfMissing(
    db,
    'body_metrics',
    'leanness_band',
    `TEXT CHECK (leanness_band IS NULL OR leanness_band IN (${sqlList(LEANNESS_BANDS)}))`,
  );
  addColumnIfMissing(db, 'body_metrics', 'waist_in', 'REAL');
  addColumnIfMissing(db, 'body_metrics', 'body_fat_pct', 'REAL');
  addColumnIfMissing(
    db,
    'body_metrics',
    'body_fat_source',
    `TEXT CHECK (body_fat_source IS NULL OR body_fat_source IN (${sqlList(BODY_FAT_SOURCES)}))`,
  );
  addColumnIfMissing(db, 'body_metrics', 'measurement_protocol', 'TEXT');
}

/**
 * v28 -> v29: the `exercise_chapters` table (VW-361). PURELY ADDITIVE — one
 * new table, no existing column touched and NOTHING back-filled. A pre-v29
 * database reads as zero chapters, which is the true answer: the lifter never
 * declared one, and a manufactured boundary would erase PR history they
 * earned.
 *
 * The table is never derived. Every clamp that reads it (`priorBestE1RM`,
 * `history.trend`, `progression.get_for_exercise`) falls back to its own
 * unclamped window when there is no row, so a database that never migrated
 * and one that migrated but holds no declaration behave identically.
 */
function migrateV28ToV29(db: SqlDriver): void {
  db.exec(EXERCISE_CHAPTERS_DDL);
}

/**
 * v29 -> v30: `diet_phases.recomp_mode` (VW-378). PURELY ADDITIVE — one
 * nullable column, nothing back-filled. A recomposition declared before v30
 * reads as an undeclared mode, which `deriveGoalBand` already treats as the
 * default hold corridor; back-filling `'hold'` would turn a question nobody
 * was asked into an answer the lifter appears to have given.
 *
 * The CHECK list here and in `SCHEMA_SQL` must stay identical to
 * `RECOMP_MODES`; `sqlite-store-diet-phase.test.ts` pins all three.
 */
function migrateV29ToV30(db: SqlDriver): void {
  addColumnIfMissing(
    db,
    'diet_phases',
    'recomp_mode',
    `TEXT CHECK (recomp_mode IS NULL OR recomp_mode IN (${sqlList(RECOMP_MODES)}))`,
  );
}

/**
 * v30 -> v31: `goal_targets.anchor_load` (VW-399). PURELY ADDITIVE — one
 * nullable column, nothing back-filled. A `reps_at_load` target accepted
 * before v31 never recorded the load its reps were counted at, and guessing
 * one would print a set the lifter never agreed to.
 */
function migrateV30ToV31(db: SqlDriver): void {
  addColumnIfMissing(db, 'goal_targets', 'anchor_load', 'REAL');
}

/**
 * v31 -> v32: `sessions_28d` counts training days, not session rows (VW-460).
 * No shape change; the unit of every live session-count row changed under it.
 *
 * - An ACCEPTED live row is retired `'abandoned'`. Its committed number is a
 *   row count, and judging it against a day count silently moves the goal,
 *   while editing it rewrites a commitment the lifter made. The priority stays
 *   declared, so the next `goal.propose_targets` offers a day-count target.
 * - An UNACCEPTED live row is a draft and is deleted. Retiring it would read as
 *   a declined proposal, which blocks that metric from ever being re-offered.
 *
 * Retired rows are history and are left alone. Idempotent: a second run finds
 * no live `sessions_28d` row from before the change.
 */
function migrateV31ToV32(db: SqlDriver): void {
  const live = `metric = 'sessions_28d' AND retired_at IS NULL`;
  const { retired, deleted } = inMigrationTransaction(db, () => ({
    retired: db
      .prepare(
        `UPDATE goal_targets SET retired_at = ?, outcome = 'abandoned'
           WHERE ${live} AND accepted_by IS NOT NULL`,
      )
      .run(new Date().toISOString()),
    deleted: db.prepare(`DELETE FROM goal_targets WHERE ${live} AND accepted_by IS NULL`).run(),
  }));
  if (retired.changes > 0 || deleted.changes > 0) {
    log.warn(
      `store v32: sessions_28d now counts training days; retired ${retired.changes} accepted ` +
        `and deleted ${deleted.changes} proposed session-count target(s). Propose again.`,
    );
  }
}

/**
 * v32 -> v33: dated blocks (VW-473). PURELY ADDITIVE and back-fills NOTHING: the
 * `block_schedules` table and its append-only trigger, and `goal_targets.block_id`. Every
 * existing block stays undated (zero schedule rows) and every existing target stays unbound
 * (NULL `block_id`): a date given to a block after the fact would be a guess. One transaction,
 * so a failure leaves the v32 shape; idempotent, so a re-open changes nothing.
 */
function migrateV32ToV33(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    db.exec(BLOCK_SCHEDULES_DDL);
    addColumnIfMissing(
      db,
      'goal_targets',
      'block_id',
      'TEXT REFERENCES training_blocks(id) ON DELETE SET NULL',
    );
  });
}

/**
 * v33 -> v34: `training_profile.last_break_months`, the length of the lifter's most recent break
 * from consistent training. PURELY ADDITIVE and back-fills nothing: an absent answer means the
 * question was never asked, and the tier signal's returner path then does not apply.
 */
function migrateV33ToV34(db: SqlDriver): void {
  addColumnIfMissing(db, 'training_profile', 'last_break_months', 'REAL');
}

/**
 * v34 -> v35: `sessions.kind` and `sets.kind`, test or training (VW-489). PURELY ADDITIVE
 * and back-fills NOTHING: every existing row stays NULL, which `session-kind.ts` reads as
 * "never reviewed" and every lifter-facing read then excludes. Back-filling `'training'`
 * would assert the opposite of what the owner said about this history, and back-filling
 * `'test'` would decide for him. One transaction, so a failure leaves the v34 shape;
 * idempotent, so a re-open changes nothing.
 */
function migrateV34ToV35(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'sessions', 'kind', `TEXT CHECK (kind IN ('training','test'))`);
    addColumnIfMissing(db, 'sets', 'kind', `TEXT CHECK (kind IN ('training','test'))`);
  });
}

/**
 * v35 -> v36: the `ui_actions` audit table (VW-502). Additive and never
 * back-filled — there is no earlier record of a dashboard write to recover.
 *
 * The body is empty on purpose. Its DDL lives in `SCHEMA_SQL` behind
 * `IF NOT EXISTS`, which `db.exec(SCHEMA_SQL)` runs before this on every open,
 * so an existing DB picks the table up there. Same pattern as v2 -> v3; the
 * function exists to make the version bump explicit and to hold this note.
 *
 * The rung below reads `current <= 35`, which is the ladder's rule (stated
 * above `applyMigrations`) and not a claim about which versions exist: a store
 * at 34 and a store at 35 both fall into it and both reach v36. That is what
 * let the v34 -> v35 step above be inserted without touching this one.
 */
function migrateV35ToV36(_db: SqlDriver): void {
  // Intentionally empty. See the note above.
}

/**
 * v36 -> v37: the lifter's own words on `commitments` (VW-505). PURELY ADDITIVE and back-fills
 * nothing: two nullable text columns, `revision` defaulting to 1 so every pre-v37 row reads as
 * the first revision of its week, the per-revision unique index and the append-only trigger.
 * One transaction, so a failure leaves the v36 shape; idempotent, so a re-open changes nothing.
 */
function migrateV36ToV37(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'commitments', 'lifter_if_then', 'TEXT');
    addColumnIfMissing(db, 'commitments', 'lifter_wording', 'TEXT');
    addColumnIfMissing(db, 'commitments', 'revision', 'INTEGER NOT NULL DEFAULT 1');
    db.exec(COMMITMENT_REVISION_INDEX_SQL);
    db.exec(COMMITMENTS_APPEND_ONLY_TRIGGER_SQL);
  });
}

/**
 * v37 -> v38: one prescription shape (VW-517). The goal of VW-448 and the rest flag of
 * VW-445 land in a single additive step, because both are columns on `planned_exercises`
 * and a row is only readable once it carries all three.
 *
 * `learned_rest` is NOT created here. Its DDL lives in `SCHEMA_SQL` behind `IF NOT EXISTS`,
 * which `db.exec(SCHEMA_SQL)` runs before this on every open, so an existing DB picks the
 * table up there. Same pattern as v35 -> v36.
 *
 * TWO BACKFILLS, BOTH RUN ONCE, both guarded by the version stamp and not by their own
 * WHERE clauses:
 *
 *   * `rest_learning`. A rest someone wrote stays fixed and is never extended (OWNER), so
 *     rows that carry one read 0. Rows without one read the ADD COLUMN default of 1: those
 *     get the population default today, and learning is what replaces it. This must not
 *     re-run — a planner who later sets a rest with learning ON would be silently reset.
 *   * `goal_kind`, through `defaultGoalKind`, the same function the write paths call. Every
 *     row with a rep range becomes `rep_range` and an RPE on it becomes that range's cap.
 *
 * One transaction, so a failure leaves the v37 shape.
 */
function migrateV37ToV38(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'planned_exercises', 'goal_kind', PLANNED_GOAL_KIND_DDL);
    addColumnIfMissing(db, 'planned_exercises', 'target_velocity_loss_pct', 'REAL');
    addColumnIfMissing(db, 'planned_exercises', 'rest_learning', 'INTEGER NOT NULL DEFAULT 1');
    db.exec('UPDATE planned_exercises SET rest_learning = 0 WHERE rest_sec IS NOT NULL');
    backfillGoalKind(db);
  });
}

/**
 * v38 -> v39: which display sent an action (VW-521). One nullable column on `ui_actions`
 * and one index.
 *
 * NO BACK-FILL, and none is possible: a row written before this step records no display,
 * and inventing one would put a claim in an audit trail that nobody made. Existing rows
 * read NULL, which says exactly that.
 *
 * THE STEP OWNS THE INDEX AND THE COMPLETION TRIGGER. Neither is in `SCHEMA_SQL`: both
 * name `device_id`, and `db.exec(SCHEMA_SQL)` runs BEFORE the migrations on every open,
 * when a pre-v39 file has no such column. A fresh store gets them here too, because every
 * rung runs from 0.
 *
 * The trigger is DROPPED and recreated rather than left to `IF NOT EXISTS` — the step's
 * riskiest line. A store migrated from v36 already carries the v36 trigger, which would
 * otherwise survive and leave `device_id` the one column an out-of-band UPDATE could
 * rewrite.
 *
 * One transaction, so a failure leaves the v38 shape; `addColumnIfMissing`, `IF NOT
 * EXISTS` and the unconditional drop make a second run a no-op.
 */
function migrateV38ToV39(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'ui_actions', 'device_id', 'TEXT');
    db.exec(UI_ACTION_DEVICE_INDEX_SQL);
    db.exec('DROP TRIGGER IF EXISTS ui_actions_complete_once');
    db.exec(UI_ACTIONS_COMPLETE_ONCE_V39_TRIGGER_SQL);
  });
}

/**
 * v39 -> v40: storage for the pinned effort context and the set-end cue record (VW-539).
 * Two nullable JSON columns on `sets`. Nothing writes them yet.
 *
 * NO BACK-FILL: a set recorded before this step was never pinned, and NULL says so.
 *
 * One transaction, so a failure leaves the v39 shape; `addColumnIfMissing` makes a second
 * run, and a fresh store whose `SCHEMA_SQL` already declared both, a no-op.
 */
function migrateV39ToV40(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'sets', 'effort_context_json', SET_EFFORT_CONTEXT_DDL);
    addColumnIfMissing(db, 'sets', 'cue_record_json', SET_CUE_RECORD_DDL);
  });
}

/**
 * v40 -> v41: the two unique indexes behind one link per session and plan target (VW-536).
 *
 * NO REPAIR: the owner's store held no duplicate pair when this step was written, so a
 * duplicate here is a surprise to report, not a row to choose between. The step refuses to
 * open the store and names the count; it deletes nothing.
 *
 * One transaction, so a failure leaves the v40 shape; `IF NOT EXISTS` makes a second run a
 * no-op.
 */
function migrateV40ToV41(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    assertNoDuplicateAssignments(db);
    db.exec(ASSIGNMENT_UNIQUE_INDEX_SQL);
  });
}

/**
 * v41 -> v42: the audit table learns the agent (VW-849 S1). `surface` gains `mcp`, and three
 * nullable columns arrive: `reason`, `summary_json`, `session_id`.
 *
 * A REBUILD, because SQLite cannot alter a CHECK. Inside one transaction: create
 * `ui_actions_v42`, copy every row column for column (the new columns NULL), assert the
 * copied count equals the source count, drop the old table, rename, then recreate the
 * indexes and both triggers. `DROP TABLE` fires no DELETE trigger, so the audit trail's
 * delete refusal survives the swap and is recreated, not relied on.
 *
 * NO BACK-FILL: a row written before this step never recorded a reason, summary or session,
 * and NULL says exactly that (same stance as v39).
 *
 * GUARDED BY SHAPE. The rebuild runs only when the stored table lacks `mcp` or `reason`, so a
 * fresh store (whose `SCHEMA_SQL` already holds the new DDL) and a second open skip it. The
 * index and triggers are recreated either way, which is idempotent. A failure rolls back and
 * leaves the v41 shape.
 */
function migrateV41ToV42(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    if (uiActionsNeedsRebuild(db)) rebuildUiActions(db);
    db.exec(UI_ACTION_SESSION_INDEX_SQL);
    db.exec('DROP TRIGGER IF EXISTS ui_actions_complete_once');
    db.exec(UI_ACTIONS_COMPLETE_ONCE_TRIGGER_SQL);
  });
}

/**
 * v42 -> v43: refuse a REPLACE on the audit trail (VW-903). Triggers only, no rows touched;
 * see `UI_ACTIONS_NO_REPLACE_TRIGGER_SQL`. Complete-once is dropped and recreated to pin the
 * rowid. Runs on a fresh store too, which is where a fresh store gets them.
 *
 * The step stamps 43 inside its own transaction: a v42 binary's replay would throw on these
 * triggers, so a file that has them must never read as 42, even after a kill mid-open.
 */
function migrateV42ToV43(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    db.exec(UI_ACTIONS_NO_REPLACE_TRIGGER_SQL);
    db.exec('DROP TRIGGER IF EXISTS ui_actions_complete_once');
    db.exec(UI_ACTIONS_COMPLETE_ONCE_TRIGGER_SQL);
    db.exec('PRAGMA user_version = 43');
  });
}

/**
 * v43 -> v44: index the activity keyset (VW-910). An index only, no rows or triggers touched, so
 * `ui_actions_no_replace` and the rowid pin carry over. The stamp sits inside the transaction: a
 * kill mid-step leaves the file at 43 with no index, and the next open builds it again.
 */
function migrateV43ToV44(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    db.exec(UI_ACTIONS_ACTIVITY_INDEX_SQL);
    db.exec('PRAGMA user_version = 44');
  });
}

/**
 * The note the idle rule appended before v45 (VW-856), verbatim. Frozen here rather than built
 * from the rule's constants: the backfill must match what was written, not what the rule says now.
 */
export const LEGACY_IDLE_CLOSE_NOTE = 'Closed by rule:idle: no rep for 6 h.';

/**
 * v44 -> v45: `sessions.closed_by` (VW-919). Additive, and backfilled only where the row already
 * says who closed it: an ended session whose notes are the idle rule's note, alone or as the last
 * line. A note quoted mid-text, or a session still open, stays NULL. Notes are left as they are.
 */
function migrateV44ToV45(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'sessions', 'closed_by', 'TEXT');
    db.prepare(
      `UPDATE sessions SET closed_by = 'rule:idle'
        WHERE closed_by IS NULL AND ended_at IS NOT NULL
          AND (notes = ? OR substr(notes, -?) = ?)`,
    ).run(LEGACY_IDLE_CLOSE_NOTE, LEGACY_IDLE_CLOSE_NOTE.length + 1, `\n${LEGACY_IDLE_CLOSE_NOTE}`);
    db.exec('PRAGMA user_version = 45');
  });
}

/**
 * v45 -> v46: `training_profile.return_clearance` and `return_clearance_on` (VW-976). Additive and
 * back-fills nothing: no answer means the question was never asked.
 */
function migrateV45ToV46(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'training_profile', 'return_clearance', 'TEXT');
    addColumnIfMissing(db, 'training_profile', 'return_clearance_on', 'TEXT');
    db.exec('PRAGMA user_version = 46');
  });
}

/**
 * v46 -> v47: `training_profile.return_break_months` (VW-1003). Additive and back-fills nothing:
 * `last_break_months` records a past break, which is not a return happening now.
 */
function migrateV46ToV47(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'training_profile', 'return_break_months', 'REAL');
    db.exec('PRAGMA user_version = 47');
  });
}

/**
 * v47 -> v48: four nullable `sets` columns for a set logged with no device (VW-1038).
 * Additive and back-fills nothing: every existing set was recorded by a device, which is
 * what a NULL `capture` means.
 */
function migrateV47ToV48(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'sets', 'capture', SET_CAPTURE_DDL);
    addColumnIfMissing(db, 'sets', 'logged_reps', SET_LOGGED_REPS_DDL);
    addColumnIfMissing(db, 'sets', 'stated_rir', SET_STATED_RIR_DDL);
    addColumnIfMissing(db, 'sets', 'load_basis', SET_LOAD_BASIS_DDL);
    db.exec('PRAGMA user_version = 48');
  });
}

/**
 * v48 -> v49: provenance on every `body_metrics` reading (VW-1009). Adds `import_batches`,
 * `weight_milestones` and four `body_metrics` columns. Every existing row was logged by hand,
 * so the column defaults mark it `manual` and nothing else is back-filled.
 *
 * The unique index moves from (user_id, recorded_at) to (user_id, recorded_at, source): a
 * date-only import lands at noon, and under the old index it would overwrite a hand-logged
 * reading at the same instant. The partial index on `source_ref` is what makes a re-import of
 * the same file write nothing.
 */
function migrateV48ToV49(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    db.exec(IMPORT_BATCHES_DDL);
    db.exec(WEIGHT_MILESTONES_DDL);
    addColumnIfMissing(db, 'body_metrics', 'source', BODY_METRIC_SOURCE_DDL);
    addColumnIfMissing(db, 'body_metrics', 'source_ref', 'TEXT');
    addColumnIfMissing(db, 'body_metrics', 'batch_id', BODY_METRIC_BATCH_DDL);
    addColumnIfMissing(db, 'body_metrics', 'day_only', BODY_METRIC_DAY_ONLY_DDL);
    db.exec('DROP INDEX IF EXISTS idx_body_metrics_user_recorded');
    db.exec(BODY_METRICS_INDEXES_SQL);
    db.exec('PRAGMA user_version = 49');
  });
}

/** The v49 indexes on `body_metrics`, recreated after the v54 rebuild drops them. */
const BODY_METRICS_INDEXES_SQL = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_body_metrics_user_recorded_source
    ON body_metrics(user_id, recorded_at, source);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_body_metrics_source_ref
    ON body_metrics(user_id, source, source_ref) WHERE source_ref IS NOT NULL;
`;

const SETUP_UNITS_DDL = 'INTEGER CHECK (units IN (1, 2))';
const SETUP_UNIT_SLOT_DDL = "TEXT CHECK (unit_slot IN ('left', 'right'))";

/**
 * v49 -> v50: the setup card's unit count and slot (VW-1054). Every existing card reads as
 * count not stated, which is what it is: nothing asked before. Nothing is back-filled, and
 * the count is never derived from the exercise name.
 */
function migrateV49ToV50(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'exercise_setups', 'units', SETUP_UNITS_DDL);
    addColumnIfMissing(db, 'exercise_setups', 'unit_slot', SETUP_UNIT_SLOT_DDL);
    db.exec('PRAGMA user_version = 50');
  });
}

/**
 * v50 -> v51: whether a set's purpose was stated (VW-1053). Every existing set reads as not
 * stated, so its report keeps the top-load rule it was rendered under. Nothing is back-filled:
 * a stored 'working' cannot say whether anyone named it.
 */
function migrateV50ToV51(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'sets', 'purpose_stated', SET_PURPOSE_STATED_DDL);
    db.exec('PRAGMA user_version = 51');
  });
}

/**
 * v51 -> v52: the limb that did a set (VW-1055), apart from the unit it ran on. Nothing is
 * back-filled: every existing set reads as not stated, so its per-side reads stay on `side`.
 */
function migrateV51ToV52(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'sets', 'limb', SET_LIMB_DDL);
    db.exec('PRAGMA user_version = 52');
  });
}

/**
 * v52 -> v53: how two units are joined (VW-1097), on the setup card and on each set. Nothing
 * is back-filled: every existing card and set reads as not recorded, never as a guess.
 */
function migrateV52ToV53(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'exercise_setups', 'coupling', COUPLING_DDL);
    addColumnIfMissing(db, 'sets', 'coupling', COUPLING_DDL);
    db.exec('PRAGMA user_version = 53');
  });
}

/**
 * v54 -> v55: rigs and equipment weight (VW-1107). `rigs` is new (created by `SCHEMA_SQL`,
 * re-stated here), and setup cards and sets gain `rig_id`. Nothing is back-filled: every card
 * and set stored before v55 names no rig, so its bar weight reads as unknown, never as 0.
 */
function migrateV54ToV55(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    db.exec(RIGS_DDL);
    addColumnIfMissing(db, 'exercise_setups', 'rig_id', RIG_ID_DDL);
    addColumnIfMissing(db, 'sets', 'rig_id', RIG_ID_DDL);
    db.exec('PRAGMA user_version = 55');
  });
}

/**
 * v55 -> v56: what a planned weight counts (VW-1176). Nothing is back-filled: no old row says
 * whether its weight is one unit's or the bar's, and a wrong guess could double the load.
 * `stepBackToV55` is the way back.
 */
function migrateV55ToV56(db: SqlDriver): void {
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'planned_exercises', 'target_weight_scale', TARGET_WEIGHT_SCALE_DDL);
    db.exec('PRAGMA user_version = 56');
  });
}

/** The v53 columns of each table the v54 rebuild copies, named so their order does not matter. */
const IMPORT_BATCHES_V53_COLUMNS =
  'id, user_id, source, file_sha256, created_at, counts_json, undone_at';
const BODY_METRICS_V53_COLUMNS =
  'id, user_id, recorded_at, bodyweight_lbs, height_in, notes, leanness_band, waist_in, ' +
  'body_fat_pct, body_fat_source, measurement_protocol, source, source_ref, batch_id, day_only';

/** True while a table's CHECK still lacks the v54 sources. */
function lacksV54Sources(db: SqlDriver, table: string): boolean {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table) as { sql: string } | undefined;
  return row !== undefined && !row.sql.includes("'clinic_scale'");
}

/** Copies `table` into a new one built by `ddl`, then swaps it in; refuses a short copy. */
function rebuildTable(
  db: SqlDriver,
  table: string,
  ddl: (name: string) => string,
  columns: string,
) {
  const next = `${table}_v54`;
  db.exec(ddl(next));
  db.exec(`INSERT INTO ${next} (${columns}) SELECT ${columns} FROM ${table}`);
  const count = (name: string): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as { n: number }).n;
  if (count(next) !== count(table)) {
    throw new Error(`${table} v54 rebuild: copied row count differs from the source`);
  }
  db.exec(`DROP TABLE ${table}`);
  db.exec(`ALTER TABLE ${next} RENAME TO ${table}`);
}

/**
 * v53 -> v54: sources for old weights (VW-1101). The source CHECK on `body_metrics` and
 * `import_batches` gains `clinic_scale` and `personal_log`, and `body_metrics` gains
 * `date_precision`. A CHECK is part of its column, so a table whose CHECK lacks the new
 * sources is rebuilt and every row copied as it is: each keeps its source, and reads as an
 * exact day. A fresh store has the v54 shape from `SCHEMA_SQL`, and a store that reached v49
 * through this build got the wider CHECK from `addColumnIfMissing`, so neither is rebuilt.
 */
function migrateV53ToV54(db: SqlDriver): void {
  const stale = ['import_batches', 'body_metrics'].filter((table) => lacksV54Sources(db, table));
  if (stale.length > 0) rebuildForV54(db, new Set(stale));
  inMigrationTransaction(db, () => {
    addColumnIfMissing(db, 'body_metrics', 'date_precision', BODY_METRIC_DATE_PRECISION_DDL);
    db.exec('PRAGMA user_version = 54');
  });
}

/**
 * Foreign keys are off for the swap, or dropping `import_batches` would clear every reading's
 * batch id through ON DELETE SET NULL. `PRAGMA foreign_keys` is a no-op inside a transaction,
 * so the toggle sits outside it, and `foreign_key_check` runs before the commit.
 */
function rebuildForV54(db: SqlDriver, stale: ReadonlySet<string>): void {
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    inMigrationTransaction(db, () => {
      if (stale.has('import_batches')) {
        rebuildTable(db, 'import_batches', importBatchesTableSql, IMPORT_BATCHES_V53_COLUMNS);
      }
      if (stale.has('body_metrics')) {
        rebuildTable(db, 'body_metrics', bodyMetricsTableSql, BODY_METRICS_V53_COLUMNS);
        db.exec(BODY_METRICS_INDEXES_SQL);
      }
      const violations = db.prepare('PRAGMA foreign_key_check').all();
      if (violations.length > 0) {
        throw new Error(
          `v54 rebuild left ${String(violations.length)} foreign-key violation(s); rolled back`,
        );
      }
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

function uiActionsNeedsRebuild(db: SqlDriver): boolean {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ui_actions'`)
    .get() as { sql: string } | undefined;
  if (row === undefined) return false;
  return !row.sql.includes("'mcp'") || !row.sql.includes('reason');
}

const UI_ACTIONS_V41_COLUMNS =
  'action_id, action_name, actor, surface, device_id, flow_id, flow_step, input_hash, ' +
  'result_status, result_code, result_json, created_at, completed_at';

function rebuildUiActions(db: SqlDriver): void {
  db.exec(uiActionsTableSql('ui_actions_v42'));
  db.exec(
    `INSERT INTO ui_actions_v42 (${UI_ACTIONS_V41_COLUMNS})
       SELECT ${UI_ACTIONS_V41_COLUMNS} FROM ui_actions`,
  );
  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  if (count('ui_actions_v42') !== count('ui_actions')) {
    throw new Error('ui_actions v42 rebuild: copied row count differs from the source');
  }
  db.exec('DROP TABLE ui_actions');
  db.exec('ALTER TABLE ui_actions_v42 RENAME TO ui_actions');
  db.exec(UI_ACTIONS_DDL);
  db.exec(UI_ACTION_DEVICE_INDEX_SQL);
}

function assertNoDuplicateAssignments(db: SqlDriver): void {
  const { pairs } = db
    .prepare(
      `SELECT COUNT(*) AS pairs FROM (
         SELECT 1 FROM program_assignments WHERE workout_template_id IS NOT NULL
           GROUP BY session_id, workout_template_id HAVING COUNT(*) > 1
         UNION ALL
         SELECT 1 FROM program_assignments WHERE planned_exercise_id IS NOT NULL
           GROUP BY session_id, planned_exercise_id HAVING COUNT(*) > 1)`,
    )
    .get() as { pairs: number };
  if (pairs === 0) return;
  throw new Error(
    `schema v41: ${String(pairs)} session and plan-target pair(s) have more than one ` +
      'program_assignments row, so the one-link-per-pair index cannot be created. Nothing was ' +
      'changed or deleted; resolve the duplicates by hand, then reopen.',
  );
}

/**
 * Row by row rather than as a SQL `CASE`, so the migration and every write path read the
 * same rule from `defaultGoalKind` and cannot drift. `planned_exercises` holds one row per
 * programmed lift, so the loop is over a table measured in hundreds.
 */
function backfillGoalKind(db: SqlDriver): void {
  const rows = db
    .prepare(
      `SELECT id, target_reps_low, target_rpe, target_velocity_loss_pct
         FROM planned_exercises WHERE goal_kind IS NULL`,
    )
    .all() as unknown as GoalKindBackfillRow[];
  const update = db.prepare('UPDATE planned_exercises SET goal_kind = ? WHERE id = ?');
  for (const row of rows) {
    const kind = defaultGoalKind({
      targetVelocityLossPct: row.target_velocity_loss_pct ?? undefined,
      targetRepsLow: row.target_reps_low ?? undefined,
      targetRpe: row.target_rpe ?? undefined,
    });
    if (kind !== null) update.run(kind, row.id);
  }
}

interface GoalKindBackfillRow {
  id: string;
  target_reps_low: number | null;
  target_rpe: number | null;
  target_velocity_loss_pct: number | null;
}

/**
 * The WHERE half every session count shares: the same predicates as
 * `listSessions` plus `userId` and `endedOnly`, never a page.
 */
function sessionCountPredicates(filter: SessionCountFilter): {
  where: string[];
  params: (string | number)[];
} {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.from !== undefined) {
    where.push('started_at >= ?');
    params.push(filter.from);
  }
  if (filter.to !== undefined) {
    where.push('started_at <= ?');
    params.push(filter.to);
  }
  if (filter.exerciseId !== undefined) {
    // VMCP-01.72b (S6): same set-level OR-subquery as `listSessions` — see
    // the comment there. A session-column-only WHERE here would silently
    // break the contract: `list` would find a session `count` doesn't.
    where.push(
      '(exercise_id = ? OR id IN (SELECT DISTINCT session_id FROM sets WHERE exercise_id = ?))',
    );
    params.push(filter.exerciseId, filter.exerciseId);
  }
  if (filter.userId !== undefined) {
    where.push('user_id = ?');
    params.push(filter.userId);
  }
  // Same owner-only default as `listSessions` (VW-169): the tier signal counts
  // through here, and a guest's sessions must not become the owner's evidence.
  if (filter.lifter === undefined) {
    where.push('lifter IS NULL');
  } else {
    where.push('lifter = ?');
    params.push(filter.lifter);
  }
  // VW-489: training-only unless the caller opts out. Sited beside the lifter
  // predicate deliberately — both answer "is this the OWNER'S REAL history",
  // and two answers that can drift apart is the bug this avoids.
  const kind = sessionKindPredicate(filter.kind);
  if (kind !== undefined) {
    where.push(kind.where);
    params.push(...kind.params);
  }
  if (filter.endedOnly === true) {
    where.push('ended_at IS NOT NULL');
  }
  return { where, params };
}

/** A const enum as a SQL `IN (...)` body. Values are code-owned, never input. */
function sqlList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(',');
}

interface UiActionRow {
  action_id: string;
  action_name: string;
  actor: string;
  surface: string;
  device_id: string | null;
  flow_id: string | null;
  flow_step: string | null;
  reason: string | null;
  summary_json: string | null;
  session_id: string | null;
  input_hash: string;
  result_status: string;
  result_code: string | null;
  result_json: string | null;
  created_at: string;
  completed_at: string | null;
}

function rowToUiAction(row: UiActionRow): StoredUiAction {
  return {
    actionId: row.action_id,
    actionName: row.action_name,
    actor: row.actor as StoredUiAction['actor'],
    surface: row.surface as StoredUiAction['surface'],
    ...(row.device_id === null ? {} : { deviceId: row.device_id }),
    ...(row.flow_id === null ? {} : { flowId: row.flow_id }),
    ...(row.flow_step === null ? {} : { flowStep: row.flow_step }),
    ...(row.reason === null ? {} : { reason: row.reason }),
    ...(row.summary_json === null ? {} : { summaryJson: row.summary_json }),
    ...(row.session_id === null ? {} : { sessionId: row.session_id }),
    inputHash: row.input_hash,
    resultStatus: row.result_status as UiActionStatus,
    ...(row.result_code === null ? {} : { resultCode: row.result_code }),
    ...(row.result_json === null ? {} : { result: JSON.parse(row.result_json) as unknown }),
    createdAt: row.created_at,
    ...(row.completed_at === null ? {} : { completedAt: row.completed_at }),
  };
}

/**
 * The `sets` indexes that name v6-only columns. Idempotent, and called from
 * both the rebuild (which drops the old table and with it every index) and the
 * fresh-DB path.
 */
function createV7SetsIndexes(db: SqlDriver): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sets_session_id ON sets(session_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_sets_user_exercise ON sets(user_id, exercise_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_sets_bilateral ON sets(bilateral_group_id);
    CREATE INDEX IF NOT EXISTS idx_sets_setup ON sets(setup_id);
    CREATE INDEX IF NOT EXISTS idx_sets_settings_hash ON sets(user_id, exercise_id, settings_hash);
  `);
}

/**
 * The `sets` table rebuild (SQLite's documented 12-step ALTER procedure).
 *
 * No-op once `sets` already carries the v6 shape, which is the fresh-DB case:
 * `SCHEMA_SQL` creates the v6 table directly and this body finds nothing to do.
 *
 * FOREIGN KEYS ARE OFF FOR THE DURATION and the result is verified with
 * `PRAGMA foreign_key_check` before the transaction commits. `PRAGMA
 * foreign_keys` is a no-op inside a transaction, so the toggle has to sit
 * outside `BEGIN`. The new FK children created by this same migration are
 * necessarily empty when this runs, so the check has nothing to fail on — but
 * it runs anyway, because "should be empty" is not a guarantee.
 *
 * `reps` is a logical child of `sets` with no `REFERENCES` clause, so
 * `DROP TABLE sets` does not cascade into it and rep payloads survive the
 * rebuild untouched.
 */
function rebuildSetsForV7(db: SqlDriver): void {
  const existing = columnNames(db, 'sets');
  if (existing.has('set_purpose')) return;

  // Pre-v5 DBs reach v6 through migrateV4ToV5, so the identity triple is
  // always present by now. Selected explicitly rather than assumed.
  const hasIdentity = existing.has('slot') && existing.has('device_id') && existing.has('side');
  if (!hasIdentity) {
    throw new Error(
      'sets is missing the v5 identity columns at the v6 rebuild; migrations ran out of order',
    );
  }

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    inMigrationTransaction(db, () => {
      db.exec(`
      CREATE TABLE sets_v7 (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        user_id TEXT REFERENCES users(id),
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL,
        partial INTEGER NOT NULL,
        partial_reason TEXT,
        training_mode TEXT,
        weight_lbs REAL,
        exercise_id TEXT,
        set_purpose TEXT NOT NULL DEFAULT 'working'
          CHECK (set_purpose IN ('working','warmup','probe','technique')),
        is_warmup INTEGER GENERATED ALWAYS AS (set_purpose = 'warmup') VIRTUAL,
        setup_id TEXT REFERENCES exercise_setups(id) ON DELETE SET NULL,
        set_index_in_session INTEGER,
        device_id TEXT,
        side TEXT CHECK (side IN ('left','right')),
        slot TEXT,
        bilateral_group_id TEXT,
        group_source TEXT CHECK (group_source IN ('live','inferred')),
        chains_lbs REAL,
        damper_level INTEGER,
        eccentric_pct REAL,
        inverse_chains INTEGER,
        assist_mode TEXT,
        settings_json TEXT,
        settings_hash TEXT,
        firmware_rep_count INTEGER,
        firmware_peak_force_lbs REAL,
        firmware_peak_power REAL,
        firmware_time_to_peak_ms INTEGER,
        firmware_rep_duration_ms INTEGER,
        firmware_reps_json TEXT,
        sample_rate_hz REAL,
        position_units TEXT CHECK (position_units IN ('device_native','meters')),
        derive_version TEXT,
        battery_pct INTEGER,
        rest_before_sec REAL,
        source TEXT NOT NULL DEFAULT 'local'
          CHECK (source IN ('local','imported','mock'))
      )
    `);

      // The backfills. Each one is either information-preserving or explicitly
      // noted as lossy in the migration notes — nothing here infers a value the
      // data never had.
      //
      //   training_mode  'Unknown' was only ever a sentinel, never a real mode.
      //                  Converting it to NULL is strictly information-preserving.
      //   weight_lbs     A stored 0 is ambiguous: missing-snapshot sentinel or a
      //                  genuine unloaded set. NULLIF collapses both to NULL and
      //                  therefore LOSES A GENUINE ZERO. Applied anyway — the
      //                  sentinel dominates (the device clamps at 5 lb and
      //                  nothing prescribes 0 lb), and an honest NULL beats a
      //                  confident wrong number. Pre-v6 NULLs must not be read as
      //                  certain gaps.
      //   exercise_id    Inherited from the parent session. Correct wherever a
      //                  session held one exercise, which is nearly all of them;
      //                  where a session was genuinely multi-exercise the
      //                  session-level value was already wrong and this
      //                  faithfully reproduces that wrongness rather than
      //                  inventing a better one.
      //   set_purpose    Historical probe rungs are indistinguishable from
      //                  working sets and are permanently lost as such.
      //   position_units Every existing row is device-native BY DEFINITION —
      //                  no conversion has ever run. This is the one place a
      //                  DEFAULT is safe, because it records what already is
      //                  rather than assuming what might be.
      //   source         Mock-adapter rows already in the DB are mislabelled
      //                  'local'; nothing distinguished them at write time and
      //                  they are NOT separable after the fact.
      //
      // Deliberately NOT backfilled: device_id / side / slot (discarded at write
      // time — historical rows are permanently side-unknown, and inferring a side
      // would manufacture data that looks measured), bilateral_group_id (a
      // heuristic pairing lacks the opposite-slot guard the live path has, so it
      // can create false pairs the live path cannot — and an inferred group still
      // yields no side), and every settings/firmware/capture column, which were
      // never captured at all.
      db.exec(`
      INSERT INTO sets_v7 (
        id, session_id, user_id, started_at, ended_at, partial, partial_reason,
        training_mode, weight_lbs, exercise_id, set_purpose,
        set_index_in_session, device_id, side, slot, position_units, source
      )
      SELECT
        s.id,
        s.session_id,
        '${LOCAL_USER_ID}',
        s.started_at,
        s.ended_at,
        s.partial,
        s.partial_reason,
        NULLIF(s.training_mode, 'Unknown'),
        NULLIF(s.weight_lbs, 0),
        (SELECT sess.exercise_id FROM sessions sess WHERE sess.id = s.session_id),
        CASE WHEN s.is_warmup = 1 THEN 'warmup' ELSE 'working' END,
        ROW_NUMBER() OVER (PARTITION BY s.session_id ORDER BY s.started_at),
        s.device_id,
        CASE WHEN s.side IN ('left','right') THEN s.side ELSE NULL END,
        s.slot,
        'device_native',
        'local'
      FROM sets s
    `);

      db.exec(`DROP TABLE sets`);
      db.exec(`ALTER TABLE sets_v7 RENAME TO sets`);
      // DROP TABLE took every index with it; recreate before the FK check.
      createV7SetsIndexes(db);

      const violations = db.prepare(`PRAGMA foreign_key_check`).all();
      if (violations.length > 0) {
        throw new Error(
          `v5→v6 sets rebuild left ${String(violations.length)} foreign-key violation(s); rolled back`,
        );
      }
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

interface SessionRow {
  id: string;
  started_at: string;
  ended_at: string | null;
  exercise_id: string | null;
  exercise_name: string | null;
  notes: string | null;
  lifter: string | null;
  diet_phase: string | null;
  pre_session_carbs_level: string | null;
  pre_session_carbs_hours_since_meal: number | null;
  catalog_version: string | null;
  kind: string | null;
  closed_by: string | null;
}

interface WeightMilestoneRow {
  id: string;
  user_id: string;
  kind: string;
  value_lbs: number;
  window_days: number | null;
  min_readings: number | null;
  starts_on: string;
  declared_at: string;
}

interface DietPhaseRow {
  id: string;
  user_id: string;
  phase: string;
  started_at: string;
  ended_at: string | null;
  declared_at: string;
  recomp_mode: string | null;
}

interface ExerciseChapterRow {
  id: string;
  user_id: string;
  exercise_id: string;
  started_at: string;
  ended_at: string | null;
  declared_at: string;
  reason: string | null;
  retired_at: string | null;
}

interface BodyMetricRow {
  id: string;
  user_id: string;
  recorded_at: string;
  bodyweight_lbs: number;
  notes: string | null;
  leanness_band: string | null;
  waist_in: number | null;
  body_fat_pct: number | null;
  body_fat_source: string | null;
  measurement_protocol: string | null;
  source: string;
  source_ref: string | null;
  batch_id: string | null;
  day_only: number;
  date_precision: string;
}

interface AdvisoryDecisionRow {
  id: string;
  user_id: string;
  session_id: string | null;
  set_id: string | null;
  code: string;
  issued_at: string;
  inputs_json: string;
  thresholds_json: string;
  algorithm_version: string;
  verdict: string;
  user_response: string | null;
  responded_at: string | null;
}

interface PriorityRow {
  id: string;
  user_id: string;
  block_id: string | null;
  horizon_weeks: number;
  kind: string;
  ref: string;
  level: string;
  declared_at: string;
  retired_at: string | null;
  mesos_held: number;
}

interface BlockScheduleRow {
  id: string;
  block_id: string;
  seq: number;
  starts_on: string | null;
  weeks_count: number;
  skips_json: string;
  kind: string;
  reason: string | null;
  changed_by: string;
  declared_at: string;
}

const INSERT_BLOCK_SCHEDULE_SQL = `
  INSERT INTO block_schedules
    (id, block_id, seq, starts_on, weeks_count, skips_json, kind, reason, changed_by, declared_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

function blockScheduleBindings(row: StoredBlockSchedule): (string | number | null)[] {
  return [
    row.id,
    row.blockId,
    row.seq,
    row.startsOn ?? null,
    row.weeksCount,
    JSON.stringify(row.skips),
    row.kind,
    row.reason ?? null,
    row.changedBy,
    row.declaredAt,
  ];
}

function rowToBlockSchedule(row: BlockScheduleRow): StoredBlockSchedule {
  const out: StoredBlockSchedule = {
    id: row.id,
    blockId: row.block_id,
    seq: row.seq,
    weeksCount: row.weeks_count,
    skips: JSON.parse(row.skips_json) as BlockScheduleSkip[],
    kind: row.kind as BlockScheduleKind,
    changedBy: row.changed_by as BlockScheduleChangedBy,
    declaredAt: row.declared_at,
  };
  if (row.starts_on !== null) out.startsOn = row.starts_on;
  if (row.reason !== null) out.reason = row.reason;
  return out;
}

interface CommitmentRow {
  id: string;
  user_id: string;
  effective_from: string;
  effective_to: string | null;
  sessions_per_week: number;
  days_json: string | null;
  declared_at: string;
  lifter_if_then: string | null;
  lifter_wording: string | null;
  revision: number;
}

function rowToCommitment(row: CommitmentRow): StoredCommitment {
  return {
    id: row.id,
    userId: row.user_id,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    sessionsPerWeek: row.sessions_per_week,
    days: row.days_json === null ? [] : (JSON.parse(row.days_json) as CommitmentDay[]),
    ifThen: row.lifter_if_then ?? '',
    wording: row.lifter_wording ?? '',
    revision: row.revision,
    declaredAt: row.declared_at,
  };
}

/**
 * Whether a declaration says exactly what the week's latest revision already says. Byte for
 * byte, order included: a retry must not bump `revision`, and a reordered day list is a
 * different week to run.
 */
function sameCommitmentContent(latest: StoredCommitment, input: DeclareCommitmentInput): boolean {
  return (
    latest.ifThen === input.ifThen &&
    latest.wording === input.wording &&
    latest.days.length === input.days.length &&
    latest.days.every(
      (day, i) => day.day === input.days[i]?.day && day.fallbackDay === input.days[i]?.fallbackDay,
    )
  );
}

function weeksExist(blockId: string): Error {
  const err = new UserFacingError(
    `block ${blockId} already has week rows; scaffoldWeeks only builds an empty block.`,
  );
  (err as Error & { code: string }).code = 'WEEKS_EXIST';
  return err;
}

function blockScheduleInvalid(blockId: string, problem: string): Error {
  const err = new UserFacingError(`block ${blockId}: ${problem}.`);
  (err as Error & { code: string }).code = 'BLOCK_SCHEDULE_INVALID';
  return err;
}

function asyncTransactionRefused(): Error {
  const err = new UserFacingError(
    'A store transaction callback returned a promise; store transactions must stay synchronous.',
  );
  (err as Error & { code: string }).code = 'STORE_TRANSACTION_ASYNC';
  return err;
}

function nestedTransactionOverlap(): Error {
  const err = new UserFacingError(
    'A nested store transaction was opened beside another one still open; nest them in sequence.',
  );
  (err as Error & { code: string }).code = 'STORE_TRANSACTION_OVERLAP';
  return err;
}

/** How long a caller transaction may stay open before it logs that it is holding the store. */
export const TRANSACTION_STALL_WARN_MS = 30_000;

/** One open level of a caller transaction. The store handed to its callback carries it. */
interface TransactionFrame {
  readonly parent: TransactionFrame | undefined;
  isOver: boolean;
}

/** What the store and every store its transactions hand out have in common. */
interface SharedConnection {
  /** See `markNewSessionsAsPractice`. */
  newSessionSource: 'local' | 'mock';
  readonly driver: SqlDriver;
  depth: number;
  /** The innermost open caller transaction. */
  open: TransactionFrame | undefined;
  queue: Promise<void>;
  /** Refuses each caller still queued, and is `undefined` once the open transaction has stalled. */
  waiting: Set<(reason: Error) => void> | undefined;
  isClosed: boolean;
}

function transactionBusy(): Error {
  const err = new UserFacingError(
    'The store is inside a caller-owned transaction, and this call came from outside it.',
  );
  (err as Error & { code: string }).code = 'STORE_TRANSACTION_BUSY';
  return err;
}

/** Ends `last` and every level still open inside it, which `fn` opened and did not await. */
function endFrames(innermost: TransactionFrame | undefined, last: TransactionFrame): void {
  for (let frame = innermost; frame !== undefined; frame = frame.parent) {
    frame.isOver = true;
    if (frame === last) return;
  }
}

function transactionStalled(): Error {
  const err = new UserFacingError(
    `The store has been held by one transaction for over ${TRANSACTION_STALL_WARN_MS / 1000} seconds, ` +
      'so this one was refused and wrote nothing. Either that transaction is slow, or it is waiting ' +
      'for this one, which it opened on the outer store instead of its own.',
  );
  (err as Error & { code: string }).code = 'STORE_TRANSACTION_BUSY';
  return err;
}

function transactionOver(): Error {
  const err = new UserFacingError(
    'This store belongs to a transaction that has ended, so nothing was read or written.',
  );
  (err as Error & { code: string }).code = 'STORE_TRANSACTION_OVER';
  return err;
}

/** Opens one transaction level: the transaction itself at depth 0, a numbered savepoint above it. */
function enterTransactionLevel(db: SqlDriver, depth: number): void {
  db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT vmcp_sp_${depth}`);
}

/** Closes the level `enterTransactionLevel` opened at `depth`, keeping or discarding its writes. */
function leaveTransactionLevel(db: SqlDriver, depth: number, keep: boolean): void {
  const savepoint = `vmcp_sp_${depth}`;
  if (keep) db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
  else db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
}

interface GoalTargetRow {
  id: string;
  priority_id: string;
  metric: string;
  exercise_id: string | null;
  anchor_reps: number | null;
  anchor_load: number | null;
  block_id: string | null;
  start_value: number;
  start_measured_at: string;
  band_low_pct_per_week: number;
  band_high_pct_per_week: number;
  committed_value: number;
  stretch_value: number;
  basis: string;
  info_level: string;
  tier_used: string;
  tier_provisional: number;
  diet_phase_at_derivation: string;
  accepted_by: string | null;
  acknowledged_stretch: number;
  derived_at: string;
  ends_at: string;
  retired_at: string | null;
  outcome: string | null;
  new_chapter_at: string | null;
}

interface SetRow {
  id: string;
  session_id: string;
  kind: string | null;
  started_at: string;
  ended_at: string;
  partial: number;
  partial_reason: string | null;
  // Nullable as of v7: the 'Unknown' / 0 sentinels are gone.
  training_mode: string | null;
  weight_lbs: number | null;
  // Generated from set_purpose — read, never written.
  is_warmup: number;
  set_purpose: string;
  slot: string | null;
  device_id: string | null;
  side: string | null;
  user_id: string | null;
  exercise_id: string | null;
  // Stamped by `stampSetSetup`, absent from `putSet`'s column list (VW-119).
  setup_id: string | null;
  set_index_in_session: number | null;
  rest_before_sec: number | null;
  battery_pct: number | null;
  source: string | null;
  position_units: string | null;
  velocity_units: string | null;
  auto_created_by: string | null;
  upgraded: number | null;
  lifter: string | null;
  sample_rate_hz: number | null;
  firmware_rep_count: number | null;
  firmware_summary_duration_ms: number | null;
  firmware_peak_force_lbs: number | null;
  firmware_peak_power: number | null;
  firmware_reps_json: string | null;
  bilateral_group_id: string | null;
  group_source: string | null;
  chains_lbs: number | null;
  damper_level: number | null;
  eccentric_pct: number | null;
  inverse_chains_lbs: number | null;
  assist_mode: string | null;
  settings_json: string | null;
  settings_hash: string | null;
  effort_context_json: string | null;
  cue_record_json: string | null;
  capture: string | null;
  logged_reps: number | null;
  stated_rir: number | null;
  load_basis: string | null;
  purpose_stated: number | null;
  limb: string | null;
  coupling: string | null;
  rig_id: string | null;
}

interface RepRow {
  id: string;
  set_id: string;
  rep_index: number;
  payload: string;
}

interface IdleRepRow {
  id: string;
  user_id: string | null;
  session_id: string | null;
  device_id: string | null;
  slot: string | null;
  side: string | null;
  observed_at: string;
  weight_lbs: number | null;
  payload: string | null;
}

interface SelfReportRow {
  id: string;
  user_id: string;
  session_id: string | null;
  set_id: string | null;
  muscle_group: string | null;
  kind: string;
  question_code: string | null;
  value_num: number | null;
  value_text: string | null;
  recorded_at: string;
}

interface IsometricMeasurementRow {
  id: string;
  measured_at: string;
  analysis_version: number;
  first_side_tested: string | null;
  duration_ms: number;
  trials_requested: number;
  rest_ms: number;
  between_sides_rest_ms: number | null;
  user_id: string | null;
  exercise_id: string | null;
  session_id: string | null;
  asymmetry_equation: string | null;
}

interface IsometricTrialRow {
  id: string;
  measurement_id: string;
  device_id: string | null;
  side: string | null;
  slot: string | null;
  trial_index: number;
  peak_force_lbs: number;
  plateau_force_lbs: number;
  plateau_start_ms: number;
  plateau_end_ms: number;
  valid: number;
  invalid_reason: string | null;
}

interface TrainingProgramRow {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  archived_at: string | null;
}

interface AccountabilityStateRow {
  user_id: string;
  state: string;
  entered_at: string;
  consecutive_misses: number;
  ghost_sends_json: string | null;
  last_inbound_at: string | null;
  last_proactive_sends_json: string | null;
  holding_until: string | null;
}

interface TrainingProfileRow {
  user_id: string;
  declared_tier: string | null;
  declared_at: string | null;
  years_training: number | null;
  history_consistent: number | null;
  ever_plateaued: number | null;
  reported_sets_per_muscle: number | null;
  goal: string | null;
  goal_set_at: string | null;
  days_available: number | null;
  days_reliable: number | null;
  onboarded_at: string | null;
  current_baseline: string | null;
  effort_tolerance: string | null;
  target: string | null;
  injuries_json: string | null;
  named_program_history: string | null;
  last_break_months: number | null;
  return_clearance: string | null;
  return_clearance_on: string | null;
  return_break_months: number | null;
  gear_json: string | null;
  avoid_json: string | null;
  attachments_json: string | null;
  provenance_json: string | null;
  updated_at: string;
}

interface ExerciseSetupRow {
  id: string;
  user_id: string;
  exercise_id: string;
  label: string | null;
  detected_at: string;
  confirmed_at: string | null;
  cluster_version: string | null;
  retired_at: string | null;
  setup_anchor: SetupCardAnchor | null;
  mount_hole: number | null;
  cable_length_setting_json: string | null;
  mode: string | null;
  units: 1 | 2 | null;
  unit_slot: StoredSide | null;
  coupling: UnitCoupling | null;
  rig_id: string | null;
}

interface ExerciseBaselineRow {
  id: string;
  user_id: string;
  exercise_id: string;
  setup_id: string | null;
  side: StoredSide | null;
  state: BaselineState;
  confidence: number | null;
  observed_sessions: number;
  anchor_count: number;
  anchor_spread: number | null;
  last_anchor_at: string | null;
  first_observed_at: string | null;
  updated_at: string;
  invalidated_at: string | null;
  invalidation_reason: string | null;
  algorithm_version: string;
  optimal_mvt: number | null;
  optimal_mvt_error_pct: number | null;
  optimal_mvt_sample_size: number | null;
  optimal_mvt_observed_v1rm: number | null;
}

/** `failure_anchors` reduced to what the RIR-velocity candidate filter reads. */
interface FailureAnchorVerdictRow {
  set_id: string | null;
  filter_verdict: FailureVerdict;
  self_reported_rir: number | null;
}

interface StaleRirVelocityModelRow {
  user_id: string;
  exercise_id: string;
  model_json: string;
}

interface RirVelocityModelRow {
  model_json: string;
  fitted_at: string;
  sample_size: number;
  fit_quality: number | null;
}

/**
 * The fit reported when the exercise has no reference 1RM at all — no set
 * carried both a load and a rep, so nothing could be placed in the intensity
 * band. Distinct from a failed fit only in its reason; both persist nothing.
 */
const EMPTY_RIR_VELOCITY_FIT: RirVelocityFit = {
  model: null,
  qualification: {
    observedSets: 0,
    qualifyingSets: 0,
    qualifyingSessions: 0,
    qualifyingPoints: 0,
    rirSpread: 0,
  },
  reason: 'no recorded set carries both a load and a rep, so there is no reference 1RM',
  pointsUsed: { failure: 0, reported: 0 },
};

/** A stored set's resistance settings, as the family classifier reads them. */
function isConstantLoadAnchor(row: FailureAnchorJoinRow): boolean {
  return (
    resistanceFamilyOf({
      trainingMode: row.training_mode ?? undefined,
      chainsLbs: row.chains_lbs ?? undefined,
      inverseChainsLbs: row.inverse_chains_lbs ?? undefined,
      eccentricPct: row.eccentric_pct ?? undefined,
      damperLevel: row.damper_level ?? undefined,
    }) === 'constant'
  );
}

/** `failure_anchors` joined to its set row for the session bucket. */
interface FailureAnchorJoinRow {
  training_mode: string | null;
  chains_lbs: number | null;
  inverse_chains_lbs: number | null;
  eccentric_pct: number | null;
  damper_level: number | null;
  session_id: string | null;
  observed_at: string;
  terminal_velocity_mps: number | null;
  setup_id: string | null;
}

interface TrainingBlockRow {
  id: string;
  program_id: string;
  order_index: number;
  name: string;
  focus: string | null;
  weeks_count: number;
  notes: string | null;
}

interface TrainingWeekRow {
  id: string;
  block_id: string;
  order_index: number;
  name: string | null;
  phase_type: string | null;
  is_deload: number;
  week_index: number | null;
}

/**
 * Shared by `putWorkoutTemplate` and the transactional plan import, so the two
 * write paths cannot drift into disagreeing about which columns an upsert
 * touches. Upsert in place rather than `INSERT OR REPLACE`: `planned_exercises`
 * and `program_assignments` are FK children of `workout_templates`, and a
 * delete-then-insert would cascade them away on every re-import.
 */
const WORKOUT_TEMPLATE_UPSERT_SQL = `INSERT INTO workout_templates
   (id, week_id, day_label, name, notes, order_index, external_id)
 VALUES (?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
   week_id = excluded.week_id,
   day_label = excluded.day_label,
   name = excluded.name,
   notes = excluded.notes,
   order_index = excluded.order_index,
   external_id = excluded.external_id`;

const PLANNED_EXERCISE_UPSERT_SQL = `INSERT INTO planned_exercises
   (id, workout_template_id, exercise_id, order_index, target_sets,
    target_reps_low, target_reps_high, target_weight_lbs, target_rpe,
    rest_sec, notes, target_tempo_json, training_intent, goal_kind,
    target_velocity_loss_pct, rest_learning, external_id, target_rir,
    target_weight_scale, load_reason_json, target_load_basis)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
   workout_template_id = excluded.workout_template_id,
   exercise_id = excluded.exercise_id,
   order_index = excluded.order_index,
   target_sets = excluded.target_sets,
   target_reps_low = excluded.target_reps_low,
   target_reps_high = excluded.target_reps_high,
   target_weight_lbs = excluded.target_weight_lbs,
   target_rpe = excluded.target_rpe,
   rest_sec = excluded.rest_sec,
   notes = excluded.notes,
   target_tempo_json = excluded.target_tempo_json,
   training_intent = excluded.training_intent,
   goal_kind = excluded.goal_kind,
   target_velocity_loss_pct = excluded.target_velocity_loss_pct,
   rest_learning = excluded.rest_learning,
   external_id = excluded.external_id,
   target_rir = excluded.target_rir,
   target_weight_scale = excluded.target_weight_scale,
   load_reason_json = excluded.load_reason_json,
   target_load_basis = excluded.target_load_basis`;

interface WorkoutTemplateRow {
  id: string;
  week_id: string;
  day_label: string | null;
  name: string;
  notes: string | null;
  order_index: number;
  external_id: string | null;
}

interface PlannedExerciseRow {
  id: string;
  workout_template_id: string;
  exercise_id: string;
  order_index: number;
  target_sets: number;
  target_reps_low: number | null;
  target_reps_high: number | null;
  target_weight_lbs: number | null;
  target_rpe: number | null;
  rest_sec: number | null;
  notes: string | null;
  target_tempo_json: string | null;
  training_intent: string | null;
  goal_kind: string | null;
  target_velocity_loss_pct: number | null;
  rest_learning: number;
  external_id: string | null;
  target_rir: number | null;
  target_weight_scale: string | null;
  load_reason_json: string | null;
  target_load_basis: string | null;
}

interface ProgramAssignmentRow {
  id: string;
  session_id: string;
  planned_exercise_id: string | null;
  workout_template_id: string | null;
  assigned_at: string;
}

/** The session upsert; the last parameter is the phase covering the start, stamped only on an unlabelled stored row. */
/**
 * True for the one row of `fa` that speaks for its set: a newer filter leaves the older one's row
 * in place. Binds the current filter version.
 */
const IS_LATEST_VERDICT = `fa.rowid = (
  SELECT rowid FROM failure_anchors WHERE set_id = fa.set_id
   ORDER BY filter_version = ? DESC, rowid DESC LIMIT 1)`;

const PUT_SESSION_SQL = `
  INSERT INTO sessions
    (id, started_at, ended_at, exercise_id, exercise_name, notes, lifter, diet_phase,
     pre_session_carbs_level, pre_session_carbs_hours_since_meal, catalog_version, kind,
     closed_by, source)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    started_at = excluded.started_at,
    ended_at = COALESCE(sessions.ended_at, excluded.ended_at),
    exercise_id = excluded.exercise_id,
    exercise_name = excluded.exercise_name,
    notes = excluded.notes,
    closed_by = COALESCE(sessions.closed_by, excluded.closed_by),
    diet_phase = CASE WHEN sessions.lifter IS NULL THEN ? END`;

/** The `AND ...` tail that keeps named sessions and later sets out of a recency read (VW-642). */
function recencyExclusionClause(filter: {
  excludeSessionIds?: readonly string[];
  startedBefore?: string;
}): { sql: string; params: string[] } {
  const excluded = filter.excludeSessionIds ?? [];
  const params = [...excluded];
  let sql =
    excluded.length === 0 ? '' : ` AND session_id NOT IN (${excluded.map(() => '?').join(', ')})`;
  if (filter.startedBefore !== undefined) {
    sql += ' AND started_at < ?';
    params.push(filter.startedBefore);
  }
  return { sql, params };
}

/** The `device_events` kind of a unit that may still run a guided load: one row a unit (VW-1201). */
const GUIDED_LOAD_MARK = 'guided_load_may_run';
/** The kind of a unit last seen with a load on: one row a unit (VW-1281). */
const LOAD_RECORD = 'load_on';

interface LoadRecordRow {
  device_id: string;
  slot: string | null;
  at: string;
  detail_json: string | null;
}

function rowToLoadRecord({ device_id, slot, at, detail_json }: LoadRecordRow): StoredLoadRecord {
  const { weightLbs, isPractice } = readLoadDetail(detail_json);
  return {
    deviceId: device_id,
    slotId: slot ?? '',
    weightLbs: typeof weightLbs === 'number' ? weightLbs : null,
    at,
    isPractice: typeof isPractice === 'boolean' ? isPractice : null,
  };
}

function readLoadDetail(json: string | null): { weightLbs?: unknown; isPractice?: unknown } {
  try {
    return (JSON.parse(json ?? '{}') ?? {}) as { weightLbs?: unknown; isPractice?: unknown };
  } catch {
    return {};
  }
}

/** SQLite-backed implementation of `SessionStore`. */
export class SqliteSessionStore implements SessionStore {
  /**
   * `frame` is absent on the store itself. A transaction hands its callback a second store on
   * the same connection that carries the frame, and only the innermost open one may be used.
   */
  private constructor(
    private readonly shared: SharedConnection,
    private readonly frame?: TransactionFrame,
  ) {}

  /** Every statement goes through here, so no other caller can join an open transaction. */
  private get db(): SqlDriver {
    if (this.shared.open === this.frame) return this.shared.driver;
    throw this.frame?.isOver === true ? transactionOver() : transactionBusy();
  }

  private get transactionDepth(): number {
    return this.shared.depth;
  }

  /**
   * The one way a store method opens a transaction (VW-512). At depth 0 it takes
   * the write lock up front (BEGIN IMMEDIATE); inside an open one it is a depth-numbered savepoint, so
   * an inner throw undoes only the inner writes and the caller decides the rest.
   * Synchronous by construction: a callback that returns a thenable is refused.
   */
  private atomically<T>(fn: () => T): T {
    const { shared, db, transactionDepth: depth } = this;
    enterTransactionLevel(db, depth);
    shared.depth = depth + 1;
    try {
      const result = fn();
      if (isThenable(result)) throw asyncTransactionRefused();
      leaveTransactionLevel(db, depth, true);
      return result;
    } catch (err) {
      leaveTransactionLevel(db, depth, false);
      throw err;
    } finally {
      shared.depth = depth;
    }
  }

  async transaction<T>(fn: (tx: SessionStore) => Promise<T>): Promise<T> {
    const { shared, frame } = this;
    if (frame !== undefined) {
      if (frame.isOver) throw transactionOver();
      if (shared.open !== frame) throw nestedTransactionOverlap();
      return this.nestedTransaction(fn);
    }
    const previous = shared.queue;
    let releaseTurn!: () => void;
    shared.queue = new Promise<void>((resolve) => (releaseTurn = resolve));
    try {
      await this.waitForTurn(previous);
      return await this.ownedTransaction(fn);
    } finally {
      releaseTurn();
    }
  }

  /**
   * For sync, which reads and writes rows by column: runs `work` in one transaction once no other is
   * open. `work` must be synchronous, and must not keep `db` or `tx`.
   */
  inSyncTransaction<T>(work: (db: SqlDriver, tx: SqliteSessionStore) => T): Promise<T> {
    return this.transaction(async (tx) => {
      const own = tx as SqliteSessionStore;
      const result = work(own.db, own);
      if (isThenable(result)) throw asyncTransactionRefused();
      return result;
    });
  }

  /**
   * Resolves when `previous` ends. Refused if the open transaction stalls first: it may be waiting
   * for this very call, and then neither would ever end (VW-1301).
   */
  private waitForTurn(previous: Promise<void>): Promise<void> {
    const { shared } = this;
    return new Promise((resolve, reject) => {
      if (shared.waiting === undefined) return reject(transactionStalled());
      const { waiting } = shared;
      waiting.add(reject);
      void previous.then(() => {
        waiting.delete(reject);
        resolve();
      });
    });
  }

  private async ownedTransaction<T>(fn: (tx: SessionStore) => Promise<T>): Promise<T> {
    const cancelYieldSentinel = onNextTurn(() =>
      log.warn('store.transaction spanned an event-loop turn; foreign store calls during it throw'),
    );
    const stallSentinel = setTimeout(() => {
      log.warn(
        `store.transaction still open after ${TRANSACTION_STALL_WARN_MS} ms; the store is held`,
      );
      const { waiting } = this.shared;
      this.shared.waiting = undefined;
      waiting?.forEach((refuse) => refuse(transactionStalled()));
    }, TRANSACTION_STALL_WARN_MS);
    quietTimer(stallSentinel);
    try {
      return await this.nestedTransaction(fn);
    } finally {
      cancelYieldSentinel();
      clearTimeout(stallSentinel);
      this.shared.waiting ??= new Set();
    }
  }

  /**
   * Opens one level, the owned one included, hands `fn` the only store allowed inside it, and
   * closes the level.
   */
  private async nestedTransaction<T>(fn: (tx: SessionStore) => Promise<T>): Promise<T> {
    const { shared, db, transactionDepth: depth } = this;
    enterTransactionLevel(db, depth);
    const frame: TransactionFrame = { parent: this.frame, isOver: false };
    shared.depth = depth + 1;
    shared.open = frame;
    try {
      const result = await fn(new SqliteSessionStore(shared, frame));
      if (frame.isOver) throw transactionOver();
      if (shared.open !== frame) throw nestedTransactionOverlap();
      leaveTransactionLevel(db, depth, true);
      return result;
    } catch (err) {
      if (!frame.isOver) leaveTransactionLevel(db, depth, false);
      throw err;
    } finally {
      // Already over when the transaction around it ended first and undid this level with its own.
      if (!frame.isOver) {
        endFrames(shared.open, frame);
        shared.open = frame.parent;
        shared.depth = depth;
      }
    }
  }

  /**
   * Open (or create) the SQLite database at `path`. Detects schema version
   * mismatch and concurrent-writer lock contention before returning a
   * usable store. On any failure, the underlying handle is closed before
   * the error is rethrown so partial-init cleanup in `bootstrapState()`
   * does not have to track a half-open DB.
   */
  static open(path: string): SqliteSessionStore {
    let db: SqlDriver;
    try {
      db = openDriver(path);
    } catch (err) {
      if (isSqliteBusy(err)) {
        throw createLockedError(path, err);
      }
      throw err;
    }
    return SqliteSessionStore.openOn(db, path);
  }

  /**
   * The second half of `open`: checks and upgrades the database behind `db`, whichever driver
   * that is. The store owns `db` from here, and closes it if this fails. `path` is only the
   * name used in error messages.
   */
  static openOn(db: SqlDriver, path: string): SqliteSessionStore {
    try {
      // Foreign-key enforcement is off by default in SQLite. The v3 planning
      // tree relies on ON DELETE CASCADE / SET NULL, so it MUST be on for
      // every connection. Set before the schema runs so any seed inserts
      // also see the constraints.
      db.exec('PRAGMA foreign_keys = ON');
      checkSchemaVersion(db, path);
      probeWriteLock(db, path);
      // After the probe, so a live incumbent is still rejected at once; from
      // here on a brief overlapping lock is waited out rather than thrown.
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      db.exec(SCHEMA_SQL);
      applyMigrations(db);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      return new SqliteSessionStore({
        driver: db,
        depth: 0,
        newSessionSource: 'local',
        open: undefined,
        queue: Promise.resolve(),
        waiting: new Set(),
        isClosed: false,
      });
    } catch (err) {
      try {
        db.close();
      } catch {
        // ignore — original error is what we want to surface.
      }
      // Schema-version reads can themselves hit SQLITE_BUSY when another
      // process holds an exclusive lock. Convert those to the friendly
      // lock error so callers see the VMCP_DB_PATH guidance once, not a
      // raw "database is locked" surprise.
      const e = err as Error & { code?: string };
      if (e.code !== 'SCHEMA_INCOMPATIBLE' && isSqliteBusy(err)) {
        throw createLockedError(path, err);
      }
      throw err;
    }
  }

  /**
   * Every session started from here on was made on practice units, whatever makes it. It keeps that
   * mark for good, so that it never syncs, also after a later start with real units (VW-1304).
   */
  markNewSessionsAsPractice(): void {
    this.shared.newSessionSource = 'mock';
  }

  async putSession(s: StoredSession): Promise<void> {
    // source is stamped once too: a session started on practice units stays a practice one.
    // catalog_version and kind are deliberately outside the ON CONFLICT UPDATE
    // SET below: both are stamped once at session.start, and every re-put path
    // (session.end, the guided-load reap) rebuilds the row from LIVE state,
    // which carries neither — so updating them here would null out the stamp on
    // every close. For `kind` that is not a lost annotation but a lost session:
    // a NULL kind reads as unreviewed, and unreviewed is excluded from every
    // lifter-facing read, so the workout that just finished would vanish from
    // training days, tier, goals, reports and calibration the moment it ended
    // (VW-489). `setSessionKind` and `setSessionKindWhere` are the only paths
    // that change an existing row's kind, which is what makes marking auditable.
    //
    // lifter and the carb columns are held out for the same reason (VW-584):
    // `patchSession` owns them after start, and a re-put from one process's live
    // state would revert a patch another process made. The diet-phase stamp
    // therefore follows the STORED label, the one that survives the re-put.
    //
    // closed_by is first-writer-wins (VW-919): a re-put that carries none, or a
    // later session.end after the idle rule already closed the row, keeps it.
    // ended_at follows the same rule (VW-960): the first end stamps it, and a
    // later re-put cannot move it or reopen the row.
    this.atomically(() => {
      // Derived here, never taken from the caller: the stamp's whole job is
      // to agree with the table for a session written now, and a tool that
      // could pass its own value would be a second, disagreeing writer.
      const phase = this.dietPhaseCovering(s.startedAt);
      this.db
        .prepare(PUT_SESSION_SQL)
        .run(
          s.id,
          s.startedAt,
          s.endedAt ?? null,
          s.exerciseId ?? null,
          s.exerciseName ?? null,
          s.notes ?? null,
          s.lifter ?? null,
          s.lifter === undefined ? phase : null,
          s.preSessionCarbs?.level ?? null,
          s.preSessionCarbs?.hoursSinceLastMeal ?? null,
          s.catalogVersion ?? null,
          s.kind ?? null,
          s.closedBy ?? null,
          this.shared.newSessionSource,
          phase,
        );
    });
    return Promise.resolve();
  }

  async patchSession(sessionId: string, patch: SessionPatch): Promise<StoredSession | undefined> {
    return Promise.resolve(
      this.atomically(() => {
        const row = this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(sessionId) as
          | SessionRow
          | undefined;
        const next = row === undefined ? undefined : patchedSession(rowToSession(row), patch);
        if (next !== undefined) this.writeSessionPatch(next);
        return next;
      }),
    );
  }

  /** The patchable columns only; the rest of the row stays as another writer left it. */
  private writeSessionPatch(s: StoredSession): void {
    this.db
      .prepare(
        `UPDATE sessions SET exercise_id = ?, exercise_name = ?, lifter = ?, diet_phase = ?,
           pre_session_carbs_level = ?, pre_session_carbs_hours_since_meal = ?
         WHERE id = ?`,
      )
      .run(
        s.exerciseId ?? null,
        s.exerciseName ?? null,
        s.lifter ?? null,
        this.stampableDietPhase(s),
        s.preSessionCarbs?.level ?? null,
        s.preSessionCarbs?.hoursSinceLastMeal ?? null,
        s.id,
      );
  }

  /** The phase to stamp on `s`, or `null`: a labelled session is a guest's and never carries the owner's phase. */
  private stampableDietPhase(s: StoredSession): string | null {
    if (s.lifter !== undefined) return null;
    return this.dietPhaseCovering(s.startedAt);
  }

  /**
   * The owner's phase covering `startedAt`, or `null`. Both `session.start` and
   * `session.end` re-put the row, so this is recomputed on each — a
   * correction declared mid-session is picked up rather than frozen.
   */
  private dietPhaseCovering(startedAt: string): string | null {
    return this.findDietPhaseCovering(LOCAL_USER_ID, startedAt, startedAt)?.phase ?? null;
  }

  /**
   * The kind to stamp on a set (VW-489): whatever its session says, or NULL when
   * the session row is not there yet. NULL is the fail-closed answer — an
   * unreviewed set is excluded, never counted as training on a guess.
   */
  private sessionKindOf(sessionId: string): string | null {
    const row = this.db.prepare(`SELECT kind FROM sessions WHERE id = ?`).get(sessionId) as
      | { kind: string | null }
      | undefined;
    return row?.kind ?? null;
  }

  async putSet(s: StoredSet): Promise<void> {
    // `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`: the latter is a
    // delete-then-insert, and `sets` is the parent of `reps`. The re-put paths
    // (force-end on disconnect followed by an explicit re-end) hit the conflict
    // branch on every retry — see the #79 regression on `sessions`.
    // EVERY WRITTEN COLUMN MUST APPEAR IN BOTH LISTS. A column present in the
    // INSERT but missing from the DO UPDATE silently never updates on a re-put,
    // which is invisible until a force-end/re-end retry writes the wrong value.
    // `is_warmup` is absent by design — it is a generated column as of v6 and
    // SQLite rejects writes to it; `set_purpose` is the stored value.
    // Two deliberate exceptions (VW-583): `lifter` and `limb` (VW-1055) are written on
    // insert only, because `patchSetLifter` and `patchSetLimb` own them, and a re-put carrying
    // no group keeps the one `patchSetBilateralGroup` stamped. A re-put comes
    // from a live snapshot that sees neither write.
    const upsertSet = this.db.prepare(
      `INSERT INTO sets
         (id, session_id, user_id, started_at, ended_at, partial, partial_reason,
          training_mode, weight_lbs, set_purpose, slot, device_id, side,
          exercise_id, set_index_in_session, rest_before_sec, battery_pct,
          source, position_units, velocity_units, auto_created_by, upgraded, lifter, kind,
          sample_rate_hz,
          firmware_rep_count, firmware_summary_duration_ms,
          firmware_peak_force_lbs, firmware_peak_power, firmware_reps_json,
          bilateral_group_id, group_source,
          chains_lbs, damper_level, eccentric_pct, inverse_chains_lbs, assist_mode,
          settings_json, settings_hash, effort_context_json, cue_record_json,
          capture, logged_reps, stated_rir, load_basis, purpose_stated, limb,
          coupling, rig_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         session_id = excluded.session_id,
         user_id = excluded.user_id,
         started_at = excluded.started_at,
         ended_at = excluded.ended_at,
         partial = excluded.partial,
         partial_reason = excluded.partial_reason,
         training_mode = excluded.training_mode,
         weight_lbs = excluded.weight_lbs,
         set_purpose = excluded.set_purpose,
         slot = excluded.slot,
         device_id = excluded.device_id,
         side = excluded.side,
         exercise_id = excluded.exercise_id,
         set_index_in_session = excluded.set_index_in_session,
         rest_before_sec = excluded.rest_before_sec,
         battery_pct = excluded.battery_pct,
         source = excluded.source,
         position_units = excluded.position_units,
         velocity_units = excluded.velocity_units,
         auto_created_by = excluded.auto_created_by,
         upgraded = excluded.upgraded,
         kind = excluded.kind,
         sample_rate_hz = excluded.sample_rate_hz,
         firmware_rep_count = excluded.firmware_rep_count,
         firmware_summary_duration_ms = excluded.firmware_summary_duration_ms,
         firmware_peak_force_lbs = excluded.firmware_peak_force_lbs,
         firmware_peak_power = excluded.firmware_peak_power,
         firmware_reps_json = excluded.firmware_reps_json,
         bilateral_group_id = coalesce(excluded.bilateral_group_id, sets.bilateral_group_id),
         group_source = CASE WHEN excluded.bilateral_group_id IS NULL
                             THEN sets.group_source ELSE excluded.group_source END,
         chains_lbs = excluded.chains_lbs,
         damper_level = excluded.damper_level,
         eccentric_pct = excluded.eccentric_pct,
         inverse_chains_lbs = excluded.inverse_chains_lbs,
         assist_mode = excluded.assist_mode,
         settings_json = excluded.settings_json,
         settings_hash = excluded.settings_hash,
         effort_context_json = excluded.effort_context_json,
         cue_record_json = excluded.cue_record_json,
         capture = excluded.capture,
         logged_reps = excluded.logged_reps,
         stated_rir = excluded.stated_rir,
         load_basis = excluded.load_basis,
         purpose_stated = excluded.purpose_stated,
         coupling = coalesce(excluded.coupling, sets.coupling),
         rig_id = coalesce(excluded.rig_id, sets.rig_id)`,
    );
    const deleteReps = this.db.prepare(`DELETE FROM reps WHERE set_id = ?`);
    const insertRep = this.db.prepare(
      `INSERT INTO reps (id, set_id, rep_index, payload) VALUES (?, ?, ?, ?)`,
    );

    this.atomically(() => {
      upsertSet.run(
        s.id,
        s.sessionId,
        s.userId ?? null,
        s.startedAt,
        s.endedAt,
        s.partial ? 1 : 0,
        s.partialReason ?? null,
        s.trainingMode ?? null,
        s.weightLbs ?? null,
        setPurposeOf(s),
        s.slot ?? null,
        s.deviceId ?? null,
        s.side ?? null,
        s.exerciseId ?? null,
        s.setIndexInSession ?? null,
        s.restBeforeSec ?? null,
        s.batteryPct ?? null,
        // NOT NULL with a column DEFAULT of 'local'. Binding an explicit NULL
        // overrides the default and violates the constraint, so the default is
        // reproduced here. Not a sentinel: a row this server wrote genuinely IS
        // local provenance unless the adapter says otherwise.
        s.source ?? 'local',
        s.positionUnits ?? null,
        s.velocityUnits ?? null,
        s.autoCreatedBy ?? null,
        s.upgraded === true ? 1 : null,
        s.lifter ?? null,
        // Derived from the session, never taken from the caller — the same
        // reason `stampableDietPhase` is: two writers for one fact drift.
        this.sessionKindOf(s.sessionId),
        s.sampleRateHz ?? null,
        s.firmwareRepCount ?? null,
        s.firmwareSummaryDurationMs ?? null,
        s.firmwarePeakForceLbs ?? null,
        s.firmwarePeakPower ?? null,
        s.firmwareRepsJson ?? null,
        s.bilateralGroupId ?? null,
        s.groupSource ?? null,
        s.chainsLbs ?? null,
        s.damperLevel ?? null,
        s.eccentricPct ?? null,
        s.inverseChainsLbs ?? null,
        s.assistMode ?? null,
        s.settingsJson ?? null,
        s.settingsHash ?? null,
        s.effortContext === undefined ? null : JSON.stringify(s.effortContext),
        s.cueRecord === undefined ? null : JSON.stringify(s.cueRecord),
        s.capture ?? null,
        s.loggedReps ?? null,
        s.statedRir ?? null,
        s.loadBasis ?? null,
        s.purposeStated === true ? 1 : null,
        s.limb ?? null,
        s.coupling ?? null,
        s.rigId ?? null,
      );
      deleteReps.run(s.id);
      for (const rep of s.reps) {
        insertRep.run(
          rep.id,
          rep.setId,
          rep.index,
          serializeRepPayload(rep, `SqliteSessionStore.putSet: rep ${rep.id}`),
        );
      }
    });
    return Promise.resolve();
  }

  async getSession(id: string): Promise<StoredSession | undefined> {
    const row = this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as
      | SessionRow
      | undefined;
    return Promise.resolve(row ? rowToSession(row) : undefined);
  }

  async getSet(id: string): Promise<StoredSet | undefined> {
    const row = this.db.prepare(`SELECT * FROM sets WHERE id = ?`).get(id) as SetRow | undefined;
    if (!row) return Promise.resolve(undefined);
    const reps = this.loadRepsForSet(row.id);
    return Promise.resolve(rowToSet(row, reps));
  }

  async patchSetLifter(setId: string, lifter: string | null): Promise<StoredSet | undefined> {
    // One column, never a `putSet` round-trip: that re-inserts the reps it read (VW-536).
    return Promise.resolve(
      this.atomically(() => {
        const row = this.db
          .prepare(`UPDATE sets SET lifter = ? WHERE id = ? RETURNING *`)
          .get(lifter, setId) as SetRow | undefined;
        return row === undefined ? undefined : rowToSet(row, this.loadRepsForSet(row.id));
      }),
    );
  }

  async patchSetLimb(setId: string, limb: StoredLimb | null): Promise<StoredSet | undefined> {
    // One column, never a `putSet` round-trip, for the reason `patchSetLifter` gives.
    return Promise.resolve(
      this.atomically(() => {
        const row = this.db
          .prepare(`UPDATE sets SET limb = ? WHERE id = ? RETURNING *`)
          .get(limb, setId) as SetRow | undefined;
        return row === undefined ? undefined : rowToSet(row, this.loadRepsForSet(row.id));
      }),
    );
  }

  async patchSetBilateralGroup(
    setId: string,
    groupId: string,
    source: 'live' | 'inferred',
  ): Promise<StoredSet | undefined> {
    // Two columns, never a `putSet` round-trip: that re-inserts the reps it read (VW-583).
    return Promise.resolve(
      this.atomically(() => {
        const row = this.db
          .prepare(
            `UPDATE sets SET bilateral_group_id = ?, group_source = ? WHERE id = ? RETURNING *`,
          )
          .get(groupId, source, setId) as SetRow | undefined;
        return row === undefined ? undefined : rowToSet(row, this.loadRepsForSet(row.id));
      }),
    );
  }

  async listSessions(filter: SessionListFilter): Promise<StoredSession[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.from !== undefined) {
      where.push('started_at >= ?');
      params.push(filter.from);
    }
    if (filter.to !== undefined) {
      where.push('started_at <= ?');
      params.push(filter.to);
    }
    if (filter.exerciseId !== undefined) {
      // VMCP-01.72b (H1): the session row's own `exercise_id` column is
      // last-write-wins once `session.set_exercise` lets one session hold
      // several exercises — a session that trained squat then bench persists
      // with exercise_id = 'bench-press', so a query for 'back-squat' would
      // silently drop it even though it has real squat sets. Also match via
      // the SETS the session actually recorded, which are set-level and
      // authoritative post-cutover; the session-column check stays so
      // pre-cutover / name-only sessions with no per-set exerciseId keep
      // matching exactly as before.
      where.push(
        '(exercise_id = ? OR id IN (SELECT DISTINCT session_id FROM sets WHERE exercise_id = ?))',
      );
      params.push(filter.exerciseId, filter.exerciseId);
    }
    // VW-169: owner-only unless a lifter is named. A guest's session is real
    // history, but it is not the OWNER's history, and the default a caller
    // gets when it says nothing must be the one that keeps the two apart.
    if (filter.lifter === undefined) {
      where.push('lifter IS NULL');
    } else {
      where.push('lifter = ?');
      params.push(filter.lifter);
    }
    // VW-489: training-only unless the caller opts out (`session-kind.ts`).
    const kind = sessionKindPredicate(filter.kind);
    if (kind !== undefined) {
      where.push(kind.where);
      params.push(...kind.params);
    }
    const direction = filter.sort === 'startedAt:asc' ? 'ASC' : 'DESC';
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;
    const sql =
      `SELECT * FROM sessions` +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ` ORDER BY started_at ${direction} LIMIT ? OFFSET ?`;
    const rows = this.db.prepare(sql).all(...params, limit, offset) as unknown as SessionRow[];
    return Promise.resolve(rows.map(rowToSession));
  }

  async listOpenSessions(): Promise<StoredSession[]> {
    const rows = this.db
      .prepare(`SELECT * FROM sessions WHERE ended_at IS NULL ORDER BY started_at ASC`)
      .all() as unknown as SessionRow[];
    return Promise.resolve(rows.map(rowToSession));
  }

  async getLastRepAt(sessionId: string): Promise<string | undefined> {
    const row = this.db
      .prepare(
        `SELECT MAX(at) AS at FROM (
           SELECT MAX(observed_at) AS at FROM idle_reps WHERE session_id = ?
           UNION ALL
           SELECT MAX(ended_at) AS at FROM sets
            WHERE session_id = ? AND id IN (SELECT set_id FROM reps)
         )`,
      )
      .get(sessionId, sessionId) as { at: string | null } | undefined;
    return Promise.resolve(row?.at ?? undefined);
  }

  async countSessions(filter: SessionCountFilter = {}): Promise<number> {
    const { where, params } = sessionCountPredicates(filter);
    // `sort` / `limit` / `offset` are intentionally not applied: they describe
    // a page, and the count of a page is not a count.
    const sql =
      `SELECT COUNT(*) AS n FROM sessions` + (where.length ? ` WHERE ${where.join(' AND ')}` : '');
    const row = this.db.prepare(sql).get(...params) as { n: number } | undefined;
    return Promise.resolve(row?.n ?? 0);
  }

  async getSessionDateSpan(filter: SessionCountFilter = {}): Promise<SessionDateSpan> {
    const { where, params } = sessionCountPredicates(filter);
    const sql =
      `SELECT MIN(started_at) AS first, MAX(started_at) AS last FROM sessions` +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '');
    const row = this.db.prepare(sql).get(...params) as
      | { first: string | null; last: string | null }
      | undefined;
    return Promise.resolve({ first: row?.first ?? null, last: row?.last ?? null });
  }

  async listTrainingDayInstants(filter: SessionCountFilter = {}): Promise<string[]> {
    const { where, params } = sessionCountPredicates(filter);
    // Correlated subqueries rather than a JOIN so the shared predicates above
    // stay unqualified: `sessions` and `sets` both carry started_at, ended_at,
    // lifter and kind, and a join would make every one of them ambiguous.
    const working = `SELECT 1 FROM sets WHERE session_id = sessions.id AND set_purpose = 'working'`;
    const lastWorkingEnd =
      `SELECT MAX(ended_at) FROM sets ` +
      `WHERE session_id = sessions.id AND set_purpose = 'working'`;
    const sql =
      `SELECT COALESCE(ended_at, (${lastWorkingEnd})) AS instant FROM sessions ` +
      `WHERE ${where.join(' AND ')} AND EXISTS (${working}) ORDER BY started_at ASC`;
    const rows = this.db.prepare(sql).all(...params) as { instant: string | null }[];
    return Promise.resolve(
      rows.map((row) => row.instant).filter((instant): instant is string => instant !== null),
    );
  }

  async listSessionReviewRows(
    filter: { kind?: SessionReviewKindFilter } = {},
  ): Promise<SessionReviewRow[]> {
    // Owner-only, like every other history read: a guest's session is not the
    // owner's to classify. `kind` here admits 'unreviewed', which no analytic
    // read ever asks for and which is the whole point of this one.
    const where = ['lifter IS NULL'];
    const params: string[] = [];
    if (filter.kind === 'unreviewed') {
      where.push('kind IS NULL');
    } else {
      const kind = sessionKindPredicate(filter.kind ?? 'any');
      if (kind !== undefined) {
        where.push(kind.where);
        params.push(...kind.params);
      }
    }
    const perSession = (columns: string) =>
      `(SELECT ${columns} FROM sets WHERE session_id = sessions.id)`;
    const rows = this.db
      .prepare(
        `SELECT id, started_at, ended_at, exercise_id, exercise_name, kind,
                ${perSession('COUNT(*)')} AS set_count,
                ${perSession(`COUNT(*) FILTER (WHERE set_purpose = 'working')`)} AS working_count,
                ${perSession(`MAX(weight_lbs) FILTER (WHERE set_purpose = 'working')`)} AS top_load,
                ${perSession('MAX(ended_at)')} AS last_set_ended_at,
                ${perSession(`MAX(ended_at) FILTER (WHERE set_purpose = 'working')`)}
                  AS last_working_set_ended_at,
                EXISTS (SELECT 1 FROM program_assignments WHERE session_id = sessions.id) AS planned
           FROM sessions
          WHERE ${where.join(' AND ')}
          ORDER BY started_at DESC`,
      )
      .all(...params) as unknown as SessionReviewSqlRow[];
    return Promise.resolve(rows.map(rowToSessionReviewRow));
  }

  async setSessionKind(sessionIds: readonly string[], kind: SessionKind): Promise<number> {
    if (sessionIds.length === 0) return Promise.resolve(0);
    const placeholders = sessionIds.map(() => '?').join(', ');
    return Promise.resolve(
      this.atomically(() => {
        // One transaction over both tables. `sets.kind` is denormalised from the
        // session, so a partial write would leave the set-level readers and the
        // session-level ones disagreeing about the same bout.
        const sessions = this.db
          .prepare(`UPDATE sessions SET kind = ? WHERE id IN (${placeholders})`)
          .run(kind, ...sessionIds);
        this.db
          .prepare(`UPDATE sets SET kind = ? WHERE session_id IN (${placeholders})`)
          .run(kind, ...sessionIds);
        return Number(sessions.changes);
      }),
    );
  }

  async setSessionKindWhere(
    sessionIds: readonly string[],
    kind: SessionKind,
    opts: { mayReclassify: boolean },
  ): Promise<SessionKindWrite> {
    if (sessionIds.length === 0) return Promise.resolve({ rows: [], setsChanged: 0 });
    const placeholders = sessionIds.map(() => '?').join(', ');
    return Promise.resolve(
      this.atomically(() => {
        // Judged on the rows as they stand under the write lock, not as a caller last read them.
        const found = this.db
          .prepare(`SELECT id, kind FROM sessions WHERE lifter IS NULL AND id IN (${placeholders})`)
          .all(...sessionIds) as { id: string; kind: string | null }[];
        const byId = new Map(found.map((row) => [row.id, row.kind]));
        const rows = sessionIds.flatMap((sessionId) => {
          const prior = byId.get(sessionId);
          if (prior === undefined) return [];
          const written = prior === null || (opts.mayReclassify && prior !== kind);
          return [kindWriteRow(sessionId, prior, written)];
        });
        const toWrite = rows.filter((row) => row.written).map((row) => row.sessionId);
        return { rows, setsChanged: this.writeSessionKind(toWrite, kind) };
      }),
    );
  }

  /** The session rows and their sets, re-marked; returns the number of set rows changed. */
  private writeSessionKind(sessionIds: readonly string[], kind: SessionKind): number {
    if (sessionIds.length === 0) return 0;
    const placeholders = sessionIds.map(() => '?').join(', ');
    this.db
      .prepare(`UPDATE sessions SET kind = ? WHERE id IN (${placeholders})`)
      .run(kind, ...sessionIds);
    const sets = this.db
      .prepare(`UPDATE sets SET kind = ? WHERE session_id IN (${placeholders})`)
      .run(kind, ...sessionIds);
    return Number(sets.changes);
  }

  async findLoggedDaySession(range: LoggedDayRange): Promise<StoredSession | undefined> {
    const row = this.db
      .prepare(
        `SELECT * FROM sessions WHERE exercise_name = ? AND exercise_id IS NULL
           AND started_at >= ? AND started_at < ? AND lifter IS ?
           AND NOT EXISTS (SELECT 1 FROM sets WHERE session_id = sessions.id AND capture IS NULL)
         ORDER BY started_at ASC LIMIT 1`,
      )
      .get(LOGGED_DAY_SESSION_NAME, range.from, range.to, range.lifter ?? null) as
      | SessionRow
      | undefined;
    return Promise.resolve(row === undefined ? undefined : rowToSession(row));
  }

  async moveSessionEnd(sessionId: string, endedAt: string): Promise<void> {
    this.db.prepare(`UPDATE sessions SET ended_at = ? WHERE id = ?`).run(endedAt, sessionId);
    return Promise.resolve();
  }

  async findLastLoggedSet(range: LoggedDayRange): Promise<StoredSet | undefined> {
    const row = this.db
      .prepare(
        `SELECT * FROM sets WHERE capture = 'logged' AND started_at >= ? AND started_at < ?
           AND lifter IS ? ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      )
      .get(range.from, range.to, range.lifter ?? null) as SetRow | undefined;
    return Promise.resolve(row === undefined ? undefined : rowToSet(row, []));
  }

  async deleteLoggedSet(setId: string): Promise<LoggedSetRemoval | undefined> {
    return Promise.resolve(
      this.atomically(() => {
        const row = this.db
          .prepare(`SELECT session_id FROM sets WHERE id = ? AND capture = 'logged'`)
          .get(setId) as { session_id: string } | undefined;
        if (row === undefined) return undefined;
        this.db.prepare(`DELETE FROM sets WHERE id = ?`).run(setId);
        return { sessionId: row.session_id, sessionRemoved: this.settleLoggedDay(row.session_id) };
      }),
    );
  }

  /** After a logged set goes: delete an emptied day session, else end it at its last set. */
  private settleLoggedDay(sessionId: string): boolean {
    const { last } = this.db
      .prepare(`SELECT MAX(ended_at) AS last FROM sets WHERE session_id = ?`)
      .get(sessionId) as { last: string | null };
    if (last !== null) {
      this.db.prepare(`UPDATE sessions SET ended_at = ? WHERE id = ?`).run(last, sessionId);
      return false;
    }
    const removed = this.db
      .prepare(`DELETE FROM sessions WHERE id = ? AND exercise_name = ? AND exercise_id IS NULL`)
      .run(sessionId, LOGGED_DAY_SESSION_NAME);
    return Number(removed.changes) > 0;
  }

  async getSetsForSession(sessionId: string): Promise<StoredSet[]> {
    const rows = this.db
      .prepare(`SELECT * FROM sets WHERE session_id = ? ORDER BY started_at ASC`)
      .all(sessionId) as unknown as SetRow[];
    const sets = rows.map((row) => rowToSet(row, this.loadRepsForSet(row.id)));
    return Promise.resolve(sets);
  }

  async getSetsInBilateralGroup(groupId: string): Promise<StoredSet[]> {
    const rows = this.db
      .prepare(`SELECT * FROM sets WHERE bilateral_group_id = ? ORDER BY started_at ASC`)
      .all(groupId) as unknown as SetRow[];
    return Promise.resolve(rows.map((row) => rowToSet(row, this.loadRepsForSet(row.id))));
  }

  async getRigidGroupedSets(window: { from?: string; to?: string }): Promise<StoredSet[]> {
    const where = [`coupling = 'rigid'`, 'bilateral_group_id IS NOT NULL'];
    const params: string[] = [];
    if (window.from !== undefined) {
      where.push('started_at >= ?');
      params.push(window.from);
    }
    if (window.to !== undefined) {
      where.push('started_at < ?');
      params.push(window.to);
    }
    const rows = this.db
      .prepare(`SELECT * FROM sets WHERE ${where.join(' AND ')} ORDER BY started_at ASC`)
      .all(...params) as unknown as SetRow[];
    return Promise.resolve(rows.map((row) => rowToSet(row, this.loadRepsForSet(row.id))));
  }

  async countSets(filter: SetCountFilter): Promise<number> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.userId !== undefined) {
      where.push('user_id = ?');
      params.push(filter.userId);
    }
    if (filter.sessionId !== undefined) {
      where.push('session_id = ?');
      params.push(filter.sessionId);
    }
    // Collapsed = groups, not rows. Written as two terms rather than one
    // `COUNT(DISTINCT bilateral_group_id)` because SQL folds every NULL into a
    // single DISTINCT bucket — or, in SQLite's case, drops them entirely — and
    // either way an ungrouped set is not a group. The first term counts each
    // NULL-group row on its own; the second counts each real group once.
    const expr = filter.collapseBilateral
      ? `COALESCE(SUM(CASE WHEN bilateral_group_id IS NULL THEN 1 ELSE 0 END), 0)
           + COUNT(DISTINCT bilateral_group_id)`
      : 'COUNT(*)';
    const sql =
      `SELECT ${expr} AS n FROM sets` + (where.length ? ` WHERE ${where.join(' AND ')}` : '');
    const row = this.db.prepare(sql).get(...params) as { n: number } | undefined;
    return Promise.resolve(row?.n ?? 0);
  }

  async getSetsForExercise(filter: ExerciseSetsFilter): Promise<StoredSet[]> {
    // An empty purpose list matches nothing. Treating it as "all" is the
    // classic footgun: the caller asked for a named subset, got the whole
    // table, and nothing errored.
    if (filter.purpose !== undefined && filter.purpose.length === 0) {
      return Promise.resolve([]);
    }
    const where: string[] = ['user_id = ?', 'exercise_id = ?'];
    const params: (string | number)[] = [filter.userId, filter.exerciseId];
    if (filter.setupId !== undefined) {
      where.push('setup_id = ?');
      params.push(filter.setupId);
    }
    // The body side, never `slot` — see the ExerciseSetsFilter doc comment. A stated limb
    // wins over the unit's side (VW-1055), as `bodySideOf` reads it.
    if (filter.side !== undefined) {
      where.push(
        filter.includeBothLimbs === true
          ? `(coalesce(limb, side) = ? OR limb = 'both')`
          : 'coalesce(limb, side) = ?',
      );
      params.push(filter.side);
    }
    if (filter.settingsHash !== undefined) {
      where.push('settings_hash = ?');
      params.push(filter.settingsHash);
    }
    // VW-169: owner-only unless a lifter is named. This one filter is what
    // keeps a guest's working set out of `recalcBaseline`, `reharvestExercise`
    // and `progression.get_for_exercise` — all three read through here.
    if (filter.lifter === undefined) {
      where.push('lifter IS NULL');
    } else {
      where.push('lifter = ?');
      params.push(filter.lifter);
    }
    // VW-489: training-only unless the caller opts out (`session-kind.ts`).
    const kind = sessionKindPredicate(filter.kind);
    if (kind !== undefined) {
      where.push(kind.where);
      params.push(...kind.params);
    }
    if (filter.purpose !== undefined) {
      where.push(`set_purpose IN (${filter.purpose.map(() => '?').join(', ')})`);
      params.push(...filter.purpose);
    }
    if (filter.from !== undefined) {
      where.push('started_at >= ?');
      params.push(filter.from);
    }
    if (filter.to !== undefined) {
      where.push('started_at <= ?');
      params.push(filter.to);
    }
    // Ascending, matching `getSetsForSession`: these rows are read as a
    // progression over time, and two per-set readers disagreeing on direction
    // is a bug that only shows up in the chart.
    // Ties go to the set that closed first, never to the one that was stored first: a synced store
    // gets its sets in any order.
    let sql = `SELECT * FROM sets WHERE ${where.join(' AND ')} 
      ORDER BY started_at ASC, ended_at ASC, id ASC`;
    if (filter.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(filter.limit);
    }
    const rows = this.db.prepare(sql).all(...params) as unknown as SetRow[];
    return Promise.resolve(rows.map((row) => rowToSet(row, this.loadRepsForSet(row.id))));
  }

  async getMostRecentSessionIdForExercise(filter: {
    userId: string;
    exerciseId: string;
    lifter?: string;
    kind?: SessionKindFilter;
    excludeSessionIds?: readonly string[];
    startedBefore?: string;
  }): Promise<string | null> {
    // `idx_sets_user_exercise(user_id, exercise_id, started_at)` covers this
    // exactly: seek to (userId, exerciseId), walk started_at DESC, stop at 1.
    // No rep hydration — the caller only wants the session id.
    //
    // VW-169: owner-only unless a lifter is named, matching
    // `getSetsForExercise`. Without it a guest's set — which is by definition
    // the most recent one on a shared rig — becomes the owner's progression
    // basis.
    //
    // VW-489: and training-only unless the caller opts out, for the same
    // reason — a bench test is the most recent set far more often than a
    // guest's is.
    const lifterClause = filter.lifter === undefined ? 'lifter IS NULL' : 'lifter = ?';
    const params = [filter.userId, filter.exerciseId];
    if (filter.lifter !== undefined) params.push(filter.lifter);
    const kind = sessionKindPredicate(filter.kind);
    const kindClause = kind === undefined ? '' : ` AND ${kind.where}`;
    if (kind !== undefined) params.push(...kind.params);
    const recency = recencyExclusionClause(filter);
    params.push(...recency.params);
    const row = this.db
      .prepare(
        `SELECT session_id FROM sets WHERE user_id = ? AND exercise_id = ? AND ${lifterClause}` +
          `${kindClause}${recency.sql} ORDER BY started_at DESC LIMIT 1`,
      )
      .get(...params) as { session_id: string } | undefined;
    return Promise.resolve(row?.session_id ?? null);
  }

  async listOwnerWorkingLoads(filter: {
    userId: string;
    exerciseId: string;
    startedBefore?: string;
    excludeSessionIds?: readonly string[];
  }): Promise<WorkingLoad[]> {
    const recency = recencyExclusionClause(filter);
    const rows = this.db
      .prepare(
        `SELECT COALESCE(ended_at, started_at) AS ended, weight_lbs FROM sets
          WHERE user_id = ? AND exercise_id = ? AND lifter IS NULL AND kind = 'training'
            AND set_purpose = 'working'${recency.sql} ORDER BY started_at ASC`,
      )
      .all(filter.userId, filter.exerciseId, ...recency.params) as unknown as {
      ended: string;
      weight_lbs: number | null;
    }[];
    return Promise.resolve(
      rows.map(({ ended, weight_lbs: weight }) => ({
        endedAt: ended,
        ...(weight === null ? {} : { weightLbs: weight }),
      })),
    );
  }

  async listSetHeads(filter: SetHeadsFilter): Promise<SetHead[]> {
    const wanted = [
      // One lift's history leaves out a set with no user, as `getSetsForExercise` does; one
      // session's sets do not, as in `getSetsForSession`.
      ['user_id = ?', filter.exerciseId === undefined ? undefined : LOCAL_USER_ID],
      ['exercise_id = ?', filter.exerciseId],
      ['session_id = ?', filter.sessionId],
      ['started_at >= ?', filter.from],
      ['started_at <= ?', filter.to],
    ].filter((part): part is [string, string] => part[1] !== undefined);
    const kind = sessionKindPredicate(filter.kind);
    const where = [
      ...wanted.map(([clause]) => clause),
      'lifter IS NULL',
      ...(kind ? [kind.where] : []),
    ];
    const rows = this.db
      .prepare(
        `SELECT ${SET_HEAD_COLUMNS.join(', ')},
                (SELECT COUNT(*) FROM reps WHERE reps.set_id = sets.id) AS rep_rows
           FROM sets WHERE ${where.join(' AND ')} ORDER BY started_at ASC`,
      )
      .all(...wanted.map(([, value]) => value), ...(kind?.params ?? []));
    return Promise.resolve((rows as (SetHeadRow & { rep_rows: number })[]).map(rowToSetHead));
  }

  // --- Idle reps (v7 schema) ---

  async putIdleRep(rep: StoredIdleRep): Promise<void> {
    // `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`, for the reason
    // `putSession` / `putSet` spell out: a replace is a delete-then-insert, and
    // `idle_reps` sits on the `users` cascade. Ids are generated per detection
    // so the conflict branch is not expected in practice — which is precisely
    // why it must not be a destructive one when it does fire.
    // EVERY WRITTEN COLUMN MUST APPEAR IN BOTH LISTS.
    this.db
      .prepare(
        `INSERT INTO idle_reps
           (id, user_id, session_id, device_id, slot, side, observed_at,
            weight_lbs, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           user_id = excluded.user_id,
           session_id = excluded.session_id,
           device_id = excluded.device_id,
           slot = excluded.slot,
           side = excluded.side,
           observed_at = excluded.observed_at,
           weight_lbs = excluded.weight_lbs,
           payload = excluded.payload`,
      )
      .run(
        rep.id,
        rep.userId ?? null,
        rep.sessionId ?? null,
        rep.deviceId ?? null,
        rep.slot ?? null,
        rep.side ?? null,
        rep.observedAt,
        // Absent stays NULL. A `0` here would read downstream as a measured
        // unloaded pull rather than as an unknown load.
        rep.weightLbs ?? null,
        rep.rep === undefined
          ? null
          : serializeRepPayload(rep.rep, `SqliteSessionStore.putIdleRep: idle rep ${rep.id}`),
      );
    return Promise.resolve();
  }

  async listIdleReps(filter: {
    sessionId?: string;
    from?: string;
    to?: string;
    limit?: number;
  }): Promise<StoredIdleRep[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.sessionId !== undefined) {
      where.push('session_id = ?');
      params.push(filter.sessionId);
    }
    if (filter.from !== undefined) {
      where.push('observed_at >= ?');
      params.push(filter.from);
    }
    if (filter.to !== undefined) {
      where.push('observed_at <= ?');
      params.push(filter.to);
    }
    const sql =
      `SELECT * FROM idle_reps` +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ` ORDER BY observed_at ASC LIMIT ?`;
    const rows = this.db
      .prepare(sql)
      .all(...params, filter.limit ?? IDLE_REP_LIST_DEFAULT_LIMIT) as unknown as IdleRepRow[];
    return Promise.resolve(rows.map(rowToIdleRep));
  }

  // --- Self-reports (VMCP-06.12 / B41) ---

  async putSelfReport(r: StoredSelfReport): Promise<void> {
    this.writeSelfReport(r);
    return Promise.resolve();
  }

  private writeSelfReport(r: StoredSelfReport): void {
    // Plain INSERT, unlike putSession/putSet/putIdleRep's upserts: every
    // write generates a fresh id (one row per check-in answer), so there is
    // no legitimate re-put path to guard against.
    this.db
      .prepare(
        `INSERT INTO self_reports
           (id, user_id, session_id, set_id, muscle_group, kind, question_code,
            value_num, value_text, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.id,
        r.userId,
        r.sessionId ?? null,
        r.setId ?? null,
        r.muscleGroup ?? null,
        r.kind,
        r.questionCode ?? null,
        r.valueNum ?? null,
        r.valueText ?? null,
        r.recordedAt,
      );
  }

  async getSelfReportsForSession(sessionId: string, kind?: string): Promise<StoredSelfReport[]> {
    const rows = (kind === undefined
      ? this.db
          .prepare(`SELECT * FROM self_reports WHERE session_id = ? ORDER BY recorded_at ASC`)
          .all(sessionId)
      : this.db
          .prepare(
            `SELECT * FROM self_reports WHERE session_id = ? AND kind = ? ORDER BY recorded_at ASC`,
          )
          .all(sessionId, kind)) as unknown as SelfReportRow[];
    return Promise.resolve(rows.map(rowToSelfReport));
  }

  /**
   * Self-reports for one user across every session, oldest first (w3-91).
   * `getSelfReportsForSession` above is scoped to one session; `report.weekly`
   * needs "everything this user reported in the last 7 days" across sessions.
   */
  async getSelfReportsForUser(filter: {
    userId: string;
    from?: string;
    to?: string;
    kind?: string;
  }): Promise<StoredSelfReport[]> {
    const where: string[] = ['user_id = ?'];
    const params: string[] = [filter.userId];
    if (filter.from !== undefined) {
      where.push('recorded_at >= ?');
      params.push(filter.from);
    }
    if (filter.to !== undefined) {
      where.push('recorded_at <= ?');
      params.push(filter.to);
    }
    if (filter.kind !== undefined) {
      where.push('kind = ?');
      params.push(filter.kind);
    }
    const rows = this.db
      .prepare(`SELECT * FROM self_reports WHERE ${where.join(' AND ')} ORDER BY recorded_at ASC`)
      .all(...params) as unknown as SelfReportRow[];
    return Promise.resolve(rows.map(rowToSelfReport));
  }

  // --- Isometric assessments (v6 schema) ---

  async putIsometricMeasurement(m: StoredIsometricMeasurement): Promise<void> {
    // `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`: `isometric_trials`
    // references this row `ON DELETE CASCADE`, so the delete half of a
    // replace would drop every trial of the measurement being re-put — the
    // #79 cascade, one table over.
    const upsertMeasurement = this.db.prepare(
      `INSERT INTO isometric_measurements
         (id, measured_at, analysis_version, first_side_tested,
          duration_ms, trials_requested, rest_ms, between_sides_rest_ms,
          user_id, exercise_id, session_id, asymmetry_equation)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         measured_at = excluded.measured_at,
         analysis_version = excluded.analysis_version,
         first_side_tested = excluded.first_side_tested,
         duration_ms = excluded.duration_ms,
         trials_requested = excluded.trials_requested,
         rest_ms = excluded.rest_ms,
         between_sides_rest_ms = excluded.between_sides_rest_ms,
         user_id = excluded.user_id,
         exercise_id = excluded.exercise_id,
         session_id = excluded.session_id,
         asymmetry_equation = excluded.asymmetry_equation`,
    );
    // Trials are replaced wholesale on a re-put, exactly like `putSet` does
    // with reps: the trial array is the measurement's content, not an
    // independently-addressed collection.
    const deleteTrials = this.db.prepare(`DELETE FROM isometric_trials WHERE measurement_id = ?`);
    const insertTrial = this.db.prepare(
      `INSERT INTO isometric_trials
         (id, measurement_id, device_id, side, slot, trial_index,
          peak_force_lbs, plateau_force_lbs, plateau_start_ms, plateau_end_ms,
          valid, invalid_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    this.atomically(() => {
      upsertMeasurement.run(
        m.id,
        m.measuredAt,
        m.analysisVersion,
        m.firstSideTested ?? null,
        m.durationMs,
        m.trialsRequested,
        m.restMs,
        m.betweenSidesRestMs ?? null,
        m.userId ?? null,
        m.exerciseId ?? null,
        m.sessionId ?? null,
        m.asymmetryEquation ?? null,
      );
      deleteTrials.run(m.id);
      for (const side of m.sides) {
        for (const trial of side.trials) {
          insertTrial.run(
            trial.id,
            m.id,
            side.deviceId ?? null,
            side.side ?? null,
            side.slot ?? null,
            trial.index,
            trial.peakForceLbs,
            trial.plateauForceLbs,
            trial.plateauStartMs,
            trial.plateauEndMs,
            trial.valid ? 1 : 0,
            trial.invalidReason ?? null,
          );
        }
      }
    });
    return Promise.resolve();
  }

  async getIsometricMeasurement(id: string): Promise<StoredIsometricMeasurement | undefined> {
    const row = this.db.prepare(`SELECT * FROM isometric_measurements WHERE id = ?`).get(id) as
      | IsometricMeasurementRow
      | undefined;
    if (!row) return Promise.resolve(undefined);
    return Promise.resolve(rowToIsometricMeasurement(row, this.loadTrialsForMeasurement(row.id)));
  }

  async getIsometricMeasurementsForDevice(
    deviceId: string,
    opts: { limit?: number } = {},
  ): Promise<StoredIsometricMeasurement[]> {
    // Match on the trial rows' device_id (the join key), then load each
    // matched measurement in full so the caller gets BOTH limbs of the run —
    // an asymmetry is meaningless with one side of it missing.
    const rows = this.db
      .prepare(
        `SELECT m.* FROM isometric_measurements m
         WHERE EXISTS (
           SELECT 1 FROM isometric_trials t
           WHERE t.measurement_id = m.id AND t.device_id = ?
         )
         ORDER BY m.measured_at DESC
         LIMIT ?`,
      )
      .all(deviceId, opts.limit ?? 50) as unknown as IsometricMeasurementRow[];
    return Promise.resolve(
      rows.map((row) => rowToIsometricMeasurement(row, this.loadTrialsForMeasurement(row.id))),
    );
  }

  async listRecentIsometricMeasurements(
    opts: { limit?: number; filter?: IsometricHistoryFilter } = {},
  ): Promise<IsometricMeasurementHistory> {
    const { filter } = opts;
    // `exercise_id IS ?` rather than `= ?`: a filter naming no exercise means
    // "the runs captured with no exercise either", and `= NULL` matches nothing.
    const where = filter === undefined ? '' : `WHERE user_id = ? AND exercise_id IS ?`;
    const params = filter === undefined ? [] : [filter.userId, filter.exerciseId];
    const rows = this.db
      .prepare(
        `SELECT * FROM isometric_measurements ${where}
         ORDER BY measured_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params, opts.limit ?? 50) as unknown as IsometricMeasurementRow[];
    return Promise.resolve({
      measurements: rows.map((row) =>
        rowToIsometricMeasurement(row, this.loadTrialsForMeasurement(row.id)),
      ),
      legacyUnkeyed: filter === undefined ? 0 : this.countUnkeyedIsometricMeasurements(),
    });
  }

  /** Rows written before VW-280 gave the table a lifter key. Whole table, not windowed. */
  private countUnkeyedIsometricMeasurements(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM isometric_measurements WHERE user_id IS NULL`)
      .get() as { n: number };
    return row.n;
  }

  // --- Block-periodization planning (v3 schema) ---

  async putTrainingProgram(p: StoredTrainingProgram): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO training_programs
           (id, name, description, created_at, archived_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           created_at = excluded.created_at,
           archived_at = excluded.archived_at`,
      )
      .run(p.id, p.name, p.description ?? null, p.createdAt, p.archivedAt ?? null);
    return Promise.resolve();
  }

  async getTrainingProgram(id: string): Promise<StoredTrainingProgram | undefined> {
    const row = this.db.prepare(`SELECT * FROM training_programs WHERE id = ?`).get(id) as
      | TrainingProgramRow
      | undefined;
    return Promise.resolve(row ? rowToTrainingProgram(row) : undefined);
  }

  async listTrainingPrograms(
    opts: {
      includeArchived?: boolean;
    } = {},
  ): Promise<StoredTrainingProgram[]> {
    const sql = opts.includeArchived
      ? `SELECT * FROM training_programs ORDER BY created_at DESC`
      : `SELECT * FROM training_programs WHERE archived_at IS NULL ORDER BY created_at DESC`;
    const rows = this.db.prepare(sql).all() as unknown as TrainingProgramRow[];
    return Promise.resolve(rows.map(rowToTrainingProgram));
  }

  async putTrainingBlock(b: StoredTrainingBlock): Promise<void> {
    this.writeTrainingBlock(b);
    return Promise.resolve();
  }

  async putTrainingBlockWithSchedule(
    b: StoredTrainingBlock,
    schedule: AppendBlockScheduleInput,
  ): Promise<StoredBlockSchedule> {
    const problem = scheduleProblem(schedule);
    if (problem !== null) throw blockScheduleInvalid(schedule.blockId, problem);
    return Promise.resolve(
      this.atomically(() => {
        this.writeTrainingBlock(b);
        return this.insertBlockSchedule(schedule);
      }),
    );
  }

  private writeTrainingBlock(b: StoredTrainingBlock): void {
    this.db
      .prepare(
        `INSERT INTO training_blocks
           (id, program_id, order_index, name, focus, weeks_count, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           program_id = excluded.program_id,
           order_index = excluded.order_index,
           name = excluded.name,
           focus = excluded.focus,
           weeks_count = excluded.weeks_count,
           notes = excluded.notes`,
      )
      .run(b.id, b.programId, b.orderIndex, b.name, b.focus ?? null, b.weeksCount, b.notes ?? null);
  }

  async getTrainingBlock(id: string): Promise<StoredTrainingBlock | undefined> {
    const row = this.db.prepare(`SELECT * FROM training_blocks WHERE id = ?`).get(id) as
      | TrainingBlockRow
      | undefined;
    return Promise.resolve(row ? rowToTrainingBlock(row) : undefined);
  }

  async getTrainingBlocksForProgram(programId: string): Promise<StoredTrainingBlock[]> {
    const rows = this.db
      .prepare(`SELECT * FROM training_blocks WHERE program_id = ? ORDER BY order_index ASC`)
      .all(programId) as unknown as TrainingBlockRow[];
    return Promise.resolve(rows.map(rowToTrainingBlock));
  }

  async putTrainingWeek(w: StoredTrainingWeek): Promise<void> {
    this.writeTrainingWeek(w);
    return Promise.resolve();
  }

  private writeTrainingWeek(w: StoredTrainingWeek): void {
    this.db
      .prepare(
        `INSERT INTO training_weeks
           (id, block_id, order_index, name, phase_type, is_deload, week_index)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           block_id = excluded.block_id,
           order_index = excluded.order_index,
           name = excluded.name,
           phase_type = excluded.phase_type,
           is_deload = excluded.is_deload,
           week_index = excluded.week_index`,
      )
      .run(
        w.id,
        w.blockId,
        w.orderIndex,
        w.name ?? null,
        w.phaseType ?? null,
        w.isDeload ? 1 : 0,
        w.weekIndex ?? null,
      );
  }

  async getTrainingWeek(id: string): Promise<StoredTrainingWeek | undefined> {
    const row = this.db.prepare(`SELECT * FROM training_weeks WHERE id = ?`).get(id) as
      | TrainingWeekRow
      | undefined;
    return Promise.resolve(row ? rowToTrainingWeek(row) : undefined);
  }

  async getTrainingWeeksForBlock(blockId: string): Promise<StoredTrainingWeek[]> {
    return Promise.resolve(this.weeksOfBlock(blockId));
  }

  private weeksOfBlock(blockId: string): StoredTrainingWeek[] {
    const rows = this.db
      .prepare(`SELECT * FROM training_weeks WHERE block_id = ? ORDER BY order_index ASC`)
      .all(blockId) as unknown as TrainingWeekRow[];
    return rows.map(rowToTrainingWeek);
  }

  async ensureImportWeeks(
    input: ImportWeeksInput,
    schedule: (
      world: readonly ScheduledBlock[],
      block: StoredTrainingBlock,
      labels: readonly string[],
    ) => AppendBlockScheduleInput | null,
  ): Promise<ImportWeeksResult> {
    return Promise.resolve(
      this.atomically(() => {
        const found = this.blockNamed(input.programId, input.blockName);
        const existing = found === undefined ? [] : this.weeksOfBlock(found.id);
        const labels = input.span(existing.flatMap((week) => week.name ?? []));
        const block = this.writeImportBlock(input, found, labels.length);
        const row = schedule(this.scheduledBlocks(), block, labels);
        const problem = row === null ? null : scheduleProblem(row);
        if (row !== null && problem !== null) throw blockScheduleInvalid(row.blockId, problem);
        const written = row === null ? null : this.insertBlockSchedule(row);
        const weekIds = this.writeImportWeeks(block.id, existing, labels);
        return { block, weekIds, schedule: written };
      }),
    );
  }

  private blockNamed(programId: string, name: string): StoredTrainingBlock | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM training_blocks WHERE program_id = ? AND name = ?
          ORDER BY order_index ASC LIMIT 1`,
      )
      .get(programId, name) as TrainingBlockRow | undefined;
    return row === undefined ? undefined : rowToTrainingBlock(row);
  }

  /** The import block with `weeks_count` raised in place to cover `weekCount`, created when missing. */
  private writeImportBlock(
    input: ImportWeeksInput,
    found: StoredTrainingBlock | undefined,
    weekCount: number,
  ): StoredTrainingBlock {
    if (found !== undefined) {
      if (weekCount <= found.weeksCount) return found;
      this.db
        .prepare(`UPDATE training_blocks SET weeks_count = ? WHERE id = ?`)
        .run(weekCount, found.id);
      return { ...found, weeksCount: weekCount };
    }
    const siblings = this.db
      .prepare(`SELECT COUNT(*) AS n FROM training_blocks WHERE program_id = ?`)
      .get(input.programId) as { n: number };
    const block: StoredTrainingBlock = {
      id: randomUUID(),
      programId: input.programId,
      orderIndex: siblings.n,
      name: input.blockName,
      weeksCount: Math.max(1, weekCount),
      ...input.blockDefaults,
    };
    this.writeTrainingBlock(block);
    return block;
  }

  /** One week per label in label order; an existing week keeps its row and moves in place. */
  private writeImportWeeks(
    blockId: string,
    existing: readonly StoredTrainingWeek[],
    labels: readonly string[],
  ): Map<string, string> {
    const byName = new Map(existing.map((week) => [week.name, week]));
    const weekIds = new Map<string, string>();
    for (const [orderIndex, name] of labels.entries()) {
      const prior = byName.get(name);
      const week = prior ?? { id: randomUUID(), blockId, name, isDeload: false, orderIndex };
      this.writeTrainingWeek({ ...week, orderIndex });
      weekIds.set(name, week.id);
    }
    return weekIds;
  }

  async putWorkoutTemplate(t: StoredWorkoutTemplate): Promise<void> {
    this.db
      .prepare(WORKOUT_TEMPLATE_UPSERT_SQL)
      .run(
        t.id,
        t.weekId,
        t.dayLabel ?? null,
        t.name,
        t.notes ?? null,
        t.orderIndex,
        t.externalId ?? null,
      );
    return Promise.resolve();
  }

  async getWorkoutTemplate(id: string): Promise<StoredWorkoutTemplate | undefined> {
    const row = this.db.prepare(`SELECT * FROM workout_templates WHERE id = ?`).get(id) as
      | WorkoutTemplateRow
      | undefined;
    return Promise.resolve(row ? rowToWorkoutTemplate(row) : undefined);
  }

  async getWorkoutTemplatesForWeek(weekId: string): Promise<StoredWorkoutTemplate[]> {
    const rows = this.db
      .prepare(`SELECT * FROM workout_templates WHERE week_id = ? ORDER BY order_index ASC`)
      .all(weekId) as unknown as WorkoutTemplateRow[];
    return Promise.resolve(rows.map(rowToWorkoutTemplate));
  }

  async scaffoldTrainingWeeks(
    block: StoredTrainingBlock,
    weeks: readonly StoredTrainingWeek[],
    schedule?: AppendBlockScheduleInput,
  ): Promise<StoredBlockSchedule | null> {
    const problem = schedule === undefined ? null : scheduleProblem(schedule);
    if (schedule !== undefined && problem !== null) {
      throw blockScheduleInvalid(schedule.blockId, problem);
    }
    return Promise.resolve(
      this.atomically(() => {
        const existing = this.db
          .prepare(`SELECT 1 FROM training_weeks WHERE block_id = ? LIMIT 1`)
          .get(block.id);
        if (existing !== undefined) throw weeksExist(block.id);
        this.writeTrainingBlock(block);
        const written = schedule === undefined ? null : this.insertBlockSchedule(schedule);
        for (const week of weeks) this.writeTrainingWeek(week);
        return written;
      }),
    );
  }

  async putPlannedExercise(e: StoredPlannedExercise): Promise<void> {
    this.writePlannedExercise(e);
    return Promise.resolve();
  }

  private writePlannedExercise(e: StoredPlannedExercise): void {
    this.db.prepare(PLANNED_EXERCISE_UPSERT_SQL).run(
      e.id,
      e.workoutTemplateId,
      e.exerciseId,
      e.orderIndex,
      e.targetSets,
      e.targetRepsLow ?? null,
      e.targetRepsHigh ?? null,
      e.targetWeightLbs ?? null,
      e.targetRpe ?? null,
      e.restSec ?? null,
      e.notes ?? null,
      e.targetTempo !== undefined ? tempoToJson(e.targetTempo) : null,
      e.trainingIntent ?? null,
      e.goalKind ?? null,
      e.targetVelocityLossPct ?? null,
      // Absent means the default, on. The column is NOT NULL, so a write states it.
      e.restLearning === false ? 0 : 1,
      e.externalId ?? null,
      e.targetRir ?? null,
      e.targetWeightScale ?? null,
      e.loadReason === undefined ? null : JSON.stringify(e.loadReason),
      e.targetLoadBasis ?? null,
    );
  }

  async patchPlannedExercise(
    id: string,
    apply: (live: StoredPlannedExercise) => StoredPlannedExercise,
  ): Promise<StoredPlannedExercise | undefined> {
    return Promise.resolve(
      this.atomically(() => {
        const row = this.db.prepare(`SELECT * FROM planned_exercises WHERE id = ?`).get(id) as
          | PlannedExerciseRow
          | undefined;
        if (row === undefined) return undefined;
        const updated = apply(rowToPlannedExercise(row));
        this.writePlannedExercise(updated);
        return updated;
      }),
    );
  }

  async getPlannedExercise(id: string): Promise<StoredPlannedExercise | undefined> {
    const row = this.db.prepare(`SELECT * FROM planned_exercises WHERE id = ?`).get(id) as
      | PlannedExerciseRow
      | undefined;
    return Promise.resolve(row ? rowToPlannedExercise(row) : undefined);
  }

  async getPlannedExercisesForTemplate(templateId: string): Promise<StoredPlannedExercise[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM planned_exercises WHERE workout_template_id = ? ORDER BY order_index ASC`,
      )
      .all(templateId) as unknown as PlannedExerciseRow[];
    return Promise.resolve(rows.map(rowToPlannedExercise));
  }

  async getWorkoutTemplateByExternalId(
    externalId: string,
  ): Promise<StoredWorkoutTemplate | undefined> {
    const row = this.db
      .prepare(`SELECT * FROM workout_templates WHERE external_id = ?`)
      .get(externalId) as WorkoutTemplateRow | undefined;
    return Promise.resolve(row ? rowToWorkoutTemplate(row) : undefined);
  }

  async getPlannedExerciseByExternalId(
    externalId: string,
  ): Promise<StoredPlannedExercise | undefined> {
    const row = this.db
      .prepare(`SELECT * FROM planned_exercises WHERE external_id = ?`)
      .get(externalId) as PlannedExerciseRow | undefined;
    return Promise.resolve(row ? rowToPlannedExercise(row) : undefined);
  }

  /**
   * The whole import, in one transaction. Reads and writes are interleaved
   * inside it on purpose: the "does this external id already exist" lookup has
   * to see the same snapshot the write lands in, or a re-import could mint a
   * second row for a key that was inserted a moment earlier.
   */
  async importPlanTree(templates: readonly PlanImportTemplate[]): Promise<PlanImportResult> {
    const result = emptyPlanImportResult();
    const upsertTemplate = this.db.prepare(WORKOUT_TEMPLATE_UPSERT_SQL);
    const upsertExercise = this.db.prepare(PLANNED_EXERCISE_UPSERT_SQL);
    this.atomically(() => {
      for (const template of templates) {
        const id = this.#applyImportTemplate(template, upsertTemplate, result);
        for (const exercise of template.exercises) {
          this.#applyImportExercise(exercise, id, upsertExercise, result);
        }
      }
    });
    return Promise.resolve(result);
  }

  #applyImportTemplate(
    template: PlanImportTemplate,
    upsert: SqlStatement,
    result: PlanImportResult,
  ): string {
    const existing = this.db
      .prepare(`SELECT * FROM workout_templates WHERE external_id = ?`)
      .get(template.externalId) as WorkoutTemplateRow | undefined;
    const id = existing?.id ?? randomUUID();
    const next: StoredWorkoutTemplate = { ...template, id, externalId: template.externalId };
    bump(result, existing === undefined, sameTemplate(existing, next), 'templates');
    upsert.run(
      id,
      next.weekId,
      next.dayLabel ?? null,
      next.name,
      next.notes ?? null,
      next.orderIndex,
      next.externalId ?? null,
    );
    return id;
  }

  #applyImportExercise(
    exercise: PlanImportExercise,
    templateId: string,
    upsert: SqlStatement,
    result: PlanImportResult,
  ): void {
    const existing = this.db
      .prepare(`SELECT * FROM planned_exercises WHERE external_id = ?`)
      .get(exercise.externalId) as PlannedExerciseRow | undefined;
    const id = existing?.id ?? randomUUID();
    const next = keepAnsweredWeight(existing, {
      ...exercise,
      id,
      workoutTemplateId: templateId,
    });
    bump(result, existing === undefined, sameExercise(existing, next), 'exercises');
    upsert.run(
      id,
      templateId,
      next.exerciseId,
      next.orderIndex,
      next.targetSets,
      next.targetRepsLow ?? null,
      next.targetRepsHigh ?? null,
      next.targetWeightLbs ?? null,
      // TrueCoach carries no RPE or tempo field; keep whatever a local edit put there.
      existing?.target_rpe ?? null,
      next.restSec ?? null,
      next.notes ?? null,
      existing?.target_tempo_json ?? null,
      // Same reasoning as tempo: the importer is not a source of training
      // intent, so an existing local value survives a re-import.
      existing?.training_intent ?? null,
      // A new row takes the importer's kind and learning flag; a re-import keeps the
      // stored three, as it keeps a local RPE (VW-537).
      existing === undefined ? (next.goalKind ?? null) : existing.goal_kind,
      existing?.target_velocity_loss_pct ?? null,
      importedRestLearning(existing, next),
      next.externalId ?? null,
      // TrueCoach carries no reps-in-reserve target either; keep a local one.
      existing?.target_rir ?? null,
      // Set only when the lifter's earlier answer still stands (`keepAnsweredWeight`).
      next.targetWeightScale ?? null,
      ...keptWithWeight(existing, next),
    );
  }

  /**
   * The one planning DELETE (VW-121). A plain `DELETE` and not a soft-delete
   * flag: a planned row carries no history of its own — what was actually
   * trained lives in `sets` / `program_assignments`, and the assignment's
   * `planned_exercise_id` FK is `ON DELETE SET NULL`, so a past session keeps
   * its `workout_template_id` link even after the lift leaves the template.
   */
  async deletePlannedExercise(id: string): Promise<boolean> {
    const result = this.db.prepare(`DELETE FROM planned_exercises WHERE id = ?`).run(id);
    return Promise.resolve(result.changes > 0);
  }

  async putProgramAssignment(a: StoredProgramAssignment): Promise<void> {
    this.writeProgramAssignment(a);
    return Promise.resolve();
  }

  private writeProgramAssignment(a: StoredProgramAssignment): void {
    this.db
      .prepare(
        // Upsert in place, not `INSERT OR REPLACE`. `program_assignments` has
        // no children today, but a delete-then-insert on any row that sits in
        // the FK graph is the #79 footgun waiting for the next child table;
        // keep every parent-table upsert on the same safe form.
        `INSERT INTO program_assignments
           (id, session_id, planned_exercise_id, workout_template_id, assigned_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           session_id = excluded.session_id,
           planned_exercise_id = excluded.planned_exercise_id,
           workout_template_id = excluded.workout_template_id,
           assigned_at = excluded.assigned_at`,
      )
      .run(
        a.id,
        a.sessionId,
        a.plannedExerciseId ?? null,
        a.workoutTemplateId ?? null,
        a.assignedAt,
      );
  }

  async putProgramAssignmentIfAbsent(
    a: StoredProgramAssignment,
  ): Promise<{ assignment: StoredProgramAssignment; created: boolean }> {
    return Promise.resolve(
      this.atomically(() => {
        const existing = this.assignmentFor(a);
        if (existing === undefined) this.writeProgramAssignment(a);
        return { assignment: existing ?? a, created: existing === undefined };
      }),
    );
  }

  async removeUnusedAssignments(ids: readonly string[], since: string): Promise<boolean> {
    const marks = ids.map(() => '?').join(', ');
    return Promise.resolve(
      this.atomically(() => {
        const used = this.db
          .prepare(
            `SELECT 1 FROM sets WHERE (lifter IS NULL AND started_at >= ?) OR session_id IN
              (SELECT session_id FROM program_assignments WHERE id IN (${marks})) LIMIT 1`,
          )
          .get(since, ...ids);
        if (used !== undefined) return false;
        this.db.prepare(`DELETE FROM program_assignments WHERE id IN (${marks})`).run(...ids);
        return true;
      }),
    );
  }

  async deleteProgramAssignment(id: string): Promise<void> {
    this.db.prepare(`DELETE FROM program_assignments WHERE id = ?`).run(id);
    return Promise.resolve();
  }

  /** The session's earliest link to the same planned lift, or else the same template. */
  private assignmentFor(a: StoredProgramAssignment): StoredProgramAssignment | undefined {
    const [column, target] =
      a.plannedExerciseId !== undefined
        ? ['planned_exercise_id', a.plannedExerciseId]
        : ['workout_template_id', a.workoutTemplateId ?? null];
    const row = this.db
      .prepare(
        `SELECT * FROM program_assignments WHERE session_id = ? AND ${column} = ?
           ORDER BY assigned_at ASC LIMIT 1`,
      )
      .get(a.sessionId, target) as ProgramAssignmentRow | undefined;
    return row === undefined ? undefined : rowToProgramAssignment(row);
  }

  async getAssignmentsForSession(sessionId: string): Promise<StoredProgramAssignment[]> {
    const rows = this.db
      .prepare(`SELECT * FROM program_assignments WHERE session_id = ? ORDER BY assigned_at ASC`)
      .all(sessionId) as unknown as ProgramAssignmentRow[];
    return Promise.resolve(rows.map(rowToProgramAssignment));
  }

  async getAssignmentsForTemplate(templateId: string): Promise<StoredProgramAssignment[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM program_assignments WHERE workout_template_id = ? ORDER BY assigned_at ASC`,
      )
      .all(templateId) as unknown as ProgramAssignmentRow[];
    return Promise.resolve(rows.map(rowToProgramAssignment));
  }

  async putGuidedLoadMark(deviceId: string, at: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO device_events (id, device_id, kind, at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET at = excluded.at`,
      )
      .run(`${GUIDED_LOAD_MARK}:${deviceId}`, deviceId, GUIDED_LOAD_MARK, at);
    return Promise.resolve();
  }

  async removeGuidedLoadMark(deviceId: string): Promise<void> {
    this.db
      .prepare(`DELETE FROM device_events WHERE id = ?`)
      .run(`${GUIDED_LOAD_MARK}:${deviceId}`);
    return Promise.resolve();
  }

  async listGuidedLoadMarks(): Promise<{ deviceId: string; at: string }[]> {
    const rows = this.db
      .prepare(`SELECT device_id AS deviceId, at FROM device_events WHERE kind = ?`)
      .all(GUIDED_LOAD_MARK) as { deviceId: string; at: string }[];
    return Promise.resolve(rows);
  }

  async putLoadRecord({ deviceId, slotId, at, ...detail }: StoredLoadRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO device_events (id, device_id, slot, kind, at, detail_json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           slot = excluded.slot, at = excluded.at, detail_json = excluded.detail_json`,
      )
      .run(
        `${LOAD_RECORD}:${deviceId}`,
        deviceId,
        slotId,
        LOAD_RECORD,
        at,
        JSON.stringify({ weightLbs: detail.weightLbs, isPractice: detail.isPractice }),
      );
    return Promise.resolve();
  }

  async removeLoadRecord(deviceId: string): Promise<void> {
    this.db.prepare(`DELETE FROM device_events WHERE id = ?`).run(`${LOAD_RECORD}:${deviceId}`);
    return Promise.resolve();
  }

  async listLoadRecords(): Promise<StoredLoadRecord[]> {
    const rows = this.db
      .prepare(`SELECT device_id, slot, at, detail_json FROM device_events WHERE kind = ?`)
      .all(LOAD_RECORD) as unknown as LoadRecordRow[];
    return Promise.resolve(rows.map(rowToLoadRecord));
  }

  async putTrainingProfile(p: StoredTrainingProfile): Promise<void> {
    // `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE` — `training_profile`
    // is keyed on `user_id`, and while it currently has no children, the
    // project convention (see `putSet`/`putSession`) is upsert-in-place for
    // every table so a future FK child never inherits a delete-then-insert
    // hazard by accident.
    this.db
      .prepare(
        `INSERT INTO training_profile
           (user_id, declared_tier, declared_at, years_training, history_consistent,
            ever_plateaued, reported_sets_per_muscle, goal, goal_set_at,
            days_available, days_reliable, onboarded_at, current_baseline,
            effort_tolerance, target, injuries_json, named_program_history,
            last_break_months, return_clearance, return_clearance_on, return_break_months,
            gear_json, avoid_json, attachments_json, provenance_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           declared_tier = excluded.declared_tier,
           declared_at = excluded.declared_at,
           years_training = excluded.years_training,
           history_consistent = excluded.history_consistent,
           ever_plateaued = excluded.ever_plateaued,
           reported_sets_per_muscle = excluded.reported_sets_per_muscle,
           goal = excluded.goal,
           goal_set_at = excluded.goal_set_at,
           days_available = excluded.days_available,
           days_reliable = excluded.days_reliable,
           onboarded_at = excluded.onboarded_at,
           current_baseline = excluded.current_baseline,
           effort_tolerance = excluded.effort_tolerance,
           target = excluded.target,
           injuries_json = excluded.injuries_json,
           named_program_history = excluded.named_program_history,
           last_break_months = excluded.last_break_months,
           return_clearance = excluded.return_clearance,
           return_clearance_on = excluded.return_clearance_on,
           return_break_months = excluded.return_break_months,
           gear_json = excluded.gear_json,
           avoid_json = excluded.avoid_json,
           attachments_json = excluded.attachments_json,
           provenance_json = excluded.provenance_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        p.userId,
        p.declaredTier ?? null,
        p.declaredAt ?? null,
        p.yearsTraining ?? null,
        p.historyConsistent === undefined ? null : p.historyConsistent ? 1 : 0,
        p.everPlateaued === undefined ? null : p.everPlateaued ? 1 : 0,
        p.reportedSetsPerMuscle ?? null,
        p.goal ?? null,
        p.goalSetAt ?? null,
        p.daysAvailable ?? null,
        p.daysReliable ?? null,
        p.onboardedAt ?? null,
        p.currentBaseline ?? null,
        p.effortTolerance ?? null,
        p.target ?? null,
        p.injuries === undefined ? null : JSON.stringify(p.injuries),
        p.namedProgramHistory ?? null,
        p.lastBreakMonths ?? null,
        p.returnClearance?.answer ?? null,
        p.returnClearance?.answeredOn ?? null,
        p.returnBreakMonths ?? null,
        p.gear === undefined ? null : JSON.stringify(p.gear),
        p.avoid === undefined ? null : JSON.stringify(p.avoid),
        p.attachments === undefined ? null : JSON.stringify(p.attachments),
        p.provenance === undefined ? null : JSON.stringify(p.provenance),
        p.updatedAt,
      );
    return Promise.resolve();
  }

  async putAccountabilityState(s: AccountabilityState): Promise<void> {
    // `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`, for the reason the
    // rest of this file gives: a delete-then-insert would cascade to any
    // future child of this row.
    this.db
      .prepare(
        `INSERT INTO accountability_state
           (user_id, state, entered_at, consecutive_misses, ghost_sends_json,
            last_inbound_at, last_proactive_sends_json, holding_until)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           state = excluded.state,
           entered_at = excluded.entered_at,
           consecutive_misses = excluded.consecutive_misses,
           ghost_sends_json = excluded.ghost_sends_json,
           last_inbound_at = excluded.last_inbound_at,
           last_proactive_sends_json = excluded.last_proactive_sends_json,
           holding_until = excluded.holding_until`,
      )
      .run(
        s.userId,
        s.state,
        s.enteredAt,
        s.consecutiveMisses,
        JSON.stringify(s.ghostSends),
        s.lastInboundAt,
        JSON.stringify(s.proactiveSends),
        s.holdingUntil,
      );
    return Promise.resolve();
  }

  async getAccountabilityState(userId: string): Promise<AccountabilityState | undefined> {
    const row = this.db
      .prepare(`SELECT * FROM accountability_state WHERE user_id = ?`)
      .get(userId) as AccountabilityStateRow | undefined;
    return Promise.resolve(row ? rowToAccountabilityState(row) : undefined);
  }

  async getTrainingProfile(userId: string): Promise<StoredTrainingProfile | undefined> {
    const row = this.db.prepare(`SELECT * FROM training_profile WHERE user_id = ?`).get(userId) as
      | TrainingProfileRow
      | undefined;
    return Promise.resolve(row ? rowToTrainingProfile(row) : undefined);
  }

  // --- Observed diet phase (VW-149 / VW-150) ---

  async declareDietPhase(input: DeclareDietPhaseInput): Promise<StoredDietPhase> {
    const declared: StoredDietPhase = {
      id: randomUUID(),
      userId: input.userId,
      phase: input.phase,
      startedAt: input.startedAt,
      declaredAt: input.declaredAt,
    };
    if (input.recompMode !== undefined) declared.recompMode = input.recompMode;
    // One transaction, three statements. Halfway through, the timeline either
    // has two open ranges or a hole — both are states a reader would report
    // as fact, so the window in which they exist must not be observable.
    this.atomically(() => {
      // Fully superseded by the new open range, so a DELETE rather than a
      // truncation: shortening them to zero length would leave rows that
      // cover no instant and answer no question.
      this.db
        .prepare(`DELETE FROM diet_phases WHERE user_id = ? AND started_at >= ?`)
        .run(input.userId, input.startedAt);
      this.db
        .prepare(
          `UPDATE diet_phases SET ended_at = ?
             WHERE user_id = ? AND started_at < ?
               AND (ended_at IS NULL OR ended_at > ?)`,
        )
        .run(input.startedAt, input.userId, input.startedAt, input.startedAt);
      this.db
        .prepare(
          `INSERT INTO diet_phases (id, user_id, phase, started_at, ended_at, declared_at, recomp_mode)
           VALUES (?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          declared.id,
          declared.userId,
          declared.phase,
          declared.startedAt,
          declared.declaredAt,
          declared.recompMode ?? null,
        );
    });
    return Promise.resolve(declared);
  }

  async appendBlockSchedule(input: AppendBlockScheduleInput): Promise<StoredBlockSchedule> {
    const [row] = await this.appendBlockSchedules([input]);
    return row;
  }

  async appendBlockSchedules(
    inputs: readonly AppendBlockScheduleInput[],
  ): Promise<StoredBlockSchedule[]> {
    for (const input of inputs) {
      const problem = scheduleProblem(input);
      if (problem !== null) throw blockScheduleInvalid(input.blockId, problem);
    }
    return Promise.resolve(
      this.atomically(() => inputs.map((input) => this.insertBlockSchedule(input))),
    );
  }

  private insertBlockSchedule(input: AppendBlockScheduleInput): StoredBlockSchedule {
    const last = this.db
      .prepare(`SELECT MAX(seq) AS seq FROM block_schedules WHERE block_id = ?`)
      .get(input.blockId) as { seq: number | null } | undefined;
    const row: StoredBlockSchedule = { ...input, id: randomUUID(), seq: (last?.seq ?? 0) + 1 };
    this.db.prepare(INSERT_BLOCK_SCHEDULE_SQL).run(...blockScheduleBindings(row));
    return row;
  }

  async getLiveBlockSchedule(blockId: string): Promise<StoredBlockSchedule | undefined> {
    const row = this.db
      .prepare(`SELECT * FROM block_schedules WHERE block_id = ? ORDER BY seq DESC LIMIT 1`)
      .get(blockId) as BlockScheduleRow | undefined;
    return Promise.resolve(row === undefined ? undefined : rowToBlockSchedule(row));
  }

  async deriveBlockSchedules<T>(
    derive: (world: readonly ScheduledBlock[]) => DerivedBlockSchedules<T>,
  ): Promise<{ rows: StoredBlockSchedule[]; result: T }> {
    return Promise.resolve(
      this.atomically(() => {
        const derived = derive(this.scheduledBlocks());
        for (const input of derived.rows) {
          const problem = scheduleProblem(input);
          if (problem !== null) throw blockScheduleInvalid(input.blockId, problem);
        }
        if (derived.block !== undefined) this.writeTrainingBlock(derived.block);
        const rows = derived.rows.map((input) => this.insertBlockSchedule(input));
        return { rows, result: derived.result };
      }),
    );
  }

  /** Every block in program order, with its live row and whether its program is archived. */
  private scheduledBlocks(): ScheduledBlock[] {
    const live = new Map(this.liveBlockSchedules().map((row) => [row.blockId, row]));
    const rows = this.db
      .prepare(
        `SELECT b.*, p.archived_at IS NOT NULL AS program_archived
           FROM training_blocks b LEFT JOIN training_programs p ON p.id = b.program_id
           ORDER BY b.program_id ASC, b.order_index ASC`,
      )
      .all() as unknown as (TrainingBlockRow & { program_archived: number })[];
    return rows.map((row) => ({
      block: rowToTrainingBlock(row),
      live: live.get(row.id),
      programArchived: row.program_archived === 1,
    }));
  }

  async listLiveBlockSchedules(): Promise<StoredBlockSchedule[]> {
    return Promise.resolve(this.liveBlockSchedules());
  }

  private liveBlockSchedules(): StoredBlockSchedule[] {
    const rows = this.db
      .prepare(
        `SELECT s.* FROM block_schedules s
           WHERE s.seq = (SELECT MAX(seq) FROM block_schedules WHERE block_id = s.block_id)
           ORDER BY s.starts_on ASC, s.block_id ASC`,
      )
      .all() as unknown as BlockScheduleRow[];
    return rows.map(rowToBlockSchedule);
  }

  async listBlockScheduleHistory(blockId: string): Promise<StoredBlockSchedule[]> {
    const rows = this.db
      .prepare(`SELECT * FROM block_schedules WHERE block_id = ? ORDER BY seq ASC`)
      .all(blockId) as unknown as BlockScheduleRow[];
    return Promise.resolve(rows.map(rowToBlockSchedule));
  }

  async declareCommitment(input: DeclareCommitmentInput): Promise<DeclaredCommitment> {
    return Promise.resolve(
      this.atomically(() => {
        const latest = this.latestCommitmentRevision(input.userId, input.effectiveFrom);
        return latest !== undefined && sameCommitmentContent(latest, input)
          ? { commitment: latest, unchanged: true }
          : { commitment: this.insertCommitmentRevision(input, latest), unchanged: false };
      }),
    );
  }

  private latestCommitmentRevision(userId: string, weekOf: string): StoredCommitment | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM commitments WHERE user_id = ? AND effective_from = ?
           ORDER BY revision DESC LIMIT 1`,
      )
      .get(userId, weekOf) as CommitmentRow | undefined;
    return row === undefined ? undefined : rowToCommitment(row);
  }

  private insertCommitmentRevision(
    input: DeclareCommitmentInput,
    latest: StoredCommitment | undefined,
  ): StoredCommitment {
    const row: StoredCommitment = {
      id: randomUUID(),
      userId: input.userId,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: null,
      sessionsPerWeek: input.days.length,
      days: input.days,
      ifThen: input.ifThen,
      wording: input.wording,
      revision: (latest?.revision ?? 0) + 1,
      declaredAt: input.declaredAt,
    };
    this.db
      .prepare(
        `INSERT INTO commitments
           (id, user_id, effective_from, effective_to, sessions_per_week, days_json,
            declared_at, lifter_if_then, lifter_wording, revision)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.userId,
        row.effectiveFrom,
        row.sessionsPerWeek,
        JSON.stringify(row.days),
        row.declaredAt,
        row.ifThen,
        row.wording,
        row.revision,
      );
    this.rederiveCommitmentRanges(input.userId);
    return { ...row, effectiveTo: this.commitmentWeekAfter(input.userId, input.effectiveFrom) };
  }

  /**
   * Each row's `effective_to` is the next committed week's Monday, so every revision of a week
   * carries the same value and a correction filed for an older week still closes at the right
   * date. The append-only trigger allows this column and only this column.
   */
  private rederiveCommitmentRanges(userId: string): void {
    this.db
      .prepare(
        `UPDATE commitments SET effective_to = (
           SELECT MIN(later.effective_from) FROM commitments later
             WHERE later.user_id = commitments.user_id
               AND later.effective_from > commitments.effective_from)
         WHERE user_id = ?`,
      )
      .run(userId);
  }

  private commitmentWeekAfter(userId: string, weekOf: string): string | null {
    const row = this.db
      .prepare(
        `SELECT MIN(effective_from) AS next FROM commitments
           WHERE user_id = ? AND effective_from > ?`,
      )
      .get(userId, weekOf) as { next: string | null } | undefined;
    return row?.next ?? null;
  }

  async getCommitmentForWeek(
    userId: string,
    weekOf: string,
  ): Promise<StoredCommitment | undefined> {
    const row = this.db
      .prepare(
        `SELECT * FROM commitments WHERE user_id = ? AND effective_from <= ?
           ORDER BY effective_from DESC, revision DESC LIMIT 1`,
      )
      .get(userId, weekOf) as CommitmentRow | undefined;
    return Promise.resolve(row === undefined ? undefined : rowToCommitment(row));
  }

  // --- Weight milestones (VW-1010) ---

  async replaceWeightMilestones(
    userId: string,
    milestones: readonly NewWeightMilestone[],
    declaredAt: string,
  ): Promise<StoredWeightMilestone[]> {
    this.atomically(() => {
      this.db.prepare(`DELETE FROM weight_milestones WHERE user_id = ?`).run(userId);
      const insert = this.db.prepare(
        `INSERT INTO weight_milestones
           (id, user_id, kind, value_lbs, window_days, min_readings, starts_on, declared_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const milestone of milestones) {
        insert.run(
          randomUUID(),
          userId,
          milestone.kind,
          milestone.valueLbs,
          milestone.windowDays ?? null,
          milestone.minReadings ?? null,
          milestone.startsOn,
          declaredAt,
        );
      }
    });
    return this.listWeightMilestones(userId);
  }

  async listWeightMilestones(userId: string): Promise<StoredWeightMilestone[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM weight_milestones WHERE user_id = ? ORDER BY starts_on ASC, rowid ASC`,
      )
      .all(userId) as unknown as WeightMilestoneRow[];
    return Promise.resolve(rows.map(rowToWeightMilestone));
  }

  async listDietPhases(userId: string): Promise<StoredDietPhase[]> {
    const rows = this.db
      .prepare(`SELECT * FROM diet_phases WHERE user_id = ? ORDER BY started_at ASC`)
      .all(userId) as unknown as DietPhaseRow[];
    return Promise.resolve(rows.map(rowToDietPhase));
  }

  async getDietPhaseCovering(
    userId: string,
    from: string,
    to: string,
  ): Promise<StoredDietPhase | undefined> {
    return Promise.resolve(this.findDietPhaseCovering(userId, from, to));
  }

  async getSessionDietPhase(sessionId: string): Promise<string | undefined> {
    const row = this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(sessionId) as
      | SessionRow
      | undefined;
    if (row === undefined || row.lifter !== null) return Promise.resolve(undefined);
    const covering = this.findDietPhaseCovering(LOCAL_USER_ID, row.started_at, row.started_at);
    return Promise.resolve(covering?.phase ?? row.diet_phase ?? undefined);
  }

  // --- Exercise chapters (VW-361) ---

  /**
   * A plain INSERT: a declaration is a fact about a moment, so a second one is
   * a second row. There is no natural key to upsert on and the table is an FK
   * child of `users` only, so neither `INSERT OR REPLACE` nor an `ON CONFLICT`
   * clause has anything to do here.
   */
  markExerciseChapter(input: MarkExerciseChapterInput): Promise<StoredExerciseChapter> {
    return Promise.resolve(this.insertExerciseChapter(input));
  }

  private insertExerciseChapter(input: MarkExerciseChapterInput): StoredExerciseChapter {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO exercise_chapters
           (id, user_id, exercise_id, started_at, ended_at, declared_at, reason, retired_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)`,
      )
      .run(
        id,
        input.userId,
        input.exerciseId,
        input.startedAt,
        input.declaredAt,
        input.reason ?? null,
      );
    return this.readExerciseChapter(id) as StoredExerciseChapter;
  }

  retireExerciseChapter(id: string, retiredAt: string): Promise<StoredExerciseChapter | undefined> {
    this.db.prepare(`UPDATE exercise_chapters SET retired_at = ? WHERE id = ?`).run(retiredAt, id);
    return Promise.resolve(this.readExerciseChapter(id));
  }

  listExerciseChapters(userId: string, exerciseId?: string): Promise<StoredExerciseChapter[]> {
    const clauses = exerciseId === undefined ? '' : ' AND exercise_id = ?';
    const bindings = exerciseId === undefined ? [userId] : [userId, exerciseId];
    const rows = this.db
      .prepare(
        `SELECT * FROM exercise_chapters WHERE user_id = ?${clauses}
         ORDER BY started_at DESC, id ASC`,
      )
      .all(...bindings) as unknown as ExerciseChapterRow[];
    return Promise.resolve(rows.map(rowToExerciseChapter));
  }

  /**
   * The LATEST live declaration wins. Two chapters on one exercise is an
   * ordinary state — a lifter can reform the same movement twice — and the
   * comparison restarts at the most recent one, not at the first.
   */
  chapterStartedAt(userId: string, exerciseId: string): Promise<string | null> {
    const row = this.db
      .prepare(
        `SELECT started_at FROM exercise_chapters
         WHERE user_id = ? AND exercise_id = ? AND retired_at IS NULL
         ORDER BY started_at DESC LIMIT 1`,
      )
      .get(userId, exerciseId) as { started_at: string } | undefined;
    return Promise.resolve(row?.started_at ?? null);
  }

  private readExerciseChapter(id: string): StoredExerciseChapter | undefined {
    const row = this.db.prepare(`SELECT * FROM exercise_chapters WHERE id = ?`).get(id) as
      | ExerciseChapterRow
      | undefined;
    return row === undefined ? undefined : rowToExerciseChapter(row);
  }

  // --- Rigs (VW-1107) ---

  /**
   * `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`, so `created_at` is kept on update.
   * Sets and cards hold only the id, so an update restates every set on the rig.
   * EVERY WRITTEN COLUMN MUST APPEAR IN BOTH LISTS.
   */
  putRig(rig: StoredRig): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO rigs
           (id, user_id, name, moving_mass_lbs, friction_lbs, uncertainty_lbs, method,
            measured_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           user_id = excluded.user_id,
           name = excluded.name,
           moving_mass_lbs = excluded.moving_mass_lbs,
           friction_lbs = excluded.friction_lbs,
           uncertainty_lbs = excluded.uncertainty_lbs,
           method = excluded.method,
           measured_at = excluded.measured_at`,
      )
      .run(
        rig.id,
        rig.userId,
        rig.name,
        rig.movingMassLbs ?? null,
        rig.frictionLbs ?? null,
        rig.uncertaintyLbs ?? null,
        rig.method ?? null,
        rig.measuredAt ?? null,
        rig.createdAt,
      );
    return Promise.resolve();
  }

  getRig(id: string): Promise<StoredRig | undefined> {
    const row = this.db.prepare(`SELECT * FROM rigs WHERE id = ?`).get(id) as RigRow | undefined;
    return Promise.resolve(row === undefined ? undefined : rowToRig(row));
  }

  listRigs(userId: string): Promise<StoredRig[]> {
    const rows = this.db
      .prepare(`SELECT * FROM rigs WHERE user_id = ? ORDER BY created_at ASC, id ASC`)
      .all(userId) as unknown as RigRow[];
    return Promise.resolve(rows.map(rowToRig));
  }

  // --- Body metrics (VW-327) ---

  /**
   * `ON CONFLICT(user_id, recorded_at, source) DO UPDATE`, never `INSERT OR REPLACE`
   * (see `putSet` #79). `id` is excluded from the UPDATE SET, so a correcting
   * call on an existing instant keeps the original row's id — the same shape
   * as `putFailureAnchor`. EVERY WRITTEN COLUMN MUST APPEAR IN BOTH LISTS.
   *
   * THE CORRECTION IS TOTAL, NOT A MERGE (VW-364). Re-logging an instant
   * rewrites every v28 column from this call, so an omitted `leannessBand`
   * clears one stored earlier at that instant. That is the right primitive for
   * a correction — the caller is restating what the reading was — and it is
   * why `bodyweightLbs` stays required: a partial-update path would need a
   * read-modify-write, and this table's writer is a weigh-in, not a form.
   */
  async putBodyMetric(input: PutBodyMetricInput): Promise<StoredBodyMetric> {
    const source = input.source ?? 'manual';
    this.db
      .prepare(
        `INSERT INTO body_metrics (id, user_id, recorded_at, bodyweight_lbs, notes,
                                   leanness_band, waist_in, body_fat_pct, body_fat_source,
                                   measurement_protocol, source, source_ref, batch_id, day_only,
                                   date_precision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, recorded_at, source) DO UPDATE SET
           bodyweight_lbs = excluded.bodyweight_lbs,
           notes = excluded.notes,
           leanness_band = excluded.leanness_band,
           waist_in = excluded.waist_in,
           body_fat_pct = excluded.body_fat_pct,
           body_fat_source = excluded.body_fat_source,
           measurement_protocol = excluded.measurement_protocol,
           source_ref = excluded.source_ref,
           batch_id = excluded.batch_id,
           day_only = excluded.day_only,
           date_precision = excluded.date_precision`,
      )
      .run(
        randomUUID(),
        input.userId,
        input.measuredAt,
        input.bodyweightLbs,
        input.note ?? null,
        input.leannessBand ?? null,
        input.waistIn ?? null,
        input.bodyFatPct ?? null,
        input.bodyFatSource ?? null,
        input.measurementProtocol ?? null,
        source,
        input.sourceRef ?? null,
        input.batchId ?? null,
        input.dayOnly === true ? 1 : 0,
        input.datePrecision ?? 'day',
      );
    const row = this.db
      .prepare(`SELECT * FROM body_metrics WHERE user_id = ? AND recorded_at = ? AND source = ?`)
      .get(input.userId, input.measuredAt, source) as unknown as BodyMetricRow;
    return Promise.resolve(rowToBodyMetric(row));
  }

  async listBodyMetrics(
    userId: string,
    filter?: ListBodyMetricsFilter,
  ): Promise<StoredBodyMetric[]> {
    const rows =
      filter?.sinceDays === undefined
        ? (this.db
            .prepare(`SELECT * FROM body_metrics WHERE user_id = ? ORDER BY recorded_at DESC`)
            .all(userId) as unknown as BodyMetricRow[])
        : (this.db
            .prepare(
              `SELECT * FROM body_metrics WHERE user_id = ? AND recorded_at >= ?
               ORDER BY recorded_at DESC`,
            )
            .all(userId, sinceDaysCutoff(filter.sinceDays)) as unknown as BodyMetricRow[]);
    return Promise.resolve(rows.map(rowToBodyMetric));
  }

  // --- Advisory decisions (VW-350) ---

  /**
   * `ON CONFLICT(id) DO UPDATE` on the id alone: answering an advisory is an
   * update of the row that fired, not a new row. `user_id`, `code` and
   * `issued_at` are still in the UPDATE SET because a caller re-putting a row
   * it just read must not silently drop a correction, and nothing here owns a
   * second identity the way `body_metrics` owns its instant.
   */
  async putAdvisoryDecision(input: PutAdvisoryDecisionInput): Promise<StoredAdvisoryDecision> {
    return Promise.resolve(this.writeAdvisoryDecision(input));
  }

  private writeAdvisoryDecision(input: PutAdvisoryDecisionInput): StoredAdvisoryDecision {
    const id = input.id ?? randomUUID();
    this.db.prepare(PUT_ADVISORY_DECISION_SQL).run(id, ...advisoryDecisionBindings(input));
    const row = this.db
      .prepare(`SELECT * FROM advisory_decisions WHERE id = ?`)
      .get(id) as unknown as AdvisoryDecisionRow;
    return rowToAdvisoryDecision(row);
  }

  /**
   * Insert the row, or report the existing one. Read first: the no-replace
   * trigger refuses an insert on a taken id however it resolves conflicts, so
   * `ON CONFLICT DO NOTHING` would throw rather than skip (VW-903). The
   * database still decides a race between two servers over one file: the
   * loser's insert throws, and it reports the row the winner wrote.
   */
  async claimUiAction(input: ClaimUiActionInput): Promise<ClaimUiActionOutcome> {
    const existing = this.readUiAction(input.actionId);
    if (existing !== undefined) return Promise.resolve({ kind: 'taken', existing });
    try {
      this.insertPendingUiAction(input);
    } catch (err) {
      const winner = this.readUiAction(input.actionId);
      if (winner === undefined) throw err;
      return Promise.resolve({ kind: 'taken', existing: winner });
    }
    return Promise.resolve({ kind: 'claimed' });
  }

  private insertPendingUiAction(input: ClaimUiActionInput): void {
    this.db
      .prepare(
        `INSERT INTO ui_actions (
           action_id, action_name, actor, surface, device_id, flow_id, flow_step,
           reason, summary_json, session_id, input_hash, result_status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        input.actionId,
        input.actionName,
        input.actor,
        input.surface,
        input.deviceId ?? null,
        input.flowId ?? null,
        input.flowStep ?? null,
        input.reason ?? null,
        input.summaryJson ?? null,
        input.sessionId ?? null,
        input.inputHash,
        input.createdAt,
      );
  }

  async completeUiAction(input: CompleteUiActionInput): Promise<StoredUiAction> {
    // The trigger enforces the pending -> ok|error transition; the WHERE only
    // keeps a second completion from being a no-op that reads as success.
    const updated = this.db
      .prepare(
        `UPDATE ui_actions
            SET result_status = ?, result_code = ?, result_json = ?, completed_at = ?
          WHERE action_id = ? AND result_status = 'pending'`,
      )
      .run(
        input.resultStatus,
        input.resultCode ?? null,
        JSON.stringify(input.result ?? null),
        input.completedAt,
        input.actionId,
      );
    if (updated.changes === 0) {
      throw new Error(`ui_actions: no pending action to complete for ${input.actionId}`);
    }
    const row = this.readUiAction(input.actionId);
    if (row === undefined) throw new Error(`ui_actions: ${input.actionId} vanished`);
    return Promise.resolve(row);
  }

  getUiAction(actionId: string): Promise<StoredUiAction | undefined> {
    return Promise.resolve(this.readUiAction(actionId));
  }

  listUiActions(filter?: {
    flowId?: string;
    deviceId?: string;
    status?: UiActionStatus;
    limit?: number;
  }): Promise<StoredUiAction[]> {
    const clauses: string[] = [];
    const bindings: (string | number)[] = [];
    if (filter?.flowId !== undefined) {
      clauses.push('flow_id = ?');
      bindings.push(filter.flowId);
    }
    if (filter?.deviceId !== undefined) {
      clauses.push('device_id = ?');
      bindings.push(filter.deviceId);
    }
    if (filter?.status !== undefined) {
      clauses.push('result_status = ?');
      bindings.push(filter.status);
    }
    const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`;
    bindings.push(filter?.limit ?? 100);
    const rows = this.db
      .prepare(`SELECT * FROM ui_actions ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...bindings) as unknown as UiActionRow[];
    return Promise.resolve(rows.map(rowToUiAction));
  }

  listActivity(filter?: ListActivityFilter): Promise<StoredUiAction[]> {
    const clauses: string[] = [];
    const bindings: (string | number)[] = [];
    const equals: [string, string | undefined][] = [
      ['session_id', filter?.sessionId],
      ['flow_id', filter?.flowId],
      ['actor', filter?.actor],
      ['result_status', filter?.status],
    ];
    for (const [column, value] of equals) {
      if (value === undefined) continue;
      clauses.push(`${column} = ?`);
      bindings.push(value);
    }
    if (filter?.since !== undefined) {
      clauses.push('created_at >= ?');
      bindings.push(filter.since);
    }
    if (filter?.until !== undefined) {
      clauses.push('created_at <= ?');
      bindings.push(filter.until);
    }
    if (filter?.after !== undefined) {
      // A row-value compare lets the planner seek into `idx_ui_actions_activity`; the OR form
      // scanned from the newest row down to the cursor (VW-910).
      clauses.push('(created_at, action_id) < (?, ?)');
      bindings.push(filter.after.createdAt, filter.after.actionId);
    }
    const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`;
    bindings.push(filter?.limit ?? 50);
    const rows = this.db
      .prepare(`SELECT * FROM ui_actions ${where} ORDER BY created_at DESC, action_id DESC LIMIT ?`)
      .all(...bindings) as unknown as UiActionRow[];
    return Promise.resolve(rows.map(rowToUiAction));
  }

  private readUiAction(actionId: string): StoredUiAction | undefined {
    const row = this.db.prepare(`SELECT * FROM ui_actions WHERE action_id = ?`).get(actionId) as
      | UiActionRow
      | undefined;
    return row === undefined ? undefined : rowToUiAction(row);
  }

  async listAdvisoryDecisions(
    userId: string,
    filter?: ListAdvisoryDecisionsFilter,
  ): Promise<StoredAdvisoryDecision[]> {
    return Promise.resolve(this.advisoryDecisions(userId, filter));
  }

  private advisoryDecisions(
    userId: string,
    filter?: ListAdvisoryDecisionsFilter,
  ): StoredAdvisoryDecision[] {
    const clauses = ['user_id = ?'];
    const bindings: string[] = [userId];
    if (filter?.code !== undefined) {
      clauses.push('code = ?');
      bindings.push(filter.code);
    }
    if (filter?.userResponse !== undefined) {
      clauses.push('user_response = ?');
      bindings.push(filter.userResponse);
    }
    if (filter?.issuedFrom !== undefined) {
      clauses.push('issued_at >= ?');
      bindings.push(filter.issuedFrom);
    }
    if (filter?.issuedBefore !== undefined) {
      clauses.push('issued_at < ?');
      bindings.push(filter.issuedBefore);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM advisory_decisions WHERE ${clauses.join(' AND ')}
         ORDER BY issued_at DESC, id ASC`,
      )
      .all(...bindings) as unknown as AdvisoryDecisionRow[];
    return rows.map(rowToAdvisoryDecision);
  }

  /**
   * `WHERE user_response IS NULL` is the whole arbitration (VW-587): the first
   * answer to reach the row is the one recorded, and the retire rides only on it.
   */
  async answerAdvisoryIfOpen(
    decisionId: string,
    answer: AdvisoryAnswer,
    retire?: AdvisoryAnswerRetire,
  ): Promise<StoredAdvisoryDecision | undefined> {
    const won = this.atomically(() => this.claimAdvisory(decisionId, answer, retire));
    return Promise.resolve(won === undefined ? undefined : rowToAdvisoryDecision(won));
  }

  private claimAdvisory(
    decisionId: string,
    answer: AdvisoryAnswer,
    retire?: AdvisoryAnswerRetire,
  ): AdvisoryDecisionRow | undefined {
    const row = this.db
      .prepare(ANSWER_ADVISORY_IF_OPEN_SQL)
      .get(
        answer.userResponse,
        answer.respondedAt,
        answer.inputs === undefined ? null : JSON.stringify(answer.inputs),
        decisionId,
      ) as AdvisoryDecisionRow | undefined;
    if (row !== undefined && retire !== undefined) {
      this.db
        .prepare(
          `UPDATE goal_targets SET retired_at = ?, outcome = ?
             WHERE id = ? AND retired_at IS NULL`,
        )
        .run(answer.respondedAt, retire.outcome, retire.goalTargetId);
    }
    return row;
  }

  async putAdvisoryDerived<T>(
    userId: string,
    code: string,
    derive: (live: readonly StoredAdvisoryDecision[]) => AdvisoryDerivation<T>,
    options?: { whileTargetLive?: string },
  ): Promise<AdvisoryDerived<T> | undefined> {
    return Promise.resolve(
      this.atomically(() => {
        const guard = options?.whileTargetLive;
        if (guard !== undefined && !this.isGoalTargetLive(guard)) return undefined;
        const derived = derive(this.advisoryDecisions(userId, { code }));
        return {
          result: derived.result,
          ...(derived.goalTarget === undefined
            ? {}
            : { goalTarget: this.writeGoalTarget(derived.goalTarget) }),
          ...(derived.decision === undefined
            ? {}
            : { decision: this.writeAdvisoryDecision(derived.decision) }),
        };
      }),
    );
  }

  private isGoalTargetLive(id: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM goal_targets JOIN priorities ON priorities.id = goal_targets.priority_id
          WHERE goal_targets.id = ? AND goal_targets.retired_at IS NULL
            AND priorities.retired_at IS NULL`,
      )
      .get(id);
    return row !== undefined;
  }

  // --- Priorities and goal targets (VW-349) ---

  /**
   * `ON CONFLICT(id) DO UPDATE`, never `INSERT OR REPLACE` (see `putSet` #79),
   * and here the reason is load-bearing rather than stylistic: a REPLACE is a
   * DELETE plus an INSERT, so it would cascade every `goal_targets` row off a
   * priority the caller only meant to edit. `user_id` is excluded from the
   * UPDATE SET — a priority does not change owner. EVERY OTHER WRITTEN COLUMN
   * MUST APPEAR IN BOTH LISTS.
   */
  async putPriority(priority: StoredPriority): Promise<StoredPriority> {
    return Promise.resolve(this.writePriority(priority));
  }

  private writePriority(priority: StoredPriority): StoredPriority {
    this.db.prepare(PUT_PRIORITY_SQL).run(...priorityBindings(priority));
    const row = this.db
      .prepare(`SELECT * FROM priorities WHERE id = ?`)
      .get(priority.id) as unknown as PriorityRow;
    return rowToPriority(row);
  }

  async putPrioritiesDerived(
    userId: string,
    derive: (live: readonly StoredPriority[]) => readonly StoredPriority[],
  ): Promise<StoredPriority[]> {
    return Promise.resolve(
      this.atomically(() => derive(this.priorities(userId)).map((row) => this.writePriority(row))),
    );
  }

  async listPriorities(userId: string, options?: ListPrioritiesOptions): Promise<StoredPriority[]> {
    return Promise.resolve(this.priorities(userId, options));
  }

  private priorities(userId: string, options?: ListPrioritiesOptions): StoredPriority[] {
    const retiredClause = options?.includeRetired === true ? '' : 'AND retired_at IS NULL';
    const rows = this.db
      .prepare(
        `SELECT * FROM priorities WHERE user_id = ? ${retiredClause}
         ORDER BY declared_at DESC, id ASC`,
      )
      .all(userId) as unknown as PriorityRow[];
    return rows.map(rowToPriority);
  }

  /**
   * One transaction: the priority and every live target under it. Halfway
   * through, a reader would see a retired priority still carrying live targets
   * and report a band the lifter is no longer working toward, so the window in
   * which that is true must not be observable.
   *
   * `WHERE retired_at IS NULL` on both statements is what makes a second call a
   * no-op instead of a rewrite of when this ended.
   */
  async retirePriority(
    id: string,
    retiredAt: string,
    outcome: StoredGoalTargetOutcome = 'abandoned',
  ): Promise<StoredPriority | undefined> {
    this.atomically(() => {
      this.db
        .prepare(`UPDATE priorities SET retired_at = ? WHERE id = ? AND retired_at IS NULL`)
        .run(retiredAt, id);
      this.db
        .prepare(
          `UPDATE goal_targets SET retired_at = ?, outcome = ?
             WHERE priority_id = ? AND retired_at IS NULL`,
        )
        .run(retiredAt, outcome, id);
    });
    const row = this.db.prepare(`SELECT * FROM priorities WHERE id = ?`).get(id) as
      | PriorityRow
      | undefined;
    return Promise.resolve(row === undefined ? undefined : rowToPriority(row));
  }

  /**
   * `ON CONFLICT(id) DO UPDATE`, with the fixed-target rule checked BEFORE the
   * write: once `accepted_by` is set, `committed_value` and `stretch_value` are
   * the thing being judged and nothing may quietly move them.
   *
   * `priority_id` is excluded from the UPDATE SET — a target belongs to the
   * priority it was derived for, and re-parenting it would silently transfer a
   * band to a declaration that never earned it.
   */
  async putGoalTarget(target: StoredGoalTarget): Promise<StoredGoalTarget> {
    return Promise.resolve(this.writeGoalTarget(target));
  }

  private writeGoalTarget(target: StoredGoalTarget): StoredGoalTarget {
    const existing = this.db.prepare(`SELECT * FROM goal_targets WHERE id = ?`).get(target.id) as
      | GoalTargetRow
      | undefined;
    assertGoalTargetMovable(existing, target);
    this.db.prepare(PUT_GOAL_TARGET_SQL).run(...goalTargetBindings(target));
    const row = this.db
      .prepare(`SELECT * FROM goal_targets WHERE id = ?`)
      .get(target.id) as unknown as GoalTargetRow;
    return rowToGoalTarget(row);
  }

  async listGoalTargets(
    selector: GoalTargetSelector,
    options?: ListGoalTargetsOptions,
  ): Promise<StoredGoalTarget[]> {
    return Promise.resolve(this.goalTargets(selector, options));
  }

  private goalTargets(
    selector: GoalTargetSelector,
    options?: ListGoalTargetsOptions,
  ): StoredGoalTarget[] {
    const retiredClause =
      options?.includeRetired === true ? '' : 'AND goal_targets.retired_at IS NULL';
    const rows =
      'priorityId' in selector
        ? (this.db
            .prepare(
              `SELECT goal_targets.* FROM goal_targets
                 WHERE priority_id = ? ${retiredClause}
                 ORDER BY derived_at DESC, goal_targets.id ASC`,
            )
            .all(selector.priorityId) as unknown as GoalTargetRow[])
        : (this.db
            .prepare(
              `SELECT goal_targets.* FROM goal_targets
                 JOIN priorities ON priorities.id = goal_targets.priority_id
                 WHERE priorities.user_id = ? ${retiredClause}
                 ORDER BY derived_at DESC, goal_targets.id ASC`,
            )
            .all(selector.userId) as unknown as GoalTargetRow[]);
    return rows.map(rowToGoalTarget);
  }

  async retireGoalTarget(
    id: string,
    outcome: StoredGoalTargetOutcome,
    retiredAt: string,
  ): Promise<StoredGoalTarget | undefined> {
    this.db
      .prepare(
        `UPDATE goal_targets SET retired_at = ?, outcome = ?
           WHERE id = ? AND retired_at IS NULL`,
      )
      .run(retiredAt, outcome, id);
    return Promise.resolve(this.findGoalTarget(id));
  }

  async setGoalTargetNewChapter(id: string, at: string): Promise<StoredGoalTarget | undefined> {
    this.db.prepare(`UPDATE goal_targets SET new_chapter_at = ? WHERE id = ?`).run(at, id);
    return Promise.resolve(this.findGoalTarget(id));
  }

  private findGoalTarget(id: string): StoredGoalTarget | undefined {
    const row = this.db.prepare(`SELECT * FROM goal_targets WHERE id = ?`).get(id) as
      | GoalTargetRow
      | undefined;
    return row === undefined ? undefined : rowToGoalTarget(row);
  }

  // --- Atomic goal target writes (VW-589) ---

  /** The claim goes first, so a lost claim returns before anything is written. */
  async acceptGoalTarget(
    targetId: string,
    acceptance: GoalTargetAcceptance,
    expected: { derivedAt: string },
    claim?: GoalTargetOfferClaim,
  ): Promise<GoalTargetAcceptOutcome> {
    return Promise.resolve(
      this.atomically((): GoalTargetAcceptOutcome => {
        if (claim !== undefined) {
          const won = this.claimAdvisory(claim.decisionId, claim.answer, claim.retire);
          if (won === undefined) return { kind: 'offer_answered' };
        }
        const row = this.db
          .prepare(ACCEPT_GOAL_TARGET_SQL)
          .get(...acceptanceBindings(acceptance), targetId, expected.derivedAt) as
          | GoalTargetRow
          | undefined;
        if (row === undefined) throw createChangedTargetError(targetId);
        return { kind: 'accepted', target: rowToGoalTarget(row) };
      }),
    );
  }

  async putGoalTargetsDerived(
    priorityId: string,
    derive: (live: readonly StoredGoalTarget[]) => readonly StoredGoalTarget[],
  ): Promise<StoredGoalTarget[]> {
    return Promise.resolve(
      this.atomically(() => {
        this.assertPriorityLive(priorityId);
        const live = this.goalTargets({ priorityId }, { includeRetired: true });
        return derive(live).map((row) => {
          this.assertGoalTargetOpen(row.id);
          return this.writeGoalTarget(row);
        });
      }),
    );
  }

  private assertPriorityLive(id: string): void {
    const row = this.db.prepare(`SELECT retired_at FROM priorities WHERE id = ?`).get(id) as
      | { retired_at: string | null }
      | undefined;
    if (row === undefined) {
      throw codedError('NOT_FOUND', `No priority with id "${id}" exists.`);
    }
    if (row.retired_at !== null) {
      throw codedError(
        'PRIORITY_RETIRED',
        `priority ${id} was retired on ${row.retired_at}; declare it again to track it.`,
      );
    }
  }

  /** A derivation re-writes proposals only: an accepted or retired row is never overwritten. */
  private assertGoalTargetOpen(id: string): void {
    const row = this.db
      .prepare(`SELECT accepted_by, retired_at FROM goal_targets WHERE id = ?`)
      .get(id) as { accepted_by: string | null; retired_at: string | null } | undefined;
    if (row === undefined || (row.accepted_by === null && row.retired_at === null)) return;
    throw createChangedTargetError(id);
  }

  /** The stamp is the latest live chapter, as `chapterStartedAt` reads it, not the one just written. */
  async startGoalChapter(
    targetId: string,
    chapter: MarkExerciseChapterInput,
  ): Promise<{ target: StoredGoalTarget; chapter: StoredExerciseChapter } | undefined> {
    return Promise.resolve(
      this.atomically(() => {
        if (this.findGoalTarget(targetId) === undefined) return undefined;
        const written = this.insertExerciseChapter(chapter);
        this.db
          .prepare(
            `UPDATE goal_targets SET new_chapter_at = (
               SELECT max(started_at) FROM exercise_chapters
                 WHERE user_id = ? AND exercise_id = ? AND retired_at IS NULL)
             WHERE id = ?`,
          )
          .run(chapter.userId, chapter.exerciseId, targetId);
        return { target: this.findGoalTarget(targetId) as StoredGoalTarget, chapter: written };
      }),
    );
  }

  /**
   * Half-open at the end (`ended_at > to`) so the instant two adjacent ranges
   * meet at belongs to the later one only — the SQL half of `covers()` in
   * `diet-phase.ts`. `declareDietPhase` guarantees at most one match; `LIMIT 1`
   * on the newest declaration makes a hand-edited database degrade to a
   * deterministic answer rather than an arbitrary one.
   */
  private findDietPhaseCovering(
    userId: string,
    from: string,
    to: string,
  ): StoredDietPhase | undefined {
    if (from > to) return undefined;
    const row = this.db
      .prepare(
        `SELECT * FROM diet_phases
           WHERE user_id = ? AND started_at <= ?
             AND (ended_at IS NULL OR ended_at > ?)
           ORDER BY declared_at DESC LIMIT 1`,
      )
      .get(userId, from, to) as DietPhaseRow | undefined;
    return row === undefined ? undefined : rowToDietPhase(row);
  }

  // --- Exercise setups (VW-119) ---

  /**
   * `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`: `exercise_setups` is
   * the FK parent of `sets.setup_id`, `exercise_baselines.setup_id` and
   * `failure_anchors.setup_id`, all `ON DELETE SET NULL`. A replace is a
   * delete-then-insert, so every re-inference would silently unstamp every set
   * it had already stamped — the #79 regression, one table over.
   * EVERY WRITTEN COLUMN MUST APPEAR IN BOTH LISTS.
   */
  async putExerciseSetup(setup: StoredExerciseSetup): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO exercise_setups
           (id, user_id, exercise_id, label, detected_at, confirmed_at,
            cluster_version, retired_at, setup_anchor, mount_hole,
            cable_length_setting_json, mode, units, unit_slot, coupling, rig_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           user_id = excluded.user_id,
           exercise_id = excluded.exercise_id,
           label = excluded.label,
           detected_at = excluded.detected_at,
           confirmed_at = excluded.confirmed_at,
           cluster_version = excluded.cluster_version,
           retired_at = excluded.retired_at,
           setup_anchor = excluded.setup_anchor,
           mount_hole = excluded.mount_hole,
           cable_length_setting_json = excluded.cable_length_setting_json,
           mode = excluded.mode,
           units = excluded.units,
           unit_slot = excluded.unit_slot,
           coupling = excluded.coupling,
           rig_id = excluded.rig_id`,
      )
      .run(
        setup.id,
        setup.userId,
        setup.exerciseId,
        setup.label ?? null,
        setup.detectedAt ?? new Date().toISOString(),
        setup.confirmedAt ?? null,
        setup.clusterVersion ?? null,
        setup.retiredAt ?? null,
        setup.card?.anchor ?? null,
        setup.card?.mountHole ?? null,
        setup.card?.cableLengthSetting !== undefined
          ? JSON.stringify(setup.card.cableLengthSetting)
          : null,
        setup.card?.mode ?? null,
        setup.card?.units ?? null,
        setup.card?.unitSlot ?? null,
        setup.card?.coupling ?? null,
        setup.card?.rigId ?? null,
      );
    return Promise.resolve();
  }

  async getExerciseSetup(id: string): Promise<StoredExerciseSetup | undefined> {
    const row = this.db.prepare(`SELECT * FROM exercise_setups WHERE id = ?`).get(id) as
      | ExerciseSetupRow
      | undefined;
    return Promise.resolve(row ? rowToExerciseSetup(row) : undefined);
  }

  /**
   * Live setups for one (user, exercise), oldest-detected first. Retired rows
   * are excluded: they are kept as history (a human may have named one) but a
   * retired setup is by definition one the current clustering does not derive,
   * so returning it would invite a caller to stamp fresh sets into it.
   */
  async listExerciseSetups(filter: ExerciseSetupFilter): Promise<StoredExerciseSetup[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM exercise_setups
          WHERE user_id = ? AND exercise_id = ? AND retired_at IS NULL
          ORDER BY detected_at ASC, id ASC`,
      )
      .all(filter.userId, filter.exerciseId) as unknown as ExerciseSetupRow[];
    return Promise.resolve(rows.map(rowToExerciseSetup));
  }

  /**
   * Stamp (or clear) one set's inferred setup.
   *
   * A targeted `UPDATE` rather than a `putSet` round-trip on purpose: `putSet`
   * rewrites the whole row including a full rep re-insert, and this runs once
   * per set per inference pass. It also keeps `setup_id` out of `putSet`'s
   * column list, which is what makes a force-end/re-end retry preserve the
   * stamp instead of clearing it.
   */
  async stampSetSetup(setId: string, setupId: string | null): Promise<void> {
    this.db.prepare(`UPDATE sets SET setup_id = ? WHERE id = ?`).run(setupId, setId);
    return Promise.resolve();
  }

  // --- Exercise baselines (I5 / B56, VW-116) ---

  async getBaseline(key: BaselineKey): Promise<StoredExerciseBaseline | undefined> {
    this.assertResolvableSetup(key);
    const row = this.db
      .prepare(`SELECT * FROM exercise_baselines WHERE id = ?`)
      .get(baselineRowId(key)) as ExerciseBaselineRow | undefined;
    return Promise.resolve(row ? rowToExerciseBaseline(row) : undefined);
  }

  async recalcBaseline(key: BaselineKey): Promise<StoredExerciseBaseline> {
    this.assertResolvableSetup(key);
    // Working sets only. A warm-up ramp and a technique set are performed at
    // deliberately different intent and cadence; counting them as shape
    // evidence is how a baseline ends up describing an exercise nobody did.
    //
    // A setup-keyed baseline reads only the sets stamped into that setup, which
    // is the whole point of the clustering (VW-119): two bench heights are two
    // shapes and averaging them describes neither.
    const sets = await this.getSetsForExercise({
      userId: key.userId,
      exerciseId: key.exerciseId,
      ...(key.setupId !== undefined ? { setupId: key.setupId } : {}),
      ...(key.side !== undefined ? { side: key.side } : {}),
      purpose: ['working'],
    });
    const observations: BaselineObservations = {
      ...summarizeSets(sets),
      anchors: this.selectAnchors(key).anchors,
    };
    // VW-299: the MVT fit reads the same working sets the state machine does,
    // so the threshold and the confidence behind it describe one corpus.
    const constantIds = new Set(constantLoadSets(sets).map((set) => set.id));
    const failureIds = [...this.failureSetIds(key)].filter((id) => constantIds.has(id));
    const fit = fitOptimalMvt(toMvtObservations(sets, new Set(failureIds)));
    const now = new Date();
    const row = toBaselineRow(key, deriveBaselineState(observations, now), now.toISOString(), fit);
    this.upsertBaseline(row);
    return row;
  }

  /**
   * Set ids this key's harvest filter ACCEPTED as failures — the sets that
   * anchor a reference 1RM for the MVT fit (VW-299). Same pool `selectAnchors`
   * reads (owner-only, accepted verdicts), narrowed to ids because the fit
   * needs the set's own load and velocity, which the anchor row does not carry
   * on the scale the rest of the fit uses.
   *
   * NO `kind` PREDICATE, deliberately (VW-489). This returns a lookup keyed by
   * set id, and the caller intersects it with the sets `getSetsForExercise`
   * returned — already training-only. A second copy of the filter here could
   * never change an answer, and an unreachable predicate reads as a guarantee
   * the next person will rely on somewhere it does not hold.
   */
  private failureSetIds(key: BaselineKey): ReadonlySet<string> {
    const where = ['user_id = ?', 'exercise_id = ?', 'lifter IS NULL', 'set_id IS NOT NULL'];
    const params: string[] = [key.userId, key.exerciseId];
    if (key.side !== undefined) {
      where.push('side = ?');
      params.push(key.side);
    }
    const rows = this.db
      .prepare(
        `SELECT set_id FROM failure_anchors fa
          WHERE ${where.join(' AND ')} AND fa.filter_verdict = 'failure' AND ${IS_LATEST_VERDICT}`,
      )
      .all(...params, FAILURE_FILTER_VERSION) as unknown as { set_id: string }[];
    return new Set(rows.map((row) => row.set_id));
  }

  /**
   * Reject a baseline key naming a setup that does not exist.
   *
   * Setup ids are GENERATED by the ROM clustering (`setupRowId`), never chosen
   * by a caller, so a `setupId` with no row behind it is a wrong mental model
   * rather than a gap — answering it with the pooled row would silently return
   * a baseline that means something else. An absent `setupId` is the pooled
   * key and is always valid.
   */
  private assertResolvableSetup(key: BaselineKey): void {
    if (key.setupId === undefined) return;
    const row = this.db
      .prepare(`SELECT 1 AS present FROM exercise_setups WHERE id = ?`)
      .get(key.setupId);
    if (row === undefined) {
      throw codedError(
        'UNKNOWN_SETUP',
        `unknown setup ${JSON.stringify(key.setupId)}: no such row in exercise_setups. ` +
          'Setup ids come from the ROM clustering — run baselines.recalc { inferSetups: true } first.',
      );
    }
  }

  async describeAnchorSelection(key: BaselineKey): Promise<AnchorSelectionReport> {
    this.assertResolvableSetup(key);
    const { anchors: _anchors, ...report } = this.selectAnchors(key);
    return Promise.resolve(report);
  }

  /**
   * Failure anchors for one key. Only anchors whose harvest filter ACCEPTED
   * them (`filter_verdict = 'failure'`) count: the table deliberately stores
   * rejected candidates too, so a changed filter can re-derive past verdicts,
   * and counting a rejected candidate as evidence would defeat that.
   *
   * `sessionBucket` is the anchor's session where resolvable and a per-day
   * bucket otherwise (an anchor whose set row was deleted still happened on
   * some day). It exists so several anchors from ONE bout cannot satisfy the
   * distinct-sessions gate — correlated anchors look more consistent than they
   * are.
   *
   * The query fetches the WHOLE pool and `selectSetupAnchors` narrows it in
   * memory (VW-204). One query rather than a same-setup query plus a fallback
   * query, so the two pools can never disagree about which anchors exist.
   */
  private selectAnchors(key: BaselineKey): AnchorSelection {
    // `fa.lifter IS NULL` (VW-169): baselines are the OWNER's, and `BaselineKey`
    // has no lifter dimension because a guest working in gets no baseline at
    // all — no row, no anchors, no confidence state.
    //
    // NO `setup_id` PREDICATE, for either kind of key (VW-204). It used to be
    // `fa.setup_id IS NULL` unconditionally, which matched everything only
    // because nothing wrote the column. Now that the writer stamps it, keeping
    // that predicate would hide every stamped anchor from the pooled key that
    // has been counting it — a silent CALIBRATED-to-SHAPE_ONLY demotion. The
    // pooled key therefore keeps counting the whole pool, and preference by
    // setup happens after the fetch.
    //
    // VW-541: an anchor counts only when its set met constant load, read from
    // the set's own settings now rather than stored beside the verdict. A
    // chains or eccentric-overload stall is real velocity loss, but the
    // baseline reads it as a constant-load terminal velocity.
    //
    // VW-489: `s.kind = 'training'` also makes the LEFT JOIN below effectively
    // inner. An anchor whose set row is gone can no longer be SHOWN to be
    // training, and an unprovable anchor must not calibrate a baseline.
    const where = [
      'fa.user_id = ?',
      'fa.exercise_id = ?',
      'fa.lifter IS NULL',
      "s.kind = 'training'",
      // A set taken off every lift keeps its old verdict row.
      's.exercise_id = fa.exercise_id',
    ];
    const params: string[] = [key.userId, key.exerciseId];
    if (key.side !== undefined) {
      where.push('fa.side = ?');
      params.push(key.side);
    }
    const rows = this.db
      .prepare(
        `SELECT s.training_mode, s.chains_lbs, s.inverse_chains_lbs, s.eccentric_pct,
                s.damper_level, s.session_id AS session_id, fa.observed_at AS observed_at,
                fa.terminal_velocity_mps AS terminal_velocity_mps,
                fa.setup_id AS setup_id
           FROM failure_anchors fa
           LEFT JOIN sets s ON s.id = fa.set_id
          WHERE ${where.join(' AND ')} AND fa.filter_verdict = 'failure' AND ${IS_LATEST_VERDICT}
          ORDER BY fa.observed_at ASC, fa.set_id ASC`,
      )
      .all(...params, FAILURE_FILTER_VERSION) as unknown as FailureAnchorJoinRow[];
    return selectSetupAnchors(
      key.setupId,
      rows.filter(isConstantLoadAnchor).map((row) => {
        const out: AnchorObservation = {
          sessionBucket: row.session_id ?? `day:${row.observed_at.slice(0, 10)}`,
          observedAt: row.observed_at,
        };
        if (row.terminal_velocity_mps !== null) {
          out.terminalVelocityMps = row.terminal_velocity_mps;
        }
        if (row.setup_id !== null) out.setupId = row.setup_id;
        return out;
      }),
    );
  }

  /**
   * `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`: `exercise_baselines`
   * sits on the `users` cascade, and a delete-then-insert is the wrong
   * primitive for the reason `putSet` spells out (#79).
   *
   * The conflict target is `id`, NOT the `UNIQUE (user_id, exercise_id,
   * setup_id, side)` constraint — deliberately. SQLite treats NULLs in a
   * UNIQUE index as distinct from each other, so with `setup_id` always NULL
   * (no setup writer exists yet) that constraint never fires and a conflict
   * clause aimed at it would insert a duplicate row on every recalc instead of
   * updating. `id` is `baselineKeyId(key)` — a total function of the same four
   * dimensions, NULLs included — so it is the identity that actually holds.
   * EVERY WRITTEN COLUMN MUST APPEAR IN BOTH LISTS.
   */
  private upsertBaseline(b: StoredExerciseBaseline): void {
    this.db
      .prepare(
        `INSERT INTO exercise_baselines
           (id, user_id, exercise_id, setup_id, side, state, confidence,
            observed_sessions, anchor_count, anchor_spread, last_anchor_at,
            first_observed_at,
            updated_at, invalidated_at, invalidation_reason, algorithm_version,
            optimal_mvt, optimal_mvt_error_pct, optimal_mvt_sample_size,
            optimal_mvt_observed_v1rm)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state,
           confidence = excluded.confidence,
           observed_sessions = excluded.observed_sessions,
           anchor_count = excluded.anchor_count,
           anchor_spread = excluded.anchor_spread,
           last_anchor_at = excluded.last_anchor_at,
           first_observed_at = excluded.first_observed_at,
           updated_at = excluded.updated_at,
           invalidated_at = excluded.invalidated_at,
           invalidation_reason = excluded.invalidation_reason,
           algorithm_version = excluded.algorithm_version,
           optimal_mvt = excluded.optimal_mvt,
           optimal_mvt_error_pct = excluded.optimal_mvt_error_pct,
           optimal_mvt_sample_size = excluded.optimal_mvt_sample_size,
           optimal_mvt_observed_v1rm = excluded.optimal_mvt_observed_v1rm`,
      )
      .run(
        b.id,
        b.userId,
        b.exerciseId,
        b.setupId ?? null,
        b.side ?? null,
        b.state,
        b.confidence ?? null,
        b.observedSessions,
        b.anchorCount,
        b.anchorSpread ?? null,
        b.lastAnchorAt ?? null,
        b.firstObservedAt ?? null,
        b.updatedAt,
        b.invalidatedAt ?? null,
        b.invalidationReason ?? null,
        b.algorithmVersion,
        b.optimalMvt ?? null,
        b.optimalMvtErrorPct ?? null,
        b.optimalMvtSampleSize ?? null,
        b.optimalMvtObservedV1rm ?? null,
      );
  }

  // --- Failure anchors (B59 / VW-174) ---

  /**
   * `ON CONFLICT (set_id, filter_version) DO UPDATE`, never `INSERT OR
   * REPLACE`: `failure_anchors` hangs off the `users` cascade and points at
   * `sets`, and a delete-then-insert is the wrong primitive there for the
   * reason `putSet` spells out (#79).
   *
   * The conflict target is the (set, filter version) pair rather than `id`
   * because that pair is the real identity — one verdict per set per filter.
   * `id` is opaque and generated by the caller, so a re-evaluation arrives
   * with a different one and must still update the row it re-scored.
   * EVERY WRITTEN COLUMN MUST APPEAR IN BOTH LISTS.
   */
  async putFailureAnchor(a: StoredFailureAnchor): Promise<void> {
    this.writeFailureAnchor(a);
    return Promise.resolve();
  }

  private writeFailureAnchor(a: StoredFailureAnchor): void {
    this.db
      .prepare(
        `INSERT INTO failure_anchors
           (id, user_id, set_id, exercise_id, setup_id, side, observed_at, source,
            terminal_velocity_mps, load_lbs, rep_count, set_index_in_session,
            session_position_sec, filter_inputs_json, filter_verdict, filter_version,
            self_reported_rir, lifter)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(set_id, filter_version) DO UPDATE SET
           user_id = excluded.user_id,
           exercise_id = excluded.exercise_id,
           setup_id = excluded.setup_id,
           side = excluded.side,
           observed_at = excluded.observed_at,
           source = excluded.source,
           terminal_velocity_mps = excluded.terminal_velocity_mps,
           load_lbs = excluded.load_lbs,
           rep_count = excluded.rep_count,
           set_index_in_session = excluded.set_index_in_session,
           session_position_sec = excluded.session_position_sec,
           filter_inputs_json = excluded.filter_inputs_json,
           filter_verdict = excluded.filter_verdict,
           self_reported_rir = excluded.self_reported_rir,
           lifter = excluded.lifter`,
      )
      .run(
        a.id,
        a.userId,
        a.setId,
        a.exerciseId,
        a.setupId ?? null,
        a.side ?? null,
        a.observedAt,
        a.source,
        a.terminalVelocityMps ?? null,
        a.loadLbs ?? null,
        a.repCount ?? null,
        a.setIndexInSession ?? null,
        a.sessionPositionSec ?? null,
        JSON.stringify(a.filterInputs),
        a.filterVerdict,
        a.filterVersion,
        a.selfReportedRir ?? null,
        a.lifter ?? null,
      );
  }

  /**
   * Evaluate one closed set and persist the verdict when it was a candidate.
   *
   * A set with no `exerciseId` or `userId` has no baseline key to belong to,
   * so there is nothing an anchor could inform — skipped as `'not_candidate'`
   * rather than written against a key that does not exist.
   *
   * The setup is read from the SET ROW rather than from the passed object
   * (VW-204), because the clustering stamps the row and the caller may be
   * holding a copy made before that ran. Absent stays absent: an unstamped set
   * is not evidence about any bench.
   *
   * A set carrying reported reps in reserve is written whatever the verdict, and keeps
   * the report: the row is the only place it is stored (VW-499). So is a set judged before: its
   * reps or purpose may have changed since, and the old verdict must not stand.
   */
  async harvestFailureAnchor(set: StoredSet, reportedRir?: number): Promise<FailureVerdict> {
    return Promise.resolve(this.harvestAnchor(set, reportedRir));
  }

  private harvestAnchor(set: StoredSet, reportedRir?: number): FailureVerdict {
    if (set.exerciseId === undefined || set.userId === undefined) return 'not_candidate';
    const evaluation = evaluateFailureCandidate(set, this.harvestContext(set));
    const reported = reportedRir ?? this.reportedRirOf(set.id);
    if (
      evaluation.verdict === 'not_candidate' &&
      reported === undefined &&
      !this.hasVerdict(set.id)
    ) {
      return evaluation.verdict;
    }
    const setupId = this.storedSetupIdOf(set);
    const anchor = toFailureAnchor(
      set,
      set.userId,
      set.exerciseId,
      randomUUID(),
      evaluation,
      setupId === undefined ? {} : { setupId },
    );
    this.writeFailureAnchor(
      reported === undefined ? anchor : { ...anchor, selfReportedRir: reported },
    );
    return evaluation.verdict;
  }

  private hasVerdict(setId: string): boolean {
    const row = this.db.prepare(`SELECT 1 FROM failure_anchors WHERE set_id = ?`).get(setId);
    return row !== undefined;
  }

  /** The report on a set: the current filter version's row first, else the newest older one. */
  private reportedRirOf(setId: string): number | undefined {
    return this.exactRirs([setId]).get(setId);
  }

  /** The report on each set: the current filter version's row first, else the newest older one. */
  private exactRirs(setIds: readonly string[]): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT set_id, self_reported_rir AS rir FROM failure_anchors
          WHERE set_id IN (${setIds.map(() => '?').join(', ')}) AND self_reported_rir IS NOT NULL
          ORDER BY filter_version = ? ASC, rowid ASC`,
      )
      .all(...setIds, FAILURE_FILTER_VERSION) as { set_id: string; rir: number }[];
    // The row that wins is read last, and a later entry replaces an earlier one.
    return new Map(rows.map(({ set_id: id, rir }) => [id, rir]));
  }

  async getReportedRir(setId: string): Promise<ReportedRir | undefined> {
    return (await this.getReportedRirs([setId])).get(setId);
  }

  async getReportedRirs(setIds: readonly string[]): Promise<Map<string, ReportedRir>> {
    const found = new Map<string, ReportedRir>();
    for (let at = 0; at < setIds.length; at += MAX_IDS_PER_READ) {
      const ids = setIds.slice(at, at + MAX_IDS_PER_READ);
      const atLeast = this.db
        .prepare(
          `SELECT set_id FROM self_reports WHERE kind = ? AND question_code = ?
              AND set_id IN (${ids.map(() => '?').join(', ')})`,
        )
        .all(RIR_REPORT_KIND, RIR_AT_LEAST, ...ids) as { set_id: string }[];
      for (const { set_id: id } of atLeast) found.set(id, RIR_FOUR_OR_MORE);
      for (const [id, rir] of this.exactRirs(ids)) found.set(id, rir);
    }
    return Promise.resolve(found);
  }

  /** `getReportedRir` with nothing to await, for sync. */
  readReportedRir(setId: string): ReportedRir | undefined {
    const exact = this.reportedRirOf(setId);
    if (exact !== undefined) return exact;
    const bound = this.db
      .prepare(`SELECT 1 FROM self_reports WHERE set_id = ? AND kind = ? AND question_code = ?`)
      .get(setId, RIR_REPORT_KIND, RIR_AT_LEAST);
    return bound === undefined ? undefined : RIR_FOUR_OR_MORE;
  }

  async putReportedRir(set: StoredSet, rir: ReportedRir | null): Promise<void> {
    // On the outer store this waits its turn like any caller transaction, as it always has.
    if (this.frame === undefined) return this.transaction((tx) => tx.putReportedRir(set, rir));
    this.writeReportedRir(set, rir);
  }

  /** `putReportedRir` with nothing to await, for sync, whose transactions are synchronous. */
  writeReportedRir(set: StoredSet, rir: ReportedRir | null): void {
    this.atomically(() => {
      this.clearReportedRir(set.id);
      if (rir === null) return;
      if (rir !== RIR_FOUR_OR_MORE) {
        this.harvestAnchor(set, rir);
        return;
      }
      this.writeSelfReport({
        id: randomUUID(),
        userId: set.userId ?? LOCAL_USER_ID,
        sessionId: set.sessionId,
        setId: set.id,
        kind: RIR_REPORT_KIND,
        questionCode: RIR_AT_LEAST,
        valueNum: 4,
        recordedAt: new Date().toISOString(),
      });
    });
  }

  /** `writeReportedRir` for a set known only by its id. */
  writeReportedRirOf(setId: string, rir: ReportedRir | null): void {
    const row = this.db.prepare(`SELECT * FROM sets WHERE id = ?`).get(setId) as SetRow | undefined;
    if (row !== undefined) this.writeReportedRir(rowToSet(row, this.loadRepsForSet(setId)), rir);
  }

  /** Every filter version's row, since a re-harvest carries a report forward from an older one. */
  private clearReportedRir(setId: string): void {
    this.db
      .prepare(`DELETE FROM self_reports WHERE set_id = ? AND kind = ?`)
      .run(setId, RIR_REPORT_KIND);
    this.db
      .prepare(`UPDATE failure_anchors SET self_reported_rir = NULL WHERE set_id = ?`)
      .run(setId);
    // Written only to hold the report, so it goes with it.
    this.db
      .prepare(`DELETE FROM failure_anchors WHERE set_id = ? AND filter_verdict = 'not_candidate'`)
      .run(setId);
  }

  /** The setup currently stamped on a set row, or the caller's if there is no row. */
  private storedSetupIdOf(set: StoredSet): string | undefined {
    const row = this.db.prepare(`SELECT setup_id FROM sets WHERE id = ?`).get(set.id) as
      | { setup_id: string | null }
      | undefined;
    if (row === undefined) return set.setupId;
    return row.setup_id ?? undefined;
  }

  /**
   * Back-fill: re-run the filter over every working set for one key. Warm-ups
   * are excluded here for the same reason `recalcBaseline` excludes them, and
   * again inside the filter — a set that was never a working set is not an
   * anchor candidate under any threshold.
   */
  async reharvestExercise(key: BaselineKey): Promise<FailureHarvestCounts> {
    this.assertResolvableSetup(key);
    const sets = await this.getSetsForExercise({
      userId: key.userId,
      exerciseId: key.exerciseId,
      ...(key.setupId !== undefined ? { setupId: key.setupId } : {}),
      ...(key.side !== undefined ? { side: key.side } : {}),
      purpose: ['working'],
    });
    const counts: FailureHarvestCounts = { failure: 0, abort: 0, notCandidate: 0 };
    for (const set of sets) {
      const verdict = await this.harvestFailureAnchor(set);
      if (verdict === 'failure') counts.failure++;
      else if (verdict === 'abort') counts.abort++;
      else counts.notCandidate++;
    }
    return counts;
  }

  /**
   * Judge again every set of the owner's, warm-ups too, and every other set that was judged once: a
   * pulled edit may have made a warm-up or a guest's set out of one that was the owner's work.
   */
  async rejudgeExercise(userId: string, exerciseId: string): Promise<void> {
    const rows = this.db
      .prepare(
        `SELECT * FROM sets
          WHERE user_id = ? AND exercise_id = ?
            AND (lifter IS NULL OR id IN (SELECT set_id FROM failure_anchors))`,
      )
      .all(userId, exerciseId) as unknown as SetRow[];
    for (const row of rows) this.harvestAnchor(rowToSet(row, this.loadRepsForSet(row.id)));
    return Promise.resolve();
  }

  /**
   * Take the setup off this exercise's sets that setups are not worked out from. An edit made one
   * of those out of a set that had a setup, perhaps another exercise's.
   */
  async unstampUngroupedSets(userId: string, exerciseId: string): Promise<void> {
    this.db
      .prepare(
        `UPDATE sets SET setup_id = NULL
          WHERE user_id = ? AND exercise_id = ? AND setup_id IS NOT NULL
            AND (lifter IS NOT NULL OR set_purpose <> 'working' OR kind <> 'training')`,
      )
      .run(userId, exerciseId);
    return Promise.resolve();
  }

  /** The baselines an exercise has, and the ones that closing each of its sets would make. */
  async baselineKeysOf(userId: string, exerciseId: string): Promise<BaselineKey[]> {
    const stored = this.db
      .prepare(
        `SELECT setup_id AS setupId, side FROM exercise_baselines
          WHERE user_id = ? AND exercise_id = ?`,
      )
      .all(userId, exerciseId) as unknown as { setupId: string | null; side: StoredSide | null }[];
    const trained = this.db
      .prepare(
        `SELECT DISTINCT limb, side, coupling FROM sets
          WHERE user_id = ? AND exercise_id = ? AND lifter IS NULL AND kind = 'training'`,
      )
      .all(userId, exerciseId) as unknown as {
      limb: StoredLimb | null;
      side: StoredSide | null;
      coupling: UnitCoupling | null;
    }[];
    const keys = [
      ...stored.map(({ setupId, side }) => ({
        ...(setupId === null ? {} : { setupId }),
        ...(side === null ? {} : { side }),
      })),
      ...trained.map(({ limb, side, coupling }) =>
        bodySideField({
          limb: limb ?? undefined,
          side: side ?? undefined,
          coupling: coupling ?? undefined,
        }),
      ),
    ].map((key): BaselineKey => ({ userId, exerciseId, ...key }));
    return Promise.resolve([...new Map(keys.map((key) => [baselineRowId(key), key])).values()]);
  }

  /**
   * The selection-bias context for one set: where it sat in its session. Both
   * values are recorded, never judged on — harvested anchors skew toward later
   * sets, and correcting for that later needs the position it happened at.
   */
  private harvestContext(set: StoredSet): FailureCandidateContext {
    const out: FailureCandidateContext = {};
    if (set.setIndexInSession !== undefined) out.setIndexInSession = set.setIndexInSession;
    const row = this.db
      .prepare(`SELECT started_at FROM sessions WHERE id = ?`)
      .get(set.sessionId) as { started_at: string } | undefined;
    if (row === undefined) return out;
    const seconds = (Date.parse(set.startedAt) - Date.parse(row.started_at)) / 1000;
    if (Number.isFinite(seconds)) out.sessionPositionSec = Math.round(seconds);
    return out;
  }

  // --- RIR-velocity models (VW-298) ---

  async getRirVelocityModel(
    userId: string,
    exerciseId: string,
  ): Promise<StoredRirVelocityModel | undefined> {
    const row = this.db
      .prepare(
        `SELECT model_json, fitted_at, sample_size, fit_quality
           FROM rir_velocity_models WHERE user_id = ? AND exercise_id = ?`,
      )
      .get(userId, exerciseId) as RirVelocityModelRow | undefined;
    if (row === undefined) return Promise.resolve(undefined);
    return Promise.resolve({
      userId,
      exerciseId,
      model: JSON.parse(row.model_json) as Record<string, unknown>,
      fittedAt: row.fitted_at,
      sampleSize: row.sample_size,
      fitQuality: row.fit_quality ?? 0,
    });
  }

  /**
   * Re-fit from the lifter's own constant-load working sets. Owner-scoped through
   * `getSetsForExercise`, which filters `lifter IS NULL` — a guest's set on the
   * same rig never enters the owner's curve, matching the baseline and anchor
   * reads.
   */
  async refitRirVelocityModel(userId: string, exerciseId: string): Promise<RirVelocityFit> {
    const sets = constantLoadSets(
      await this.getSetsForExercise({ userId, exerciseId, purpose: ['working'] }),
    );
    const reference = referenceOneRepMax(sets);
    const fit =
      reference === undefined
        ? EMPTY_RIR_VELOCITY_FIT
        : fitRirVelocityModel(
            toRirVelocityObservations(sets, this.rirAnchorRows(userId, exerciseId), reference),
          );
    this.persistRirVelocityFit(userId, exerciseId, fit);
    return fit;
  }

  async refitStaleRirVelocityModels(): Promise<RirVelocityRefitCounts> {
    const rows = this.db
      .prepare(`SELECT user_id, exercise_id, model_json FROM rir_velocity_models`)
      .all() as unknown as StaleRirVelocityModelRow[];
    const counts: RirVelocityRefitCounts = { stored: rows.length, refitted: 0, removed: 0 };
    for (const row of rows) {
      const { version } = JSON.parse(row.model_json) as { version?: unknown };
      if (version === RIR_VELOCITY_MODEL_VERSION) continue;
      const fit = await this.refitRirVelocityModel(row.user_id, row.exercise_id);
      if (fit.model === null) counts.removed++;
      else counts.refitted++;
    }
    return counts;
  }

  /**
   * `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`: this table sits on the
   * `users` cascade and a delete-then-insert is the wrong primitive there for
   * the reason `putSet` spells out (#79). EVERY WRITTEN COLUMN MUST APPEAR IN
   * BOTH LISTS.
   */
  private persistRirVelocityFit(userId: string, exerciseId: string, fit: RirVelocityFit): void {
    if (fit.model === null) {
      this.db
        .prepare(`DELETE FROM rir_velocity_models WHERE user_id = ? AND exercise_id = ?`)
        .run(userId, exerciseId);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO rir_velocity_models
           (user_id, exercise_id, model_json, fitted_at, sample_size, fit_quality)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, exercise_id) DO UPDATE SET
           model_json = excluded.model_json,
           fitted_at = excluded.fitted_at,
           sample_size = excluded.sample_size,
           fit_quality = excluded.fit_quality`,
      )
      .run(
        userId,
        exerciseId,
        JSON.stringify(fit.model),
        new Date().toISOString(),
        fit.model.pointCount,
        fit.model.r2,
      );
  }

  /**
   * The anchor verdict for every set of one exercise, keyed by set id. Only the
   * CURRENT filter version is read: an older row was scored under thresholds
   * that no longer hold, and mixing the two would build one curve out of two
   * definitions of failure.
   *
   * No `kind` predicate here either, for the reason `failureSetIds` gives: the
   * sets this map is looked up against are training-only already.
   */
  private rirAnchorRows(userId: string, exerciseId: string): Map<string, RirAnchorRow> {
    const rows = this.db
      .prepare(
        `SELECT set_id, filter_verdict, self_reported_rir
           FROM failure_anchors
          WHERE user_id = ? AND exercise_id = ? AND lifter IS NULL AND filter_version = ?`,
      )
      .all(userId, exerciseId, FAILURE_FILTER_VERSION) as unknown as FailureAnchorVerdictRow[];
    const out = new Map<string, RirAnchorRow>();
    for (const row of rows) {
      if (row.set_id === null) continue;
      out.set(row.set_id, {
        verdict: row.filter_verdict,
        ...(row.self_reported_rir === null ? {} : { selfReportedRir: row.self_reported_rir }),
      });
    }
    return out;
  }

  async close(): Promise<void> {
    if (this.shared.isClosed) return Promise.resolve();
    this.shared.isClosed = true;
    try {
      this.shared.driver.close();
    } catch (err) {
      log.warn('SqliteSessionStore.close() failed', err);
    }
    return Promise.resolve();
  }

  private loadTrialsForMeasurement(measurementId: string): IsometricTrialRow[] {
    return this.db
      .prepare(
        `SELECT * FROM isometric_trials WHERE measurement_id = ? ORDER BY side ASC, trial_index ASC`,
      )
      .all(measurementId) as unknown as IsometricTrialRow[];
  }

  private loadRepsForSet(setId: string): StoredRep[] {
    const rows = this.db
      .prepare(`SELECT * FROM reps WHERE set_id = ? ORDER BY rep_index ASC`)
      .all(setId) as unknown as RepRow[];
    return rows.map((row) => JSON.parse(row.payload) as StoredRep);
  }

  /**
   * Every device session whose recorded span covers `at` (VW-1060), oldest first, whoever the
   * lifter and whatever the kind. A row with no end, as a crash leaves it, spans only to its
   * last set's end, or to its own start when it has no sets. Not on the port: only a replay
   * asks. The free-weight day session is left out because no slot ever held it.
   */
  listSessionsSpanning(at: string): Promise<StoredSession[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM sessions
          WHERE started_at <= ?
            AND (ended_at > ? OR (ended_at IS NULL AND ? <= coalesce(
                  (SELECT MAX(ended_at) FROM sets WHERE session_id = sessions.id), started_at)))
            AND NOT (exercise_id IS NULL AND coalesce(exercise_name, '') = ?)
          ORDER BY started_at ASC`,
      )
      .all(at, at, at, LOGGED_DAY_SESSION_NAME) as unknown as SessionRow[];
    return Promise.resolve(rows.map(rowToSession));
  }
}

/**
 * Serialize a rep to its stored JSON payload, coercing any non-finite number
 * (NaN / ±Infinity) to 0 first.
 *
 * `JSON.stringify` renders non-finite numbers as `null`, which would read back
 * as `null` in a numeric field and surface as NaN in downstream analytics — a
 * silent corruption. Coercing to 0 keeps the value finite and round-trippable;
 * a coercion is logged so bad upstream data is observable rather than silent.
 * (Rejecting the write instead would drop the whole set, which is worse for a
 * store whose primary job is not losing recorded work.)
 *
 * `context` identifies the offending row in the warning — set reps and idle
 * reps share this helper, and a bare rep id would not say which table to look
 * in.
 */
function serializeRepPayload(rep: Rep, context: string): string {
  let coerced = false;
  const json = JSON.stringify(rep, (_key, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      coerced = true;
      return 0;
    }
    return value;
  });
  if (coerced) {
    log.warn(`${context}: coerced non-finite number(s) to 0`);
  }
  return json;
}

function checkSchemaVersion(db: SqlDriver, path: string): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const found = row?.user_version ?? 0;
  // 0 = brand-new DB (CREATE TABLE IF NOT EXISTS will populate it).
  // 1 = pre-Phase-0.5.1 schema (migrated forward in `applyMigrations`).
  // 2 = Phase 0.5.1 schema; v3 added the planning tables (additive only).
  // 3 = v3 planning schema; v4 added `sets.is_warmup` (additive column).
  // 4 = v4 schema; v5 added `sets.slot` / `sets.device_id` / `sets.side`
  //     (additive columns).
  // 5 = v5 schema; v6 added the isometric assessment tables (additive tables).
  // 5 = v5 schema; v6 rebuilt `sets` (nullability + capture columns), added a
  //     user dimension, and introduced the state tables.
  // 7 = v7 schema; v8 renamed `sets.firmware_rep_duration_ms` (free, empty).
  // 8 = v8 schema; v9 renamed `sets.inverse_chains` to `inverse_chains_lbs`
  //     (free, empty — the column was never written).
  // 9 = v9 schema; v10 adds `idx_sets_exercise_session` (VMCP-01.72b S4) so
  //     `listSessions`'s per-set exercise-id subquery can seek instead of
  //     scanning all of `sets` — additive index only, no data change.
  // 10 = v10 schema; v11 adds `sets.velocity_units` (VW-160), additive column
  //     backfilled 'device_native'.
  // 11 = v11 schema; v12 adds the `failure_anchors(set_id, filter_version)`
  //     unique index and `exercise_baselines.last_anchor_at` (VW-174) —
  //     additive index + column, nothing rewritten.
  // 12 = v12 schema; v13 adds `sets.auto_created_by` / `sets.upgraded`
  //     (VW-180) — additive columns, nothing backfilled.
  // 13 = v13 schema; v14 adds `workout_templates.external_id` /
  //     `planned_exercises.external_id` plus their unique indexes (TrueCoach
  //     pull) — additive columns + indexes, nothing backfilled.
  // 14 = v14 schema; v15 adds `sets.lifter` / `sessions.lifter` /
  //     `failure_anchors.lifter` (VW-169) — additive columns, nothing
  //     backfilled (NULL = the owner).
  // 15 = v15 schema; v16 adds `training_profile.current_baseline` /
  //     `.effort_tolerance` / `.target` (VMCP-06.04) — additive columns,
  //     nothing backfilled (`goal` is left exactly as written).
  // 16 = v16 schema; v17 adds `training_profile.injuries_json` /
  //     `.named_program_history` (VW-148) — additive columns, nothing
  //     backfilled (absent injuries means "never asked", not "none").
  // 17 = v17 schema; v18 adds `planned_exercises.training_intent` (VW-266) —
  //     additive column, nothing backfilled.
  // 18 = v18 schema; v19 adds `exercise_setups.setup_anchor` / `.mount_hole` /
  //     `.cable_length_setting_json` / `.mode` (VW-275) — additive columns,
  //     nothing backfilled (absent card means "never confirmed with one").
  // SCHEMA_VERSION = current. Anything above it is an unknown future version
  // and we refuse to touch it; anything below 0 or non-integer is malformed.
  if (found < 0 || found > SCHEMA_VERSION || !Number.isInteger(found)) {
    throw createSchemaIncompatibleError(path, found);
  }
}

/**
 * Apply forward migrations on an open `db`. Idempotent: each migration is
 * gated by the user_version it targets, so running on a fresh v3 DB is a
 * no-op. Runs after `SCHEMA_SQL` so brand-new DBs already have the v3 table
 * shape and skip every migration body.
 */
function applyMigrations(db: SqlDriver): void {
  // THE RULE FOR EVERY RUNG BELOW: its condition is `current <= its
  // from-version`, never `current === it`. Read the ladder as buckets, not as
  // steps that must chain — a store several versions back has to fall into
  // every rung above it. An equality test would silently skip such a store,
  // and a rung inserted between two others would strand it.
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;
  if (current === 1) {
    db.exec(MIGRATE_V1_TO_V2_SQL);
  }
  if (current <= 2) {
    db.exec(MIGRATE_V2_TO_V3_SQL);
  }
  if (current <= 3) {
    migrateV3ToV4(db);
  }
  if (current <= 4) {
    migrateV4ToV5(db);
  }
  if (current <= 5) {
    db.exec(MIGRATE_V5_TO_V6_SQL);
  }
  if (current <= 6) {
    migrateV6ToV7(db);
  }
  if (current <= 7) {
    migrateV7ToV8(db);
  }
  if (current <= 8) {
    migrateV8ToV9(db);
  }
  if (current <= 9) {
    migrateV9ToV10(db);
  }
  if (current <= 10) {
    migrateV10ToV11(db);
  }
  if (current <= 11) {
    migrateV11ToV12(db);
  }
  if (current <= 12) {
    migrateV12ToV13(db);
  }
  if (current <= 13) {
    migrateV13ToV14(db);
  }
  if (current <= 14) {
    migrateV14ToV15(db);
  }
  if (current <= 15) {
    migrateV15ToV16(db);
  }
  if (current <= 16) {
    migrateV16ToV17(db);
  }
  if (current <= 17) {
    migrateV17ToV18(db);
  }
  if (current <= 18) {
    migrateV18ToV19(db);
  }
  if (current <= 19) {
    migrateV19ToV20(db);
  }
  if (current <= 20) {
    migrateV20ToV21(db);
  }
  if (current <= 21) {
    migrateV21ToV22(db);
  }
  if (current <= 22) {
    migrateV22ToV23(db);
  }
  if (current <= 23) {
    migrateV23ToV24(db);
  }
  if (current <= 24) {
    migrateV24ToV25(db);
  }
  if (current <= 25) {
    migrateV25ToV26(db);
  }
  if (current <= 26) {
    migrateV26ToV27(db);
  }
  if (current <= 27) {
    migrateV27ToV28(db);
  }
  if (current <= 28) {
    migrateV28ToV29(db);
  }
  if (current <= 29) {
    migrateV29ToV30(db);
  }
  if (current <= 30) {
    migrateV30ToV31(db);
  }
  if (current <= 31) {
    migrateV31ToV32(db);
  }
  if (current <= 32) {
    migrateV32ToV33(db);
  }
  if (current <= 33) {
    migrateV33ToV34(db);
  }
  if (current <= 34) {
    migrateV34ToV35(db);
  }
  if (current <= 35) {
    migrateV35ToV36(db);
  }
  if (current <= 36) {
    migrateV36ToV37(db);
  }
  if (current <= 37) {
    migrateV37ToV38(db);
  }
  if (current <= 38) {
    migrateV38ToV39(db);
  }
  if (current <= 39) {
    migrateV39ToV40(db);
  }
  if (current <= 40) {
    migrateV40ToV41(db);
  }
  if (current <= 41) {
    migrateV41ToV42(db);
  }
  if (current <= 42) {
    migrateV42ToV43(db);
  }
  if (current <= 43) {
    migrateV43ToV44(db);
  }
  if (current <= 44) {
    migrateV44ToV45(db);
  }
  if (current <= 45) {
    migrateV45ToV46(db);
  }
  if (current <= 46) {
    migrateV46ToV47(db);
  }
  if (current <= 47) {
    migrateV47ToV48(db);
  }
  if (current <= 48) {
    migrateV48ToV49(db);
  }
  if (current <= 49) {
    migrateV49ToV50(db);
  }
  if (current <= 50) {
    migrateV50ToV51(db);
  }
  if (current <= 51) {
    migrateV51ToV52(db);
  }
  if (current <= 52) {
    migrateV52ToV53(db);
  }
  if (current <= 53) {
    migrateV53ToV54(db);
  }
  if (current <= 54) {
    migrateV54ToV55(db);
  }
  if (current <= 55) {
    migrateV55ToV56(db);
  }
  if (current <= 56) {
    migrateV56ToV57(db);
  }
  if (current <= 57) {
    migrateV57ToV58(db);
  }
  if (current <= 58) {
    migrateV58ToV59(db);
  }
  if (current <= 59) {
    migrateV59ToV60(db);
  }
}

function probeWriteLock(db: SqlDriver, path: string): void {
  // BEGIN IMMEDIATE acquires (and we immediately release) a RESERVED lock,
  // which fails with SQLITE_BUSY if another connection holds an exclusive
  // or pending write lock on the same database file. This converts the
  // lock contention into a clear startup error before any user data is
  // written.
  //
  // This is a best-effort STARTUP-INSTANT probe, not a persistent lock: it
  // only trips if the incumbent process is holding a write lock at this exact
  // moment. Two processes that both open while neither is mid-write will both
  // pass this probe (the DB is not in WAL mode, and we don't retain the lock),
  // and their later concurrent writes will then throw SQLITE_BUSY. The
  // single-writer contract (one process per VMCP_DB_PATH) is a caller
  // responsibility; this probe catches the common case, it does not enforce it.
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('COMMIT');
  } catch (err) {
    if (isSqliteBusy(err)) {
      throw createLockedError(path, err);
    }
    throw err;
  }
}

function isSqliteBusy(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const errAny = err as Error & { code?: string; errcode?: number };
  if (
    typeof errAny.code === 'string' &&
    (errAny.code === 'SQLITE_BUSY' || errAny.code === 'EBUSY')
  ) {
    return true;
  }
  // node:sqlite reports SQLite error codes via `errcode` (numeric); 5 is
  // SQLITE_BUSY and 6 is SQLITE_LOCKED. The wrapping `code` is the generic
  // `ERR_SQLITE_ERROR`, so fall back to the numeric code or the message.
  if (errAny.errcode === 5 || errAny.errcode === 6) return true;
  return /SQLITE_BUSY|database is locked|EBUSY/i.test(err.message);
}

function createSchemaIncompatibleError(path: string, found: number): Error {
  const message =
    `SQLite schema at ${path} has user_version=${found}; ` +
    `expected ${SCHEMA_VERSION}. This build cannot open it. ` +
    `Keep the file: it holds the training history. Update voltras-mcp, or restore the copy ` +
    `made before the last update.`;
  const err = new UserFacingError(message);
  (err as UserFacingError & { code: string }).code = 'SCHEMA_INCOMPATIBLE';
  return err;
}

function createLockedError(path: string, cause: unknown): Error {
  const message =
    `VMCP_DB_PATH ${path} is already in use by another process. ` +
    `Stdio MCP servers are single-writer by design — close the other ` +
    `voltras-mcp process or set VMCP_DB_PATH to a different file.`;
  const err = new Error(message, { cause });
  (err as Error & { code: string }).code = 'DB_LOCKED';
  return err;
}

interface SessionReviewSqlRow {
  id: string;
  started_at: string;
  ended_at: string | null;
  exercise_id: string | null;
  exercise_name: string | null;
  kind: string | null;
  set_count: number;
  working_count: number;
  top_load: number | null;
  last_set_ended_at: string | null;
  last_working_set_ended_at: string | null;
  planned: number;
}

function kindWriteRow(
  sessionId: string,
  prior: string | null,
  written: boolean,
): SessionKindWrite['rows'][number] {
  const row: SessionKindWrite['rows'][number] = { sessionId, written };
  if (prior !== null && isSessionKind(prior)) row.priorKind = prior;
  return row;
}

function rowToSessionReviewRow(row: SessionReviewSqlRow): SessionReviewRow {
  const out: SessionReviewRow = {
    sessionId: row.id,
    startedAt: row.started_at,
    setCount: row.set_count,
    workingSetCount: row.working_count,
    planned: row.planned !== 0,
  };
  if (row.ended_at !== null) out.endedAt = row.ended_at;
  if (row.exercise_id !== null) out.exerciseId = row.exercise_id;
  if (row.exercise_name !== null) out.exerciseName = row.exercise_name;
  if (row.kind !== null && isSessionKind(row.kind)) out.kind = row.kind;
  if (row.top_load !== null) out.topLoadLbs = row.top_load;
  if (row.last_set_ended_at !== null) out.lastSetEndedAt = row.last_set_ended_at;
  if (row.last_working_set_ended_at !== null) {
    out.lastWorkingSetEndedAt = row.last_working_set_ended_at;
  }
  return out;
}

function patchedSession(s: StoredSession, patch: SessionPatch): StoredSession {
  const next = { ...s };
  if (patch.lifter === null) delete next.lifter;
  else if (patch.lifter !== undefined) next.lifter = patch.lifter;
  if (patch.preSessionCarbs !== undefined) next.preSessionCarbs = patch.preSessionCarbs;
  if (patch.exercise !== undefined) {
    const { id, name } = patch.exercise;
    delete next.exerciseId;
    delete next.exerciseName;
    if (id !== undefined) next.exerciseId = id;
    if (name !== undefined) next.exerciseName = name;
  }
  return next;
}

function rowToSession(row: SessionRow): StoredSession {
  const out: StoredSession = { id: row.id, startedAt: row.started_at };
  if (row.ended_at !== null) out.endedAt = row.ended_at;
  if (row.exercise_id !== null) out.exerciseId = row.exercise_id;
  if (row.exercise_name !== null) out.exerciseName = row.exercise_name;
  if (row.notes !== null) out.notes = row.notes;
  // Absent = the owner (VW-169), which is what every pre-v14 row is.
  if (row.lifter !== null) out.lifter = row.lifter;
  // The stamp verbatim, never the resolved phase — see `getSessionDietPhase`.
  if (row.diet_phase !== null) out.dietPhase = row.diet_phase;
  // VW-307: NEVER defaulted — absent means never reported, not 'normal'.
  if (row.pre_session_carbs_level !== null) {
    out.preSessionCarbs = {
      level: row.pre_session_carbs_level as StoredPreSessionCarbs['level'],
      ...(row.pre_session_carbs_hours_since_meal !== null
        ? { hoursSinceLastMeal: row.pre_session_carbs_hours_since_meal }
        : {}),
    };
  }
  if (row.catalog_version !== null) out.catalogVersion = row.catalog_version;
  // VW-489: absent = never reviewed, which no lifter-facing read counts.
  if (row.kind !== null && isSessionKind(row.kind)) out.kind = row.kind;
  if (row.closed_by !== null && isSessionCloser(row.closed_by)) out.closedBy = row.closed_by;
  return out;
}

function isSessionCloser(value: string): value is SessionCloser {
  return (SESSION_CLOSERS as readonly string[]).includes(value);
}

function rowToWeightMilestone(row: WeightMilestoneRow): StoredWeightMilestone {
  const out: StoredWeightMilestone = {
    id: row.id,
    userId: row.user_id,
    kind: row.kind as WeightMilestoneKind,
    valueLbs: row.value_lbs,
    startsOn: row.starts_on,
    declaredAt: row.declared_at,
  };
  if (row.window_days !== null) out.windowDays = row.window_days;
  if (row.min_readings !== null) out.minReadings = row.min_readings;
  return out;
}

function rowToDietPhase(row: DietPhaseRow): StoredDietPhase {
  const out: StoredDietPhase = {
    id: row.id,
    userId: row.user_id,
    phase: row.phase,
    startedAt: row.started_at,
    declaredAt: row.declared_at,
  };
  if (row.ended_at !== null) out.endedAt = row.ended_at;
  // A row written before v30 answers null, which is the same absence as a
  // phase that was never asked the question.
  if (row.recomp_mode !== null && isRecompMode(row.recomp_mode)) out.recompMode = row.recomp_mode;
  return out;
}

function rowToExerciseChapter(row: ExerciseChapterRow): StoredExerciseChapter {
  const out: StoredExerciseChapter = {
    id: row.id,
    userId: row.user_id,
    exerciseId: row.exercise_id,
    startedAt: row.started_at,
    declaredAt: row.declared_at,
  };
  if (row.ended_at !== null) out.endedAt = row.ended_at;
  if (row.reason !== null) out.reason = row.reason;
  if (row.retired_at !== null) out.retiredAt = row.retired_at;
  return out;
}

/** ISO instant `sinceDays` days before now, for a `recorded_at >=` filter. */
function sinceDaysCutoff(sinceDays: number): string {
  return new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * A v28 column is read back only when the value on disk is one the code still
 * recognises. A band or source written by a newer build and read by an older
 * one degrades to absent rather than surfacing a string no consumer can
 * interpret — the same posture as `readDietPhaseState`'s `isDietPhase` guard.
 */
function rowToBodyMetric(row: BodyMetricRow): StoredBodyMetric {
  const out: StoredBodyMetric = {
    id: row.id,
    userId: row.user_id,
    measuredAt: row.recorded_at,
    bodyweightLbs: row.bodyweight_lbs,
  };
  if (row.notes !== null) out.note = row.notes;
  if (row.leanness_band !== null && isLeannessBand(row.leanness_band)) {
    out.leannessBand = row.leanness_band;
  }
  if (row.waist_in !== null) out.waistIn = row.waist_in;
  if (row.body_fat_pct !== null) out.bodyFatPct = row.body_fat_pct;
  if (row.body_fat_source !== null && isBodyFatSource(row.body_fat_source)) {
    out.bodyFatSource = row.body_fat_source;
  }
  if (row.measurement_protocol !== null) out.measurementProtocol = row.measurement_protocol;
  if (isBodyMetricSource(row.source) && row.source !== 'manual') out.source = row.source;
  if (row.source_ref !== null) out.sourceRef = row.source_ref;
  if (row.batch_id !== null) out.batchId = row.batch_id;
  if (row.day_only === 1) out.dayOnly = true;
  if (isBodyMetricDatePrecision(row.date_precision) && row.date_precision !== 'day') {
    out.datePrecision = row.date_precision;
  }
  return out;
}

function rowToPriority(row: PriorityRow): StoredPriority {
  const out: StoredPriority = {
    id: row.id,
    userId: row.user_id,
    horizonWeeks: row.horizon_weeks,
    kind: row.kind as StoredPriorityKind,
    ref: row.ref,
    level: row.level as StoredPriorityLevel,
    declaredAt: row.declared_at,
    mesosHeld: row.mesos_held,
  };
  if (row.block_id !== null) out.blockId = row.block_id;
  if (row.retired_at !== null) out.retiredAt = row.retired_at;
  return out;
}

function rowToGoalTarget(row: GoalTargetRow): StoredGoalTarget {
  const out: StoredGoalTarget = {
    id: row.id,
    priorityId: row.priority_id,
    metric: row.metric as StoredGoalMetric,
    startValue: row.start_value,
    startMeasuredAt: row.start_measured_at,
    bandLowPctPerWeek: row.band_low_pct_per_week,
    bandHighPctPerWeek: row.band_high_pct_per_week,
    committedValue: row.committed_value,
    stretchValue: row.stretch_value,
    basis: row.basis as StoredGoalBandBasis,
    infoLevel: row.info_level as StoredGoalInfoLevel,
    tierUsed: row.tier_used,
    tierProvisional: row.tier_provisional !== 0,
    dietPhaseAtDerivation: row.diet_phase_at_derivation,
    acknowledgedStretch: row.acknowledged_stretch !== 0,
    derivedAt: row.derived_at,
    endsAt: row.ends_at,
  };
  if (row.exercise_id !== null) out.exerciseId = row.exercise_id;
  if (row.anchor_reps !== null) out.anchorReps = row.anchor_reps;
  if (row.anchor_load !== null) out.anchorLoad = row.anchor_load;
  if (row.block_id !== null) out.blockId = row.block_id;
  if (row.accepted_by !== null) out.acceptedBy = row.accepted_by as StoredGoalTargetAcceptedBy;
  if (row.retired_at !== null) out.retiredAt = row.retired_at;
  if (row.outcome !== null) out.outcome = row.outcome as StoredGoalTargetOutcome;
  if (row.new_chapter_at !== null) out.newChapterAt = row.new_chapter_at;
  return out;
}

const PUT_ADVISORY_DECISION_SQL = `
  INSERT INTO advisory_decisions
    (id, user_id, session_id, set_id, code, issued_at, inputs_json, thresholds_json,
     algorithm_version, verdict, user_response, responded_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    user_id = excluded.user_id,
    session_id = excluded.session_id,
    set_id = excluded.set_id,
    code = excluded.code,
    issued_at = excluded.issued_at,
    inputs_json = excluded.inputs_json,
    thresholds_json = excluded.thresholds_json,
    algorithm_version = excluded.algorithm_version,
    verdict = excluded.verdict,
    user_response = excluded.user_response,
    responded_at = excluded.responded_at
`;

const ANSWER_ADVISORY_IF_OPEN_SQL = `
  UPDATE advisory_decisions
    SET user_response = ?, responded_at = ?, inputs_json = coalesce(?, inputs_json)
    WHERE id = ? AND user_response IS NULL
  RETURNING *
`;

function advisoryDecisionBindings(input: PutAdvisoryDecisionInput): (string | null)[] {
  return [
    input.userId,
    input.sessionId ?? null,
    input.setId ?? null,
    input.code,
    input.issuedAt,
    JSON.stringify(input.inputs),
    JSON.stringify(input.thresholds),
    input.algorithmVersion,
    input.verdict,
    input.userResponse ?? null,
    input.respondedAt ?? null,
  ];
}

function rowToAdvisoryDecision(row: AdvisoryDecisionRow): StoredAdvisoryDecision {
  const out: StoredAdvisoryDecision = {
    id: row.id,
    userId: row.user_id,
    code: row.code,
    issuedAt: row.issued_at,
    inputs: JSON.parse(row.inputs_json) as Record<string, unknown>,
    thresholds: JSON.parse(row.thresholds_json) as Record<string, unknown>,
    algorithmVersion: row.algorithm_version,
    verdict: row.verdict,
  };
  if (row.session_id !== null) out.sessionId = row.session_id;
  if (row.set_id !== null) out.setId = row.set_id;
  if (row.user_response !== null) out.userResponse = row.user_response as StoredAdvisoryResponse;
  if (row.responded_at !== null) out.respondedAt = row.responded_at;
  return out;
}

const PUT_PRIORITY_SQL = `
  INSERT INTO priorities
    (id, user_id, block_id, horizon_weeks, kind, ref, level, declared_at, retired_at, mesos_held)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    block_id = excluded.block_id,
    horizon_weeks = excluded.horizon_weeks,
    kind = excluded.kind,
    ref = excluded.ref,
    level = excluded.level,
    declared_at = excluded.declared_at,
    retired_at = excluded.retired_at,
    mesos_held = excluded.mesos_held
`;

function priorityBindings(p: StoredPriority): (string | number | null)[] {
  return [
    p.id,
    p.userId,
    p.blockId ?? null,
    p.horizonWeeks,
    p.kind,
    p.ref,
    p.level,
    p.declaredAt,
    p.retiredAt ?? null,
    p.mesosHeld,
  ];
}

const PUT_GOAL_TARGET_SQL = `
  INSERT INTO goal_targets
    (id, priority_id, metric, exercise_id, anchor_reps, anchor_load, start_value,
     start_measured_at, band_low_pct_per_week, band_high_pct_per_week, committed_value,
     stretch_value, basis, info_level, tier_used, tier_provisional, diet_phase_at_derivation,
     accepted_by, acknowledged_stretch, derived_at, ends_at, retired_at, outcome, new_chapter_at,
     block_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    metric = excluded.metric,
    exercise_id = excluded.exercise_id,
    anchor_reps = excluded.anchor_reps,
    anchor_load = excluded.anchor_load,
    start_value = excluded.start_value,
    start_measured_at = excluded.start_measured_at,
    band_low_pct_per_week = excluded.band_low_pct_per_week,
    band_high_pct_per_week = excluded.band_high_pct_per_week,
    committed_value = excluded.committed_value,
    stretch_value = excluded.stretch_value,
    basis = excluded.basis,
    info_level = excluded.info_level,
    tier_used = excluded.tier_used,
    tier_provisional = excluded.tier_provisional,
    diet_phase_at_derivation = excluded.diet_phase_at_derivation,
    accepted_by = excluded.accepted_by,
    acknowledged_stretch = excluded.acknowledged_stretch,
    derived_at = excluded.derived_at,
    ends_at = excluded.ends_at,
    retired_at = excluded.retired_at,
    outcome = excluded.outcome,
    new_chapter_at = excluded.new_chapter_at,
    block_id = excluded.block_id
`;

function goalTargetBindings(t: StoredGoalTarget): (string | number | null)[] {
  return [
    t.id,
    t.priorityId,
    t.metric,
    t.exerciseId ?? null,
    t.anchorReps ?? null,
    t.anchorLoad ?? null,
    t.startValue,
    t.startMeasuredAt,
    t.bandLowPctPerWeek,
    t.bandHighPctPerWeek,
    t.committedValue,
    t.stretchValue,
    t.basis,
    t.infoLevel,
    t.tierUsed,
    t.tierProvisional ? 1 : 0,
    t.dietPhaseAtDerivation,
    t.acceptedBy ?? null,
    t.acknowledgedStretch ? 1 : 0,
    t.derivedAt,
    t.endsAt,
    t.retiredAt ?? null,
    t.outcome ?? null,
    t.newChapterAt ?? null,
    t.blockId ?? null,
  ];
}

/**
 * The fixed-target rule. A row with no `accepted_by` is still a proposal and
 * may be re-derived freely; once it is accepted, the two committed numbers are
 * frozen. Everything ELSE on an accepted row stays writable on purpose — the
 * outcome, the retirement and the new-chapter stamp are all how an accepted
 * target legitimately ends.
 */
function assertGoalTargetMovable(
  existing: GoalTargetRow | undefined,
  incoming: StoredGoalTarget,
): void {
  if (existing === undefined || existing.accepted_by === null) return;
  if (existing.committed_value !== incoming.committedValue) {
    throw createFixedTargetError(incoming.id, 'committedValue');
  }
  if (existing.stretch_value !== incoming.stretchValue) {
    throw createFixedTargetError(incoming.id, 'stretchValue');
  }
}

/**
 * Refusal to move an accepted target's numbers (VW-349). Carries a `code` for
 * the same reason `DB_LOCKED` does: the tool layer has to tell this apart from
 * a SQLite failure, because it is a rule being enforced rather than a fault.
 */
function createFixedTargetError(id: string, field: 'committedValue' | 'stretchValue'): Error {
  const err = new UserFacingError(
    `goal target ${id} was already accepted; ${field} cannot change. ` +
      `Retire it with an outcome, or stamp a new chapter, and derive a new target.`,
  );
  (err as Error & { code: string }).code = 'GOAL_TARGET_FIXED';
  return err;
}

/** `derived_at` is the proposal's version: a re-derivation moves it, so a stale accept misses. */
const ACCEPT_GOAL_TARGET_SQL = `
  UPDATE goal_targets SET
    committed_value = ?,
    stretch_value = ?,
    accepted_by = ?,
    acknowledged_stretch = ?,
    anchor_load = coalesce(?, anchor_load),
    block_id = coalesce(?, block_id),
    ends_at = coalesce(?, ends_at)
  WHERE id = ? AND accepted_by IS NULL AND retired_at IS NULL AND derived_at = ?
  RETURNING *
`;

function acceptanceBindings(a: GoalTargetAcceptance): (string | number | null)[] {
  return [
    a.committedValue,
    a.stretchValue,
    a.acceptedBy,
    a.acknowledgedStretch ? 1 : 0,
    a.anchorLoad ?? null,
    a.blockId ?? null,
    a.endsAt ?? null,
  ];
}

/** The target moved between the caller's read and its write; a rule, not a SQLite fault. */
function createChangedTargetError(id: string): Error {
  return codedError(
    'GOAL_TARGET_CHANGED',
    `goal target ${id} was accepted, retired or re-derived since it was read; ` +
      're-read it and accept again.',
  );
}

function codedError(code: string, message: string): UserFacingError {
  const err = new UserFacingError(message);
  (err as Error & { code: string }).code = code;
  return err;
}

/** SQLite builds differ in how many values one statement may bind; the lowest limit is 999. */
const MAX_IDS_PER_READ = 500;

/** What `listSetHeads` reads: the columns a {@link SetHead} is made of, and no others. */
const SET_HEAD_COLUMNS = [
  'id',
  'session_id',
  'exercise_id',
  'started_at',
  'ended_at',
  'lifter',
  'source',
  'capture',
  'set_purpose',
  'is_warmup',
  'purpose_stated',
  'partial',
  'training_mode',
  'weight_lbs',
  'chains_lbs',
  'damper_level',
  'load_basis',
  'logged_reps',
  'stated_rir',
  'firmware_rep_count',
  'firmware_reps_json',
  'device_id',
  'side',
  'limb',
  'coupling',
  'bilateral_group_id',
] as const satisfies readonly (keyof SetRow)[];
type SetHeadRow = Pick<SetRow, (typeof SET_HEAD_COLUMNS)[number]>;

function rowToSetHead(row: SetHeadRow & { rep_rows: number }): SetHead {
  const out: SetHead = {
    id: row.id,
    sessionId: row.session_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    partial: row.partial !== 0,
    reps: { length: row.rep_rows },
  };
  applySetHead(row, out);
  return out;
}

/** The part of a set every reader gets, whole or head. */
function applySetHead(row: SetHeadRow, out: Omit<SetHead, 'reps'>): void {
  // Absent, never coalesced. Substituting 0 / 'Unknown' here would reintroduce
  // the exact silent default v6 exists to remove — a gap is detectable
  // downstream, a plausible wrong value is not. Choosing how to DISPLAY a gap
  // belongs to the read-model, not the store.
  if (row.training_mode !== null) out.trainingMode = row.training_mode;
  if (row.weight_lbs !== null) out.weightLbs = row.weight_lbs;
  // `set_purpose` is the stored value and `is_warmup` the column GENERATED
  // from it, so reading both cannot produce a disagreeing pair. A `'working'`
  // row contributes neither key, keeping the pre-enum shape (VMCP-02.84).
  if (isSetPurpose(row.set_purpose) && row.set_purpose !== 'working') {
    out.setPurpose = row.set_purpose;
  }
  if (row.is_warmup !== 0) out.isWarmup = true;
  if (row.purpose_stated === 1) out.purposeStated = true;
  if (row.device_id !== null) out.deviceId = row.device_id;
  // `side` is a free-text column at the SQLite level; narrow on read rather
  // than casting, so a row carrying anything other than the two legal values
  // reads back as side-unknown instead of as a bogus side.
  if (row.side === 'left' || row.side === 'right') out.side = row.side;
  if (row.limb === 'left' || row.limb === 'right' || row.limb === 'both') out.limb = row.limb;
  if (row.coupling === 'rigid' || row.coupling === 'independent') out.coupling = row.coupling;
  if (row.exercise_id !== null) out.exerciseId = row.exercise_id;
  if (row.source === 'local' || row.source === 'imported' || row.source === 'mock') {
    out.source = row.source;
  }
  // Absent = the owner (VW-169), which is what every pre-v14 row is.
  if (row.lifter !== null) out.lifter = row.lifter;
  if (row.firmware_rep_count !== null) out.firmwareRepCount = row.firmware_rep_count;
  if (row.firmware_reps_json !== null) out.firmwareRepsJson = row.firmware_reps_json;
  if (row.bilateral_group_id !== null) out.bilateralGroupId = row.bilateral_group_id;
  if (row.chains_lbs !== null) out.chainsLbs = row.chains_lbs;
  if (row.damper_level !== null) out.damperLevel = row.damper_level;
  applyLoggedCapture(row, out);
}

function rowToSet(row: SetRow, reps: StoredRep[]): StoredSet {
  const out: StoredSet = {
    id: row.id,
    sessionId: row.session_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    partial: row.partial !== 0,
    reps,
  };
  applySetHead(row, out);
  if (row.partial_reason !== null) out.partialReason = row.partial_reason;
  // VW-489: denormalised from the session; absent = never reviewed.
  if (row.kind !== null && isSessionKind(row.kind)) out.kind = row.kind;
  // Absent (not null / not `'primary'`) on pre-v5 rows: unknown slot is not
  // the same claim as "the primary slot did it".
  if (row.slot !== null) out.slot = row.slot;
  if (row.rig_id !== null) out.rigId = row.rig_id;

  // v7 capture columns. Absent stays absent throughout — every one of these is
  // unrecoverable if it was not captured, so a NULL is a real gap and must not
  // be papered over with a default.
  if (row.user_id !== null) out.userId = row.user_id;
  // VW-119: stamped by `stampSetSetup`, never by `putSet`. Absent means this
  // set has not been clustered yet — not "the default setup".
  if (row.setup_id !== null) out.setupId = row.setup_id;
  if (row.set_index_in_session !== null) out.setIndexInSession = row.set_index_in_session;
  if (row.rest_before_sec !== null) out.restBeforeSec = row.rest_before_sec;
  if (row.battery_pct !== null) out.batteryPct = row.battery_pct;
  if (row.position_units === 'device_native' || row.position_units === 'meters') {
    out.positionUnits = row.position_units;
  }
  if (row.velocity_units === 'device_native' || row.velocity_units === 'meters_per_second') {
    out.velocityUnits = row.velocity_units;
  }
  if (row.auto_created_by === 'guided_load' || row.auto_created_by === 'idle_rep') {
    out.autoCreatedBy = row.auto_created_by;
  }
  if (row.upgraded !== null && row.upgraded !== 0) out.upgraded = true;
  if (row.sample_rate_hz !== null) out.sampleRateHz = row.sample_rate_hz;
  if (row.firmware_summary_duration_ms !== null) {
    out.firmwareSummaryDurationMs = row.firmware_summary_duration_ms;
  }
  if (row.firmware_peak_force_lbs !== null) {
    out.firmwarePeakForceLbs = row.firmware_peak_force_lbs;
  }
  if (row.firmware_peak_power !== null) out.firmwarePeakPower = row.firmware_peak_power;
  if (row.group_source === 'live' || row.group_source === 'inferred') {
    out.groupSource = row.group_source;
  }
  if (row.eccentric_pct !== null) out.eccentricPct = row.eccentric_pct;
  if (row.inverse_chains_lbs !== null) out.inverseChainsLbs = row.inverse_chains_lbs;
  if (row.assist_mode !== null) out.assistMode = row.assist_mode;
  if (row.settings_json !== null) out.settingsJson = row.settings_json;
  if (row.settings_hash !== null) out.settingsHash = row.settings_hash;
  const effortContext = parseJsonObject(row.effort_context_json);
  if (effortContext !== undefined) out.effortContext = effortContext;
  const cueRecord = parseJsonObject(row.cue_record_json);
  if (cueRecord !== undefined) out.cueRecord = cueRecord;
  return out;
}

/** v48 (VW-1038): absent on every device set; each value is narrowed rather than cast. */
function applyLoggedCapture(row: SetHeadRow, out: Omit<SetHead, 'reps'>): void {
  if (row.capture === 'logged') out.capture = 'logged';
  if (row.logged_reps !== null) out.loggedReps = row.logged_reps;
  if (row.stated_rir !== null) out.statedRir = row.stated_rir;
  if (row.load_basis !== null && isLoadBasis(row.load_basis)) out.loadBasis = row.load_basis;
}

/** The CHECK admits any valid JSON; only an object is a context or a record. */
function parseJsonObject(text: string | null): JsonObject | undefined {
  if (text === null) return undefined;
  const parsed: unknown = JSON.parse(text);
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? (parsed as JsonObject)
    : undefined;
}

function rowToIdleRep(row: IdleRepRow): StoredIdleRep {
  const out: StoredIdleRep = {
    id: row.id,
    observedAt: row.observed_at,
  };
  // Absent stays absent, exactly as in `rowToSet`: an idle rep is observed with
  // whatever context existed at that instant, and a NULL here is a real gap.
  if (row.user_id !== null) out.userId = row.user_id;
  // A NULL session is the ordinary "no session was running" case, not a defect.
  if (row.session_id !== null) out.sessionId = row.session_id;
  if (row.device_id !== null) out.deviceId = row.device_id;
  if (row.slot !== null) out.slot = row.slot;
  // `side` is free text at the SQLite level (the CHECK constraint guards new
  // writes, not pre-existing rows); narrow on read so nothing but the two legal
  // values can pass as a measured limb — same treatment `rowToSet` gives it.
  if (row.side === 'left' || row.side === 'right') out.side = row.side;
  if (row.weight_lbs !== null) out.weightLbs = row.weight_lbs;
  if (row.payload !== null) {
    const rep = parseRepPayload(row.payload, row.id);
    if (rep !== undefined) out.rep = rep;
  }
  return out;
}

function rowToSelfReport(row: SelfReportRow): StoredSelfReport {
  const out: StoredSelfReport = {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    recordedAt: row.recorded_at,
  };
  if (row.session_id !== null) out.sessionId = row.session_id;
  if (row.set_id !== null) out.setId = row.set_id;
  if (row.muscle_group !== null) out.muscleGroup = row.muscle_group;
  if (row.question_code !== null) out.questionCode = row.question_code;
  if (row.value_num !== null) out.valueNum = row.value_num;
  if (row.value_text !== null) out.valueText = row.value_text;
  return out;
}

/**
 * Parse a stored rep payload, returning `undefined` when it no longer parses.
 *
 * A row whose JSON is unreadable still carries a real observation in its
 * columns (when, which device, which limb, what load); throwing here would
 * discard that whole row — and every other row in the same page — over one bad
 * blob. The failure is logged so it is observable rather than silent.
 */
function parseRepPayload(payload: string, rowId: string): Rep | undefined {
  try {
    return JSON.parse(payload) as Rep;
  } catch {
    log.warn(`SqliteSessionStore: unparseable rep payload on idle rep ${rowId}; reading as absent`);
    return undefined;
  }
}

/**
 * Reassemble a measurement plus its flat trial rows into the nested
 * `sides → trials` shape. Trials are grouped by their identity triple
 * (`device_id` / `side` / `slot`) rather than by `side` alone: side is the
 * nullable, resolved field, so grouping on it would silently merge two
 * side-unknown units into one pseudo-limb. The device id is the ground truth
 * and leads the key.
 */
function rowToIsometricMeasurement(
  row: IsometricMeasurementRow,
  trialRows: IsometricTrialRow[],
): StoredIsometricMeasurement {
  const groups = new Map<string, StoredIsometricSideMeasurement>();
  for (const t of trialRows) {
    const key = `${t.device_id ?? ''}\0${t.side ?? ''}\0${t.slot ?? ''}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { trials: [] };
      // `side` is free text at the SQLite level; narrow on read so a row
      // carrying anything else reads back side-unknown, not as a bogus limb —
      // same treatment `rowToSet` gives `sets.side`.
      if (t.side === 'left' || t.side === 'right') group.side = t.side;
      if (t.device_id !== null) group.deviceId = t.device_id;
      if (t.slot !== null) group.slot = t.slot;
      groups.set(key, group);
    }
    const trial: StoredIsometricTrial = {
      id: t.id,
      index: t.trial_index,
      peakForceLbs: t.peak_force_lbs,
      plateauForceLbs: t.plateau_force_lbs,
      plateauStartMs: t.plateau_start_ms,
      plateauEndMs: t.plateau_end_ms,
      valid: t.valid !== 0,
    };
    if (t.invalid_reason !== null) trial.invalidReason = t.invalid_reason;
    group.trials.push(trial);
  }
  const out: StoredIsometricMeasurement = {
    id: row.id,
    measuredAt: row.measured_at,
    analysisVersion: row.analysis_version,
    durationMs: row.duration_ms,
    trialsRequested: row.trials_requested,
    restMs: row.rest_ms,
    sides: [...groups.values()],
  };
  if (row.first_side_tested === 'left' || row.first_side_tested === 'right') {
    out.firstSideTested = row.first_side_tested;
  }
  if (row.between_sides_rest_ms !== null) out.betweenSidesRestMs = row.between_sides_rest_ms;
  // Absent, never defaulted (VW-280): a pre-v21 row does not know whose test
  // it was, and reading it back as the owner's would invent that fact.
  if (row.user_id !== null) out.userId = row.user_id;
  if (row.exercise_id !== null) out.exerciseId = row.exercise_id;
  if (row.session_id !== null) out.sessionId = row.session_id;
  // Narrow on read, same treatment `first_side_tested` gets above: the column
  // is free text at the SQLite level, and a value this build does not
  // recognize reads back as no equation rather than as a bogus label.
  if (row.asymmetry_equation === ASYMMETRY_EQUATION) {
    out.asymmetryEquation = row.asymmetry_equation;
  }
  return out;
}

function rowToTrainingProgram(row: TrainingProgramRow): StoredTrainingProgram {
  const out: StoredTrainingProgram = {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
  };
  if (row.description !== null) out.description = row.description;
  if (row.archived_at !== null) out.archivedAt = row.archived_at;
  return out;
}

/**
 * The column is a bare TEXT with no CHECK, so a row hand-edited to something
 * outside the enum reads back as absent rather than as a bad tolerance.
 */
function isEffortTolerance(value: string | null): value is EffortTolerance {
  return value === 'low' || value === 'moderate' || value === 'high';
}

function rowToAccountabilityState(row: AccountabilityStateRow): AccountabilityState {
  return {
    userId: row.user_id,
    state: row.state as AccountabilityState['state'],
    enteredAt: row.entered_at,
    consecutiveMisses: row.consecutive_misses,
    ghostSends: parseJsonArray<string>(row.ghost_sends_json),
    lastInboundAt: row.last_inbound_at,
    proactiveSends: parseJsonArray<ProactiveSend>(row.last_proactive_sends_json),
    holdingUntil: row.holding_until,
  };
}

/** A malformed or absent JSON column reads as "nothing recorded", never as a throw. */
function parseJsonArray<T>(json: string | null): T[] {
  if (json === null) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function rowToTrainingProfile(row: TrainingProfileRow): StoredTrainingProfile {
  const out: StoredTrainingProfile = {
    userId: row.user_id,
    updatedAt: row.updated_at,
  };
  if (row.declared_tier !== null) out.declaredTier = row.declared_tier;
  if (row.declared_at !== null) out.declaredAt = row.declared_at;
  if (row.years_training !== null) out.yearsTraining = row.years_training;
  if (row.history_consistent !== null) out.historyConsistent = row.history_consistent !== 0;
  if (row.ever_plateaued !== null) out.everPlateaued = row.ever_plateaued !== 0;
  if (row.reported_sets_per_muscle !== null) {
    out.reportedSetsPerMuscle = row.reported_sets_per_muscle;
  }
  if (row.goal !== null) out.goal = row.goal;
  if (row.goal_set_at !== null) out.goalSetAt = row.goal_set_at;
  if (row.days_available !== null) out.daysAvailable = row.days_available;
  if (row.days_reliable !== null) out.daysReliable = row.days_reliable;
  if (row.onboarded_at !== null) out.onboardedAt = row.onboarded_at;
  if (row.current_baseline !== null) out.currentBaseline = row.current_baseline;
  if (isEffortTolerance(row.effort_tolerance)) out.effortTolerance = row.effort_tolerance;
  if (row.target !== null) out.target = row.target;
  if (row.injuries_json !== null) out.injuries = JSON.parse(row.injuries_json) as StoredInjury[];
  if (row.named_program_history !== null) out.namedProgramHistory = row.named_program_history;
  if (row.last_break_months !== null) out.lastBreakMonths = row.last_break_months;
  if (row.return_break_months !== null) out.returnBreakMonths = row.return_break_months;
  if (isReturnClearanceAnswer(row.return_clearance) && row.return_clearance_on !== null) {
    out.returnClearance = { answer: row.return_clearance, answeredOn: row.return_clearance_on };
  }
  Object.assign(out, readDraftAnswers(row));
  if (row.provenance_json !== null) {
    out.provenance = JSON.parse(row.provenance_json) as Record<string, 'user' | 'llm' | 'default'>;
  }
  return out;
}

/**
 * Assemble the row to persist from a set plus its verdict.
 *
 * `source` is always `'harvested'`: this path labels a failure that already
 * happened in ordinary training. Nothing in the product prescribes one, so
 * nothing here may write `'prescribed'`.
 *
 * `setupId` is the inferred physical setup the set was performed at (VW-204),
 * passed in rather than read off `set` so the caller can resolve it against
 * the stored row. Absent when the clustering has not stamped the set — which
 * is most of them, and is why `selectAnchors` falls back to the pooled anchors
 * rather than treating an unstamped anchor as belonging to another bench.
 */
function toFailureAnchor(
  set: StoredSet,
  userId: string,
  exerciseId: string,
  id: string,
  evaluation: FailureCandidateEvaluation,
  origin: { setupId?: string } = {},
): StoredFailureAnchor {
  const out: StoredFailureAnchor = {
    id,
    userId,
    setId: set.id,
    exerciseId,
    observedAt: set.endedAt,
    source: 'harvested',
    repCount: set.reps.length,
    filterInputs: { ...evaluation.inputs },
    filterVerdict: evaluation.verdict,
    filterVersion: evaluation.filterVersion,
  };
  if (origin.setupId !== undefined) out.setupId = origin.setupId;
  const side = bodySideOf(set);
  if (side !== undefined) out.side = side;
  if (set.lifter !== undefined) out.lifter = set.lifter;
  if (set.weightLbs !== undefined) out.loadLbs = set.weightLbs;
  if (evaluation.terminalVelocityMps !== undefined) {
    out.terminalVelocityMps = evaluation.terminalVelocityMps;
  }
  if (evaluation.inputs.setIndexInSession !== undefined) {
    out.setIndexInSession = evaluation.inputs.setIndexInSession;
  }
  if (evaluation.inputs.sessionPositionSec !== undefined) {
    out.sessionPositionSec = evaluation.inputs.sessionPositionSec;
  }
  return out;
}

function rowToExerciseBaseline(row: ExerciseBaselineRow): StoredExerciseBaseline {
  const out: StoredExerciseBaseline = {
    id: row.id,
    userId: row.user_id,
    exerciseId: row.exercise_id,
    state: row.state,
    observedSessions: row.observed_sessions,
    anchorCount: row.anchor_count,
    updatedAt: row.updated_at,
    algorithmVersion: row.algorithm_version,
  };
  if (row.setup_id !== null) out.setupId = row.setup_id;
  if (row.side !== null) out.side = row.side;
  if (row.confidence !== null) out.confidence = row.confidence;
  if (row.anchor_spread !== null) out.anchorSpread = row.anchor_spread;
  if (row.last_anchor_at !== null) out.lastAnchorAt = row.last_anchor_at;
  if (row.first_observed_at !== null) out.firstObservedAt = row.first_observed_at;
  if (row.invalidated_at !== null) out.invalidatedAt = row.invalidated_at;
  if (row.invalidation_reason !== null) out.invalidationReason = row.invalidation_reason;
  if (row.optimal_mvt !== null) out.optimalMvt = row.optimal_mvt;
  if (row.optimal_mvt_error_pct !== null) out.optimalMvtErrorPct = row.optimal_mvt_error_pct;
  if (row.optimal_mvt_sample_size !== null) {
    out.optimalMvtSampleSize = row.optimal_mvt_sample_size;
  }
  if (row.optimal_mvt_observed_v1rm !== null) {
    out.optimalMvtObservedV1rm = row.optimal_mvt_observed_v1rm;
  }
  return out;
}

function rowToExerciseSetup(row: ExerciseSetupRow): StoredExerciseSetup {
  const out: StoredExerciseSetup = {
    id: row.id,
    userId: row.user_id,
    exerciseId: row.exercise_id,
    detectedAt: row.detected_at,
  };
  if (row.label !== null) out.label = row.label;
  if (row.confirmed_at !== null) out.confirmedAt = row.confirmed_at;
  if (row.cluster_version !== null) out.clusterVersion = row.cluster_version;
  if (row.retired_at !== null) out.retiredAt = row.retired_at;
  const card = rowToSetupCard(row);
  if (card !== undefined) out.card = card;
  return out;
}

/** `undefined` unless a card was ever confirmed: each one has an anchor, or says the units. */
function rowToSetupCard(row: ExerciseSetupRow): SetupCard | undefined {
  if (row.setup_anchor === null && row.units === null) return undefined;
  const card: SetupCard = {};
  if (row.setup_anchor !== null) card.anchor = row.setup_anchor;
  if (row.mount_hole !== null) card.mountHole = row.mount_hole;
  if (row.cable_length_setting_json !== null) {
    card.cableLengthSetting = JSON.parse(row.cable_length_setting_json) as string | number;
  }
  if (row.mode !== null) card.mode = row.mode;
  if (row.units !== null) card.units = row.units;
  if (row.unit_slot !== null) card.unitSlot = row.unit_slot;
  if (row.coupling !== null) card.coupling = row.coupling;
  if (row.rig_id !== null) card.rigId = row.rig_id;
  return card;
}

interface RigRow {
  id: string;
  user_id: string;
  name: string;
  moving_mass_lbs: number | null;
  friction_lbs: number | null;
  uncertainty_lbs: number | null;
  method: string | null;
  measured_at: string | null;
  created_at: string;
}

function rowToRig(row: RigRow): StoredRig {
  const rig: StoredRig = {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    createdAt: row.created_at,
  };
  if (row.moving_mass_lbs !== null) rig.movingMassLbs = row.moving_mass_lbs;
  if (row.friction_lbs !== null) rig.frictionLbs = row.friction_lbs;
  if (row.uncertainty_lbs !== null) rig.uncertaintyLbs = row.uncertainty_lbs;
  if (row.method === 'bar_lift_test' || row.method === 'stated' || row.method === 'maker') {
    rig.method = row.method;
  }
  if (row.measured_at !== null) rig.measuredAt = row.measured_at;
  return rig;
}

function rowToTrainingBlock(row: TrainingBlockRow): StoredTrainingBlock {
  const out: StoredTrainingBlock = {
    id: row.id,
    programId: row.program_id,
    orderIndex: row.order_index,
    name: row.name,
    weeksCount: row.weeks_count,
  };
  if (row.focus !== null) out.focus = row.focus;
  if (row.notes !== null) out.notes = row.notes;
  return out;
}

function rowToTrainingWeek(row: TrainingWeekRow): StoredTrainingWeek {
  const out: StoredTrainingWeek = {
    id: row.id,
    blockId: row.block_id,
    orderIndex: row.order_index,
    isDeload: row.is_deload !== 0,
  };
  if (row.name !== null) out.name = row.name;
  if (row.phase_type !== null) out.phaseType = row.phase_type;
  if (row.week_index !== null) out.weekIndex = row.week_index;
  return out;
}

function emptyPlanImportResult(): PlanImportResult {
  return {
    imported: { templates: 0, exercises: 0 },
    updated: { templates: 0, exercises: 0 },
    unchanged: { templates: 0, exercises: 0 },
  };
}

/** Route one row into exactly one of the three counters. */
function bump(
  result: PlanImportResult,
  isNew: boolean,
  isSame: boolean,
  key: keyof PlanImportCounts,
): void {
  const bucket = isNew ? result.imported : isSame ? result.unchanged : result.updated;
  bucket[key] += 1;
}

/**
 * Compared field by field rather than by a serialized blob: the stored row and
 * the incoming one differ in shape (null vs absent) even when they carry the
 * same values, and a blob comparison would report every re-import as an update.
 */
function sameTemplate(row: WorkoutTemplateRow | undefined, next: StoredWorkoutTemplate): boolean {
  if (row === undefined) return false;
  return (
    row.week_id === next.weekId &&
    row.name === next.name &&
    (row.day_label ?? undefined) === next.dayLabel &&
    (row.notes ?? undefined) === next.notes &&
    row.order_index === next.orderIndex
  );
}

/**
 * The stored learning flag, kept on a re-import unless keeping it would leave learning off
 * with no rest: the import never writes that pair (VW-445 s.7.2), so learning turns on.
 */
function importedRestLearning(
  existing: PlannedExerciseRow | undefined,
  next: StoredPlannedExercise,
): number {
  if (existing === undefined) return next.restLearning === false ? 0 : 1;
  return existing.rest_learning === 0 && next.restSec === undefined ? 1 : existing.rest_learning;
}

/**
 * The imported row, holding the stored weight and scale when someone already said what the
 * trainer's number counts and the trainer has not changed it since (VW-1176). An answer may have
 * doubled or halved the number, which only the trainer's unchanged text can vouch for. In every
 * other case the trainer's number comes in unmarked: nothing in it says what it counts.
 */
function keepAnsweredWeight(
  row: PlannedExerciseRow | undefined,
  imported: StoredPlannedExercise,
): StoredPlannedExercise {
  const { targetWeightScale: _never, ...next } = imported;
  const stored = row?.target_weight_lbs;
  if (row === undefined || stored == null || !isPlannedWeightScale(row.target_weight_scale)) {
    return next;
  }
  const sameText = (row.notes ?? undefined) === next.notes;
  if (row.exercise_id !== next.exerciseId || !sameText || next.targetWeightLbs === undefined) {
    return next;
  }
  const said = next.targetWeightLbs;
  const answered = next.notes !== undefined && (stored === said * 2 || stored === said / 2);
  if (stored !== said && !answered) return next;
  return { ...next, targetWeightLbs: stored, targetWeightScale: row.target_weight_scale };
}

/** The reason and the basis, while the row still has the lift and the weight they were about. */
function keptWithWeight(
  row: PlannedExerciseRow | undefined,
  next: StoredPlannedExercise,
): [string | null, string | null] {
  const isSame =
    row?.exercise_id === next.exerciseId &&
    (row.target_weight_lbs ?? undefined) === next.targetWeightLbs;
  return isSame ? [row.load_reason_json, row.target_load_basis] : [null, null];
}

function sameExercise(row: PlannedExerciseRow | undefined, next: StoredPlannedExercise): boolean {
  if (row === undefined) return false;
  return (
    row.workout_template_id === next.workoutTemplateId &&
    row.exercise_id === next.exerciseId &&
    row.order_index === next.orderIndex &&
    row.target_sets === next.targetSets &&
    (row.target_reps_low ?? undefined) === next.targetRepsLow &&
    (row.target_reps_high ?? undefined) === next.targetRepsHigh &&
    (row.target_weight_lbs ?? undefined) === next.targetWeightLbs &&
    (row.rest_sec ?? undefined) === next.restSec &&
    (row.notes ?? undefined) === next.notes
    // target_rpe and target_tempo_json are deliberately excluded: TrueCoach (the
    // only caller of sameExercise) carries neither field, and #applyImportExercise
    // preserves whatever a local edit put there rather than overwriting it.
  );
}

/**
 * `target_tempo_json` is a NAMED object, never a bare tuple (see the v6 note on
 * `planned_exercises` above) — a named object cannot be silently transposed by a
 * consumer the way an array index can.
 */
function tempoToJson(tempo: StoredTargetTempo): string {
  return JSON.stringify({
    ecc: tempo.ecc,
    pause_bottom: tempo.pauseBottom,
    con: tempo.con,
    pause_top: tempo.pauseTop,
  });
}

function tempoFromJson(json: string): StoredTargetTempo {
  const parsed = JSON.parse(json) as {
    ecc: number;
    pause_bottom: number;
    con: number;
    pause_top: number;
  };
  return {
    ecc: parsed.ecc,
    pauseBottom: parsed.pause_bottom,
    con: parsed.con,
    pauseTop: parsed.pause_top,
  };
}

function rowToWorkoutTemplate(row: WorkoutTemplateRow): StoredWorkoutTemplate {
  const out: StoredWorkoutTemplate = {
    id: row.id,
    weekId: row.week_id,
    name: row.name,
    orderIndex: row.order_index,
  };
  if (row.day_label !== null) out.dayLabel = row.day_label;
  if (row.notes !== null) out.notes = row.notes;
  if (row.external_id !== null) out.externalId = row.external_id;
  return out;
}

function rowToPlannedExercise(row: PlannedExerciseRow): StoredPlannedExercise {
  const out: StoredPlannedExercise = {
    id: row.id,
    workoutTemplateId: row.workout_template_id,
    exerciseId: row.exercise_id,
    orderIndex: row.order_index,
    targetSets: row.target_sets,
  };
  if (row.target_reps_low !== null) out.targetRepsLow = row.target_reps_low;
  if (row.target_reps_high !== null) out.targetRepsHigh = row.target_reps_high;
  if (row.target_weight_lbs !== null) out.targetWeightLbs = row.target_weight_lbs;
  if (isPlannedWeightScale(row.target_weight_scale)) {
    out.targetWeightScale = row.target_weight_scale;
  }
  const loadReason = keptReasonFromJson(row.load_reason_json);
  if (loadReason !== undefined) out.loadReason = loadReason;
  if (isTargetLoadBasis(row.target_load_basis)) out.targetLoadBasis = row.target_load_basis;
  if (row.target_rpe !== null) out.targetRpe = row.target_rpe;
  if (row.target_rir !== null) out.targetRir = row.target_rir;
  if (row.rest_sec !== null) out.restSec = row.rest_sec;
  if (row.notes !== null) out.notes = row.notes;
  if (row.target_tempo_json !== null) out.targetTempo = tempoFromJson(row.target_tempo_json);
  if (isTrainingIntent(row.training_intent)) out.trainingIntent = row.training_intent;
  if (isPlanGoalKind(row.goal_kind)) out.goalKind = row.goal_kind;
  if (row.target_velocity_loss_pct !== null) {
    out.targetVelocityLossPct = row.target_velocity_loss_pct;
  }
  out.restLearning = row.rest_learning !== 0;
  if (row.external_id !== null) out.externalId = row.external_id;
  return out;
}

function isPlannedWeightScale(value: string | null): value is PlannedWeightScale {
  return PLANNED_WEIGHT_SCALES.includes(value as PlannedWeightScale);
}

/** Same stance as `isTrainingIntent`: a stored word the schema does not name is no goal. */
function isPlanGoalKind(value: string | null): value is PlanGoalKind {
  return PLAN_GOAL_KINDS.includes(value as PlanGoalKind);
}

/**
 * A stored `training_intent` is only honoured when it is one of the three the
 * schema names. A row carrying anything else reads as "no intent stated": the
 * velocity-loss threshold it would feed has no safe interpretation for an
 * unknown goal, and guessing one is how a bad value becomes a stop cue.
 */
function isTrainingIntent(value: string | null): value is TrainingIntent {
  return value === 'strength' || value === 'hypertrophy' || value === 'power';
}

function rowToProgramAssignment(row: ProgramAssignmentRow): StoredProgramAssignment {
  const out: StoredProgramAssignment = {
    id: row.id,
    sessionId: row.session_id,
    assignedAt: row.assigned_at,
  };
  if (row.planned_exercise_id !== null) out.plannedExerciseId = row.planned_exercise_id;
  if (row.workout_template_id !== null) out.workoutTemplateId = row.workout_template_id;
  return out;
}
