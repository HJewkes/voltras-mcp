// What a lift may start at on a given day, from what was really lifted (VW-1300).
//
// The return rules come first: inside a window or a climb back their load is the most allowed, and
// after a long break no old load is used at all. Then a lift left out on its own. Only then does
// the last block's load count, or what was lifted last. With none of these there is no number: the
// lifter finds the weight in steps.
//
// A block may be drafted ahead, so a break still open today is taken to end on the day it starts.

import { UNIT_LADDER, type UnitLadder } from '../analytics/bar-target.js';
import { feelerStart } from '../analytics/feeler-ramp.js';
import { climbWeeksPassed, nextLiftGapLoad, openLiftGap } from '../analytics/lift-gap.js';
import {
  RE_ENTRY_RULES,
  cappedRampLoad,
  classifyBreak,
  daysBetween,
  lastClosedBreak,
  returnRampWeeks,
  scaleReEntryLoad,
  selectReturnRamp,
  type BreakBand,
  type ReEntryRule,
} from '../analytics/re-entry.js';
import { barLiftKind } from '../exercises/bar-lift.js';
import { isLoggedLift } from '../exercises/logged-lift.js';
import { addDays } from '../plan/block-calendar.js';
import { clearanceBlock } from '../profile/return-clearance.js';
import { COACH_NUMBERS } from './numbers.js';
import { COACH_CATALOG } from './pick-lifts.js';
import type {
  BlockDraftInput,
  KnownLoad,
  LiftHistory,
  LiftSession,
  LoadScale,
  LoadSource,
  ScaledLbs,
  StartingLoad,
} from './types.js';

export type LoadInput = Pick<
  BlockDraftInput,
  | 'today'
  | 'startsOn'
  | 'tier'
  | 'gear'
  | 'clearance'
  | 'returning'
  | 'trainingDays'
  | 'lifts'
  | 'carry'
>;

// --- scales ---

export const unitsIn = (scale: LoadScale): number => (scale === 'bar_total' ? 2 : 1);

/** What a load in this scale can be set to. A shared bar's total moves by both units at once. */
export function ladderFor(scale: LoadScale): UnitLadder {
  const units = unitsIn(scale);
  const { stepLbs, minLbs, maxLbs } = UNIT_LADDER;
  return { stepLbs: stepLbs * units, minLbs: minLbs * units, maxLbs: maxLbs * units };
}

/** Rounded down to what can be set. A free weight has no settings, only whole pounds. */
export function setDown(lbs: number, scale: LoadScale): number {
  const { stepLbs, minLbs, maxLbs } = ladderFor(scale);
  const stepped = Math.floor(lbs / stepLbs) * stepLbs;
  if (scale === 'free_weight') return Math.max(stepLbs, stepped);
  return Math.min(maxLbs, Math.max(minLbs, stepped));
}

export function scaleOf(exerciseId: string, { lifts, gear }: LoadInput): LoadScale {
  if (barLiftKind(exerciseId) !== null) return 'bar_total';
  if (isLoggedLift(COACH_CATALOG.find(({ id }) => id === exerciseId))) return 'free_weight';
  const units = lifts.find((lift) => lift.exerciseId === exerciseId)?.units;
  return units === 'shared_bar' && gear?.bar === true ? 'bar_total' : 'each_unit';
}

// --- what was lifted ---

export type LoadedSession = LiftSession & { readonly top: ScaledLbs };

/** Sessions with a load in the lift's own scale. A number in another scale is not comparable. */
export function loadedSessions(
  history: LiftHistory | undefined,
  scale: LoadScale,
): LoadedSession[] {
  return (history?.sessions ?? []).filter(
    (session): session is LoadedSession => session.top?.scale === scale,
  );
}

/** The sessions since the lift was last left out for long enough to count as a break. */
function sinceLastGap(sessions: readonly LoadedSession[]): readonly LoadedSession[] {
  const closed = lastClosedBreak(sessions.map(({ on }) => on));
  return closed === null ? sessions : sessions.filter(({ on }) => on >= closed.endsOn);
}

