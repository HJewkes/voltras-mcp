// `plan.*` tool handlers — CRUD for the v3 block-periodization schema.
//
// Wraps the `SessionStore` planning methods (program → block → week →
// workout-template → planned-exercise) added by the W3 schema commit.
// Handlers are intentionally thin: validate the strict schema, generate a
// UUID when no `id` is supplied, persist via the store, return the row that
// was written. Read-side tools forward straight to the store's list/get
// methods.
//
// Registration follows the placeholder-replace pattern used by the other
// tool modules: each tool name is pre-registered with a `STARTING` callback
// in `registerStartingPlaceholders`; we hot-swap the real handler via
// `RegisteredTool.update({ callback })`.

import { UserFacingError } from '../errors.js';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';

import {
  PlanAttachToSessionInput,
  PlanBlockCreateInput,
  PlanBlockListForProgramInput,
  PlanCompleteWorkoutInput,
  PlanCurrentBlockInput,
  PlanBlockPlanningBriefInput,
  PlanExerciseConfirmLoadInput,
  PlanExerciseCreateInput,
  PlanExerciseListForTemplateInput,
  PlanNextWorkoutInput,
  PlanProgramArchiveInput,
  PlanRespondDeloadAdvisoryInput,
  PlanProgramCreateInput,
  PlanProgramGetInput,
  PlanProgramListInput,
  PlanSuggestProgressionInput,
  PlanTemplateCreateInput,
  PlanTemplateGetInput,
  PlanTemplateListForWeekInput,
  PlanWeekCreateInput,
  PlanWeekListForBlockInput,
} from '../schemas/plan.js';
import {
  lintMesoLengthGrewMidBlock,
  lintPlan,
  lintPriorityMuscleChangedMidBlock,
  lintSameMuscleHighVolumeConsecutiveDays,
  lintWeeklyVolume,
  lintWeekWithoutOffDay,
  type LintPlanExercise,
  type PlanWarning,
} from '../plan/lint-plan.js';
import { lintSpecializedMuscleExercises, specializedMuscles } from '../plan/specialization.js';
import {
  briefReturnRamp,
  readLastTime,
  readReEntry,
  staleBasisReEntry,
  type BaselineBuilder,
  type LastTime,
  type ReEntryResult,
  type ReturnRampBrief,
  type StaleBasisReEntry,
} from './re-entry-read.js';
import {
  readLiftGap,
  readReturnLoad,
  readReturnState,
  type LiftGapRead,
  type LoadFor,
  type ReturnLoad,
  type ReturnState,
} from './return-load.js';
import { readRomIntegrity } from '../analytics/rom-integrity.js';
import { targetMusclesOf } from './metrics-tools.js';
import {
  dietPhaseTolerance,
  toleranceEffect,
  type DietPhaseContext,
  type DietPhaseState,
} from '../analytics/diet-phase-tolerance.js';
import { readDietPhaseState, UNKNOWN_DIET_PHASE_STATE } from './diet-phase-state.js';
import { buildGoalRealignment, type GoalRealignment } from './goal-realignment.js';
import { buildRecompDegradation } from './recomp-degradation.js';
import {
  assessDeloadAdvisory,
  buildDeloadAdvisory,
  recordDeloadResponse,
  type DeloadAdvisoryRead,
} from './deload-advisory.js';
import type { RecompDegradationResult } from '../analytics/recomp-degradation.js';
import type { TrainingIntent } from '../schemas/set.js';
import { peakConcentricBaseline } from '../state/channel-payloads.js';
import { type ServerState } from '../state/server-state.js';
import { forgetStartLink } from '../state/start-links.js';
import { normalisePositionsToMetres } from '../store/position-units.js';
import { normaliseVelocityToMps } from '../store/velocity-units.js';
import { scopeSessionSetsToExerciseId, scopeSetsToLifter } from '../store/set-scope.js';
import { selectWorkingSets } from '../store/working-sets.js';
import { setPurposeOf } from '../store/set-purpose.js';
import { movementClassForExerciseId, velocityLossIsValidFor } from '../exercises/movement-class.js';
import { computePercentIncrement } from '../analytics/percent-increment.js';
import { classifyRepsAgainstBand } from '../analytics/rep-band.js';
import {
  LOCAL_USER_ID,
  type AppendBlockScheduleInput,
  type StoredBlockSchedule,
  type SessionStore,
  type StoredPlannedExercise,
  type StoredProgramAssignment,
  type StoredSession,
  type StoredSet,
  type StoredTrainingBlock,
  type StoredTrainingProgram,
  type StoredTrainingWeek,
  type StoredWorkoutTemplate,
  type TrainingFocus,
} from '../store/types.js';
import { wrapHandler } from './helpers.js';
import { assertCreateKeepsSchedule, calendarOf, datingRow } from './plan-schedule-tools.js';
import { climbWeeksPassed, nextLiftGapLoad } from '../analytics/lift-gap.js';
import { localDate, localMidnightIso, todayLocal } from '../analytics/training-days.js';
import {
  cappedRampLoad,
  classifyBreak,
  type ReEntryRule,
  type ReturnStepGate,
} from '../analytics/re-entry.js';
import {
  selectBaselineSession,
  type BaselineHistory,
  type BaselineSession,
  type BaselineTemplateExercise,
} from '../analytics/baseline-session.js';
import { REDUCED_SCOPE_MINUTES } from '../coach-copy/composer.js';
import { defaultGoalKind, validatePrescription } from '../plan/goal-kind.js';
import type { BlockCalendar } from '../plan/block-calendar.js';
import {
  isWorkoutDone,
  resolveCurrentBlock,
  type CurrentBlockRead,
  type PlanningRead,
} from '../plan/current-block.js';
import { lintMuscleFrequencyChange, type FrequencyTemplate } from '../plan/muscle-frequency.js';
import { buildPlanningBrief } from './plan-planning-brief.js';
import { getTierSignal, type Tier, type TierConfidence, type TierSource } from './tier-signal.js';
import { barStep, onBar, readBarProblem, stepText, type LoadStep } from './next-load-bar.js';
import { confirmPlannedLoad } from './plan-confirm-load.js';
import { lintTemplateBlockRotation, type RotationWrite } from './plan-rotation-lint.js';
import { swapCheckForEdit, type SwapCheck } from './plan-swap-check.js';
import { rowOrLoggedReps } from '../store/rep-count.js';
import { readLiftUnits, type LiftUnits } from '../plan/lift-units.js';
import { withPlannedLoad, type RowWithLoad } from '../plan/planned-load-read.js';
import { statedPlannedLoad } from '../plan/planned-weight-view.js';
import { stampWeightScale } from '../plan/planned-scale.js';
import { deviceRowsOnly, lintFreeWeightWindow, logOnlyRows } from './plan-free-weight.js';
import {
  judgedByStatedRir,
  loggedLoadStepLbs,
  statedRirEffort,
} from '../analytics/rir-effort-gate.js';

class ToolError extends UserFacingError {
  readonly code: string;
  /** The input field to fix, for a caller that cannot read the message (VW-537). */
  readonly field: string | undefined;
  constructor(code: string, message: string, field?: string) {
    super(message);
    this.code = code;
    this.field = field;
    this.name = 'ToolError';
  }
}

interface PlaceholderTools {
  get(name: string): RegisteredTool | undefined;
}

/**
 * Hot-swap real handlers for every `plan.*` tool. Throws if any placeholder
 * is missing — the placeholder map is constructed from `CORE_TOOL_NAMES` in
 * `server.ts`, so a missing entry means the tool name was forgotten there.
 */
// Plan hierarchy, top to bottom: program -> block -> week -> template ->
// planned exercise. Each level's `create` takes its parent's id; each
// `list_for_*` lists the children of one parent. `plan.next_workout` /
// `plan.complete_workout` / `plan.attach_to_session` / `plan.suggest_progression`
// are the runtime bridge between a static plan and an actual training session.
const PLAN_PROGRAM_CREATE_DESCRIPTION =
  'Create a new training program — the top-level container for a plan (holds one or more ' +
  'blocks/mesocycles). Start here when scaffolding a new plan from scratch.';
const PLAN_PROGRAM_LIST_DESCRIPTION = 'List existing programs.';
const PLAN_PROGRAM_GET_DESCRIPTION = 'Fetch one program by id.';
const PLAN_PROGRAM_ARCHIVE_DESCRIPTION =
  'Archive a program (soft-retire it from active use without deleting its history).';

const PLAN_BLOCK_CREATE_DESCRIPTION =
  'Create a training block (mesocycle) under a program — takes the parent programId. A block ' +
  'holds one or more weeks. Passing the `id` of an EXISTING block updates it in place; if that ' +
  'raises `weeksCount` after weeks were already built under it, `warnings[]` carries a ' +
  '`meso_length_grew_mid_block` advisory (VMCP-06.03 / B32); that advisory never blocks the ' +
  'write. DATES (VW-474): `startsOn`, a local calendar date on a Monday, dates the block: it ' +
  'runs whole weeks and ends on the Sunday of its last week. A start that would overlap another ' +
  'dated block, or put the program out of order (block 2 before block 1), is refused and the ' +
  'error names the other block. Plan blocks AHEAD of when they start. `scaffoldWeeks: true` ' +
  'builds one empty week row per week ("Week 1" onwards) for a block with none, and ' +
  '`deloadWeeks` (1-based week numbers) flags which of them are deloads. An existing dated ' +
  'block keeps its dates, length, program and order here: use plan.block.schedule and ' +
  'plan.block.update. Returns the block, its weeks, its calendar and the schedule row written ' +
  '(or null).';
const PLAN_BLOCK_LIST_DESCRIPTION = 'List the blocks belonging to one program (takes programId).';

const PLAN_WEEK_CREATE_DESCRIPTION =
  'Create a week under a block — takes the parent blockId. A week holds one or more workout ' +
  'templates. Optional `phaseType` (free text, e.g. "deload"), `isDeload` (defaults false) and ' +
  '`weekIndex` (the mesocycle week, distinct from `orderIndex`) are persisted when supplied.';
const PLAN_WEEK_LIST_DESCRIPTION =
  'List the weeks belonging to one block (takes blockId). Each week reports `phaseType`, ' +
  '`isDeload` and `weekIndex` alongside its `orderIndex`.';

const PLAN_TEMPLATE_CREATE_DESCRIPTION =
  'Create a workout template under a week — takes the parent weekId. A template holds one or ' +
  'more planned exercises and is what `plan.next_workout`/`plan.complete_workout` operate on. ' +
  'A template holds no volume until exercises are added, so the tier-aware volume lints run ' +
  'on `plan.exercise.create`, not here. The one warning here comes once per week, on the ' +
  'template that leaves the week with no day off (a rest template is not a training day); it ' +
  'is advisory and the template is still created.';
const PLAN_TEMPLATE_GET_DESCRIPTION = 'Fetch one workout template by id.';
const PLAN_TEMPLATE_LIST_DESCRIPTION =
  'List the workout templates belonging to one week (takes weekId).';

const PLAN_EXERCISE_CREATE_DESCRIPTION =
  'Add a planned exercise to a workout template — takes the parent workoutTemplateId. This is ' +
  'the leaf of the plan hierarchy: the actual prescribed exercise/sets/reps/load for one slot ' +
  'in one template. `targetWeightLbs` on a shared bar is both cables together, without the ' +
  "bar's own weight; on any other cable lift it is one unit's setting. The reply's " +
  '`plannedLoad` reads it back per unit (VW-1176). What a weight counts is ' +
  'stored only when a setup card or the catalog says how the units are joined; re-sending an ' +
  'unchanged weight leaves that as it was. Also returns `warnings[]`: tier-aware RP volume ceilings re-checked over ' +
  'the WHOLE template after the insert (sets per exercise, and hard sets per muscle per ' +
  "session, counted in full toward each TARGET muscle slug of the exercise's weight table: " +
  'an overhead press counts toward `front_delts` only, a row toward both `lats` and ' +
  '`upper_back`, and a chest press adds nothing to a delt), PLUS three cross-template ' +
  'checks over the rest of the week (hard sets per muscle per week, the same muscle over the ' +
  'per-session ceiling on two consecutive-orderIndex templates, and the priority muscle ' +
  'drifting between week 1 and a later week of the same block — VMCP-06.03 / B32), and each ' +
  "target muscle's training days this week against its recovery-tier frequency band, a " +
  'planning prior (VW-623): too few days is judged only once the week has filled enough days to ' +
  'reach the band, and a frequency warning is returned only by the write that changed it. Past ' +
  'the beginner tier, a muscle declared `specialize` that the inserted exercise trains warns ' +
  'when the template holds only one distinct exercise for it: a specialized muscle gets two per ' +
  'session, a back-burner muscle one (VW-624). Each ' +
  'warning is a SUGGESTION; accept or decline it, and never re-apply it after a decline. A valid ' +
  'write ALWAYS succeeds — a warning never blocks, never rolls back, and never edits the row ' +
  'you just created. Read a warning out to the lifter and offer the fix it names; if they ' +
  'decline, drop it and move on. `targetTempo` (VW-46) is an optional coach-set tempo override ' +
  '— `{ ecc, pauseBottom, con, pauseTop }` seconds, each >= 0 — that wins over the exercise/' +
  'movement-pattern default when the live prescription resolves a tempo; omit it to leave the ' +
  'default in effect. `goalKind` (VW-537) is `rep_range`, `target_rpe` or `velocity_loss`; ' +
  'omit it and a loss target gives `velocity_loss`, else a rep range gives `rep_range` (an ' +
  'RPE on the same row is its effort cap), else an RPE gives `target_rpe`, else no goal. ' +
  '`targetVelocityLossPct` (1 to 95) is allowed only with `velocity_loss`, and a ' +
  '`velocity_loss` row needs it or a `trainingIntent`. `restLearning` (default true) lets ' +
  'the system learn the rest; false makes `restSec` a fixed rest and then requires it. A ' +
  'row that breaks one of these rules is refused with INVALID_INPUT, whose `field` names the input to fix, and ' +
  'nothing is written; ' +
  'this is the only refusal, since warnings never block. Nothing reads `goalKind` or ' +
  '`restLearning` during a set yet. A beginner block whose exercises are over a quarter new ' +
  'against the previous block warns (VW-622). Writing an existing `id` with a different ' +
  '`exerciseId` while its block is under way is a swap: the write still succeeds, and the ' +
  "response adds a swap check with the outgoing lift's top-load trend. Still progressing means " +
  'finish the block, since boredom is not grounds; flat or declining means the swap is ' +
  'supported. Read its text to the lifter before going on. The swap check fires only when an ' +
  "existing planned exercise's lift changes; a swap made by adding new ids to later templates " +
  'is not checked.';
const PLAN_EXERCISE_CONFIRM_LOAD_DESCRIPTION =
  "Store the lifter's answer about what a lift's unmarked planned weights count (VW-1176), once " +
  'for every such row of the lift in the active program, finished workouts left out. Without `answer` it writes nothing and ' +
  'lists the rows in `stillUnmarked`, each with its weight and text; `textsDiffer: true` means ' +
  'one answer may not fit them all. With `answer`, every unmarked row must be in `rows` (with ' +
  'the weight the lifter was told) or in `skip`. On a shared bar `bar_total` keeps the number ' +
  'and `each_unit` DOUBLES it, because a shared bar is stored as both cables together. On two ' +
  'handles or one unit only `each_unit` is taken. Say both numbers and get a clear yes first. ' +
  'All or nothing: refused when a weight has changed, a row is missing or already marked, the ' +
  'setup card does not say how the units are joined, or a number to double is over what one unit ' +
  'holds. `answered` gives each old and new number and its `plannedLoad`.';

const PLAN_EXERCISE_LIST_DESCRIPTION =
  'List the planned exercises belonging to one workout template (takes workoutTemplateId). ' +
  'Each row with a weight carries `plannedLoad`, as in plan.next_workout.';

const PLAN_CURRENT_BLOCK_DESCRIPTION =
  'Which block and program are in force today, by their dates (VW-475). `state` is `current` ' +
  '(a dated block contains today: `block`, `calendar` and `week` n of N are set), `upcoming` ' +
  '(nothing has started yet; `nextBlock` names the first dated block), `gap` (a dated block ' +
  'has ended and none is current: `block` is the one that ended; training continues ' +
  'unplanned) or `undated_only` (no block has dates: `program` is the newest program with ' +
  'workouts left, else the newest). Archived programs never count, and once any block is ' +
  'dated an undated program is never picked. `planning` says whether the next block is due ' +
  'to be planned: `due`, `windowOpensOn` (the Monday of the current block\u2019s final week) ' +
  'and `reason`. It is due in the final week of a current block with nothing dated after it, ' +
  'in a gap with nothing planned, and while no block has dates. Reads only.';

