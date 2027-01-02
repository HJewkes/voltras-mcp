// Reads back what the lifter said about gear, movements to avoid and attachments (VW-1300).
//
// An answer this build cannot read counts as not asked, and the question comes up again. Guessing
// would be worse: a dropped movement would be drafted, and a broken gear answer would look like none.

import { AttachmentsInput, AvoidInput, SavedGearInput } from '../schemas/coach.js';
import type { Gear } from '../coaching/types.js';
import type { StoredTrainingProfile } from '../store/types.js';

interface DraftAnswerColumns {
  readonly gear_json: string | null;
  readonly avoid_json: string | null;
  readonly attachments_json: string | null;
}

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

function read<T>(json: string | null, parser: Parser<T>): T | undefined {
  if (json === null) return undefined;
  try {
    const result = parser.safeParse(JSON.parse(json));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export function readDraftAnswers(
  row: DraftAnswerColumns,
): Pick<StoredTrainingProfile, 'gear' | 'avoid' | 'attachments'> {
  // The schema lets a bar through only with two units.
  const gear = read(row.gear_json, SavedGearInput) as Gear | undefined;
  const avoid = read(row.avoid_json, AvoidInput);
  const attachments = read(row.attachments_json, AttachmentsInput);
  return {
    ...(gear === undefined ? {} : { gear }),
    ...(avoid === undefined ? {} : { avoid }),
    ...(attachments === undefined ? {} : { attachments }),
  } as Pick<StoredTrainingProfile, 'gear' | 'avoid' | 'attachments'>;
}
