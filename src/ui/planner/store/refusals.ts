// Why an answer was not saved (VW-1298). Where a coaching rule refuses, its own words are passed on.

import { reasonOf } from '../../../coaching/week-context.js';
import type { Reason } from '../../../coaching/types.js';
import { UserFacingError } from '../../../user-facing-error.js';

/** Thrown inside an answer's transaction, so that nothing the answer wrote stays. */
export class Refusal extends Error {
  constructor(readonly why: Reason) {
    super(why.text);
    this.name = 'Refusal';
  }
}

export const refuse = (code: string, text: string): Refusal => new Refusal(reasonOf(code, text));

export const GONE = reasonOf('not_in_plan', 'That is no longer in your plan.');
export const MOVED_ON = reasonOf('plan_moved_on', 'Your plan has changed since. Look at it again.');
export const AVOID_FIRST = reasonOf(
  'avoid_not_asked',
  'Say first if there is a movement to leave out.',
);
export const NO_DRAFT = reasonOf('no_draft', 'There is no block to use yet.');
export const NO_REVIEW = reasonOf('no_review', 'There is no review to answer.');

/** The coach tools' own codes, for a refusal made here that means the same. */
export const ALREADY_ANSWERED = reasonOf(
  'ADVISORY_ALREADY_ANSWERED',
  'This block is already in your program.',
);
export const NOT_OFFERED = reasonOf('OFFER_NOT_MADE', 'That is not one of the offers now.');
export const ALREADY_FIRST = reasonOf('ALREADY_FIRST', 'That is already first.');
export const OUT_OF_DATE = reasonOf('DRAFT_OUT_OF_DATE', MOVED_ON.text);

/** The coach tools word these two for an agent that can draft again. The lifter taps instead. */
const FOR_THE_LIFTER: Readonly<Record<string, Reason>> = {
  DRAFT_OUT_OF_DATE: OUT_OF_DATE,
  AVOID_NOT_ASKED: AVOID_FIRST,
};

/** The reason in an error that was thrown on purpose. `null`: something broke. */
export function reasonIn(error: unknown): Reason | null {
  if (error instanceof Refusal) return error.why;
  if (!(error instanceof UserFacingError)) return null;
  const { code } = error as { code?: unknown };
  const named = typeof code === 'string' ? code : 'refused';
  return FOR_THE_LIFTER[named] ?? reasonOf(named, error.message);
}