const PLAN_BLOCK_PLANNING_BRIEF_DESCRIPTION =
  'The read for a planning sitting (VW-476): what the coach brings when the next block is due ' +
  '(`planning.due` on plan.current_block, plan.next_workout and plan.complete_workout). ' +
  'READS ONLY and never plans anything by itself: run the sitting only after asking the lifter, ' +
  'and create nothing until they answer. Returns `finishing` (the current block, or the one ' +
  'that ended: its calendar, `trained` with templates planned and done and the local days ' +
  'trained, and its `history`), `next` (the block to plan: `forBlockId`, else the block after ' +
  'the finishing one, else the upcoming dated block, else the first never-trained block of the ' +
  'program in force), `suggested` (`startsOn`, `endsOn`, `weeksCount` from the next block, else ' +
  'the finishing one, `deloadWeek` from its week rows, and `basis`), `conflicts` (dated blocks ' +
  'the suggested range would overlap), `realignment` (the priorities re-ask, as on a block ' +
  'boundary) and `dietPhase` (null when none is declared; raise it for the next block). The ' +
  'suggested start is the Monday after the current block ends, else today when today is a ' +
  'Monday, even if a session was already logged today, else the next Monday. Each `history` ' +
  'says how that block\u2019s dates changed, in one sentence (`fact`). `advisories` are notes to ' +
  'weigh, never blocks: a main lift on an open flatline; the finishing block run past its ' +
  'tier\u2019s accumulation-to-deload prior (never for a beginner); a declared advanced lifter ' +
  'with 6+ weeks and no deload, as evidence against the tier; no active rest (a deload week ' +
  'then an off week) in the last 12 months; and the next block adding a training day a week ' +
  'before the previous day count held for 2 blocks; and, when the next block is the last ' +
  'before an active rest, an offer of one more weekly session for each specialized muscle ' +
  'limited by fatigue (biceps and delts; never hamstrings, never for a beginner or in a ' +
  'fat-loss phase), noting when the specialization is younger than 2 mesocycles. The active ' +
  'rest is a deload week then a week off: a week named or phased rest or off, or an empty week ' +
  'in a block that has workouts; an empty week in a block with none is not yet built, so it is ' +
  'never a week off. The ratio and ' +
  'the hold are planning ' +
  'priors; the deload trigger stays performance-based. Then date the block with ' +
  'plan.block.schedule or plan.block.create, and declare priorities for it. ' +
  '`freeWeightSafety` is the line to say before planning a free-weight lift.';

const PLAN_NEXT_WORKOUT_DESCRIPTION =
  'Get the next un-completed workout template. Each row with a weight carries `plannedLoad` ' +
  '(VW-1176): `kind: "set"` gives `perUnitLbs` and, on a shared bar, `totalLbs`; ' +
  '`kind: "no_load"` means set nothing from the plan and ask what `note` says; ' +
  '`joining: "not_stated"` means no card says how two units are joined, so ask before two units ' +
  'use it; `scale: "not_stored"` means the row never said what its number counts, so ask before ' +
  'the first set. With `programId`, that program is walked in ' +
  'order. Without it, the plan in force today decides (plan.current_block): in a CURRENT ' +
  'dated block only that block is walked; when no block is dated, the newest program with ' +
  'workouts left is walked. In a GAP (a dated block ended and none is current) or BEFORE ' +
  'the first dated block starts, there is no planned workout today and the result is ' +
  '`{ ok: true, unplanned: true, state, reason, endedBlock, nextBlock }`. Then tell the lifter ' +
  'training continues unplanned today, and, when `nextBlock` is null, offer to plan the next ' +
  'block now; never present a workout from the ended block. `{ ok: true, completed: true }` ' +
  'means every workout in scope is done. Every result also carries `planning`, the same read ' +
  'plan.current_block gives: when `planning.due`, follow `planning.prompt` and ask the lifter ' +
  'about planning the next block. `reEntry`: days since the last training day; after a break also band, cited rule and `clearance` (the latest return clearance answer), plus `blocked` while that answer is not_yet. Report only. ' +
  'On an open break or the first day back, `reEntry` adds `baselineSession`: a short session of ' +
  '2-3 lifts with history, ordered so its last set is the lightest, from the template, or, when ' +
  'unplanned or completed, from the last training day before today. ' +
  '`null` with `startFrom` names the tool to begin from instead. ' +
  'Use this to answer "what should the user do today per their plan?" ' +
  'Returns `blockBoundary: null` unless the returned template is the first of a new block (VMCP-06.06 ' +
  '/ B48), in which case it carries the finished block, the new block, the current goal on file, and ' +
  'an advisory prompt to keep or restate that goal — never auto-applied, and the goal itself is never ' +
  'written by this tool. When priorities have been declared (goal.declare_priorities) it also carries ' +
  '`realignment`: the same re-ask `plan.complete_workout` describes, and `recompReAsk` on the same ' +
  'terms. Every shape also carries `deloadAdvisory`: `status` is `clear`, `watching` (one session ' +
  'below the week before, noise), `advise`, `inconclusive` or `suppressed` (a deload week, or a ' +
  'rung the lifter already answered on the same evidence). On ' +
  '`advise`, relay `userMessage` as a suggestion and ask; never apply it. Once the lifter ' +
  'has said yes or no, file that answer with plan.respond_deload_advisory. ' +
  '`muscles[].evidence` session ids reproduce through `mrvguard.check`. A free-weight row ' +
  'carries `capture: log_do_not_arm`, and the result then adds `freeWeightNote`: log its sets ' +
  'with set.log, and never run guided load, a cascade or set.start for it.';
const PLAN_RESPOND_DELOAD_ADVISORY_DESCRIPTION =
  'File the lifter\u2019s answer to the rung `plan.next_workout` advised in `deloadAdvisory`: ' +
  '`response` is `accepted` or `declined`, for the advised rung only (a lighter choice is a ' +
  'decline plus the lifter\u2019s own plan edit). Call it only with the lifter\u2019s own answer, ' +
  'never on their behalf. The advisory is recomputed, so a stale one files nothing: with no ' +
  'rung open it returns `recorded: false` and the reason. Returns `{ recorded, reason, ' +
  'advisory }`. Accepting records a yes and changes no plan row; flagging a deload week stays ' +
  'with `plan.week.update`. Either answer stops the same evidence being re-offered, and a ' +
  'repeat answer on it returns `recorded: false`; a newer session that confirms the decline ' +
  'again for some muscle re-opens it.';
const PLAN_COMPLETE_WORKOUT_DESCRIPTION =
  'Mark a workout template as completed, optionally linking the real session that completed it ' +
  '(sessionId). Advances what `plan.next_workout` returns next. Returns `blockBoundary: null` unless ' +
  'the completed template is the last template of the last week in its block (VMCP-06.06 / B48), in ' +
  'which case it carries the finished block, the next block (or null if none), the current goal on ' +
  'file, and an advisory goal-realignment prompt — never auto-applied, and the goal itself is never ' +
  'written by this tool. It also returns `current`: plan.current_block as it stands after the ' +
  'write. Once priorities have been declared (goal.declare_priorities) the boundary ' +
  'also carries `realignment` (VW-359): each declared priority with how many mesocycles it has been ' +
  'held, the bands it would get for the NEXT block re-derived by the same path goal.propose_targets ' +
  'uses, and `warningsIfChanged` — what the declaration guardrails would say if the lifter switched ' +
  'now. A block-end re-evaluation is RP\u2019s own contracting pattern ' +
  '(rp:rp-s10-three-month-planning-horizon); switching a priority held fewer than two mesocycles ' +
  'draws the "commit to a couple more?" nudge (rp:rp-s5-goal-persistence-multi-meso) and changing ' +
  'one still bound to the block that just ended draws the hold-it-for-the-whole-block warning ' +
  '(rp:rp-s6-priority-muscle-held-constant-per-block). Nothing here is written and no accepted ' +
  'target is re-banded: an accepted target comes back under `skipped`, because the re-ask ' +
  're-proposes and never silently lowers a target you committed to. The boundary also carries ' +
  '`recompReAsk` (VW-369): the recomposition re-ask, present on every boundary and always explained. ' +
  'Its `proposal` is null unless the lifter is in a declared recomposition AND one of three things ' +
  'is true — the phase has reached its second block boundary, cumulative bodyweight loss since ' +
  'the phase started has reached the bands RP calls noticeable or significant diet fatigue, or the ' +
  'self-reported leanness band has moved a rung toward lean. The block-boundary question opens at ' +
  'the second boundary and returns at every boundary after it until the lifter answers; an ' +
  'ignored question must not be able to close it, because that is how a recomposition runs ' +
  'forever. When `proposal` is null, `silentReason` says which test it failed, that the ask was ' +
  'already answered, or which earlier decline still holds. A proposal offers switching to a ' +
  'declared fat-loss or gain phase, or keeping the recomposition on its declared mode; answer it ' +
  'with profile.respond_recomp_advisory. Nothing here switches a phase and nothing here writes one.';
const PLAN_ATTACH_TO_SESSION_DESCRIPTION =
  'Link a live/real session to a plan entity — either a specific plannedExerciseId or a whole ' +
  'workoutTemplateId (exactly one of the two). Use this to connect what the user is actually ' +
  'doing right now to what the plan prescribed, without requiring the session to have been ' +
  'started from the plan in the first place.';
const PLAN_SUGGEST_PROGRESSION_DESCRIPTION =
  'Get a suggested load/weight-delta for the next occurrence of an exercise, based on the most ' +
  'recently completed session for it (completedSessionId, optional — inferred if omitted) ' +
  'within a program. Returns `delta` (lb) plus `repDelta` — above a ~15-rep prescription the ' +
  'rep is the finer dial than the load, so the suggestion adds a rep instead of weight. ' +
  'On a shared bar `delta` is both units together, `perUnitDelta` one unit\u2019s half and ' +
  '`nextLoad` the load in both numbers, absent when `reasoning` says why; every `loadLbs` is one ' +
  'unit\u2019s. ' +
  '`gates` reports the ordered progression gates (technique, effort, setsUnlocked: whether ' +
  'adding a set is warranted) and `tier` the training-experience signal the gates were read ' +
  "against. `technique` is read from the prior session's own working sets, using the same " +
  "within-set ROM integrity `metrics.compute quality.rom` reports: `unstable` when a set's " +
  "ROM shrank or its rep-to-rep ROM was erratic, by workout-analytics' own cited cuts. It is " +
  '`unknown` whenever no set could be judged, and `unknown` never holds the load — an ' +
  'unproven technique is not a failed one. Every hold says in words which reading caused it. ' +
  'When every working set was logged with set.log, `effort` reads the stated reps in reserve ' +
  'against the row\u2019s `targetRir` (more than 1 above is easy, below is hard and holds, ' +
  'unstated is unknown), and a load increase is the smallest jump the equipment allows. ' +
  'AN ESTIMATED 1RM NEVER MOVES LOAD HERE (VW-267). No gate on this tool reads an e1RM, ' +
  'single-session or otherwise: the inputs are the prescribed rep band, intra-set velocity ' +
  'loss, within-set ROM integrity and the tier signal, all read off stored sets. A ' +
  'load-velocity e1RM carries a pooled standard error of 9.8% of 1RM and runs 3.7% high on ' +
  'average (Greig et al., Sports Medicine 2023, 434 participants), far wider than the 5 lb ' +
  'step this tool suggests — so a one-session e1RM jump is noise, not evidence, and would move ' +
  'the load for no reason. e1RM is a trend instrument: read it as a multi-session slope from ' +
  '`metrics.compute` `history.trend` with `metric: e1rm`, which carries the band. ' +
  'NO CORRECTIVE UNILATERAL WORK IS PRESCRIBED FROM AN ASYMMETRY HERE (VW-273). This tool ' +
  'reads no left/right difference, and a detected asymmetry is not a reason to add ' +
  'single-limb work: unilateral training beats bilateral for unilateral jump (ES 0.89) and ' +
  'loses to it for bilateral strength (ES -0.43), with unilateral strength, bilateral jump, ' +
  'sprint and change of direction all non-significant (Liao et al., Biology of Sport 2022), ' +
  'so unilateral work is goal-specific, not corrective. Nor does any gate here read an ' +
  'isometric maximum: no study validates a cable-device isometric max against dynamic cable ' +
  'loads, and what one predicts is dominated by the joint angle it was held at (Lum et al. ' +
  '2020, r 0.864 at 90 degrees vs 0.597 at 120). ' +
  'THE DECLARED DIET PHASE MOVES THE LINE (VW-277). `dietPhaseContext` reports the phase ' +
  'covering today (from `profile.set_diet_phase`), the weeks elapsed in it, and whether the ' +
  'tolerance actually moved a threshold. A fat-loss phase WIDENS the rep shortfall tolerated ' +
  'before a back-off is suggested — reduced performance in a deficit is expected, not a stall — ' +
  'and the widening grows with weeks in phase. A gain phase tightens it, and surfaces the ' +
  'ahead-of-schedule decision sooner. Maintenance, and no declared phase, leave every number ' +
  'exactly where it was. When the phase changed the answer the `reasoning` string says so in a ' +
  'clause; relay that clause, never the bare delta. A named guest lifter always gets the ' +
  "unknown phase: the owner's declaration is a claim about the owner's eating. " +
  '`lastTime`: basis start and age in days, `stale` from 15. A stale basis in a short or ' +
  'medium break adds `reEntry` (`loadLbs`, factor, source) and the delta steps down to it; ' +
  'any other stale basis holds. A stale basis never unlocks a set. ' +
  'A fresh basis in the return window holds at `reEntry`; after it, `returnRamp` (`week`, ' +
  '`loadLbs`, `preBreakLoadLbs`) climbs back weekly over half the weeks off, never above; ' +
  'unstable technique or `hard` effort holds the lifted load instead of stepping up. ' +
  'Suggestion only: the coach or lifter accepts or declines it, it is never ' +
  'auto-applied, and a declined suggestion is not re-applied.';

export function registerPlanTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  // programs
  install(
    placeholders,
    'plan.program.create',
    PlanProgramCreateInput,
    wrapHandler(PlanProgramCreateInput, (input) => createProgram(state, input)),
    PLAN_PROGRAM_CREATE_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.program.list',
    PlanProgramListInput,
    wrapHandler(PlanProgramListInput, (input) => listPrograms(state, input)),
    PLAN_PROGRAM_LIST_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.program.get',
    PlanProgramGetInput,
    wrapHandler(PlanProgramGetInput, (input) => getProgram(state, input)),
    PLAN_PROGRAM_GET_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.program.archive',
    PlanProgramArchiveInput,
    wrapHandler(PlanProgramArchiveInput, (input) => archiveProgram(state, input)),
    PLAN_PROGRAM_ARCHIVE_DESCRIPTION,
  );

  // blocks
  install(
    placeholders,
    'plan.block.create',
    PlanBlockCreateInput,
    wrapHandler(PlanBlockCreateInput, (input) => createBlock(state, input)),
    PLAN_BLOCK_CREATE_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.block.list_for_program',
    PlanBlockListForProgramInput,
    wrapHandler(PlanBlockListForProgramInput, (input) => listBlocksForProgram(state, input)),
    PLAN_BLOCK_LIST_DESCRIPTION,
  );

  // weeks
  install(
    placeholders,
    'plan.week.create',
    PlanWeekCreateInput,
    wrapHandler(PlanWeekCreateInput, (input) => createWeek(state, input)),
    PLAN_WEEK_CREATE_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.week.list_for_block',
    PlanWeekListForBlockInput,
    wrapHandler(PlanWeekListForBlockInput, (input) => listWeeksForBlock(state, input)),
    PLAN_WEEK_LIST_DESCRIPTION,
  );

  // workout templates
  install(
    placeholders,
    'plan.template.create',
    PlanTemplateCreateInput,
    wrapHandler(PlanTemplateCreateInput, (input) => createTemplate(state, input)),
    PLAN_TEMPLATE_CREATE_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.template.get',
    PlanTemplateGetInput,
    wrapHandler(PlanTemplateGetInput, (input) => getTemplate(state, input)),
    PLAN_TEMPLATE_GET_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.template.list_for_week',
    PlanTemplateListForWeekInput,
    wrapHandler(PlanTemplateListForWeekInput, (input) => listTemplatesForWeek(state, input)),
    PLAN_TEMPLATE_LIST_DESCRIPTION,
  );

  // planned exercises
  install(
    placeholders,
    'plan.exercise.create',
    PlanExerciseCreateInput,
    wrapHandler(PlanExerciseCreateInput, (input) => createPlannedExercise(state, input)),
    PLAN_EXERCISE_CREATE_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.exercise.confirm_load',
    PlanExerciseConfirmLoadInput,
    wrapHandler(PlanExerciseConfirmLoadInput, (input) => confirmPlannedLoad(state, input)),
    PLAN_EXERCISE_CONFIRM_LOAD_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.exercise.list_for_template',
    PlanExerciseListForTemplateInput,
    wrapHandler(PlanExerciseListForTemplateInput, (input) =>
      listPlannedExercisesForTemplate(state, input),
    ),
    PLAN_EXERCISE_LIST_DESCRIPTION,
  );

  // progression / session-link tools
  install(
    placeholders,
    'plan.current_block',
    PlanCurrentBlockInput,
    wrapHandler(PlanCurrentBlockInput, () => resolveCurrentBlock(state.store, todayLocal())),
    PLAN_CURRENT_BLOCK_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.block.planning_brief',
    PlanBlockPlanningBriefInput,
    wrapHandler(PlanBlockPlanningBriefInput, (input) =>
      buildPlanningBrief(state, input.forBlockId),
    ),
    PLAN_BLOCK_PLANNING_BRIEF_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.next_workout',
    PlanNextWorkoutInput,
    wrapHandler(PlanNextWorkoutInput, (input) => nextWorkout(state, input)),
    PLAN_NEXT_WORKOUT_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.respond_deload_advisory',
    PlanRespondDeloadAdvisoryInput,
    wrapHandler(PlanRespondDeloadAdvisoryInput, (input) =>
      respondDeloadAdvisory(state, input.response),
    ),
    PLAN_RESPOND_DELOAD_ADVISORY_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.complete_workout',
    PlanCompleteWorkoutInput,
    wrapHandler(PlanCompleteWorkoutInput, (input) => completeWorkout(state, input)),
    PLAN_COMPLETE_WORKOUT_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.attach_to_session',
    PlanAttachToSessionInput,
    wrapHandler(PlanAttachToSessionInput, (input) => attachToSession(state, input)),
    PLAN_ATTACH_TO_SESSION_DESCRIPTION,
  );
  install(
    placeholders,
    'plan.suggest_progression',
    PlanSuggestProgressionInput,
    wrapHandler(PlanSuggestProgressionInput, (input) => suggestProgression(state, input)),
    PLAN_SUGGEST_PROGRESSION_DESCRIPTION,
  );
}

