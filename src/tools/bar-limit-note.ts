// The load-limit refusal on a bar two units share (VW-1112, the follow-up the two-unit plan
// asked of VW-1052).
//
// The limit is checked on each unit's own setting, as before; nothing here changes what is
// checked or refused. On a bar the lifter holds both cables and the bar, so a refusal also says
// what both units at the limit come to on the bar, and says the bar weight is not measured
// rather than guessing it.

import { estimateFromCables } from '../analytics/bar-load.js';
import { approxBarFigure, barSourceNote, unknownBarText } from '../analytics/bar-load-text.js';
import { log } from '../logger.js';
import type { ServerState } from '../state/server-state.js';
import { UserFacingError } from '../user-facing-error.js';
import { sharedBarFor, type SharedBar } from './bar-load-read.js';

/** The sentence a refusal on a bar ends with. */
export function barLimitNote(limitLbs: number, bar: SharedBar): string {
  const estimate = estimateFromCables(2 * limitLbs, bar.rig);
  const onBar =
    estimate.kind === 'estimate'
      ? `${approxBarFigure(estimate)} lb on the bar${barSourceNote(estimate)}`
      : `${2 * limitLbs} lb of cable plus the bar (${unknownBarText(
          estimate.kind === 'unknown' ? estimate.reason : 'no_rig',
        )})`;
  return (
    ` The limit is per unit. These units share one bar, so both at ${limitLbs} lb each ` +
    `is ${onBar}.`
  );
}

/** The limit in force and the code its refusals carry, as the caller that checks it knows them. */
export interface LoadLimitRefusal {
  readonly limitLbs: number | undefined;
  readonly code: string;
}

function isRefusal(err: unknown, code: string): err is UserFacingError & { code: string } {
  return err instanceof UserFacingError && (err as { code?: unknown }).code === code;
}

/**
 * `err` with the bar sentence added when it is a load-limit refusal on a shared bar; any other
 * error, or a failed bar read, comes back unchanged.
 */
export async function withBarLimitNote(
  state: ServerState,
  err: unknown,
  slotIds: readonly string[],
  refusal: LoadLimitRefusal,
): Promise<unknown> {
  const limit = refusal.limitLbs;
  if (!isRefusal(err, refusal.code) || limit === undefined) return err;
  let bar: SharedBar | undefined;
  try {
    bar = await sharedBarFor(state, slotIds);
  } catch (readErr) {
    log.warn('load limit: the bar could not be read; the refusal keeps its own words', readErr);
    return err;
  }
  if (bar === undefined) return err;
  const noted = new UserFacingError(err.message + barLimitNote(limit, bar)) as UserFacingError & {
    code: string;
  };
  noted.code = err.code;
  return noted;
}

/** Run `work`; a load-limit refusal it throws on a shared bar gains the bar sentence. */
export async function refusingWithBarNote<T>(
  state: ServerState,
  slotIds: readonly string[],
  refusal: LoadLimitRefusal,
  work: () => T | Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (err) {
    throw await withBarLimitNote(state, err, slotIds, refusal);
  }
}