/** Where the lifter is on a lift: see `startingLoadLookbackDays`. Never from before a break. */
function referenceOf(sessions: readonly LoadedSession[]): LoadedSession | undefined {
  const last = sessions.at(-1);
  if (last === undefined) return undefined;
  const recent = sinceLastGap(sessions).filter(
    ({ on }) => daysBetween(on, last.on) <= COACH_NUMBERS.startingLoadLookbackDays.value,
  );
  return recent.reduce((best, next) => (next.top.lbs >= best.top.lbs ? next : best), last);
}

// --- a return from a break ---

export interface ReturnPeriod {
  readonly band: Exclude<BreakBand, 'none'>;
  readonly gapDays: number;
  /** The last training day before the break, and the first after it. */
  readonly lastBefore: string;
  readonly firstBack: string;
  readonly windowEndsOn: string;
  /** The last day of the climb back. A long break has no climb, so this is the window's end. */
  readonly endsOn: string;
  readonly rule: ReEntryRule;
}

/** The soonest the block can really begin: a block taken up late begins today, not on its Monday. */
const firstDayOf = ({ startsOn, today }: LoadInput): string =>
  startsOn > today ? startsOn : today;

interface Break {
  readonly gapDays: number;
  readonly endsOn: string;
  /** Known for a break still open. Otherwise it is the gap's length before its end. */
  readonly lastBefore?: string;
}

/** The break this block starts out of: still open, closed by training, or only declared. */
function latestBreak(input: LoadInput): Break | null {
  const { trainingDays, startsOn, returning } = input;
  const last = trainingDays.at(-1);
  const open = last === undefined ? 0 : daysBetween(last, firstDayOf(input));
  if (last !== undefined && classifyBreak(open) !== 'none') {
    return { gapDays: open, endsOn: startsOn, lastBefore: last };
  }
  const closed = lastClosedBreak(trainingDays);
  if (closed !== null) return closed;
  const declared = returning?.gapDays ?? null;
  return declared === null ? null : { gapDays: declared, endsOn: trainingDays[0] ?? startsOn };
}

/** The return still running on `date`, its window or its climb back, or `null`. */
export function returnOn(input: LoadInput, date: string): ReturnPeriod | null {
  const found = latestBreak(input);
  const band = found === null ? 'none' : classifyBreak(found.gapDays);
  if (found === null || band === 'none') return null;
  const { gapDays, endsOn: firstBack } = found;
  const rule = RE_ENTRY_RULES[band].value;
  const windowEndsOn = addDays(firstBack, rule.weeks * 7 - 1);
  const climbDays = rule.loadFactor === null ? 0 : returnRampWeeks(gapDays) * 7;
  const endsOn = addDays(windowEndsOn, climbDays);
  if (date < firstBack || date > endsOn) return null;
  const lastBefore = found.lastBefore ?? addDays(firstBack, -gapDays);
  return { band, gapDays, lastBefore, firstBack, windowEndsOn, endsOn, rule };
}

interface Allowed {
  /** `null`: no old load may be used. */
  readonly lbs: number | null;
  readonly from: LoadedSession;
  readonly rule: LoadSource['rule'];
}

/** The climb's own step for the week of `date`, never over one step above what was lifted. */
function climbLoad(
  { gapDays, firstBack }: ReturnPeriod,
  before: LoadedSession,
  liftedLbs: number,
  date: string,
): number {
  const trainingDays = [addDays(firstBack, -gapDays)];
  for (let day = firstBack; day <= date; day = addDays(day, 7)) trainingDays.push(day);
  const ramp = selectReturnRamp({ trainingDays, today: date, preBreakLoadLbs: before.top.lbs });
  return ramp === null ? before.top.lbs : cappedRampLoad(ramp, liftedLbs);
}

