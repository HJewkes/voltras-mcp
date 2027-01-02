// Rolls an ended block into the next one (VW-1300): what became of each goal and lift, what to put
// to the lifter, and the next block, drafted by the same rule as any other.
//
// A goal nothing measured, a goal with too few sessions and a day nobody trained are not failures,
// and nothing here treats them as one.
//
// An offer changes nothing until the lifter says yes: the caller then asks again with it in `chosen`.

import { chooseLifts, type LiftChoices } from './roll-over-lifts.js';
import { openingLoad, setsToOpen } from './roll-over-loads.js';
import { draftBlock } from './draft-block.js';
import { readEndedBlock, rowsOf, topInWeek, type EndedBlock } from './ended-block.js';
import { COACH_NUMBERS } from './numbers.js';
import { steadyBlocks } from './split.js';
import { startingLoad } from './starting-load.js';
import type {
  BlockDraftInput,
  CarryOver,
  GoalVerdict,
  Reason,
  RolloverInput,
  RolloverOffer,
  RolloverResult,
} from './types.js';
import { plain, reasonOf } from './week-context.js';
import { missedDays } from './week-days.js';
import { nameOf } from './pick-lifts.js';

/** A priority is a muscle or a lift. */
const priorityName = (ref: string): string => plain(nameOf(ref));

// --- goals ---

const VERDICT_TEXTS: Readonly<Record<GoalVerdict, string>> = {
  met: 'You met this goal.',
  missed: 'You did not reach this goal.',
  too_little_data: 'Not enough sessions yet to judge this goal. That is not a miss.',
  not_measurable: 'Nothing measures this goal, so it cannot be judged. That is not a miss.',
};

const verdictReason = (verdict: GoalVerdict): Reason =>
  reasonOf(`goal_${verdict}`, VERDICT_TEXTS[verdict]);

// --- attendance ---

/** The days whose turn has come. A day outside the plan makes up for none of them. */
function attendanceOf({ plan, done, today }: RolloverInput): RolloverResult['attendance'] {
  const started = new Set(done.map(({ dayId }) => dayId));
  const days = plan.flatMap((week) => week.days).filter(({ lifts }) => lifts.length > 0);
  const trained = days.filter(({ dayId }) => started.has(dayId)).length;
  const missed = plan.flatMap((week) => missedDays(week, done, today)).length;
  return { planned: trained + missed, done: trained };
}

const wentOften = ({ planned, done }: RolloverResult['attendance']): boolean =>
  planned > 0 && done >= planned * COACH_NUMBERS.attendanceForSameDays.value;

// --- offers ---

function lightBlockOffer({ input, hadBreak }: EndedBlock): RolloverOffer[] {
  const needed = COACH_NUMBERS.hardBlocksBeforeLightBlock.value;
  const lastLight = input.pastBlocks.map(({ light }) => light).lastIndexOf(true);
  const hard = input.pastBlocks
    .slice(lastLight + 1)
    .filter(({ hardWeeks }) => hardWeeks > 0).length;
  const isTaken = input.chosen?.lightBlock === true;
  if (input.tier === 'beginner' || hadBreak || isTaken || hard < needed) return [];
  const weeks = COACH_NUMBERS.lightBlockWeeks.value;
  const text = `You have trained ${hard} hard blocks in a row. A light block of ${weeks} weeks can help you recover before the next one.`;
  const numbers = ['hardBlocksBeforeLightBlock', 'lightBlockWeeks'] as const;
  return [{ kind: 'light_block', weeks, reason: reasonOf('offer_light_block', text, numbers) }];
}

function priorityOffers({ priorities }: BlockDraftInput): RolloverOffer[] {
  return priorities
    .filter(
      ({ level, blocksHeld }) =>
        level === 'specialize' && blocksHeld >= COACH_NUMBERS.blocksBeforePriorityChange.value,
    )
    .map(({ ref, blocksHeld }) => {
      const text = `You have put ${priorityName(ref)} first for ${blocksHeld} blocks. Keep it, or pick something else to put first.`;
      const numbers = ['blocksBeforePriorityChange'] as const;
      const reason = reasonOf('offer_priority', text, numbers);
      return { kind: 'change_priority', ref, held: blocksHeld, reason };
    });
}

function priorityChangeOf({ chosen }: RolloverInput): RolloverResult['priorityChange'] {
  if (chosen?.priority === undefined) return null;
  const { ref: from, to } = chosen.priority;
  const text = `Accepting this draft also puts ${plain(to)} first in place of ${priorityName(from)}.`;
  return { from, to, reason: reasonOf('priority_changes', text) };
}

