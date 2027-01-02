// Input schemas for the `plan.*` block-periodization CRUD tools.
//
// All schemas are `.strict()` so unknown keys reject as INVALID_INPUT — the
// store rows are mostly opaque to the model, and silently dropping a typo'd
// field would be hard to debug. `id` is optional everywhere; the handler
// generates a UUID when omitted, accepts the caller's value when supplied.
//
// The tree is: program -> block -> week -> workout-template -> planned
// exercise. Each create-tool requires the parent id; the corresponding
// list-tool fetches every child of a parent (ordered by `orderIndex` for
// blocks/weeks/templates/exercises; by `created_at DESC` for programs at
// the store layer).

import { z } from 'zod';
import { IdSchema, SlotIdSchema } from './common.js';
import { LifterLabel } from './session.js';
import { TrainingIntent } from './set.js';
import { PLAN_GOAL_KINDS, PLANNED_WEIGHT_SCALES, TARGET_LOAD_BASES } from '../store/types.js';

/** A local calendar date, 'YYYY-MM-DD'. The Monday rule is checked by the handler, which can name the Monday meant. */
const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected a date as YYYY-MM-DD');

// --- programs ---

export const PlanProgramCreateInput = z
  .object({
    id: IdSchema.optional(),
    name: z.string().min(1),
    description: z.string().optional(),
  })
  .strict();

export const PlanProgramListInput = z
  .object({
    includeArchived: z.boolean().optional(),
  })
  .strict();

export const PlanProgramGetInput = z
  .object({
    id: IdSchema,
  })
  .strict();

export const PlanProgramArchiveInput = z
  .object({
    id: IdSchema,
  })
  .strict();

// --- blocks ---

export const PlanBlockCreateInput = z
  .object({
    id: IdSchema.optional(),
    programId: IdSchema,
    orderIndex: z.number().int().min(0),
    name: z.string().min(1),
    focus: z.string().optional(),
    weeksCount: z.number().int().min(1),
    notes: z.string().optional(),
    // VW-474: dates the block from a local Monday, appending its first schedule row.
    startsOn: LocalDate.optional(),
    // 1-based plan weeks to flag as deload; only with `scaffoldWeeks`.
    deloadWeeks: z.array(z.number().int().min(1)).optional(),
    scaffoldWeeks: z.boolean().optional(),
    reason: z.string().min(1).optional(),
  })
  .strict();

export const PlanBlockUpdateInput = z
  .object({
    blockId: IdSchema,
    name: z.string().min(1).optional(),
    focus: z.string().optional(),
    notes: z.string().optional(),
    weeksCount: z.number().int().min(1).optional(),
    reason: z.string().min(1).optional(),
  })
  .strict();

export const PlanBlockScheduleInput = z
  .object({
    blockId: IdSchema,
    // `null` un-dates an upcoming block and keeps the dates it had in its history.
    startsOn: LocalDate.nullable(),
    reason: z.string().min(1).optional(),
    cascade: z.enum(['none', 'later_blocks']).optional(),
  })
  .strict();

export const PlanBlockScheduleHistoryInput = z
  .object({
    blockId: IdSchema,
  })
  .strict();

export const PlanBlockCalendarInput = z
  .object({
    blockId: IdSchema,
  })
  .strict();

export const PlanBlockListForProgramInput = z
  .object({
    programId: IdSchema,
  })
  .strict();

// --- weeks ---

export const PlanWeekCreateInput = z
  .object({
    id: IdSchema.optional(),
    blockId: IdSchema,
    orderIndex: z.number().int().min(0),
    name: z.string().optional(),
    // PRESCRIBED phase for this week (e.g. "deload", "accumulation") — free text, no enum:
    // a fixed set would be a new claim about training this ticket does not make.
    phaseType: z.string().optional(),
    isDeload: z.boolean().optional(),
    // Mesocycle week index, distinct from `orderIndex` (position within the block).
    weekIndex: z.number().int().min(0).optional(),
  })
  .strict();

export const PlanWeekUpdateInput = z
  .object({
    weekId: IdSchema,
    isDeload: z.boolean().optional(),
    name: z.string().min(1).optional(),
    phaseType: z.string().optional(),
  })
  .strict();

export const PlanWeekSkipInput = z
  .object({
    blockId: IdSchema,
    // The calendar week as `plan.block.calendar` numbers it, counting from 1.
    week: z.number().int().min(1),
    reason: z.string().min(1).optional(),
    // Omitted means the lifter did not choose: the calendar holds, recorded as the coach's default.
    mode: z.enum(['hold', 'extend']).optional(),
  })
  .strict();