/** What the return allows a lift on `date`, or `undefined` when the lift was not in the break. */
function returnAllows(
  input: LoadInput,
  sessions: readonly LoadedSession[],
  date: string,
): Allowed | undefined {
  const back = returnOn(input, date);
  if (back === null) return undefined;
  const before = referenceOf(sessions.filter(({ on }) => on <= back.lastBefore));
  if (before === undefined) return undefined;
  const since = referenceOf(sessions.filter(({ on }) => on >= back.firstBack));
  const { loadFactor } = back.rule;
  if (loadFactor === null) {
    return { lbs: since?.top.lbs ?? null, from: since ?? before, rule: 'last_working_sets' };
  }
  const windowLbs = scaleReEntryLoad(before.top.lbs, loadFactor);
  if (date <= back.windowEndsOn) return { lbs: windowLbs, from: before, rule: 'return_window' };
  const lbs = climbLoad(back, before, since?.top.lbs ?? windowLbs, date);
  return { lbs, from: since ?? before, rule: 'climb_back' };
}

/** What a lift left out on its own may open at, or `undefined` when it was not left out. */
function gapAllows(sessions: readonly LoadedSession[], opensOn: string): Allowed | undefined {
  const from = referenceOf(sessions);
  if (from === undefined) return undefined;
  const band = classifyBreak(daysBetween(sessions.at(-1)!.on, opensOn));
  if (band !== 'none') {
    const { loadFactor } = RE_ENTRY_RULES[band].value;
    const lbs = loadFactor === null ? null : scaleReEntryLoad(from.top.lbs, loadFactor);
    return { lbs, from, rule: 'lift_gap' };
  }
  const gap = openLiftGap(sessions.map(({ on, top }) => ({ day: on, topLoadLbs: top.lbs })));
  if (gap === null || climbWeeksPassed(gap, opensOn)) return undefined;
  return { lbs: nextLiftGapLoad(gap, from.top.lbs), from, rule: 'lift_gap' };
}

/** The most a return lets a lift go to on `date`; `undefined` when no return holds it. */
export function returnLimitOn(
  input: LoadInput,
  exerciseId: string,
  date: string,
): number | null | undefined {
  const history = input.lifts.find((lift) => lift.exerciseId === exerciseId);
  return returnAllows(input, loadedSessions(history, scaleOf(exerciseId, input)), date)?.lbs;
}

// --- the load ---

export function findIt(scale: LoadScale): StartingLoad {
  return {
    kind: 'find_it',
    // A free weight has no lightest setting to name.
    start: scale === 'free_weight' ? null : feelerStart(null, ladderFor(scale)),
    topSetRir: COACH_NUMBERS.findItTopSetRir.value,
  };
}

function knownLoad({ from, rule }: Allowed, lbs: number): KnownLoad {
  const { scale } = from.top;
  const source: LoadSource = { rule, on: from.on, liftedLbs: from.top.lbs };
  // Dumbbells come in halves, so a weight that was lifted stays as it was.
  const settable = scale === 'free_weight' ? lbs : setDown(lbs, scale);
  return { kind: 'known', lbs: settable, scale, from: source };
}

/** What a lift opens the block at, when it is first done on `date`. */
export function startingLoad(input: LoadInput, exerciseId: string, date: string): StartingLoad {
  if (clearanceBlock(input.clearance) !== null) return { kind: 'held', why: 'not_cleared' };
  const history = input.lifts.find((lift) => lift.exerciseId === exerciseId);
  if (history?.units === 'unreadable') return { kind: 'held', why: 'setup_unreadable' };
  const scale = scaleOf(exerciseId, input);
  const sessions = loadedSessions(history, scale);
  const allowed = returnAllows(input, sessions, date) ?? gapAllows(sessions, firstDayOf(input));
  if (allowed !== undefined) {
    const { lbs } = allowed;
    const isTooLight = lbs !== null && scale !== 'free_weight' && lbs < ladderFor(scale).minLbs;
    return lbs === null || isTooLight ? findIt(scale) : knownLoad(allowed, lbs);
  }
  const carried = input.carry?.lifts.find((lift) => lift.exerciseId === exerciseId)?.load;
  if (carried !== undefined) return carried;
  const from = referenceOf(sessions);
  if (from === undefined) return findIt(scale);
  return knownLoad({ lbs: null, from, rule: 'last_working_sets' }, from.top.lbs);
}