function dayOffers(
  { input, base, hadBreak }: EndedBlock,
  attendance: RolloverResult['attendance'],
): RolloverOffer[] {
  const from = base.daysWanted ?? 1;
  const { daysReliable = from, pastBlocks, chosen } = input;
  // A break says nothing about how many days an ordinary week has room for.
  if (chosen?.days !== undefined || hadBreak || attendance.planned === 0) return [];
  const { planned, done } = attendance;
  if (!wentOften(attendance)) {
    const to = from - COACH_NUMBERS.daysRemovedForLowAttendance.value;
    if (to < 1 || daysReliable < from) return [];
    const text = `You trained ${done} of the ${planned} planned days. ${to === 1 ? '1 day' : `${to} days`} a week may fit better.`;
    const numbers = ['attendanceForSameDays', 'daysRemovedForLowAttendance'] as const;
    return [{ kind: 'days', from, to, reason: reasonOf('offer_fewer_days', text, numbers) }];
  }
  const needed = COACH_NUMBERS.steadyBlocksBeforeAddedDay.value;
  const isSteady = steadyBlocks(pastBlocks.filter(({ light }) => !light)) >= needed;
  const to = from + COACH_NUMBERS.mostDaysAdded.value;
  if (!isSteady || daysReliable < to || to > COACH_NUMBERS.mostTrainingDays.value) return [];
  const text = `You have held ${from === 1 ? '1 day' : `${from} days`} a week for ${needed} blocks and can make ${daysReliable}. You could go to ${to}.`;
  const numbers = ['steadyBlocksBeforeAddedDay', 'mostDaysAdded'] as const;
  return [{ kind: 'days', from, to, reason: reasonOf('offer_more_days', text, numbers) }];
}

// --- the next block ---

/** Whether most lifts done in both of the last two hard weeks were heavier in the last one. */
function loadsStillRose(block: EndedBlock, planned: readonly string[]): boolean {
  const last = block.hardWeeks.at(-1);
  const [before, latest] = block.ordinaryWeeks.slice(-2);
  if (
    block.hadBreak ||
    block.wasLight ||
    before === undefined ||
    latest !== last ||
    latest === undefined
  )
    return false;
  const moves = planned.flatMap((id) => {
    const [from, to] = [topInWeek(block, id, before), topInWeek(block, id, latest)];
    return from === undefined || to === undefined ? [] : [to.top.lbs - from.top.lbs];
  });
  return moves.filter((move) => move > 0).length > moves.length / 2;
}

/** The lifts the block ended on. An easy week has the same ones. */
function liftsAtEnd({ hardWeeks, input }: EndedBlock): string[] {
  const week = hardWeeks.at(-1) ?? input.plan[0];
  const rows = week?.days.flatMap(({ lifts }) => lifts) ?? [];
  return [...new Set(rows.map(({ exerciseId }) => exerciseId))];
}

function carriedLift(
  block: EndedBlock,
  exerciseId: string,
  didFinish: boolean,
): CarryOver['lifts'][number] {
  const rows =
    block.hardWeeks.at(-1) === undefined ? [] : rowsOf(block.hardWeeks.at(-1)!, exerciseId);
  const highs = rows.flatMap(({ repsHigh }) => (repsHigh === null ? [] : [repsHigh]));
  const sets = setsToOpen(block, exerciseId, didFinish);
  return {
    exerciseId,
    ...(sets === undefined ? {} : { sets }),
    load: openingLoad(block, exerciseId),
    ...(highs.length === 0 ? {} : { repsHigh: Math.max(...highs) }),
  };
}

/** The length of the last block that was not a light one. */
const lastHardLength = ({ pastBlocks }: RolloverInput): number =>
  pastBlocks.filter(({ light }) => !light).at(-1)?.hardWeeks ?? 0;

function carryOf(
  block: EndedBlock,
  planned: readonly string[],
  { swaps, leftOut }: LiftChoices,
  didFinish: boolean,
): CarryOver {
  const { input, base, hardWeeks } = block;
  const added = loadsStillRose(block, planned) ? COACH_NUMBERS.hardWeeksAdded.value : 0;
  const lifts = planned.flatMap((id): CarryOver['lifts'] => {
    const to = swaps.get(id);
    if (to === undefined) return leftOut.includes(id) ? [] : [carriedLift(block, id, didFinish)];
    const sets = setsToOpen(block, id, didFinish);
    const load = startingLoad(base, to, base.startsOn);
    return [{ exerciseId: to, ...(sets === undefined ? {} : { sets }), load, insteadOf: id }];
  });
  return {
    fromBlockId: input.blockId,
    hardWeeks: (block.wasLight ? lastHardLength(input) : hardWeeks.length) + added,
    light: input.chosen?.lightBlock === true,
    lifts,
    ...(leftOut.length === 0 ? {} : { leftOut }),
  };
}

export function rollOverBlock(input: RolloverInput): RolloverResult {
  const block = readEndedBlock(input);
  const attendance = attendanceOf(input);
  const planned = liftsAtEnd(block);
  const didFinish =
    wentOften(attendance) && input.plan.every(({ startsOn }) => startsOn <= input.today);
  const choices = chooseLifts(block, planned);
  const next: BlockDraftInput = {
    ...block.base,
    carry: carryOf(block, planned, choices, didFinish),
  };
  return {
    goals: input.goals.map((goal) => ({ ...goal, reason: verdictReason(goal.verdict) })),
    lifts: choices.lifts,
    attendance,
    offers: [
      ...lightBlockOffer(block),
      ...priorityOffers(block.base),
      ...dayOffers(block, attendance),
    ],
    priorityChange: priorityChangeOf(input),
    next,
    draft: draftBlock(next),
  };
}
