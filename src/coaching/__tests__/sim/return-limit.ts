// What the return rules allow on a date, worked out from the training days. The checks use this
// rather than the rules' own answer, so a rule that overlooks a break is caught.

import { climbWeeksPassed, nextLiftGapLoad, openLiftGap } from '../../../analytics/lift-gap.js';
import {
  BREAK_BAND_MAX_DAYS,
  RE_ENTRY_RULES,
  cappedRampLoad,
  classifyBreak,
  daysBetween,
  lastClosedBreak,
  returnRampWeeks,
  scaleReEntryLoad,
  selectReturnRamp,
  type BreakBand,
  type ReturnRamp,
} from '../../../analytics/re-entry.js';
import { addDays } from '../../../plan/block-calendar.js';
import type { CoachInput } from '../../types.js';
import { referenceSession, sessionsOf, type LoadedSession } from './observed.js';

export interface Break {
  readonly band: Exclude<BreakBand, 'none'>;
  readonly lastBefore: string;
  readonly firstBack: string;
  readonly windowEndsOn: string;
  /** The last day of the climb back; the window's own end after a long break. */
  readonly endsOn: string;
}

/** A block may be drafted ahead, and then an open break ends on the day it starts. */
type ReturnInput = CoachInput & { readonly startsOn?: string };

/** The break still being returned from on `date`, or `null`. */
export function breakOn(input: ReturnInput, date: string): Break | null {
  const last = input.trainingDays.at(-1);
  if (last === undefined) return null;
  const firstBack = input.startsOn ?? input.today;
  const openDays = daysBetween(last, firstBack);
  const closed =
    openDays > BREAK_BAND_MAX_DAYS.none.value
      ? { gapDays: openDays, endsOn: firstBack }
      : lastClosedBreak(input.trainingDays);
  const found = closed === null ? null : describeBreak(closed.gapDays, closed.endsOn);
  return found !== null && date >= found.firstBack && date <= found.endsOn ? found : null;
}

function describeBreak(gapDays: number, firstBack: string): Break | null {
  const band = classifyBreak(gapDays);
  if (band === 'none') return null;
  const windowEndsOn = addDays(firstBack, RE_ENTRY_RULES[band].value.weeks * 7 - 1);
  const climbDays = band === 'long' ? 0 : returnRampWeeks(gapDays) * 7;
  return {
    band,
    lastBefore: addDays(firstBack, -gapDays),
    firstBack,
    windowEndsOn,
    endsOn: addDays(windowEndsOn, climbDays),
  };
}

/** What a return limit is worked out from: one lift, and the break it is coming back from. */
export interface LiftReturn {
  readonly found: Break;
  /** The lift's load from before the break. */
  readonly beforeLbs: number;
  /** Where the lift has got to since, or `undefined` before its first session back. */
  readonly sinceLbs: number | undefined;
}

/** The lift's return on `date`, or `null` with no break, or none that this lift was there for. */
export function liftReturn(
  input: ReturnInput,
  exerciseId: string,
  date: string,
): LiftReturn | null {
  const found = breakOn(input, date);
  if (found === null) return null;
  const sessions = sessionsOf(input.lifts, exerciseId);
  const before = referenceSession(sessions.filter(({ on }) => on <= found.lastBefore));
  if (before === undefined) return null;
  const since = referenceSession(sessions.filter(({ on }) => on >= found.firstBack));
  return { found, beforeLbs: before.top.lbs, sinceLbs: since?.top.lbs };
}

/**
 * The most the return rules allow on `date`; `null` when no load from before may be scaled. In the
 * climb that is the week's own step, and never more than one step over what was really lifted.
 */
export function returnLimit(
  { found, beforeLbs, sinceLbs }: LiftReturn,
  date: string,
): number | null {
  const factor = RE_ENTRY_RULES[found.band].value.loadFactor;
  if (factor === null) return null;
  const windowLbs = scaleReEntryLoad(beforeLbs, factor);
  if (date <= found.windowEndsOn) return windowLbs;
  const ramp = climbOn(found, beforeLbs, date);
  return ramp === null ? beforeLbs : cappedRampLoad(ramp, sinceLbs ?? windowLbs);
}

/** The existing climb-back rule, asked about a date as if every week until then was trained. */
function climbOn(found: Break, preBreakLoadLbs: number, date: string): ReturnRamp | null {
  const trainingDays = [found.lastBefore];
  for (let day = found.firstBack; day <= date; day = addDays(day, 7)) trainingDays.push(day);
  return selectReturnRamp({ trainingDays, today: date, preBreakLoadLbs });
}

/** The most a lift left out on its own may open at; `undefined` when no such gap is open. */
export function liftGapLimit(
  sessions: readonly LoadedSession[],
  today: string,
): number | null | undefined {
  const last = sessions.at(-1);
  const reference = referenceSession(sessions);
  if (last === undefined || reference === undefined) return undefined;
  const band = classifyBreak(daysBetween(last.on, today));
  if (band !== 'none') {
    const factor = RE_ENTRY_RULES[band].value.loadFactor;
    return factor === null ? null : scaleReEntryLoad(reference.top.lbs, factor);
  }
  const gap = openLiftGap(sessions.map(({ on, top }) => ({ day: on, topLoadLbs: top.lbs })));
  if (gap === null || climbWeeksPassed(gap, today)) return undefined;
  const since = referenceSession(sessions.filter(({ on }) => on >= gap.endsOn));
  return since === undefined ? undefined : nextLiftGapLoad(gap, since.top.lbs);
}
