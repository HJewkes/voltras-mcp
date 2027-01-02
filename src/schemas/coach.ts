// Input schemas for the coaching-rule tools (VW-1300).
//
// Gear and movements to avoid are inputs to each draft until the profile stores them (slice 15).
// Both are optional here so that "not asked" can be said: the rules then ask rather than assume.

import { z } from 'zod';

import { MOVEMENTS } from '../coaching/types.js';
import { COMMITMENT_WEEKDAYS } from './accountability.js';
import { IdSchema } from './common.js';

const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected a date as YYYY-MM-DD');

const FreeWeights = z.array(z.enum(['barbell', 'safety_squat_bar', 'dumbbell', 'machine']));

/** One unit with a shared bar cannot be written: the bar needs two. */
const GearInput = z.union([
  z
    .object({ units: z.literal(2), bar: z.boolean(), freeWeights: FreeWeights.default([]) })
    .strict(),
  z
    .object({
      units: z.union([z.literal(0), z.literal(1)]),
      bar: z.literal(false).default(false),
      freeWeights: FreeWeights.default([]),
    })
    .strict(),
]);

export const PlanBlockDraftInput = z
  .object({
    goal: z.enum(['hypertrophy', 'strength']),
    startsOn: LocalDate,
    endsBy: LocalDate.optional(),
    daysWanted: z.number().int().min(1).max(7).optional(),
    weekdays: z.array(z.enum(COMMITMENT_WEEKDAYS)).min(1).optional(),
    sessionMinutes: z.number().int().min(10).max(240).optional(),
    gear: GearInput.optional(),
    avoid: z.array(z.enum(MOVEMENTS)).optional(),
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
