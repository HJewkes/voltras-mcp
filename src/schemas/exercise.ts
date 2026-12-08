// Input schemas for `exercise.*` tools.
//
// `exercise.search` wraps `searchExercises(query)` from the analytics
// catalog; `exercise.get` wraps `getExerciseById(id)`. Both return only the
// catalog's public `Exercise` fields (per spec R22).
//
// `exercise.confirm_setup` is the odd one out: it writes, and it writes the
// one thing the ROM clustering cannot derive — what a physical setup actually
// IS (VW-119).

import { z } from 'zod';
import { IdSchema } from './common.js';

/**
 * Input for `exercise.search` — non-empty free-text query. `equipment` picks the
 * side of the catalog: the device's lifts by default, or the free-weight and
 * machine lifts with `free_weight` (VW-1040).
 */
export const ExerciseSearchInput = z.object({
  query: z.string().min(1),
  equipment: z.enum(['cable', 'free_weight']).default('cable'),
});

/** Input for `exercise.get` — catalog id. */
export const ExerciseGetInput = z.object({
  id: IdSchema,
});

/**
 * The declared setup card (VW-275): anchor landmark, rack mount hole, the
 * device's Settings > Cable length value, and resistance mode. All optional
 * except `anchor` — a caller may know the mode but not the mount hole, and a
 * partial card is still worth recording rather than forcing an all-or-nothing
 * answer. `units` (VW-1054) is how many Voltra units the exercise uses, and
 * `unitSlot` which one when it is one. `coupling` (VW-1097) is how two units
 * are joined, so it is refused with one unit.
 */
const SetupCardInput = z
  .object({
    anchor: z.enum(['low', 'mid', 'chest', 'high']),
    mountHole: z.number().int().positive().optional(),
    cableLengthSetting: z.union([z.string().min(1), z.number()]).optional(),
    mode: z.string().min(1).optional(),
    units: z.union([z.literal(1), z.literal(2)]).optional(),
    unitSlot: z.enum(['left', 'right']).optional(),
    coupling: z.enum(['rigid', 'independent']).optional(),
  })
  .strict()
  .refine((card) => (card.units === 1) === (card.unitSlot !== undefined), {
    message: 'unitSlot names the one unit: give it with units 1, and only then',
    path: ['unitSlot'],
  })
  .refine((card) => card.units !== 1 || card.coupling === undefined, {
    message: 'coupling says how two units are joined: leave it out with units 1',
    path: ['coupling'],
  });

/**
 * Input for `exercise.confirm_setup`. `setupId` is a generated clustering id,
 * so it can only come from a `baselines.recalc { inferSetups: true }` response;
 * `label` is the human's own words for the setup and is stored verbatim.
 * `card` is optional and, when given, is stored verbatim too — same rule as
 * `label`, nothing here is inferred from the clustering.
 */
export const ExerciseConfirmSetupInput = z
  .object({
    setupId: z.string().min(1),
    label: z.string().min(1).max(120),
    card: SetupCardInput.optional(),
  })
  .strict();

/**
 * Input for `exercise.mark_new_chapter` (VW-361). `startedAt` defaults to now
 * and may be in the past — a lifter naming the week the reform began is the
 * ordinary case, not a correction. `reason` is their own words and is stored
 * verbatim.
 */
export const ExerciseMarkNewChapterInput = z
  .object({
    exerciseId: IdSchema,
    startedAt: z.string().datetime().optional(),
    reason: z.string().min(1).max(500).optional(),
  })
  .strict();

/** Input for `exercise.retire_chapter` — the `chapterId` a mark call returned. */
export const ExerciseRetireChapterInput = z
  .object({
    chapterId: z.string().min(1),
  })
  .strict();