function install<S extends z.ZodObject>(
  placeholders: PlaceholderTools,
  name: string,
  schema: S,
  callback: (args: unknown, extra?: unknown) => Promise<unknown>,
  description?: string,
): void {
  const tool = placeholders.get(name);
  if (tool === undefined) {
    throw new Error(`tool placeholder not registered: ${name}`);
  }
  const updates: Record<string, unknown> = {
    paramsSchema: schema.shape,
    callback: callback as never,
  };
  if (description !== undefined) {
    updates.description = description;
  }
  tool.update(updates as never);
}

// --- programs ---

async function createProgram(
  state: ServerState,
  input: z.infer<typeof PlanProgramCreateInput>,
): Promise<{ program: StoredTrainingProgram }> {
  const program: StoredTrainingProgram = {
    id: input.id ?? randomUUID(),
    name: input.name,
    createdAt: new Date().toISOString(),
    ...(input.description !== undefined ? { description: input.description } : {}),
  };
  await state.store.putTrainingProgram(program);
  return { program };
}

async function listPrograms(
  state: ServerState,
  input: z.infer<typeof PlanProgramListInput>,
): Promise<{ programs: StoredTrainingProgram[] }> {
  const opts =
    input.includeArchived !== undefined ? { includeArchived: input.includeArchived } : {};
  const programs = await state.store.listTrainingPrograms(opts);
  return { programs };
}

async function getProgram(
  state: ServerState,
  input: z.infer<typeof PlanProgramGetInput>,
): Promise<{ program: StoredTrainingProgram | null }> {
  const program = await state.store.getTrainingProgram(input.id);
  return { program: program ?? null };
}

async function archiveProgram(
  state: ServerState,
  input: z.infer<typeof PlanProgramArchiveInput>,
): Promise<{ ok: true; archivedAt: string }> {
  const existing = await state.store.getTrainingProgram(input.id);
  if (existing === undefined) {
    throw new ToolError('NOT_FOUND', `No training program with id "${input.id}" exists.`);
  }
  const archivedAt = new Date().toISOString();
  await state.store.putTrainingProgram({ ...existing, archivedAt });
  return { ok: true, archivedAt };
}

// --- blocks ---

async function createBlock(
  state: ServerState,
  input: z.infer<typeof PlanBlockCreateInput>,
): Promise<{
  block: StoredTrainingBlock;
  warnings: PlanWarning[];
  weeks: StoredTrainingWeek[];
  calendar: BlockCalendar;
  scheduleRow: { seq: number; kind: string } | null;
}> {
  const id = input.id ?? randomUUID();
  // `putTrainingBlock` upserts by id, so a caller passing a known id is
  // editing that block in place — this is the only seam that can tell
  // whether `weeksCount` just changed on an existing block.
  const previous = input.id !== undefined ? await state.store.getTrainingBlock(id) : undefined;
  const block: StoredTrainingBlock = {
    id,
    programId: input.programId,
    orderIndex: input.orderIndex,
    name: input.name,
    weeksCount: input.weeksCount,
    ...(input.focus !== undefined ? { focus: input.focus } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
  };
  const today = todayLocal();
  const dating = await checkBlockCreate(state, previous, block, input, today);
  const written =
    input.scaffoldWeeks === true
      ? await scaffoldBlock(state, block, input.deloadWeeks ?? [], dating)
      : await putBlock(state, block, dating);
  const warnings = await lintMesoLength(state, previous, block);
  return {
    block,
    warnings,
    weeks: await state.store.getTrainingWeeksForBlock(id),
    calendar: await calendarOf(state, id, today),
    scheduleRow: written === null ? null : { seq: written.seq, kind: written.kind },
  };
}

/** Everything `plan.block.create` refuses, checked before any write; returns the dating row. */
async function checkBlockCreate(
  state: ServerState,
  previous: StoredTrainingBlock | undefined,
  block: StoredTrainingBlock,
  input: z.infer<typeof PlanBlockCreateInput>,
  today: string,
): Promise<AppendBlockScheduleInput | null> {
  const deloads = input.deloadWeeks ?? [];
  if (deloads.length > 0 && input.scaffoldWeeks !== true) {
    throw new ToolError(
      'INVALID_INPUT',
      'deloadWeeks flags scaffolded weeks; pass scaffoldWeeks: true.',
    );
  }
  const outside = deloads.find((week) => week > block.weeksCount);
  if (outside !== undefined) {
    throw new ToolError(
      'INVALID_INPUT',
      `deloadWeeks names week ${outside} of a ${block.weeksCount}-week block.`,
    );
  }
  if (input.scaffoldWeeks === true && previous !== undefined) {
    const existing = await state.store.getTrainingWeeksForBlock(block.id);
    if (existing.length > 0) {
      throw new ToolError(
        'WEEKS_EXIST',
        `"${previous.name}" already has week rows; scaffoldWeeks only builds an empty block.`,
      );
    }
  }
  if (previous !== undefined) {
    await assertCreateKeepsSchedule(state, previous, block, input.startsOn);
  }
  if (input.startsOn === undefined) return null;
  return datingRow(state, block, input.startsOn, today, input.reason);
}

async function putBlock(
  state: ServerState,
  block: StoredTrainingBlock,
  dating: AppendBlockScheduleInput | null,
): Promise<StoredBlockSchedule | null> {
  if (dating !== null) return state.store.putTrainingBlockWithSchedule(block, dating);
  await state.store.putTrainingBlock(block);
  return null;
}

/** The block, its dating row and one plan week per week ("Week 1" onwards), written as one unit. */
async function scaffoldBlock(
  state: ServerState,
  block: StoredTrainingBlock,
  deloadWeeks: readonly number[],
  dating: AppendBlockScheduleInput | null,
): Promise<StoredBlockSchedule | null> {
  const weeks: StoredTrainingWeek[] = [];
  for (let n = 1; n <= block.weeksCount; n++) {
    weeks.push({
      id: randomUUID(),
      blockId: block.id,
      orderIndex: n - 1,
      name: `Week ${n}`,
      isDeload: deloadWeeks.includes(n),
    });
  }
  return state.store.scaffoldTrainingWeeks(block, weeks, dating ?? undefined);
}

/**
 * Swallows anything that goes wrong on purpose, same as `lintTemplateVolume`
 * below — B32 is advisory and must never cost the caller its write.
 */
async function lintMesoLength(
  state: ServerState,
  previous: StoredTrainingBlock | undefined,
  block: StoredTrainingBlock,
): Promise<PlanWarning[]> {
  if (previous === undefined) return [];
  try {
    const weeks = await state.store.getTrainingWeeksForBlock(block.id);
    return lintMesoLengthGrewMidBlock({
      previousWeeksCount: previous.weeksCount,
      newWeeksCount: block.weeksCount,
      weeksAlreadyCreated: weeks.length,
    });
  } catch {
    return [];
  }
}

async function listBlocksForProgram(
  state: ServerState,
  input: z.infer<typeof PlanBlockListForProgramInput>,
): Promise<{ blocks: StoredTrainingBlock[] }> {
  const blocks = await state.store.getTrainingBlocksForProgram(input.programId);
  return { blocks };
}

// --- weeks ---

async function createWeek(
  state: ServerState,
  input: z.infer<typeof PlanWeekCreateInput>,
): Promise<{ week: StoredTrainingWeek }> {
  const week: StoredTrainingWeek = {
    id: input.id ?? randomUUID(),
    blockId: input.blockId,
    orderIndex: input.orderIndex,
    isDeload: input.isDeload ?? false,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.phaseType !== undefined ? { phaseType: input.phaseType } : {}),
    ...(input.weekIndex !== undefined ? { weekIndex: input.weekIndex } : {}),
  };
  await state.store.putTrainingWeek(week);
  return { week };
}

async function listWeeksForBlock(
  state: ServerState,
  input: z.infer<typeof PlanWeekListForBlockInput>,
): Promise<{ weeks: StoredTrainingWeek[] }> {
  const weeks = await state.store.getTrainingWeeksForBlock(input.blockId);
  return { weeks };
}

// --- workout templates ---

/**
 * A template is created before it holds any exercise, so there is no volume to
 * measure yet; the only lint here is the week's shape, whether it still has a
 * day off (VW-619). Advisory like every lint: a store hiccup costs the warning,
 * never the write.
 */