export const PlanWeekListForBlockInput = z
  .object({
    blockId: IdSchema,
  })
  .strict();

// --- workout templates ---

export const PlanTemplateCreateInput = z
  .object({
    id: IdSchema.optional(),
    weekId: IdSchema,
    dayLabel: z.string().optional(),
    name: z.string().min(1),
    notes: z.string().optional(),
    orderIndex: z.number().int().min(0),
  })
  .strict();

export const PlanTemplateGetInput = z
  .object({
    id: IdSchema,
  })
  .strict();

export const PlanTemplateListForWeekInput = z
  .object({
    weekId: IdSchema,
  })
  .strict();

// --- planned exercises ---

/**
 * Coach-set tempo override (VW-46), seconds per phase, each >= 0. Canonical order
 * at every MCP/store boundary is `[ecc, pauseBottom, con, pauseTop]` (matching
 * `@voltras/workout-analytics`' `getSetTempoSeconds`) — a NAMED object, never a
 * bare tuple, so a caller cannot silently transpose it.
 */
export const PlanExerciseTargetTempoInput = z
  .object({
    ecc: z.number().min(0),
    pauseBottom: z.number().min(0),
    con: z.number().min(0),
    pauseTop: z.number().min(0),
  })
  .strict();

export const PlanExerciseCreateInput = z
  .object({
    id: IdSchema.optional(),
    workoutTemplateId: IdSchema,
    exerciseId: IdSchema,
    orderIndex: z.number().int().min(0),
    targetSets: z.number().int().min(1),
    targetRepsLow: z.number().int().min(1).optional(),
    targetRepsHigh: z.number().int().min(1).optional(),
    /** On a shared bar, both cables together without the bar's own weight (VW-1176). */
    targetWeightLbs: z
      .number()
      .min(0)
      .describe("Shared bar: both cables together. Any other cable lift: one unit's setting.")
      .optional(),
    targetLoadBasis: z
      .enum(TARGET_LOAD_BASES)
      .describe('Two dumbbells only: what targetWeightLbs counts. Ask; omit if not said.')
      .optional(),
    targetRpe: z.number().min(0).max(10).optional(),
    /** Reps in reserve each working set should stop at (VW-1042). */
    targetRir: z.number().min(0).max(10).optional(),
    restSec: z.number().int().min(0).optional(),
    notes: z.string().optional(),
    targetTempo: PlanExerciseTargetTempoInput.optional(),
    /**
     * Why this exercise is programmed (VW-266): `strength`, `hypertrophy` or
     * `power`. A set trained against this planned exercise takes its
     * velocity-loss stop threshold from here when `set.start` states none.
     *
     * Omit it when the goal is genuinely not decided. Nothing infers an intent
     * from rep range or load — a guess here becomes a stop cue at the wrong rep.
     */
    trainingIntent: TrainingIntent.optional(),
    /**
     * What the row states as its goal (VW-448 amendment). Omit it to take the default: a
     * loss target gives `velocity_loss`, else a rep range gives `rep_range` (an RPE on the
     * same row is its effort cap), else an RPE gives `target_rpe`, else no goal.
     */
    goalKind: z.enum(PLAN_GOAL_KINDS).optional(),
    /** The velocity-loss goal, percent. Only with `goalKind: 'velocity_loss'`. */
    targetVelocityLossPct: z.number().min(1).max(95).optional(),
    /**
     * Whether the system learns this row's rest (VW-445). Default on. Off makes `restSec`
     * a fixed rest, so off without a `restSec` is refused.
     */
    restLearning: z.boolean().optional(),
  })
  .strict();

export const PlanExerciseConfirmLoadInput = z
  .object({
    exerciseId: IdSchema,
    answer: z
      .enum(PLANNED_WEIGHT_SCALES)
      .describe("What the lifter said the numbers count. Omit to list the lift's unmarked rows.")
      .optional(),
    rows: z
      .array(z.object({ plannedExerciseId: IdSchema, targetWeightLbs: z.number().min(0) }).strict())
      .describe('Each row the answer covers, with the weight the lifter was told.')
      .optional(),
    skip: z
      .array(IdSchema)
      .describe('Unmarked rows the answer does not cover. They stay unmarked.')
      .optional(),
  })
  .strict();

export const PlanExerciseListForTemplateInput = z
  .object({
    workoutTemplateId: IdSchema,
  })
  .strict();

// --- progression / session-link tools ---

/**
 * Walk a program's tree and return the first un-completed workout template.
 * `programId` is optional — when omitted the handler picks the most-recent
 * non-archived program from the store. Response carries `blockBoundary`
 * (VMCP-06.06 / B48): `null` unless the returned template is the first of a
 * new block, in which case it reports the finished block, the new block, the
 * goal on file, and an advisory realignment prompt — the goal is never
 * written by this tool.
 */
