// Why a planned row has its load, as the row keeps it (VW-1298): a code and its data, never the
// sentence. `src/coaching/load-reasons.ts` has every code, and turns one back into its sentence.

import { z } from 'zod';

import { LOAD_RULES } from '../coaching/types.js';

export const KeptReason = z.object({
  code: z.string().min(1),
  data: z.record(z.string(), z.unknown()).optional(),
  /** The sets behind a load that was worked out from sets. */
  from: z
    .object({
      rule: z.enum(LOAD_RULES),
      on: z.string().regex(/^\d{4}-\d\d-\d\d$/),
      liftedLbs: z.number().positive(),
    })
    .optional(),
});
export type KeptReason = z.infer<typeof KeptReason>;

/** Undefined when nobody wrote one down, or it cannot be read: not known, and never a guess. */
export function keptReasonFromJson(json: string | null): KeptReason | undefined {
  if (json === null) return undefined;
  try {
    return KeptReason.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}