async function createTemplate(
  state: ServerState,
  input: z.infer<typeof PlanTemplateCreateInput>,
): Promise<{ template: StoredWorkoutTemplate; warnings: PlanWarning[] }> {
  const template: StoredWorkoutTemplate = {
    id: input.id ?? randomUUID(),
    weekId: input.weekId,
    name: input.name,
    orderIndex: input.orderIndex,
    ...(input.dayLabel !== undefined ? { dayLabel: input.dayLabel } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
  };
  await state.store.putWorkoutTemplate(template);
  return { template, warnings: await lintWeekOffDay(state, template) };
}

/** Warns once per week: only on the template that took the week's last day off. */
async function lintWeekOffDay(
  state: ServerState,
  added: StoredWorkoutTemplate,
): Promise<PlanWarning[]> {
  try {
    const week = await state.store.getWorkoutTemplatesForWeek(added.weekId);
    const before = week.filter((template) => template.id !== added.id);
    return lintWeekWithoutOffDay(before).length > 0 ? [] : lintWeekWithoutOffDay(week);
  } catch {
    return [];
  }
}

async function getTemplate(
  state: ServerState,
  input: z.infer<typeof PlanTemplateGetInput>,
): Promise<{ template: StoredWorkoutTemplate | null }> {
  const template = await state.store.getWorkoutTemplate(input.id);
  return { template: template ?? null };
}

async function listTemplatesForWeek(
  state: ServerState,
  input: z.infer<typeof PlanTemplateListForWeekInput>,
): Promise<{ templates: StoredWorkoutTemplate[] }> {
  const templates = await state.store.getWorkoutTemplatesForWeek(input.weekId);
  return { templates };
}

// --- planned exercises ---

async function createPlannedExercise(
  state: ServerState,
  input: z.infer<typeof PlanExerciseCreateInput>,
): Promise<{
  plannedExercise: RowWithLoad;
  warnings: PlanWarning[];
  swapCheck?: SwapCheck;
}> {
  const replaced =
    input.id === undefined ? undefined : await state.store.getPlannedExercise(input.id);
  const written: StoredPlannedExercise = {
    id: input.id ?? randomUUID(),
    workoutTemplateId: input.workoutTemplateId,
    exerciseId: input.exerciseId,
    orderIndex: input.orderIndex,
    targetSets: input.targetSets,
    ...(input.targetRepsLow !== undefined ? { targetRepsLow: input.targetRepsLow } : {}),
    ...(input.targetRepsHigh !== undefined ? { targetRepsHigh: input.targetRepsHigh } : {}),
    ...(input.targetWeightLbs !== undefined ? { targetWeightLbs: input.targetWeightLbs } : {}),
    ...(input.targetRpe !== undefined ? { targetRpe: input.targetRpe } : {}),
    ...(input.targetRir !== undefined ? { targetRir: input.targetRir } : {}),
    ...(input.restSec !== undefined ? { restSec: input.restSec } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    ...(input.targetTempo !== undefined ? { targetTempo: input.targetTempo } : {}),
    ...(input.trainingIntent !== undefined ? { trainingIntent: input.trainingIntent } : {}),
    ...prescriptionGoalAndRest(input),
    // An imported row stays imported: without the link its weight would read as one written here.
    ...(replaced?.externalId !== undefined ? { externalId: replaced.externalId } : {}),
  };
  const units = await readLiftUnits(state, written.exerciseId);
  const plannedExercise = stampWeightScale(written, replaced, units);
  const refusal = validatePrescription(plannedExercise);
  if (refusal !== null) throw new ToolError('INVALID_INPUT', refusal.message, refusal.field);
  await state.store.putPlannedExercise(plannedExercise);
  const warnings = await lintTemplateVolume(state, {
    templateId: input.workoutTemplateId,
    writtenId: plannedExercise.id,
    ...(replaced !== undefined ? { replacedExerciseId: replaced.exerciseId } : {}),
  });
  const swapCheck = await swapCheckForEdit(state, replaced, plannedExercise);
  return {
    plannedExercise: await withPlannedLoad(state, plannedExercise),
    warnings,
    ...(swapCheck !== null ? { swapCheck } : {}),
  };
}

/** The goal and rest fields as stored: an omitted kind takes the default, and learning states itself. */
function prescriptionGoalAndRest(
  input: z.infer<typeof PlanExerciseCreateInput>,
): Pick<StoredPlannedExercise, 'goalKind' | 'targetVelocityLossPct' | 'restLearning'> {
  const goalKind = input.goalKind ?? defaultGoalKind(input);
  return {
    ...(goalKind !== null ? { goalKind } : {}),
    ...(input.targetVelocityLossPct !== undefined
      ? { targetVelocityLossPct: input.targetVelocityLossPct }
      : {}),
    restLearning: input.restLearning ?? true,
  };
}

/**
 * Re-lint the WHOLE template after an insert — the per-muscle ceiling is a
 * property of the session, so the exercise just added is only judgeable
 * alongside its siblings. Also runs the three B32 cross-template checks over
 * the rest of the week (VMCP-06.03).
 *
 * Swallows anything that goes wrong on purpose. The row is already committed by
 * the time this runs, and B31/B32 are advisory: a catalog miss or a store hiccup
 * must cost the caller its warnings, never its write.
 */
async function lintTemplateVolume(
  state: ServerState,
  write: RotationWrite,
): Promise<PlanWarning[]> {
  const { templateId: workoutTemplateId, writtenId: addedId } = write;
  try {
    const siblings = await state.store.getPlannedExercisesForTemplate(workoutTemplateId);
    const { tier, confidence } = await getTierSignal(state);
    const sessionWarnings = lintPlan({
      exercises: siblings.map((e) => toLintExercise(state, e)),
      tier,
      confidence,
    });
    const added = { templateId: workoutTemplateId, exercises: siblings, addedId };
    const crossTemplateWarnings = await lintAcrossWeek(state, added, tier, confidence);
    const specialization = await lintSpecialization(state, added, tier, confidence);
    const rotation = await lintTemplateBlockRotation(state.store, write, tier, confidence);
    const written = siblings.find((e) => e.id === addedId);
    const window = await lintFreeWeightWindow(state, workoutTemplateId, written);
    return [
      ...sessionWarnings,
      ...specialization,
      ...crossTemplateWarnings,
      ...rotation,
      ...window,
    ];
  } catch {
    return [];
  }
}

/** The specialization lint (VW-624), only for the muscles the inserted exercise trains. */
async function lintSpecialization(
  state: ServerState,
  added: AddedExercise,
  tier: Tier,
  confidence: TierConfidence,
): Promise<PlanWarning[]> {
  const row = added.exercises.find((e) => e.id === added.addedId);
  if (row === undefined) return [];
  const trained = targetMusclesOf(state, row.exerciseId);
  const priorities = await state.store.listPriorities(LOCAL_USER_ID);
  return lintSpecializedMuscleExercises({
    exercises: added.exercises.map((e) => toLintExercise(state, e)),
    specialized: specializedMuscles(priorities).filter((m) => trained.includes(m)),
    tier,
    confidence,
  });
}

interface TemplateExerciseBucket {
  template: StoredWorkoutTemplate;
  exercises: LintPlanExercise[];
}

/** The template just written to, its exercises after the insert, and the inserted row's id. */
interface AddedExercise {
  templateId: string;
  exercises: StoredPlannedExercise[];
  addedId: string;
}

/** Runs the weekly ceiling, consecutive-days and priority-muscle B32 lints, and the frequency band (VW-623). */
async function lintAcrossWeek(
  state: ServerState,
  added: AddedExercise,
  tier: Tier,
  confidence: TierConfidence,
): Promise<PlanWarning[]> {
  const current = await state.store.getWorkoutTemplate(added.templateId);
  if (current === undefined) return [];
  const weekTemplates = await state.store.getWorkoutTemplatesForWeek(current.weekId);
  const buckets = await templateExerciseBuckets(state, weekTemplates, added);
  const weekExercises = buckets.flatMap((b) => b.exercises);
  const weekly = lintWeeklyVolume({ exercises: weekExercises, tier, confidence });
  const consecutive = lintSameMuscleHighVolumeConsecutiveDays({
    templates: buckets.map((b) => ({
      ...(b.template.dayLabel !== undefined ? { dayLabel: b.template.dayLabel } : {}),
      exercises: b.exercises,
    })),
    tier,
    confidence,
  });
  const priority = await lintPriorityMuscle(state, current, weekExercises);
  const frequency = lintMuscleFrequencyChange({
    templates: buckets.map((b) => frequencyTemplate(b.template, b.exercises)),
    before: buckets.map((b) =>
      b.template.id === added.templateId
        ? frequencyTemplate(b.template, withoutAdded(state, added))
        : frequencyTemplate(b.template, b.exercises),
    ),
    tier,
    confidence,
  });
  return [...weekly, ...consecutive, ...priority, ...frequency];
}

function frequencyTemplate(
  template: StoredWorkoutTemplate,
  exercises: LintPlanExercise[],
): FrequencyTemplate {
  return {
    name: template.name,
    ...(template.dayLabel !== undefined ? { dayLabel: template.dayLabel } : {}),
    exercises,
  };
}

function withoutAdded(state: ServerState, added: AddedExercise): LintPlanExercise[] {
  return added.exercises.filter((e) => e.id !== added.addedId).map((e) => toLintExercise(state, e));
}

/** Fetches each template's planned exercises, reusing an already-known one to avoid a refetch. */
async function templateExerciseBuckets(
  state: ServerState,
  templates: StoredWorkoutTemplate[],
  known?: { templateId: string; exercises: StoredPlannedExercise[] },
): Promise<TemplateExerciseBucket[]> {
  return Promise.all(
    templates.map(async (template) => {
      const rows =
        template.id === known?.templateId
          ? known.exercises
          : await state.store.getPlannedExercisesForTemplate(template.id);
      return { template, exercises: rows.map((e) => toLintExercise(state, e)) };
    }),
  );
}

/**
 * Compares the current week's priority muscle against week 1 of the same
 * block. Silent (no extra fetch) when the current week already IS week 1.
 */
async function lintPriorityMuscle(
  state: ServerState,
  currentTemplate: StoredWorkoutTemplate,
  currentWeekExercises: LintPlanExercise[],
): Promise<PlanWarning[]> {
  const week = await state.store.getTrainingWeek(currentTemplate.weekId);
  if (week === undefined) return [];
  const blockWeeks = await state.store.getTrainingWeeksForBlock(week.blockId);
  const week1 = [...blockWeeks].sort((a, b) => a.orderIndex - b.orderIndex)[0];
  if (week1 === undefined || week1.id === week.id) return [];
  const week1Templates = await state.store.getWorkoutTemplatesForWeek(week1.id);
  const week1Buckets = await templateExerciseBuckets(state, week1Templates);
  return lintPriorityMuscleChangedMidBlock({
    week1Exercises: week1Buckets.flatMap((b) => b.exercises),
    laterWeekExercises: currentWeekExercises,
    laterWeekOrderIndex: week.orderIndex,
  });
}

/** Per-muscle lint is target-only (B47): the weight table's targets, never a dose row. */
function toLintExercise(state: ServerState, e: StoredPlannedExercise): LintPlanExercise {
  return {
    exerciseId: e.exerciseId,
    targetSets: e.targetSets,
    muscleGroups: targetMusclesOf(state, e.exerciseId),
  };
}

async function listPlannedExercisesForTemplate(
  state: ServerState,
  input: z.infer<typeof PlanExerciseListForTemplateInput>,
): Promise<{ plannedExercises: RowWithLoad[] }> {
  const rows = await state.store.getPlannedExercisesForTemplate(input.workoutTemplateId);
  return { plannedExercises: await Promise.all(rows.map((row) => withPlannedLoad(state, row))) };
}

// --- progression / session-link tools ---

/**
 * Per-set progression deltas in lbs. Fixed at +5 / 0 / -5 for v1 — the simple
 * heuristic is "did the set hit the prescribed rep band?" Future revs may swap
 * this for an RPE-aware load curve, but the contract is intentionally rigid
 * so the suggestion is reproducible from a stored session alone.
 */
const PLAIN_STEP: LoadStep = { upLbs: 5, downLbs: 5, onBar: false };
const PROGRESSION_HOLD_LBS = 0;

/**
 * B23 (VMCP-06.09): percent-of-load load increment, meant to replace the fixed
 * +5 lb step above with a jump scaled to the lifter's own working load.
 * `sources/mined/rp-university-idea-backlog.md` "### 14. B23" is the only note
 * that proposes this rule, and it states no percent — it explicitly discards
 * RP's own (sex-keyed) default rather than quoting it, so there is nothing to
 * cite. Null until a cited note states a number; the fixed step stays the only
 * load-increment path.
 */
const PROGRESSION_INCREMENT_PERCENT: number | null = null;

// `computePercentIncrement` moved to `src/analytics/percent-increment.ts` (VW-362); re-exported here so existing importers are unaffected.
export { computePercentIncrement };

/**
 * VMCP-02.25: velocity-loss ceiling above which a set that *hit its rep target*
 * is treated as taken to/near functional failure — so the heuristic holds the
 * load instead of adding weight. VBT autoregulation commonly reads ~20% loss as
 * moderate fatigue and ~30%+ as high/near-failure; 25% is the conservative
 * "this set was already hard — don't add load" line. (The 2026-05-18 bench set
 * hit its reps at ~49% loss yet the rep-band-only heuristic recommended +5 lb.)
 */
const PROGRESSION_VELOCITY_LOSS_HOLD_PCT = 25;

/**
 * B24 (VMCP-06.01): below ~15 prescribed reps load is the finer dial, above it
 * the rep is — one rep moves effective RIR by ~3 in a 5-10 rep set.
 */
const REP_RANGE_LOAD_CEILING = 15;

/**
 * B07 (VMCP-06.07) effort gate: at or below this intra-set velocity loss the
 * set is read as far from failure, i.e. 'easy'. The threshold is the only one
 * the outcome table in the internal VBT/RIR research review §1.3 (held
 * outside this repo) treats as a distinct regime, verbatim:
 *
 *   "Power / jump / sprint / velocity vs. submaximal loads | Lower VL (≤15 %)
 *    is clearly better; high VL is actively counterproductive."
 *
 * Hypertrophy in the same table is flat from 20-30 %, so 15 % is the
 * far-from-failure line and 15-25 % stays 'unknown' rather than guessing.
 */
const PROGRESSION_EASY_LOSS_PCT = 15;

export type TechniqueGate = 'stable' | 'unstable' | 'unknown';
export type EffortGate = 'hard' | 'easy' | 'unknown';

/** B07's ordered gate: technique before load/reps, load/reps before sets. */
export interface ProgressionGates {
  technique: TechniqueGate;
  effort: EffortGate;
  setsUnlocked: boolean;
}

export interface ProgressionSuggestion {
  /** Lb to add. On a bar two units share, both units together (VW-1176). */
  delta: number;
  /** VW-1176: what each unit adds. Present only on a bar two units share, as is `nextLoad`. */
  perUnitDelta?: number;
  /** Absent when the two units give no total to step from. */
  nextLoad?: { totalLbs: number; perUnitLbs: number };
  repDelta: number;
  reasoning: string;
  basedOnSessionId: string | null;
  gates: ProgressionGates;
  /** Which load-increment rule produced `delta`; 'percent' only when B23's cited percent is set. */
  basis: 'percent' | 'fixed';
  /**
   * VW-277: the declared diet phase this suggestion was judged under, and
   * whether it moved the line. Always present, `phase: 'unknown'` when nothing
   * is declared — a caller relaying a back-off needs to know the phase was
   * CHECKED, not guess from a missing field.
   */
  dietPhaseContext: DietPhaseContext;
  /** VW-907: the basis session's age. Set by `plan.suggest_progression` only. */
  lastTime?: LastTime;
  /**
   * VW-907: present when `lastTime` is stale and the break band scales a load. VW-988: also
   * present on a fresh basis inside a return window, at the window load.
   */
  reEntry?: StaleBasisReEntry;
  /** VW-988: the climb-back ramp's week, on a fresh basis after the return window. */
  returnRamp?: ReturnRampBrief;
}

/**
 * What the caller knows that the stored sets don't. `tier` is read once by
 * `suggestProgression` and passed in — this function never touches the store.
 * `technique` is the VW-93 (B09 ROM-integrity) input; a caller that states one
 * wins, and one that omits it gets the value read off the working sets'
 * own ROM integrity (see `techniqueFromRomIntegrity`). Either way 'unknown'
 * never blocks.
 */
export interface ProgressionContext {
  tier: Tier;
  technique?: TechniqueGate;
  /**
   * B23 (VMCP-06.09) override for the percent-of-load increment. Omitted
   * (not just `undefined`-valued) falls back to the production
   * `PROGRESSION_INCREMENT_PERCENT` constant, which is `null` until a source
   * cites a real number — see that constant's doc comment. Not on any tool
   * input schema; test-only injection point.
   */
  incrementPercent?: number | null;
  /** VW-1176: one unit's step. Omitted, the fixed 5 lb step for a lift that is not on a bar. */
  step?: LoadStep;
  /**
   * VW-277: the lifter's declared diet phase and weeks in it, read once by
   * `suggestProgression` and passed in — this function stays store-free, the
   * same way `tier` is. Omitted means "not looked up", which resolves to the
   * unknown state and leaves every threshold where it was.
   */
  dietPhase?: DietPhaseState;
}

export const DEFAULT_PROGRESSION_CONTEXT: ProgressionContext = {
  tier: 'intermediate',
  incrementPercent: PROGRESSION_INCREMENT_PERCENT,
};

/** The slice of `getTierSignal` the suggestion carries back to the caller. */
export interface SuggestionTier {
  tier: Tier;
  confidence: TierConfidence;
  source: TierSource;
}

/**
 * Peak-to-last concentric velocity loss (%) for one set (baseline = highest
 * peak concentric velocity in the set, which sidesteps the rep-1 setup-pause
 * artifact).
 *
 * ON PEAKS, WHERE THE STOP GATE IS NOW ON MEANS (VW-484). The two answer
 * different questions — when to stop a live set, and whether to add load next
 * time — and moving this one changes load suggestions, so it moves under its
 * own task with its own evidence. Until then this figure is not the gate's.
 *
 * Returns 0 when the set is too short or carries no velocity telemetry to
 * judge — i.e. "no fatigue signal", never a false override.
 *
 * Deliberately NOT routed through `normaliseVelocityToMps` (VW-160): both terms
 * come from the same set, so the ratio is scale-invariant and a device-native
 * row already yields the right percentage.
 */
function setVelocityLossPct(set: StoredSet): number {
  if (!setCarriesVelocity(set)) return 0;
  const baseline = peakConcentricBaseline(set.reps);
  const last = set.reps[set.reps.length - 1].concentric.peakVelocity;
  if (last >= baseline) return 0;
  return (100 * (baseline - last)) / baseline;
}

/**
 * Whether a set can be judged for fatigue at all. `setVelocityLossPct` reports
 * 0 both for "no loss" and "nothing to measure"; the B07 effort gate has to
 * tell those apart, since only the first means the set was easy.
 *
 * VMCP-02.63: a ballistic pull answers no. Its telemetry is present and its
 * loss figure computes fine — it just isn't a fatigue signal, so treating a
 * row's 2% loss as "easy, add load" is the same mistake as treating it as
 * "hard, hold". The 25% hold therefore never triggers on a pull, and the
 * effort gate reports `unknown` rather than a verdict it cannot support.
 */
function setCarriesVelocity(set: StoredSet): boolean {
  if (!velocityLossIsValidFor(movementClassForExerciseId(set.exerciseId))) return false;
  return set.reps.length >= 2 && peakConcentricBaseline(set.reps) > 0;
}

/**
 * Resolve the program a tool call refers to. If `programId` is supplied, fetch + verify it
 * exists. Otherwise the current-block rule picks it (VW-475): the program of the block in force
 * by date, else the newest program with work remaining. Throws `NO_PROGRAM_FOUND` when no
 * eligible program exists.
 */
export async function resolveDefaultProgram(
  state: ServerState,
  programId: string | undefined,
): Promise<StoredTrainingProgram> {
  if (programId !== undefined) {
    const program = await state.store.getTrainingProgram(programId);
    if (program === undefined) {
      throw new ToolError('NOT_FOUND', `No training program with id "${programId}" exists.`);
    }
    return program;
  }
  return requireProgram(await resolveCurrentBlock(state.store, todayLocal()));
}

function requireProgram(read: CurrentBlockRead): StoredTrainingProgram {
  if (read.program === null) {
    throw new ToolError(
      'NO_PROGRAM_FOUND',
      'No training programs exist. Create one with plan.program.create.',
    );
  }
  return read.program;
}

/** The block-tree reference `blockBoundary.finishedBlock`/`nextBlock` carry (VMCP-06.06 / B48). */
export interface BlockBoundaryRef {
  id: string;
  name: string;
  focus?: TrainingFocus;
}

/**
 * Reported on `plan.next_workout`/`plan.complete_workout` only when the call
 * actually lands on a block edge — never when mid-block. A pure advisory: it
 * never writes the goal (Addendum 4.2 — accept/decline wording, never
 * re-applied after a decline).
 */
export interface BlockBoundary {
  crossed: true;
  finishedBlock: BlockBoundaryRef;
  nextBlock: BlockBoundaryRef | null;
  currentGoal: string | null;
  /** The declared-priority re-ask (VW-359); null when nothing was declared. */
  realignment: GoalRealignment | null;
  /**
   * The recomposition re-ask (VW-369). Always present and always carries a
   * reason: `proposal` is null when nothing qualified or a decline still holds,
   * and `silentReason` says which. Never switches a phase and never writes one.
   */
  recompReAsk: RecompDegradationResult;
  prompt: string;
}

function toBlockBoundaryRef(block: StoredTrainingBlock): BlockBoundaryRef {
  return {
    id: block.id,
    name: block.name,
    ...(block.focus !== undefined ? { focus: block.focus } : {}),
  };
}

function buildGoalRealignmentPrompt(
  finishedBlock: BlockBoundaryRef,
  nextBlock: BlockBoundaryRef | null,
  currentGoal: string | null,
  realignment: GoalRealignment | null,
): string {
  const beforeNext =
    nextBlock !== null ? `before ${nextBlock.name} starts` : 'before your next block';
  if (realignment !== null) {
    return declaredPrioritiesPrompt(finishedBlock, beforeNext, realignment);
  }
  if (currentGoal === null) {
    return `Block ${finishedBlock.name} is done. You don't have a goal on file. State one ${beforeNext}.`;
  }
  return (
    `Block ${finishedBlock.name} is done. Your goal on file is '${currentGoal}'. ` +
    `Keep it, or restate it ${beforeNext}.`
  );
}

/**
 * The re-ask once a declaration exists: it names the priorities and how long
 * each has been held, offers RP's three answers (keep / restate /
 * re-architect, rp:rp-s10-three-month-planning-horizon), and reads out what a
 * switch would be warned about instead of quoting the free-text goal.
 */
function declaredPrioritiesPrompt(
  finishedBlock: BlockBoundaryRef,
  beforeNext: string,
  realignment: GoalRealignment,
): string {
  const named = realignment.priorities
    .map((entry) => `${entry.ref} (${entry.level}, held ${entry.mesosHeld} mesocycle(s))`)
    .join('; ');
  const warnings = realignment.warningsIfChanged.map((warning) => warning.message).join(' ');
  return (
    `Block ${finishedBlock.name} is done. Your declared priorities are ${named}. Keep them, ` +
    `restate them, or re-architect ${beforeNext} — the re-proposed targets below are advisory ` +
    'until you declare against the new block and accept one.' +
    (warnings === '' ? '' : ` If you change them: ${warnings}`)
  );
}

/**
 * `finishedBlockIndex` picks the pivot: the block AT that index is
 * `finishedBlock`, the one right after it is `nextBlock`. Callers choose
 * which index that is — `completeWorkout` passes the completed template's own
 * block, `nextWorkout` passes the block BEFORE the one it is returning — so
 * this one function computes the reported pair for both directions without
 * ever comparing block/template names.
 *
 * `pendingBoundary` is what VW-369's boundary count needs and the two callers
 * differ on: `completeWorkout` reports the boundary BEFORE writing the
 * assignment that records it, `nextWorkout` reports one already on file.
 */
async function buildBlockBoundary(
  state: ServerState,
  orderedBlocks: StoredTrainingBlock[],
  finishedBlockIndex: number,
  currentGoal: string | null,
  pendingBoundary: boolean,
): Promise<BlockBoundary> {
  const finishedBlock = toBlockBoundaryRef(orderedBlocks[finishedBlockIndex]);
  const nextBlockRow = orderedBlocks[finishedBlockIndex + 1];
  const nextBlock = nextBlockRow !== undefined ? toBlockBoundaryRef(nextBlockRow) : null;
  const realignment = await buildGoalRealignment(state, finishedBlock.id);
  return {
    crossed: true,
    finishedBlock,
    nextBlock,
    currentGoal,
    realignment,
    recompReAsk: await buildRecompDegradation(
      state,
      orderedBlocks.slice(0, finishedBlockIndex + 1),
      pendingBoundary,
    ),
    prompt: buildGoalRealignmentPrompt(finishedBlock, nextBlock, currentGoal, realignment),
  };
}

async function readCurrentGoal(state: ServerState): Promise<string | null> {
  const profile = await state.store.getTrainingProfile(LOCAL_USER_ID);
  return profile?.goal ?? null;
}

/**
 * `next_workout` reports a boundary only when the template it is about to
 * hand back is the first of its block AND a prior block actually exists —
 * the very first workout of a brand-new program hasn't crossed anything.
 */
async function resolveNextWorkoutBlockBoundary(
  state: ServerState,
  { template, week, block }: FoundWorkout,
): Promise<BlockBoundary | null> {
  const [firstWeek] = await state.store.getTrainingWeeksForBlock(block.id);
  const [firstTemplate] = await state.store.getWorkoutTemplatesForWeek(week.id);
  if (firstWeek?.id !== week.id || firstTemplate?.id !== template.id) return null;
  const orderedBlocks = await state.store.getTrainingBlocksForProgram(block.programId);
  const blockIndex = orderedBlocks.findIndex((b) => b.id === block.id);
  if (blockIndex < 1) return null;
  return buildBlockBoundary(
    state,
    orderedBlocks,
    blockIndex - 1,
    await readCurrentGoal(state),
    false,
  );
}

/**
 * `complete_workout` reports a boundary only when the just-completed
 * template is the last template of the last week in its block.
 */
async function resolveCompleteWorkoutBlockBoundary(
  state: ServerState,
  template: StoredWorkoutTemplate,
): Promise<BlockBoundary | null> {
  const week = await state.store.getTrainingWeek(template.weekId);
  if (week === undefined) return null;
  const block = await state.store.getTrainingBlock(week.blockId);
  if (block === undefined) return null;
  const weeksInBlock = await state.store.getTrainingWeeksForBlock(block.id);
  const templatesInWeek = await state.store.getWorkoutTemplatesForWeek(week.id);
  const isLastWeek = weeksInBlock[weeksInBlock.length - 1]?.id === week.id;
  const isLastTemplate = templatesInWeek[templatesInWeek.length - 1]?.id === template.id;
  if (!isLastWeek || !isLastTemplate) return null;
  const orderedBlocks = await state.store.getTrainingBlocksForProgram(block.programId);
  const blockIndex = orderedBlocks.findIndex((b) => b.id === block.id);
  if (blockIndex === -1) return null;
  return buildBlockBoundary(state, orderedBlocks, blockIndex, await readCurrentGoal(state), true);
}

interface FoundWorkout {
  template: StoredWorkoutTemplate;
  plannedExercises: RowWithLoad[];
  block: StoredTrainingBlock;
  week: StoredTrainingWeek;
}

type NextWorkoutResult = (FoundWorkout & { blockBoundary: BlockBoundary | null }) | NoNextWorkout;

type NoNextWorkout =
  | { ok: true; completed: true }
  | {
      ok: true;
      unplanned: true;
      state: 'gap' | 'upcoming';
      reason: string;
      endedBlock: BlockBoundaryRef | null;
      nextBlock: CurrentBlockRead['nextBlock'];
    };

/** Exported for `accountability.preview` (VW-291): the same lookup, never re-implemented. */
export async function nextWorkout(
  state: ServerState,
  input: z.infer<typeof PlanNextWorkoutInput>,
): Promise<
  NextWorkoutResult & {
    planning: PlanningRead;
    reEntry: ReEntryResult;
    deloadAdvisory: DeloadAdvisoryRead;
  }
> {
  const now = new Date();
  const today = todayLocal();
  const read = await resolveCurrentBlock(state.store, today);
  const found = await nextWorkoutFor(state, read, input.programId);
  const result = await withRowLoads(state, await withBlockBoundary(state, found));
  const reEntry = await readReEntry(
    state.store,
    today,
    now.toISOString(),
    baselineBuilder(state, result, today),
  );
  const deloadAdvisory = await buildDeloadAdvisory(state, {
    now,
    currentWeekIsDeload: isDeloadWeek(read, result),
  });
  return {
    ...result,
    ...logOnlyRows(state, result),
    planning: read.planning,
    reEntry,
    deloadAdvisory,
  };
}

/**
 * The workout {@link nextWorkout} would name, from the plan and its links alone. Screens poll this,
 * so it never reads goals, body metrics or set history.
 */
export async function findNextWorkout(state: ServerState): Promise<FoundWorkout | NoNextWorkout> {
  return nextWorkoutFor(state, await resolveCurrentBlock(state.store, todayLocal()), undefined);
}

async function withBlockBoundary(
  state: ServerState,
  found: FoundWorkout | NoNextWorkout,
): Promise<NextWorkoutResult> {
  if (!('template' in found)) return found;
  return { ...found, blockBoundary: await resolveNextWorkoutBlockBoundary(state, found) };
}

/** The next workout with each row's reading beside it; any other result unchanged. */
async function withRowLoads(
  state: ServerState,
  result: NextWorkoutResult,
): Promise<NextWorkoutResult> {
  if (!('plannedExercises' in result)) return result;
  const rows = result.plannedExercises.map((row) => withPlannedLoad(state, row));
  return { ...result, plannedExercises: await Promise.all(rows) };
}

/**
 * The day-1 session takes its lifts from today's template (VW-982), or, with no planned workout,
 * from the last training day before today (VW-983).
 */
function baselineBuilder(
  state: ServerState,
  result: NextWorkoutResult,
  today: string,
): BaselineBuilder {
  const planned = 'plannedExercises' in result ? result.plannedExercises : undefined;
  return async (rule: ReEntryRule): Promise<BaselineSession | null> => {
    const startedBefore = localMidnightIso(today);
    const lifts = deviceRowsOnly(state, planned ?? (await readLastDayLifts(state, today)));
    const ids = lifts.map((lift) => lift.exerciseId);
    const history = await readBaselineHistory(state, ids, startedBefore);
    return selectBaselineSession(lifts, history, rule, REDUCED_SCOPE_MINUTES.value);
  };
}

/**
 * The owner's lifts on the last training day before `today`, in the order lifted. Every session
 * of that day counts, because one visit can hold a session per exercise.
 */
async function readLastDayLifts(
  state: ServerState,
  today: string,
): Promise<BaselineTemplateExercise[]> {
  let lastDay = '';
  let lifted: StoredSet[] = [];
  for (const session of await state.store.listSessions({ to: localMidnightIso(today) })) {
    const sets = await state.store.getSetsForSession(session.id);
    const working = sets.filter((set) => setPurposeOf(set) === 'working');
    if (working.length === 0) continue;
    const day = localDate(trainingDayInstantOf(session, working));
    if (day >= today || day < lastDay) continue;
    if (day > lastDay) lifted = [];
    lastDay = day;
    lifted.push(...scopeSetsToLifter(working, undefined));
  }
  return lifted
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .flatMap(({ exerciseId }) => (exerciseId === undefined ? [] : [{ exerciseId }]));
}

/** The instant that dates a session under the training-day rule (VW-462). */
function trainingDayInstantOf(session: StoredSession, working: readonly StoredSet[]): string {
  const lastWorkingEnd = working
    .map((set) => set.endedAt)
    .sort()
    .at(-1);
  return session.endedAt ?? lastWorkingEnd ?? session.startedAt;
}

/**
 * Each lift's top working load in the owner's last training session of it before today, so a
 * session already logged on the first day back is never its own basis.
 */
async function readBaselineHistory(
  state: ServerState,
  exerciseIds: readonly string[],
  startedBefore: string,
): Promise<Map<string, BaselineHistory>> {
  const history = new Map<string, BaselineHistory>();
  for (const exerciseId of new Set(exerciseIds)) {
    const sessionId = await state.store.getMostRecentSessionIdForExercise({
      userId: LOCAL_USER_ID,
      exerciseId,
      startedBefore,
    });
    if (sessionId === null) continue;
    const owned = scopeSetsToLifter(await state.store.getSetsForSession(sessionId), undefined);
    const topLoadLbs = topLoadOf(
      selectWorkingSets(scopeSessionSetsToExerciseId(owned, exerciseId)),
    );
    if (topLoadLbs !== undefined) history.set(exerciseId, { topLoadLbs });
  }
  return history;
}

function isDeloadWeek(
  read: CurrentBlockRead,
  result: FoundWorkout | NoNextWorkout | undefined,
): boolean {
  return (
    read.week?.isDeload === true ||
    (result !== undefined && 'week' in result && result.week.isDeload)
  );
}

/**
 * `plan.respond_deload_advisory` (VW-594). The advisory is re-derived exactly as
 * `plan.next_workout` derives it with no `programId`, so an answer is only ever
 * filed against evidence that is still true. With no program on file there is
 * no next workout to look at, and the advisory still stands on its own.
 */
async function respondDeloadAdvisory(
  state: ServerState,
  response: 'accepted' | 'declined',
): Promise<{ recorded: boolean; reason: string; advisory: DeloadAdvisoryRead }> {
  const now = new Date();
  const read = await resolveCurrentBlock(state.store, todayLocal());
  const result = read.program === null ? undefined : await nextWorkoutFor(state, read, undefined);
  const assessment = await assessDeloadAdvisory(state, {
    now,
    currentWeekIsDeload: isDeloadWeek(read, result),
  });
  const filed = await recordDeloadResponse(state.store, assessment, response, now);
  return { ...filed, advisory: assessment.read };
}

async function nextWorkoutFor(
  state: ServerState,
  read: CurrentBlockRead,
  programId: string | undefined,
): Promise<FoundWorkout | NoNextWorkout> {
  if (programId !== undefined) {
    const program = await resolveDefaultProgram(state, programId);
    return walkForNextWorkout(state, await state.store.getTrainingBlocksForProgram(program.id));
  }
  if (read.state === 'gap' || read.state === 'upcoming') return unplannedResult(read, read.state);
  const blocks = await state.store.getTrainingBlocksForProgram(requireProgram(read).id);
  return walkForNextWorkout(state, blocks, read.state === 'current' ? read.block : null);
}

/** In a gap or before the first dated block, nothing is planned today: say so, never continue. */
function unplannedResult(read: CurrentBlockRead, state: 'gap' | 'upcoming'): NoNextWorkout {
  return {
    ok: true,
    unplanned: true,
    state,
    reason: read.planning.reason,
    endedBlock: read.block === null ? null : toBlockBoundaryRef(read.block),
    nextBlock: read.nextBlock,
  };
}

/** The first template with no assignment, in program order; only `onlyBlock` when given. */
async function walkForNextWorkout(
  state: ServerState,
  blocks: StoredTrainingBlock[],
  onlyBlock: StoredTrainingBlock | null = null,
): Promise<FoundWorkout | NoNextWorkout> {
  for (const block of blocks) {
    if (onlyBlock !== null && block.id !== onlyBlock.id) continue;
    for (const week of await state.store.getTrainingWeeksForBlock(block.id)) {
      for (const template of await state.store.getWorkoutTemplatesForWeek(week.id)) {
        if (await isWorkoutDone(state.store, template.id)) continue;
        const plannedExercises = await state.store.getPlannedExercisesForTemplate(template.id);
        return { template, plannedExercises, block, week };
      }
    }
  }
  return { ok: true, completed: true };
}

async function completeWorkout(
  state: ServerState,
  input: z.infer<typeof PlanCompleteWorkoutInput>,
): Promise<{
  assignment: StoredProgramAssignment;
  blockBoundary: BlockBoundary | null;
  current: CurrentBlockRead;
}> {
  const sessionId = input.sessionId ?? resolveActiveSessionId(state);
  if (sessionId === null) {
    throw new ToolError(
      'NO_ACTIVE_SESSION',
      'No session is active. Pass sessionId or call session.start first.',
    );
  }
  const template = await state.store.getWorkoutTemplate(input.workoutTemplateId);
  if (template === undefined) {
    throw new ToolError(
      'NOT_FOUND',
      `No workout template with id "${input.workoutTemplateId}" exists.`,
    );
  }
  const session = await state.store.getSession(sessionId);
  if (session === undefined) {
    throw new ToolError('NOT_FOUND', `No session with id "${sessionId}" exists.`);
  }
  const blockBoundary = await resolveCompleteWorkoutBlockBoundary(state, template);
  forgetStartLink(state, { sessionId, workoutTemplateId: template.id });
  // Idempotent: a retry gets the existing (session, template) link back (VW-536).
  const { assignment } = await state.store.putProgramAssignmentIfAbsent({
    id: randomUUID(),
    sessionId,
    workoutTemplateId: input.workoutTemplateId,
    assignedAt: new Date().toISOString(),
  });
  return { assignment, blockBoundary, current: await readCurrent(state) };
}

/** The current-block read as it stands after a write (VW-475). */
async function readCurrent(state: ServerState): Promise<CurrentBlockRead> {
  return resolveCurrentBlock(state.store, todayLocal());
}

async function attachToSession(
  state: ServerState,
  input: z.infer<typeof PlanAttachToSessionInput>,
): Promise<{ assignment: StoredProgramAssignment }> {
  // The Zod refine guarantees exactly-one-of, so this branch is structural.
  const session = await state.store.getSession(input.sessionId);
  if (session === undefined) {
    throw new ToolError('NOT_FOUND', `No session with id "${input.sessionId}" exists.`);
  }
  // A retry gets its link back without re-resolving the target; the write below is what
  // guarantees one link per target when two calls race (VW-536).
  forgetStartLink(state, input);
  const prior = await existingLink(state, input);
  if (prior !== undefined) return { assignment: prior };
  if (input.plannedExerciseId !== undefined) {
    const planned = await findPlannedExerciseById(state, input.plannedExerciseId);
    if (planned === undefined) {
      throw new ToolError(
        'NOT_FOUND',
        `No planned exercise with id "${input.plannedExerciseId}" exists.`,
      );
    }
    return attachOnce(state, { sessionId: input.sessionId, plannedExerciseId: planned.id });
  }
  // workoutTemplateId branch — Zod's XOR refine guarantees this is defined
  // when plannedExerciseId is not, but TS can't see through the refine.
  const workoutTemplateId = input.workoutTemplateId as string;
  const template = await state.store.getWorkoutTemplate(workoutTemplateId);
  if (template === undefined) {
    throw new ToolError('NOT_FOUND', `No workout template with id "${workoutTemplateId}" exists.`);
  }
  return attachOnce(state, { sessionId: input.sessionId, workoutTemplateId });
}

async function existingLink(
  state: ServerState,
  input: z.infer<typeof PlanAttachToSessionInput>,
): Promise<StoredProgramAssignment | undefined> {
  return (await state.store.getAssignmentsForSession(input.sessionId)).find((a) =>
    input.plannedExerciseId !== undefined
      ? a.plannedExerciseId === input.plannedExerciseId
      : a.workoutTemplateId === input.workoutTemplateId,
  );
}

async function attachOnce(
  state: ServerState,
  link: Omit<StoredProgramAssignment, 'id' | 'assignedAt'>,
): Promise<{ assignment: StoredProgramAssignment }> {
  const { assignment } = await state.store.putProgramAssignmentIfAbsent({
    id: randomUUID(),
    ...link,
    assignedAt: new Date().toISOString(),
  });
  return { assignment };
}

async function suggestProgression(
  state: ServerState,
  input: z.infer<typeof PlanSuggestProgressionInput>,
): Promise<{
  plannedExercise: RowWithLoad;
  suggestion: ProgressionSuggestion & { tier: SuggestionTier };
}> {
  // VW-92 consumer 1 of 3: the tier is read HERE, once, and passed on to the
  // store-free heuristic — `computeProgressionDelta` never reads it itself.
  const tierSignal = await getTierSignal(state);
  const tier: SuggestionTier = {
    tier: tierSignal.tier,
    confidence: tierSignal.confidence,
    source: tierSignal.source,
  };
  const program = await resolveDefaultProgram(state, input.programId);
  const planned = await findPlannedExerciseInProgram(state, program.id, input.exerciseId);
  if (planned === undefined) {
    throw new ToolError(
      'NOT_FOUND',
      `No planned exercise with exerciseId "${input.exerciseId}" exists in program "${program.id}".`,
    );
  }

  const plannedExercise = await withPlannedLoad(state, planned);

  // Pick the basis session: caller-supplied wins; otherwise the most-recent
  // session for the exercise (any program — progression tracking is
  // exercise-scoped, not program-scoped).
  const basisSessionId = await resolveBasisSession(state, input);

  if (basisSessionId === null) {
    return {
      plannedExercise,
      suggestion: {
        delta: PROGRESSION_HOLD_LBS,
        repDelta: 0,
        reasoning: 'No prior session for this exercise; no progression suggestion.',
        basedOnSessionId: null,
        gates: { technique: 'unknown', effort: 'unknown', setsUnlocked: false },
        basis: 'fixed',
        dietPhaseContext: { ...UNKNOWN_DIET_PHASE_STATE, toleranceApplied: false },
        tier,
      },
    };
  }

  // Scoped to the exercise being progressed, by each SET's own id. Unscoped,
  // `selectWorkingSets` would rank this exercise's loads against every other
  // movement in the basis session and keep only the session's heaviest — a
  // 135 lb bench alongside a 315 lb squat would be discarded as warm-ups and
  // the delta computed from the squat.
  // VW-169: drop the sets a guest did in this session before scoping to the
  // exercise — one session can hold both, and a guest's heavier top set would
  // otherwise set the owner's next load.
  const sessionSets = scopeSetsToLifter(
    await state.store.getSetsForSession(basisSessionId),
    input.lifter,
  );
  const sets = scopeSessionSetsToExerciseId(sessionSets, input.exerciseId);
  const lift = await readLiftUnits(state, input.exerciseId);
  const { suggestion } = await suggestNextLoad(state.store, {
    plannedExercise,
    sessionId: basisSessionId,
    sets,
    tier: tierSignal.tier,
    lifter: input.lifter,
    plannedLbs: statedPlannedLoad(plannedExercise, lift)?.perUnitLbs,
    lift,
  });
  return { plannedExercise, suggestion: { ...suggestion, tier } };
}

/** The reads behind one lift's next load: its return rules and the declared diet phase. */
export type NextLoadStore = Pick<
  SessionStore,
  | 'getSession'
  | 'getSetsForSession'
  | 'getSetsInBilateralGroup'
  | 'getMostRecentSessionIdForExercise'
  | 'getDietPhaseCovering'
  | 'getSelfReportsForUser'
  | 'getTrainingProfile'
  | 'listOwnerWorkingLoads'
  | 'listTrainingDayInstants'
>;

export interface NextLoadBasis {
  plannedExercise: RowWithLoad;
  sessionId: string;
  /** That session's sets of this lift, by this lifter alone. */
  sets: StoredSet[];
  tier: Tier;
  /** A guest by name; absent for the owner, whose return rules are read. */
  lifter?: string | undefined;
  /** One unit's planned load, to step from when the session recorded none. */
  plannedLbs?: number | undefined;
  /** How the lift uses the units now. Absent only where nobody can look it up. */
  lift?: LiftUnits | undefined;
}

export interface NextLoad {
  suggestion: ProgressionSuggestion;
  /**
   * The load after `suggestion.delta`: both units together on a shared bar, one unit's on any
   * other lift. Null when nothing says what to step from.
   */
  loadLbs: number | null;
}

/**
 * One lift's next load after a session, with every return rule applied. `plan.suggest_progression`,
 * the session summary and the weekly report all ask here, so none can show a higher number than
 * another offers (VW-1212).
 */
export async function suggestNextLoad(
  store: NextLoadStore,
  basis: NextLoadBasis,
): Promise<NextLoad> {
  const { plannedExercise, sessionId, sets, tier, lifter } = basis;
  // VW-277 consumer 1 of 3: read once, here, and passed into the store-free heuristic. A named
  // guest lifter gets the unknown state — the owner's declared phase is a claim about the OWNER's
  // eating (VW-169), and widening somebody else's thresholds with it would be a fabrication about
  // a person who declared nothing.
  const dietPhase =
    lifter === undefined ? await readDietPhaseState({ store }) : UNKNOWN_DIET_PHASE_STATE;
  const working = selectWorkingSets(sets);
  const isBar = basis.lift === 'shared_bar';
  const step = isBar ? { step: barStep(topLoadOf(working) ?? basis.plannedLbs) } : {};
  const context = { tier, dietPhase, ...step };
  const plain = computeProgressionDelta(plannedExercise, sets, sessionId, context);
  const basisAge = await readBasisAge(store, sessionId, sets);
  const topLoadLbs = topLoadOf(working);
  const { suggestion, onReturn } = await applyReturnRules(store, basis, plain, basisAge);
  // The rules hold at no load here: adding that zero to the old one would hand it back whole.
  if (hasNoReturnLoad(suggestion)) {
    return { suggestion: { ...suggestion, ...(isBar ? { perUnitDelta: 0 } : {}) }, loadLbs: null };
  }
  const loadLbs = await nextLoadLbs(store, basis, basisAge, topLoadLbs, suggestion.delta);
  if (basis.lift === 'unreadable') return holdUnreadable({ suggestion, loadLbs });
  if (!isBar) return { suggestion, loadLbs };
  const problem = await readBarProblem(store, working);
  const { delta, reasoning } = suggestion;
  const bar = onBar({ delta, loadLbs, reasoning, onReturn }, problem);
  const { nextLoad } = bar;
  if (nextLoad === undefined) return { suggestion: { ...suggestion, ...bar }, loadLbs: null };
  const said = { ...suggestion, ...returnAtMost(suggestion, nextLoad.perUnitLbs), ...bar };
  return { suggestion: said, loadLbs: nextLoad.totalLbs };
}

/** The return fields at no more than `capLbs`, so no field names more than the next load does. */
function returnAtMost(
  { reEntry, returnRamp }: ProgressionSuggestion,
  capLbs: number,
): Pick<ProgressionSuggestion, 'reEntry' | 'returnRamp'> {
  const capped = <T extends { loadLbs: number }>(read: T): T => ({
    ...read,
    loadLbs: Math.min(read.loadLbs, capLbs),
  });
  return {
    ...(reEntry === undefined ? {} : { reEntry: capped(reEntry) }),
    ...(returnRamp === undefined ? {} : { returnRamp: capped(returnRamp) }),
  };
}

/** A card nobody can read may be a bar's, where one unit's step up would be taken twice. */
function holdUnreadable({ suggestion, loadLbs }: NextLoad): NextLoad {
  const { delta } = suggestion;
  if (delta <= PROGRESSION_HOLD_LBS) return { suggestion, loadLbs };
  const reasoning = `Hold: the setup card cannot be read. ${suggestion.reasoning}`;
  return {
    suggestion: { ...suggestion, delta: PROGRESSION_HOLD_LBS, reasoning },
    loadLbs: loadLbs === null ? null : loadLbs - delta,
  };
}

async function nextLoadLbs(
  store: NextLoadStore,
  basis: NextLoadBasis,
  basisAge: BasisAge | null,
  topLoadLbs: number | undefined,
  delta: number,
): Promise<number | null> {
  if (topLoadLbs !== undefined) return topLoadLbs + delta;
  const { plannedLbs } = basis;
  if (plannedLbs === undefined || !(await isSteady(store, basis, basisAge))) return null;
  return plannedLbs + delta;
}

async function applyReturnRules(
  store: NextLoadStore,
  basis: NextLoadBasis,
  plain: ProgressionSuggestion,
  basisAge: BasisAge | null,
): Promise<{ suggestion: ProgressionSuggestion; onReturn: boolean }> {
  const staleRead = applyStaleBasis(plain, basisAge);
  const returnLoad = await readFreshReturnLoad(store, basis, basisAge);
  const returning = applyReturnLoad(staleRead, returnLoad, basisAge?.topLoadLbs);
  const liftGap = await readFreshLiftGap(store, basis, basisAge);
  const gapped = applyLiftGap(returning, liftGap, basisAge?.topLoadLbs);
  // The plain progression may pass the plan's number; a load on the way back may not.
  const onReturn = gapped !== staleRead || staleRead.reEntry !== undefined;
  if (!onReturn) return { suggestion: gapped, onReturn };
  const capped = capAtPlan(gapped, basis.plannedExercise, basisAge?.topLoadLbs);
  // Today's load was settled by the work before today, so a step this session earned waits.
  const reasoning =
    basisAge?.lastTime.daysAgo === 0
      ? `For the next training day, not another set today. ${capped.reasoning}`
      : capped.reasoning;
  return { suggestion: { ...capped, reasoning }, onReturn };
}

/** The last session was before a break that scales no load from it: over 182 days, or none kept. */
function hasNoReturnLoad({ lastTime, reEntry }: ProgressionSuggestion): boolean {
  return lastTime?.stale === true && reEntry === undefined;
}

/** The session was before a break so long that the lift starts over. */
export function startsOver({ lastTime }: ProgressionSuggestion): boolean {
  return lastTime !== undefined && classifyBreak(lastTime.daysAgo) === 'long';
}

/** No break, window, ramp or gap is in force, so the plan's own number may be stepped from. */
async function isSteady(
  store: NextLoadStore,
  basis: NextLoadBasis,
  basisAge: BasisAge | null,
): Promise<boolean> {
  if (basis.lifter !== undefined) return true;
  if (basisAge === null || basisAge.lastTime.stale) return false;
  if ((await readFreshLiftGap(store, basis, basisAge)) !== null) return false;
  const { exerciseId } = basis.plannedExercise;
  const read = await readReturnState(store, exerciseId, todayLocal(), new Date().toISOString());
  return read.kind === 'none';
}

/**
 * Whether the lift was trained on a later day than `sessionId`. Its next load then comes from that
 * day, so an older session has none to show. Two units log two sessions, so the days are compared.
 */
export async function wasTrainedLater(
  store: Pick<SessionStore, 'getSession' | 'getMostRecentSessionIdForExercise'>,
  exerciseId: string,
  sessionId: string,
  lifter?: string,
): Promise<boolean> {
  const latestId = await store.getMostRecentSessionIdForExercise({
    userId: LOCAL_USER_ID,
    exerciseId,
    ...(lifter === undefined ? {} : { lifter }),
  });
  if (latestId === null || latestId === sessionId) return false;
  const [latest, basis] = [await store.getSession(latestId), await store.getSession(sessionId)];
  if (latest === undefined || basis === undefined) return false;
  return localDate(latest.startedAt) > localDate(basis.startedAt);
}

/**
 * VW-988: the owner's return load for a fresh basis. A stale basis is already the re-entry step
 * down, and a guest's lifts are not read against the owner's training days.
 */
async function readFreshReturnLoad(
  store: NextLoadStore,
  { plannedExercise, lifter }: NextLoadBasis,
  basisAge: BasisAge | null,
): Promise<ReturnLoad | null> {
  if (lifter !== undefined || basisAge === null || basisAge.lastTime.stale) return null;
  return readReturnLoad(
    store,
    plannedExercise.exerciseId,
    todayLocal(),
    new Date().toISOString(),
    loadForOf(basisAge),
  );
}

/** VW-1207: read under the same conditions as the return load, and for the same reasons. */
async function readFreshLiftGap(
  store: NextLoadStore,
  { plannedExercise, lifter }: NextLoadBasis,
  basisAge: BasisAge | null,
): Promise<LiftGapRead | null> {
  if (lifter !== undefined || basisAge === null || basisAge.lastTime.stale) return null;
  const { exerciseId } = plannedExercise;
  return readLiftGap(store, exerciseId, todayLocal(), new Date().toISOString(), {
    loadFor: loadForOf(basisAge),
  });
}

function loadForOf({ lastTime }: BasisAge): LoadFor {
  return lastTime.daysAgo === 0 ? 'next_day' : 'today';
}

interface BasisAge {
  lastTime: LastTime;
  topLoadLbs: number | undefined;
}

/** VW-907: read here, like the tier, so `computeProgressionDelta` stays store-free. */
async function readBasisAge(
  store: Pick<SessionStore, 'getSession'>,
  basisSessionId: string,
  sets: StoredSet[],
): Promise<BasisAge | null> {
  const session = await store.getSession(basisSessionId);
  if (session === undefined) return null;
  const workingSets = selectWorkingSets(sets);
  const instant = trainingDayInstantOf(session, workingSets);
  return {
    lastTime: readLastTime(session.startedAt, instant, todayLocal()),
    topLoadLbs: topLoadOf(workingSets),
  };
}

/**
 * What a return from a break allows on one unit today. `basisSessionId` is the lift's last
 * session before today's, which the load was judged from.
 */
export type ReturnCap = { basisSessionId: string | null } & (
  | { kind: 'none' }
  | { kind: 'load'; loadLbs: number }
  /**
   * The last sessions say not to step up, so the next step is the coach's to judge. A load up to
   * `upToLbs` is no step up, and is not held; absent, nothing may be offered.
   */
  | { kind: 'held'; upToLbs?: number }
  /** A return is in force, and nothing says how heavy it may be. */
  | { kind: 'unknown' }
);

/**
 * The owner's return rules for one planned lift, by the rules `plan.suggest_progression` uses:
 * this lift's own stale basis first, then the window, then the ramp. Only work from before today
 * is judged, or a light set this morning would earn the next step, or the whole plan, by noon.
 * `openSessionIds` are left out too, for a session that runs past midnight. A lift still short of
 * its load from before it was left out is held to one step over its last session (VW-1207).
 */
export async function readReturnCap(
  state: ServerState,
  planned: StoredPlannedExercise,
  openSessionIds: readonly string[],
): Promise<ReturnCap> {
  const { exerciseId } = planned;
  const now = new Date().toISOString();
  const today = localDate(now);
  const startedBefore = localMidnightIso(today);
  const basisSessionId = await state.store.getMostRecentSessionIdForExercise({
    userId: LOCAL_USER_ID,
    exerciseId,
    excludeSessionIds: openSessionIds,
    startedBefore,
  });
  const read = await readReturnState(state.store, exerciseId, today, now);
  if (read.kind === 'no_load') return { kind: 'unknown', basisSessionId };
  if (basisSessionId === null) return { kind: 'none', basisSessionId };
  const sessionSets = scopeSetsToLifter(
    await state.store.getSetsForSession(basisSessionId),
    undefined,
  );
  const sets = scopeSessionSetsToExerciseId(sessionSets, exerciseId).filter(
    (set) => set.startedAt < startedBefore,
  );
  const basisAge = await readBasisAge(state.store, basisSessionId, sets);
  // The gates need a rep band to run at all, and never read which one it is.
  const banded = { ...planned, targetRepsLow: planned.targetRepsLow ?? 1 };
  const { gates } = computeProgressionDelta(banded, sets, basisSessionId);
  const cap = capFrom(read, basisAge, gates);
  if (basisAge === null || basisAge.lastTime.stale) return { ...cap, basisSessionId };
  const history = { startedBefore, excludeSessionIds: openSessionIds };
  const liftGap = await readLiftGap(state.store, exerciseId, today, now, history);
  return { ...lowerCap(cap, liftGap, basisAge.topLoadLbs, gates), basisSessionId };
}

type LoadCap =
  | { kind: 'none' | 'unknown' }
  | { kind: 'load'; loadLbs: number }
  | { kind: 'held'; upToLbs?: number };

function capFrom(
  read: Exclude<ReturnState, { kind: 'no_load' }>,
  basisAge: BasisAge | null,
  gates: ProgressionGates,
): LoadCap {
  if (basisAge === null) return { kind: 'unknown' };
  const { lastTime, topLoadLbs } = basisAge;
  if (lastTime.stale) {
    const reEntry = staleBasisReEntry(lastTime, topLoadLbs);
    return reEntry === null ? { kind: 'unknown' } : { kind: 'load', loadLbs: reEntry.loadLbs };
  }
  if (read.kind === 'none') return { kind: 'none' };
  if (read.kind === 'window') return { kind: 'load', loadLbs: read.reEntry.loadLbs };
  if (topLoadLbs === undefined) return { kind: 'unknown' };
  const { loadLbs, hold } = decideRampLoad(gates, read, topLoadLbs);
  return hold === null ? { kind: 'load', loadLbs } : { kind: 'held' };
}

/** `cap`, or what an open gap on this one lift allows, whichever is less. */
function lowerCap(
  cap: LoadCap,
  liftGap: LiftGapRead | null,
  topLoadLbs: number | undefined,
  gates: ProgressionGates,
): LoadCap {
  if (liftGap === null || cap.kind === 'held' || cap.kind === 'unknown') return cap;
  if (topLoadLbs === undefined) return { kind: 'unknown' };
  const { loadLbs, heldLoad } = decideGapLoad(gates, liftGap, topLoadLbs);
  if (cap.kind === 'load' && cap.loadLbs <= loadLbs) return cap;
  return heldLoad ? { kind: 'held', upToLbs: topLoadLbs } : { kind: 'load', loadLbs };
}

/**
 * A stale basis overrides the delta (owner rule, 2026-09-26): in a short or medium break the
 * delta is the step down to the re-entry load, not a progression off a session that old. With no
 * load to scale (a long break, or a session that recorded none) it holds. Either way no set is
 * added: the medium band is one working set per muscle. The other gates report as read.
 */
function applyStaleBasis(
  suggestion: ProgressionSuggestion,
  basisAge: BasisAge | null,
): ProgressionSuggestion {
  if (basisAge === null) return suggestion;
  const { lastTime, topLoadLbs } = basisAge;
  if (!lastTime.stale) return { ...suggestion, lastTime };
  const reEntry = staleBasisReEntry(lastTime, topLoadLbs);
  const read = gateRead(suggestion);
  const stale = { ...loadOverride(suggestion), lastTime };
  if (reEntry === null || topLoadLbs === undefined) {
    const rest = classifyBreak(lastTime.daysAgo) === 'long' ? LONG_BREAK_NOTE : NO_LOAD_NOTE;
    const reasoning = `Last time was before a break: ${rest} The gates read that session: ${read}`;
    return { ...stale, delta: PROGRESSION_HOLD_LBS, reasoning };
  }
  const percent = Math.round(reEntry.loadFactor * 100);
  return {
    ...stale,
    delta: reEntry.loadLbs - topLoadLbs,
    reasoning:
      `Today is lighter on purpose after a break (${reEntry.band}): step down from ` +
      `${topLoadLbs} lb to ${reEntry.loadLbs} lb, ` +
      `${percent}% of that load rounded down, never under 5 lb (${reEntry.source}), rather ` +
      `than progress off a stale basis. The gates read that session: ${read}`,
    reEntry,
  };
}

const SETS_UNLOCKED_CLAUSE = ', sets unlocked: consider +1 set next session';

/** The gates' own reasoning, without the set unlock a load override never grants. */
function gateRead(suggestion: ProgressionSuggestion): string {
  return suggestion.reasoning.replace(SETS_UNLOCKED_CLAUSE, '');
}

/** A suggestion whose load a re-entry rule sets: no rep change, no set unlocked. */
function loadOverride(suggestion: ProgressionSuggestion): ProgressionSuggestion {
  return {
    ...suggestion,
    repDelta: 0,
    basis: 'fixed',
    gates: { ...suggestion.gates, setsUnlocked: false },
  };
}

/**
 * VW-988, below a stale basis and above the plain progression: inside the return window the load
 * holds at the window load, and after it the ramp's week sets the load.
 */
function applyReturnLoad(
  suggestion: ProgressionSuggestion,
  returnLoad: ReturnLoad | null,
  topLoadLbs: number | undefined,
): ProgressionSuggestion {
  if (returnLoad === null || topLoadLbs === undefined) return suggestion;
  return returnLoad.kind === 'window'
    ? holdAtWindowLoad(suggestion, returnLoad.reEntry, topLoadLbs)
    : climbBack(suggestion, returnLoad, topLoadLbs);
}

function holdAtWindowLoad(
  suggestion: ProgressionSuggestion,
  reEntry: StaleBasisReEntry,
  topLoadLbs: number,
): ProgressionSuggestion {
  const percent = Math.round(reEntry.loadFactor * 100);
  return {
    ...loadOverride(suggestion),
    delta: reEntry.loadLbs - topLoadLbs,
    reasoning:
      `Inside the return window after a break (${reEntry.band}): hold at ${reEntry.loadLbs} lb, ` +
      `${percent}% of the last load before the break rounded down (${reEntry.source}), rather ` +
      `than progress off a light window session. The gates read that session: ${gateRead(suggestion)}`,
    reEntry,
  };
}

interface RampHold {
  readonly reason: string;
  /** VW-993: the return sessions felt unpleasant, so one working set comes off too. */
  readonly dropSet: boolean;
}

/**
 * The one place a ramp week asks whether it may step up: why it may not, or `null`. The basis
 * session's gates are read first, then the return sessions' own ratings (VW-993).
 */
function rampStepHold(
  { technique, effort }: ProgressionGates,
  stepGate: ReturnStepGate,
): RampHold | null {
  const dropSet = stepGate.kind === 'hold' && stepGate.dropSet;
  if (technique === 'unstable') return { reason: 'technique was unstable', dropSet };
  if (effort === 'hard') return { reason: 'effort was near failure', dropSet };
  return stepGate.kind === 'hold' ? { reason: stepGate.reason, dropSet } : null;
}

/**
 * What a ramp week lets the lifter lift after a session at `topLoadLbs`: the week's load, one
 * step at most above that session, and no step up while something holds it. Read `loadLbs` here
 * and never off the ramp, whose own number is only what the calendar says.
 */
function decideRampLoad(
  gates: ProgressionGates,
  { ramp, stepGate }: Extract<ReturnLoad, { kind: 'ramp' }>,
  topLoadLbs: number,
): StepDecision {
  return decideStep(gates, stepGate, cappedRampLoad(ramp, topLoadLbs), topLoadLbs);
}

/** The same decision for a lift left out on its own, whose steps no calendar times (VW-1207). */
function decideGapLoad(
  gates: ProgressionGates,
  { gap, stepGate }: LiftGapRead,
  topLoadLbs: number,
): StepDecision {
  return decideStep(gates, stepGate, nextLiftGapLoad(gap, topLoadLbs), topLoadLbs);
}

interface StepDecision {
  readonly loadLbs: number;
  readonly hold: RampHold | null;
  readonly heldLoad: boolean;
}

function decideStep(
  gates: ProgressionGates,
  stepGate: ReturnStepGate,
  nextLbs: number,
  topLoadLbs: number,
): StepDecision {
  const hold = rampStepHold(gates, stepGate);
  const heldLoad = hold !== null && nextLbs > topLoadLbs;
  return { loadLbs: heldLoad ? topLoadLbs : nextLbs, hold, heldLoad };
}

function climbBack(
  suggestion: ProgressionSuggestion,
  returnLoad: Extract<ReturnLoad, { kind: 'ramp' }>,
  topLoadLbs: number,
): ProgressionSuggestion {
  const { ramp } = returnLoad;
  const brief = briefReturnRamp(ramp);
  const { loadLbs, hold, heldLoad } = decideRampLoad(suggestion.gates, returnLoad, topLoadLbs);
  const dropSet = hold?.dropSet === true;
  const returnRamp: ReturnRampBrief = { ...brief, loadLbs, ...(dropSet ? { setDelta: -1 } : {}) };
  return {
    ...loadOverride(suggestion),
    delta: loadLbs - topLoadLbs,
    reasoning:
      `Climbing back after a break: week ${ramp.week} of ${ramp.weeks}, ` +
      `${rampWeekClause(brief, loadLbs, topLoadLbs, heldLoad ? hold : null)} on the way to ` +
      `${ramp.preBreakLoadLbs} lb in equal weekly steps, one step per session at most, never ` +
      `above it (${brief.source}).${dropSet ? ` Drop one working set: ${hold.reason}.` : ''} ` +
      `The gates read that session: ${gateRead(suggestion)}`,
    returnRamp,
  };
}

/**
 * VW-1207: a lift left out on its own climbs one step per session, in place of the plain
 * progression for as many weeks as that climb takes, and as a cap on it after that. Never above
 * a window or ramp that is also in force.
 */
function applyLiftGap(
  suggestion: ProgressionSuggestion,
  liftGap: LiftGapRead | null,
  topLoadLbs: number | undefined,
): ProgressionSuggestion {
  if (liftGap === null || topLoadLbs === undefined) return suggestion;
  const { loadLbs, hold, heldLoad } = decideGapLoad(suggestion.gates, liftGap, topLoadLbs);
  const onRule = suggestion.reEntry !== undefined || suggestion.returnRamp !== undefined;
  // Past the climb's own weeks this is steady training again, and only a cap on its next step.
  const isCap = onRule || climbWeeksPassed(liftGap.gap, todayLocal());
  if (isCap && topLoadLbs + suggestion.delta <= loadLbs) return suggestion;
  const { targetLbs } = liftGap.gap;
  const goal = targetLbs === undefined ? '' : ` until a session reaches ${targetLbs} lb`;
  const step = heldLoad
    ? `hold at ${topLoadLbs} lb because ${hold?.reason ?? ''}`
    : `${loadLbs} lb, one step above the ${topLoadLbs} lb lifted`;
  return withLoad(
    loadOverride(suggestion),
    loadLbs,
    topLoadLbs,
    `Climbing back on this lift after it was left out: ${step}. One step per session at ` +
      `most${goal}. The gates read that session: ${gateRead(suggestion)}`,
  );
}

/** A load on the way back from a break never passes the plan's own number for one unit. */
function capAtPlan(
  suggestion: ProgressionSuggestion,
  { plannedLoad }: RowWithLoad,
  topLoadLbs: number | undefined,
): ProgressionSuggestion {
  if (plannedLoad?.kind !== 'set' || topLoadLbs === undefined) return suggestion;
  const { perUnitLbs } = plannedLoad;
  if (topLoadLbs + suggestion.delta <= perUnitLbs) return suggestion;
  const reasoning = `No more than the ${perUnitLbs} lb planned. ${suggestion.reasoning}`;
  return withLoad(suggestion, perUnitLbs, topLoadLbs, reasoning);
}

/** `suggestion` at `loadLbs`, in every field that names the load. */
function withLoad(
  suggestion: ProgressionSuggestion,
  loadLbs: number,
  topLoadLbs: number,
  reasoning: string,
): ProgressionSuggestion {
  const { reEntry, returnRamp } = suggestion;
  return {
    ...suggestion,
    delta: loadLbs - topLoadLbs,
    reasoning,
    ...(reEntry === undefined ? {} : { reEntry: { ...reEntry, loadLbs } }),
    ...(returnRamp === undefined ? {} : { returnRamp: { ...returnRamp, loadLbs } }),
  };
}

/** The load clause of a ramp week: the week's load, a held step, or one step of a larger climb. */
function rampWeekClause(
  ramp: ReturnRampBrief,
  loadLbs: number,
  topLoadLbs: number,
  hold: RampHold | null,
): string {
  if (hold !== null) {
    return `hold at ${topLoadLbs} lb rather than step up to ${ramp.loadLbs} lb because ${hold.reason},`;
  }
  if (loadLbs < ramp.loadLbs) {
    return `${loadLbs} lb, one step above the ${topLoadLbs} lb lifted rather than ${ramp.loadLbs} lb,`;
  }
  return `${loadLbs} lb`;
}

const LONG_BREAK_NOTE =
  'hold; no old load is scaled after a break this long, so re-enter through ' +
  "`profile.get_starting_prescription`'s feeler set.";
const NO_LOAD_NOTE = 'hold; that session recorded no load to scale, so nothing is added to it.';

/**
 * Pick the session id whose stored sets the progression heuristic reads from.
 * Caller-supplied `completedSessionId` wins (and must exist); otherwise the
 * most-recent session that recorded the same `exerciseId`. Returns null when
 * no candidate exists so the caller can short-circuit to a hold suggestion.
 */
async function resolveBasisSession(
  state: ServerState,
  input: z.infer<typeof PlanSuggestProgressionInput>,
): Promise<string | null> {
  if (input.completedSessionId !== undefined) {
    const session = await state.store.getSession(input.completedSessionId);
    if (session === undefined) {
      throw new ToolError('NOT_FOUND', `No session with id "${input.completedSessionId}" exists.`);
    }
    return input.completedSessionId;
  }
  // VMCP-01.72b (H1): pick the basis session by each SET's own exerciseId,
  // not `listSessions({ exerciseId })`'s session-row column — that column is
  // last-write-wins once a session can hold several exercises, so it would
  // silently miss a session that trained this exercise earlier and something
  // else more recently.
  //
  // VMCP-01.72b (S5): `getSetsForExercise` hydrates every rep of every
  // matching set — pulling a user's ENTIRE history for the exercise just to
  // read the last element's `sessionId` was the wrong shape (and unbounded).
  // `getMostRecentSessionIdForExercise` answers the actual question — "what
  // session was this exercise last trained in?" — with a single indexed
  // `ORDER BY started_at DESC LIMIT 1`, no reps loaded.
  //
  // VW-169: owner-only unless a lifter is named (the store applies the
  // default), so a guest's set — by definition the most recent one on a
  // shared rig — cannot become the owner's progression basis.
  return state.store.getMostRecentSessionIdForExercise({
    userId: LOCAL_USER_ID,
    exerciseId: input.exerciseId,
    ...(input.lifter !== undefined ? { lifter: input.lifter } : {}),
  });
}

/**
 * Aggregate per-set rep counts against the planned rep band, then map to a
 * single-step delta. Bands without `targetRepsLow` (i.e. plain "do X sets"
 * prescriptions) collapse to a hold — there's no objective basis to bump.
 * Only working sets (session top load) are scored; warmups are excluded.
 *
 * Exported (VW-120) so the dashboard's session-completion screen computes its
 * per-exercise recommendation from THIS function rather than a second copy of
 * the heuristic. The signature is deliberately store-free — planned row + that
 * exercise's sets + the basis session id — so any caller can supply them.
 */
export function computeProgressionDelta(
  planned: StoredPlannedExercise,
  sets: StoredSet[],
  basisSessionId: string,
  context: ProgressionContext = DEFAULT_PROGRESSION_CONTEXT,
): ProgressionSuggestion {
  if (planned.targetRepsLow === undefined) {
    return ungatedSuggestion(
      PROGRESSION_HOLD_LBS,
      'Planned exercise has no rep target; cannot suggest a load delta.',
      basisSessionId,
      context,
    );
  }
  if (sets.length === 0) {
    const { delta, clause } = backOff(context);
    return ungatedSuggestion(
      delta,
      `Prior session has 0 completed sets (target ${planned.targetSets}); ${clause}.`,
      basisSessionId,
      context,
    );
  }

  const workingSets = selectWorkingSets(sets);
  const tally = tallyRepBand(workingSets, planned.targetRepsLow, planned.targetRepsHigh);
  // B07's order is technique, then load/reps, then sets — so technique is read
  // first and every later gate sees its verdict.
  const technique = resolveTechnique(workingSets, context);
  const gates = computeGates(workingSets, tally, context, technique.gate, planned.targetRir);
  const routed = routeSuggestion(tally, gates, context);
  const tolerated = applyDietPhaseTolerance(routed, tally, context);
  return {
    ...enforceTechniqueGate(tolerated.routed, technique),
    basedOnSessionId: basisSessionId,
    gates,
    dietPhaseContext: tolerated.dietPhaseContext,
  };
}

/**
 * VW-277: let the declared diet phase decide whether this session's rep
 * deviation is big enough to act on.
 *
 * SLOPE IS ALWAYS `'flat'` HERE. `suggestProgression` reads ONE basis session,
 * so there is no trend to fit — and rp-s12-trend-slope-overrides-raw-deviation
 * is explicit that a slope you have not measured must not be assumed
 * favourable. `metrics.compute history.trend` is the consumer that passes a
 * real slope.
 *
 * ONLY A DIFFERENCE ACTS. The table runs twice inside `dietPhaseTolerance` —
 * once under the declared phase, once under none — and this function moves the
 * delta only when the two disagree. An undeclared phase, and a maintenance
 * phase (multiplier 1), therefore return the pre-VW-277 suggestion unchanged,
 * reasoning string included.
 */
function applyDietPhaseTolerance(
  routed: RoutedSuggestion,
  tally: RepBandTally,
  context: ProgressionContext,
): { routed: RoutedSuggestion; dietPhaseContext: DietPhaseContext } {
  const state = context.dietPhase ?? UNKNOWN_DIET_PHASE_STATE;
  const verdict = dietPhaseTolerance(state, tally.deviationPct, 'flat');
  if (verdict.context.phase === 'unknown') return { routed, dietPhaseContext: verdict.context };
  const effect = toleranceEffect(verdict);
  if (effect === 'softened' && routed.delta < 0 && verdict.magnitude === 'none') {
    return {
      routed: {
        delta: PROGRESSION_HOLD_LBS,
        repDelta: 0,
        reasoning:
          `${routed.reasoning} That dip is inside the tolerance a ${verdict.context.phase} ` +
          `phase earns (${verdict.rationale}) — hold the load rather than backing off.`,
        basis: 'fixed',
      },
      dietPhaseContext: verdict.context,
    };
  }
  if (verdict.aheadOptions.length > 0) {
    return {
      routed: {
        ...routed,
        reasoning:
          `${routed.reasoning} You are running ahead of plan (${verdict.rationale}); ` +
          `that is a decision, not silence: ${verdict.aheadOptions.join('; ')}.`,
      },
      dietPhaseContext: verdict.context,
    };
  }
  if (effect === 'none') return { routed, dietPhaseContext: verdict.context };
  return {
    routed: { ...routed, reasoning: `${routed.reasoning} ${capitalise(verdict.rationale)}.` },
    dietPhaseContext: verdict.context,
  };
}

function capitalise(clause: string): string {
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

/** A verdict reached before any set could be scored: no gate has an input. */
function ungatedSuggestion(
  delta: number,
  reasoning: string,
  basisSessionId: string,
  context: ProgressionContext,
): ProgressionSuggestion {
  return {
    delta,
    repDelta: 0,
    reasoning,
    basedOnSessionId: basisSessionId,
    gates: { technique: context.technique ?? 'unknown', effort: 'unknown', setsUnlocked: false },
    basis: 'fixed',
    // No set was scored, so there is no deviation for the VW-277 table to
    // judge. The phase is still reported: "checked, nothing to apply it to".
    dietPhaseContext: {
      ...(context.dietPhase ?? UNKNOWN_DIET_PHASE_STATE),
      toleranceApplied: false,
    },
  };
}

interface RepBandTally {
  setsCompleted: number;
  hitHigh: number;
  inBand: number;
  missed: number;
  /** Strict majority of completed sets; ties collapse to a hold. */
  majority: number;
  repsLow: number;
  repsHigh: number;
  bandLabel: string;
  maxLossPct: number;
  /** The load `workingSets` were taken at; undefined for an unweighted exercise. */
  topLoadLbs: number | undefined;
  /**
   * VW-277's deviation axis: the mean per-set distance from the prescribed
   * band, as a percentage of the band edge it missed or beat. Negative is
   * behind the band, positive is past its top, and a set inside the band
   * contributes zero — the band is the plan, so landing in it is no deviation.
   */
  deviationPct: number;
  /** The equipment's smallest jump when every working set was logged (VW-1042). */
  loggedStepLbs: number | undefined;
}

function tallyRepBand(
  workingSets: StoredSet[],
  targetRepsLow: number,
  targetRepsHigh: number | undefined,
): RepBandTally {
  const repsHigh = targetRepsHigh ?? targetRepsLow;
  let hitHigh = 0;
  let inBand = 0;
  let missed = 0;
  for (const set of workingSets) {
    const band = classifyRepsAgainstBand(rowOrLoggedReps(set), targetRepsLow, repsHigh);
    if (band === 'over') hitHigh += 1;
    else if (band === 'in') inBand += 1;
    else missed += 1;
  }
  return {
    setsCompleted: workingSets.length,
    hitHigh,
    inBand,
    missed,
    majority: Math.floor(workingSets.length / 2) + 1,
    repsLow: targetRepsLow,
    repsHigh,
    bandLabel:
      targetRepsLow === repsHigh ? `${targetRepsLow} reps` : `${targetRepsLow}-${repsHigh} reps`,
    maxLossPct: Math.max(0, ...workingSets.map(setVelocityLossPct)),
    topLoadLbs: topLoadOf(workingSets),
    deviationPct: bandDeviationPct(workingSets, targetRepsLow, repsHigh),
    loggedStepLbs: loggedLoadStepLbs(workingSets),
  };
}

/** See {@link RepBandTally.deviationPct}. Empty input is zero deviation, not NaN. */
function bandDeviationPct(workingSets: StoredSet[], repsLow: number, repsHigh: number): number {
  if (workingSets.length === 0) return 0;
  const total = workingSets.reduce((sum, set) => {
    const count = rowOrLoggedReps(set);
    if (count > repsHigh) return sum + (count - repsHigh) / repsHigh;
    if (count < repsLow) return sum + (count - repsLow) / repsLow;
    return sum;
  }, 0);
  return (100 * total) / workingSets.length;
}

/**
 * `selectWorkingSets` already narrowed `workingSets` to the session's top
 * load (or left every weight undefined when none was recorded) — this just
 * reads that load back out for the B23 percent calculation.
 */
function topLoadOf(workingSets: StoredSet[]): number | undefined {
  const loads = workingSets.map((set) => set.weightLbs).filter((w): w is number => w !== undefined);
  return loads.length > 0 ? Math.max(...loads) : undefined;
}

/**
 * B07's three gates. Sets are the last thing to move: they unlock only once
 * load/reps are already producing genuinely hard sets, and never for a
 * beginner, who progresses load and technique instead.
 */
function computeGates(
  workingSets: StoredSet[],
  tally: RepBandTally,
  context: ProgressionContext,
  technique: TechniqueGate,
  targetRir: number | undefined,
): ProgressionGates {
  const effort = judgedByStatedRir(workingSets)
    ? statedRirEffort(workingSets, targetRir)
    : effortGate(workingSets, tally.maxLossPct);
  return {
    technique,
    effort,
    // Technique comes first in B07's order, so an unstable read keeps sets
    // locked whatever the effort gate found. Reporting both "hold the load,
    // technique is unstable" and "consider +1 set" is advice that contradicts
    // itself.
    setsUnlocked:
      technique !== 'unstable' &&
      context.tier !== 'beginner' &&
      effort === 'hard' &&
      tally.hitHigh >= tally.majority,
  };
}

function effortGate(workingSets: StoredSet[], maxLossPct: number): EffortGate {
  if (!workingSets.some(setCarriesVelocity)) return 'unknown';
  if (maxLossPct >= PROGRESSION_VELOCITY_LOSS_HOLD_PCT) return 'hard';
  if (maxLossPct <= PROGRESSION_EASY_LOSS_PCT) return 'easy';
  return 'unknown';
}

type RoutedSuggestion = Pick<ProgressionSuggestion, 'delta' | 'repDelta' | 'reasoning' | 'basis'>;

/** The step down, or a hold when one unit is at its lightest setting already. */
function backOff({ step = PLAIN_STEP }: ProgressionContext): { delta: number; clause: string } {
  if (step.downLbs === 0) {
    return { delta: PROGRESSION_HOLD_LBS, clause: 'already at the lightest setting, so hold' };
  }
  return { delta: -step.downLbs, clause: `back off ${stepText(step.downLbs, step)}` };
}

function routeSuggestion(
  tally: RepBandTally,
  gates: ProgressionGates,
  context: ProgressionContext,
): RoutedSuggestion {
  const { hitHigh, missed, setsCompleted, majority, repsLow, bandLabel } = tally;
  if (hitHigh >= majority) return routeHitHigh(tally, gates, context);
  if (missed >= majority) {
    const { delta, clause } = backOff(context);
    return {
      delta,
      repDelta: 0,
      reasoning: `${missed}/${setsCompleted} sets missed ${repsLow} reps (target ${bandLabel}); ${clause}.`,
      basis: 'fixed',
    };
  }
  return {
    delta: PROGRESSION_HOLD_LBS,
    repDelta: 0,
    reasoning: `${tally.inBand}/${setsCompleted} sets landed in band (target ${bandLabel}); maintain load.`,
    basis: 'fixed',
  };
}

/**
 * The band was topped out. VMCP-02.25 holds first when the sets were already
 * near failure; otherwise B24 routes by range — load below the ceiling, reps
 * at or above it.
 */
function routeHitHigh(
  tally: RepBandTally,
  gates: ProgressionGates,
  context: ProgressionContext,
): RoutedSuggestion {
  const { hitHigh, setsCompleted, repsHigh, bandLabel, maxLossPct } = tally;
  const hit = `${hitHigh}/${setsCompleted} sets hit ${repsHigh}+ reps (target ${bandLabel})`;
  if (maxLossPct >= PROGRESSION_VELOCITY_LOSS_HOLD_PCT) {
    const unlock = gates.setsUnlocked ? SETS_UNLOCKED_CLAUSE : '';
    return {
      delta: PROGRESSION_HOLD_LBS,
      repDelta: 0,
      reasoning:
        `${hit}, but velocity dropped ${Math.round(maxLossPct)}% within a set ` +
        `(>= ${PROGRESSION_VELOCITY_LOSS_HOLD_PCT}% near-failure) — hold the load, don't add${unlock}.`,
      basis: 'fixed',
    };
  }
  if (gates.effort === 'hard') return statedRirHold(hit, gates);
  if (repsHigh < REP_RANGE_LOAD_CEILING) {
    if (tally.loggedStepLbs !== undefined) return loggedStepIncrement(hit, tally.loggedStepLbs);
    return loadIncrement(hit, tally.topLoadLbs, context);
  }
  return {
    delta: PROGRESSION_HOLD_LBS,
    repDelta: 1,
    reasoning: `${hit}; at ${REP_RANGE_LOAD_CEILING}+ reps the rep is the finer dial — hold the load and add 1 rep.`,
    basis: 'fixed',
  };
}

/**
 * Reached only on stated reps in reserve: the velocity gate's hard verdict holds above, so a
 * hard verdict here means a logged set stopped below its reps-in-reserve target (VW-1042).
 */
function statedRirHold(hit: string, gates: ProgressionGates): RoutedSuggestion {
  const unlock = gates.setsUnlocked ? SETS_UNLOCKED_CLAUSE : '';
  return {
    delta: PROGRESSION_HOLD_LBS,
    repDelta: 0,
    reasoning: `${hit}, but a set stopped below its reps-in-reserve target; hold the load${unlock}.`,
    basis: 'fixed',
  };
}

/** Logged sets go up by the smallest jump the equipment allows, never the cable step. */
function loggedStepIncrement(hit: string, stepLbs: number): RoutedSuggestion {
  return {
    delta: stepLbs,
    repDelta: 0,
    reasoning: `${hit}; add ${stepLbs} lb, the smallest jump the equipment allows.`,
    basis: 'fixed',
  };
}

/**
 * B23: percent-of-load when a percent is cited, else the fixed step. Reads
 * the percent from `context.incrementPercent`, falling back to the
 * production constant when the caller's context didn't set the field at all
 * (same `?? `-on-omission pattern as `context.technique` below). Falls back
 * to fixed when the exercise carries no recorded load (a Damper/Band/
 * Isokinetic set) — there is no `topLoadLbs` to take a percent of.
 */
function loadIncrement(
  hit: string,
  topLoadLbs: number | undefined,
  context: ProgressionContext,
): RoutedSuggestion {
  const percent = context.incrementPercent ?? PROGRESSION_INCREMENT_PERCENT;
  if (percent === null || topLoadLbs === undefined) {
    const step = context.step ?? PLAIN_STEP;
    return {
      delta: step.upLbs,
      repDelta: 0,
      reasoning: `${hit}; add ${stepText(step.upLbs, step)}.`,
      basis: 'fixed',
    };
  }
  const delta = computePercentIncrement(topLoadLbs, percent);
  return {
    delta,
    repDelta: 0,
    reasoning: `${hit}; add ${percent}% of ${topLoadLbs} lb = ${delta} lb.`,
    basis: 'percent',
  };
}

/**
 * The technique gate plus the words behind it. A hold the caller cannot
 * explain is the failure mode that makes a coach stop trusting the tool, so an
 * 'unstable' verdict always carries the reading that produced it.
 */
interface TechniqueReading {
  gate: TechniqueGate;
  /** The cited ROM finding behind an 'unstable' gate; null for every other verdict. */
  finding: string | null;
}

/**
 * A caller that states a technique verdict wins — it knows things the reps
 * don't. Otherwise read it off the sets themselves (VMCP-06.07 / B09).
 */
function resolveTechnique(workingSets: StoredSet[], context: ProgressionContext): TechniqueReading {
  if (context.technique !== undefined) return { gate: context.technique, finding: null };
  return techniqueFromRomIntegrity(workingSets);
}

/**
 * B09's technique input, read from the same `readRomIntegrity` entry point
 * `metrics.compute quality.rom` reads, over the working sets the progression
 * basis already selected. One implementation, so the gate and the readout
 * cannot disagree.
 *
 * ONLY WHAT THAT READOUT ALREADY CITES COUNTS. A set is unstable when its ROM
 * decay is `shrinking` or its rep-to-rep variance is `erratic` — the two
 * verdicts workout-analytics' own published schemes name as a problem. No
 * decay percentage or variance ceiling is restated here, and the middle
 * `variable` band is not promoted into a problem it was never cut to mean.
 *
 * WORST SET WINS, the same way the effort gate takes the worst velocity loss:
 * one set of shrinking reps is the signal, not the average of the session.
 *
 * A set whose verdicts are both null could not be judged — too few eligible
 * reps, or no measurable ROM. When no working set could be judged the gate is
 * 'unknown', which never blocks: this change lets the gate say "technique
 * degraded", never "technique unproven, therefore hold".
 */
function techniqueFromRomIntegrity(workingSets: StoredSet[]): TechniqueReading {
  const readings = workingSets.map(romFindingForSet);
  const unstable = readings.find((reading) => reading.finding !== null);
  if (unstable !== undefined) return { gate: 'unstable', finding: unstable.finding };
  if (readings.some((reading) => reading.judged)) return { gate: 'stable', finding: null };
  return { gate: 'unknown', finding: null };
}

/** One set's ROM integrity, reduced to "was it judged" and "what was wrong". */
function romFindingForSet(set: StoredSet): { judged: boolean; finding: string | null } {
  const rom = readRomIntegrity(normalisePositionsToMetres(normaliseVelocityToMps(set)).reps);
  const judged = rom.decay.verdict !== null || rom.variance.verdict !== null;
  if (rom.decay.verdict === 'shrinking') {
    return {
      judged,
      finding: `range of motion shrank across the set's own reps (${rom.decay.citation})`,
    };
  }
  if (rom.variance.verdict === 'erratic') {
    return {
      judged,
      finding: `rep-to-rep range of motion was erratic (${rom.variance.citation})`,
    };
  }
  return { judged, finding: null };
}

/** B07 gate 1: nothing moves while technique is unstable. */
function enforceTechniqueGate(
  routed: RoutedSuggestion,
  technique: TechniqueReading,
): RoutedSuggestion {
  if (technique.gate !== 'unstable') return routed;
  if (routed.delta <= 0 && routed.repDelta <= 0) return routed;
  const because = technique.finding === null ? '' : `: ${technique.finding}`;
  return {
    delta: Math.min(routed.delta, PROGRESSION_HOLD_LBS),
    repDelta: 0,
    reasoning:
      `${routed.reasoning} Technique is unstable${because} — ` +
      'hold load and reps until it stabilises.',
    basis: 'fixed',
  };
}

/**
 * Resolve the active session id by scanning ALL bound slots — not just
 * `primary`. A single-device setup has one slot (`primary`); a bilateral setup
 * binds `left` + `right` with no `primary`, so the old primary-only lookup
 * (VMCP-02.36, Bug #14) threw on the missing `primary` slot and surfaced a
 * false `NO_ACTIVE_SESSION`.
 *
 * Returns null when no slot has an active session (callers surface a clean
 * `NO_ACTIVE_SESSION`). A bilateral pair sharing one session id collapses to a
 * single value and resolves cleanly. When slots carry DISTINCT active sessions
 * (independent bilateral sessions) the choice is genuinely ambiguous, so we
 * throw `AMBIGUOUS_SESSION` directing the caller to pass an explicit
 * `sessionId` — the existing disambiguator on `plan.complete_workout`.
 */
function resolveActiveSessionId(state: ServerState): string | null {
  const sessionIds = new Set<string>();
  for (const slot of state.slots.values()) {
    const id = slot.live.session?.sessionId;
    if (id !== undefined) sessionIds.add(id);
  }
  if (sessionIds.size === 0) return null;
  if (sessionIds.size === 1) {
    const [only] = sessionIds;
    return only;
  }
  throw new ToolError(
    'AMBIGUOUS_SESSION',
    `Multiple active sessions across slots (${sessionIds.size}). ` +
      'Pass an explicit sessionId to plan.complete_workout to disambiguate.',
  );
}

/**
 * Walk a program's blocks/weeks/templates to find a planned exercise by the
 * caller-supplied exerciseId. Returns the first match — block-periodization
 * plans typically prescribe the same exercise across multiple weeks, but for
 * progression purposes we only need ONE planned row to read targets from.
 */
async function findPlannedExerciseInProgram(
  state: ServerState,
  programId: string,
  exerciseId: string,
): Promise<StoredPlannedExercise | undefined> {
  const blocks = await state.store.getTrainingBlocksForProgram(programId);
  for (const block of blocks) {
    const weeks = await state.store.getTrainingWeeksForBlock(block.id);
    for (const week of weeks) {
      const templates = await state.store.getWorkoutTemplatesForWeek(week.id);
      for (const template of templates) {
        const planned = await state.store.getPlannedExercisesForTemplate(template.id);
        const match = planned.find((p) => p.exerciseId === exerciseId);
        if (match !== undefined) return match;
      }
    }
  }
  return undefined;
}

/**
 * Locate a planned exercise by id without scanning every program. The store
 * has no direct `getPlannedExercise(id)` method (kept narrow in W3 — only
 * list-by-template was needed), so we walk every non-archived program. v1
 * acceptable cost; if call volume rises a direct getter is the right fix.
 */
async function findPlannedExerciseById(
  state: ServerState,
  plannedExerciseId: string,
): Promise<StoredPlannedExercise | undefined> {
  const programs = await state.store.listTrainingPrograms({ includeArchived: true });
  for (const program of programs) {
    const blocks = await state.store.getTrainingBlocksForProgram(program.id);
    for (const block of blocks) {
      const weeks = await state.store.getTrainingWeeksForBlock(block.id);
      for (const week of weeks) {
        const templates = await state.store.getWorkoutTemplatesForWeek(week.id);
        for (const template of templates) {
          const planned = await state.store.getPlannedExercisesForTemplate(template.id);
          const match = planned.find((p) => p.id === plannedExerciseId);
          if (match !== undefined) return match;
        }
      }
    }
  }
  return undefined;
}

/**
 * The training intent the attached plan prescribes for `exerciseId` in this
 * session (VW-266), or undefined when nothing states one.
 *
 * Both assignment shapes are read: a session bound to ONE planned exercise,
 * and a session bound to a whole workout template whose planned exercises are
 * searched for the one the session is currently on.
 *
 * The exercise must MATCH. An intent read off a different exercise in the same
 * workout would be a stop threshold borrowed from another lift, which is worse
 * than having none — a session with no match returns undefined and the caller
 * asks for an explicit one.
 */
export async function planTrainingIntentFor(
  state: ServerState,
  sessionId: string,
  exerciseId: string | undefined,
): Promise<TrainingIntent | undefined> {
  if (exerciseId === undefined) return undefined;
  for (const assignment of await state.store.getAssignmentsForSession(sessionId)) {
    const planned = await plannedExercisesForAssignment(state, assignment);
    const match = planned.find((p) => p.exerciseId === exerciseId);
    if (match?.trainingIntent !== undefined) return match.trainingIntent;
  }
  return undefined;
}

/** The planned exercises one assignment points at: exactly one, or a template's. */
async function plannedExercisesForAssignment(
  state: ServerState,
  assignment: StoredProgramAssignment,
): Promise<StoredPlannedExercise[]> {
  if (assignment.plannedExerciseId !== undefined) {
    const one = await state.store.getPlannedExercise(assignment.plannedExerciseId);
    return one === undefined ? [] : [one];
  }
  if (assignment.workoutTemplateId !== undefined) {
    return state.store.getPlannedExercisesForTemplate(assignment.workoutTemplateId);
  }
  return [];
}