export const PlanCurrentBlockInput = z.object({}).strict();

export const PlanBlockPlanningBriefInput = z
  .object({
    // The block the sitting plans; defaults to the next one after the plan in force.
    forBlockId: IdSchema.optional(),
  })
  .strict();

export const PlanNextWorkoutInput = z
  .object({
    programId: IdSchema.optional(),
  })
  .strict();

// `plan.respond_deload_advisory` (VW-594) — the lifter's answer to the advised
// ladder rung on `plan.next_workout`'s `deloadAdvisory`.
//
// ACCEPT OR DECLINE THE ADVISED RUNG, NOTHING ELSE. A lighter response is a
// decline plus the lifter's own plan edit, and neither answer edits the plan.
export const PlanRespondDeloadAdvisoryInput = z
  .object({
    response: z.enum(['accepted', 'declined']),
  })
  .strict();

/**
 * Mark a workout template as completed by writing a ProgramAssignment row
 * linking the given session to the template. `sessionId` is optional — when
 * omitted the handler uses the active session on the primary slot. Response
 * carries `blockBoundary` (VMCP-06.06 / B48): `null` unless the completed
 * template is the last template of the last week in its block, in which case
 * it reports the finished block, the next block (or `null` if none), the
 * goal on file, and an advisory realignment prompt — the goal is never
 * written by this tool.
 */
export const PlanCompleteWorkoutInput = z
  .object({
    workoutTemplateId: IdSchema,
    sessionId: IdSchema.optional(),
  })
  .strict();

/**
 * Bind a session to a planned exercise OR a workout template (XOR — supplying
 * both or neither rejects as INVALID_INPUT). The caller picks which level of
 * the plan tree the session belongs to: a single set against a planned
 * exercise, or a whole workout against a template.
 */
export const PlanAttachToSessionInput = z
  .object({
    sessionId: IdSchema,
    plannedExerciseId: IdSchema.optional(),
    workoutTemplateId: IdSchema.optional(),
  })
  .strict()
  .refine(
    (v) =>
      (v.plannedExerciseId !== undefined && v.workoutTemplateId === undefined) ||
      (v.plannedExerciseId === undefined && v.workoutTemplateId !== undefined),
    {
      message: 'Provide exactly one of plannedExerciseId or workoutTemplateId.',
    },
  );

/**
 * Suggest a next-session weight delta for a planned exercise based on the
 * most-recent completed session. `programId` is optional (defaults to the
 * most-recent non-archived program); `completedSessionId` is optional
 * (defaults to the most-recent session for the given exercise).
 */
export const PlanSuggestProgressionInput = z
  .object({
    programId: IdSchema.optional(),
    exerciseId: IdSchema,
    completedSessionId: IdSchema.optional(),
    /**
     * Whose sets the delta is computed from (VW-169). Omitted means the
     * owner's, so a guest working in on the same exercise never becomes the
     * basis for the owner's next load.
     */
    lifter: LifterLabel.optional(),
  })
  .strict();

/**
 * Input for `plan.warmup_ramp` (VMCP-06.08 / B25) — a READ that proposes a
 * warm-up ramp for one exercise at one working load. It writes nothing and
 * never starts a set.
 *
 * `slot` picks whose active session decides whether the muscle is already
 * warm; omitted, any slot holding a session counts.
 *
 * `feeler` is the light test set the lifter has just done (VW-1056). In a
 * return window, or for a lift with no logged load, the ramp scales from it.
 *
 * The load is `plannedExerciseId` or `workingWeightLbs`, never both (VW-1176).
 * On a shared bar a bare number must say in `workingWeightIs` what it counts.
 */
export const PlanWarmupRampInput = z
  .object({
    exerciseId: IdSchema,
    /** The planned row to warm up for; the server works out one unit's setting. */
    plannedExerciseId: IdSchema.optional(),
    /** The load the working sets will be performed at. */
    workingWeightLbs: z.number().positive().optional(),
    workingWeightIs: z.enum(['each_unit', 'bar_total']).optional(),
    slot: SlotIdSchema,
    feeler: z
      .object({
        weightLbs: z.number().positive(),
        reps: z.number().int().min(1).max(12),
        /** Reps the lifter says were left in reserve. */
        rir: z.number().int().min(0).max(10),
      })
      .strict()
      .optional(),
  })
  .strict();
export type WarmupRampInput = z.infer<typeof PlanWarmupRampInput>;
