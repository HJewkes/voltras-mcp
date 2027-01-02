// The block that just ended, as the rollover reads it (VW-1300): its hard weeks, what was lifted in
// each, and which weeks say nothing because they were light on purpose or came after a break.

import {
  RE_ENTRY_RULES,
  classifyBreak,
  lastClosedBreak,
  returnRampWeeks,
} from '../analytics/re-entry.js';
import { addDays } from '../plan/block-calendar.js';
import { loadedSessions, returnOn, scaleOf, type LoadedSession } from './starting-load.js';
import type {
  BlockDraftInput,
  LifterReport,
  PlannedLift,
  PlannedWeek,
  RolloverInput,
} from './types.js';
import { wasEased } from './week-context.js';

export interface EndedBlock {
  readonly input: RolloverInput;
  /** The next block without anything carried into it. */
  readonly base: BlockDraftInput;
  /** Hard weeks that have begun, oldest first. */
  readonly hardWeeks: readonly PlannedWeek[];
  /** Those neither eased nor held down by a return from a break that began before the block. */
  readonly ordinaryWeeks: readonly PlannedWeek[];
  /** A break or its climb back touched this block, or is still running when the next one starts. */
  readonly hadBreak: boolean;
  readonly reports: readonly LifterReport[];
  /** Few sets on purpose, so neither its sets nor its length say how the next should be. */
  readonly wasLight: boolean;
}

/** The last day of the climb back from the latest closed break, and the break's own end. */
function latestReturn({ trainingDays }: RolloverInput) {
  const closed = lastClosedBreak(trainingDays);
  const band = closed === null ? 'none' : classifyBreak(closed.gapDays);
  if (closed === null || band === 'none') return null;
  const { weeks, loadFactor } = RE_ENTRY_RULES[band].value;
  const climbWeeks = loadFactor === null ? 0 : returnRampWeeks(closed.gapDays);
  return { firstBack: closed.endsOn, endsOn: addDays(closed.endsOn, (weeks + climbWeeks) * 7 - 1) };
}

function baseOf(input: RolloverInput): BlockDraftInput {
  const {
    plan,
    nextStartsOn: startsOn,
    chosen,
    blockId: _blockId,
    done: _done,
    reports: _reports,
    goals: _goals,
    answered: _answered,
    ...rest
  } = input;
  return {
    ...rest,
    priorities: prioritiesNext(input),
    startsOn,
    daysWanted: chosen?.days ?? daysAWeek(plan),
  };
}

/** The one that was first is kept up, and the new one starts its count of blocks. */
function prioritiesNext({ priorities, chosen }: RolloverInput): RolloverInput['priorities'] {
  const change = chosen?.priority;
  if (change === undefined) return priorities;
  const { ref, to } = change;
  const others = priorities
    .filter((one) => one.kind !== 'muscle' || one.ref !== to)
    .map((one) => (one.ref === ref ? { ...one, level: 'maintain' as const } : one));
  return [...others, { kind: 'muscle', ref: to, level: 'specialize', blocksHeld: 0 }];
}

const daysAWeek = (plan: readonly PlannedWeek[]): number =>
  Math.max(1, ...plan.map(({ days }) => days.filter(({ lifts }) => lifts.length > 0).length));

export function readEndedBlock(input: RolloverInput): EndedBlock {
  const { plan, today, reports } = input;
  const base = baseOf(input);
  const weeks = [...plan].sort((a, b) => a.index - b.index);
  const startsOn = weeks[0]?.startsOn ?? today;
  const hardWeeks = weeks.filter((week) => !week.easy && week.startsOn <= today);
  const back = latestReturn(input);
  const startedBack = back !== null && back.firstBack <= addDays(startsOn, 6);
  const ordinaryWeeks = hardWeeks
    .filter((week) => !startedBack || week.startsOn > back.endsOn)
    .filter((week) => !wasEased(input, week.startsOn));
  return {
    input,
    base,
    hardWeeks,
    ordinaryWeeks,
    hadBreak: (back !== null && back.endsOn >= startsOn) || returnOn(base, base.startsOn) !== null,
    wasLight: input.pastBlocks.some(({ blockId, light }) => blockId === input.blockId && light),
    reports: reports.filter(({ on }) => on >= startsOn),
  };
}

// --- one lift in the block ---

export const rowsOf = ({ days }: PlannedWeek, exerciseId: string): PlannedLift[] =>
  days.flatMap(({ lifts }) => lifts.filter((lift) => lift.exerciseId === exerciseId));

/** The day a lift was heaviest in a week, or `undefined` when it was not done with a load. */
export function topInWeek(
  { base }: EndedBlock,
  exerciseId: string,
  { startsOn }: PlannedWeek,
): LoadedSession | undefined {
  const history = base.lifts.find((lift) => lift.exerciseId === exerciseId);
  return loadedSessions(history, scaleOf(exerciseId, base))
    .filter(({ on, sets }) => on >= startsOn && on < addDays(startsOn, 7) && sets.length > 0)
    .reduce<LoadedSession | undefined>(
      (best, next) => (best === undefined || next.top.lbs >= best.top.lbs ? next : best),
      undefined,
    );
}
