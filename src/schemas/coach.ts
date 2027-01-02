// Input schemas for the coaching-rule tools (VW-1300).
//
// The profile saves gear, movements to avoid and attachments. A draft may give its own gear and
// movements. Every answer is optional, so that "not asked" can be said: the rules then ask.

import { z } from 'zod';

import { ATTACHMENTS, MOVEMENTS } from '../coaching/types.js';
import { TITAN_MUSCLE_GROUPS } from '../exercises/muscle-map.js';
import { COMMITMENT_WEEKDAYS } from './accountability.js';
import { IdSchema } from './common.js';

const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected a date as YYYY-MM-DD');

const FREE_WEIGHTS = ['barbell', 'safety_squat_bar', 'dumbbell', 'machine'] as const;
const BAR_NEEDS_TWO = 'a shared bar needs two units';

/** An answer to keep. Nothing is filled in: a part left out would be stored as "has none". */
export const SavedGearInput = z
  .object({
    units: z.number().int().min(0).max(2),
    bar: z.boolean(),
    freeWeights: z.array(z.enum(FREE_WEIGHTS)),
  })
  .strict()
  .refine(({ units, bar }) => !bar || units === 2, BAR_NEEDS_TWO);

export const AvoidInput = z.array(z.enum(MOVEMENTS));

export const AttachmentsInput = z
  .object(
    Object.fromEntries(ATTACHMENTS.map((name) => [name, z.boolean().optional()])) as Record<
      (typeof ATTACHMENTS)[number],
      z.ZodOptional<z.ZodBoolean>
    >,
  )
  .strict();

const GearInput = z
  .object({
    units: z.number().int().min(0).max(2),
    bar: z.boolean().default(false),
    freeWeights: z.array(z.enum(FREE_WEIGHTS)).default([]),
  })
  .strict()
  .refine(({ units, bar }) => !bar || units === 2, BAR_NEEDS_TWO);

export const PlanBlockDraftInput = z
  .object({
    goal: z.enum(['hypertrophy', 'strength']),
    startsOn: LocalDate,
    endsBy: LocalDate.optional(),
    daysWanted: z.number().int().min(1).max(7).optional(),
    weekdays: z.array(z.enum(COMMITMENT_WEEKDAYS)).min(1).optional(),
    sessionMinutes: z.number().int().min(10).max(240).optional(),
    gear: GearInput.optional(),
    avoid: AvoidInput.optional(),
  })
  .strict();

export const PlanBlockAnswerDraftInput = z
  .object({
    draftId: IdSchema,
    answer: z.enum(['accepted', 'declined']),
    programId: IdSchema.optional(),
    name: z.string().min(1).optional(),
  })
  .strict();

const ReportInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('joint'),
      on: LocalDate.optional(),
      exerciseId: IdSchema,
      sharp: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.enum(['dislike', 'swap_request']),
      on: LocalDate.optional(),
      exerciseId: IdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('recovery'),
      on: LocalDate.optional(),
      muscle: z.enum(TITAN_MUSCLE_GROUPS),
      value: z.enum(['recovered_early', 'recovered_on_time', 'still_sore']),
    })
    .strict(),
]);

export const PlanWeekReviewInput = z
  .object({
    gear: GearInput.optional(),
    avoid: z.array(z.enum(MOVEMENTS)).optional(),
    sessionMinutes: z.number().int().min(10).max(240).optional(),
    weekdays: z.array(z.enum(COMMITMENT_WEEKDAYS)).min(1).optional(),
    reports: z.array(ReportInput).optional(),
  })
  .strict();

export const PlanBlockRollOverInput = PlanWeekReviewInput.extend({
  blockId: IdSchema.optional(),
  goal: z.enum(['hypertrophy', 'strength']).optional(),
  startsOn: LocalDate.optional(),
  lightBlock: z.boolean().optional(),
  daysWanted: z.number().int().min(1).max(7).optional(),
  changePriority: z
    .object({ ref: z.string().min(1), to: z.string().min(1) })
    .strict()
    .optional(),
}).strict();

export const PlanWeekAnswerChangeInput = z
  .object({
    key: z.string().min(1),
    basedOn: z.string().min(1),
    answer: z.enum(['accepted', 'declined']),
  })
  .strict();
