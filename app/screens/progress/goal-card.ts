// A lift goal as titan's GoalCard takes it. Pure.

import type { GoalCardProps, GoalLiftStatus } from '@titan-design/react-ui/workout';
import { daysBetween, mondayOf } from '../../../src/ui/planner/dates';
import { lbsText, setText } from '../../../src/ui/planner/load-words';
import type { BlockSummary, GoalsView, LiftGoal } from '../../../src/ui/planner/types';

/** `calibrating` is titan's word for "not judged". */
export function statusOf({ verdict, pace }: LiftGoal): GoalLiftStatus {
  if (verdict === 'met') return 'goal_met';
  if (verdict !== 'open') return 'behind';
  return pace ?? 'calibrating';
}

/** What the card's numbers count, and what was done: the card itself has no room for it. */
export function basisText({ target, best, verdict }: LiftGoal): string {
  const goal = `Goal: ${target.reps} reps with ${lbsText(target.load)}.`;
  if (best === null) return `${goal} Nothing done towards it yet.`;
  const word = verdict === 'met' ? 'Met' : 'Best so far';
  return `${goal} ${word}: ${setText(best)}.`;
}

const weekIn = (block: BlockSummary, on: string): number =>
  Math.floor(daysBetween(mondayOf(block.startsOn), on) / 7) + 1;

/** Only days whose load counts what the goal counts. An easy week is left out. */
function readings(goal: LiftGoal, block: BlockSummary) {
  const { reads } = goal.target.load;
  return goal.days.flatMap(({ on, top, isEasy, isRecord }) =>
    isEasy || top?.load?.reads !== reads
      ? []
      : [{ weekIndex: weekIn(block, on), value: top.load.lbs, isPR: isRecord, matched: true }],
  );
}

export function goalCardProps(
  goal: LiftGoal,
  block: BlockSummary,
  week: GoalsView['week'],
): GoalCardProps {
  const { lift, target, best } = goal;
  const status = statusOf(goal);
  const { lbs, reads } = target.load;
  const weekCount = week?.of ?? weekIn(block, block.endsOn);
  const isComparable = best?.load?.reads === reads;
  return {
    title: lift.name,
    status,
    size: 'compact',
    basis: basisText(goal),
    milestone: {
      target: { metric: 'top_load_at_reps', reps: target.reps, load: lbs, unit: 'lb' },
      ...{ weekCount, status },
      ...(week === null ? {} : { currentWeek: week.index }),
      ...(goal.verdict === 'open' ? {} : { state: goal.verdict === 'met' ? 'hit' : 'missed' }),
      ...(isComparable ? { latest: { reps: best.reps, load: best.load.lbs } } : {}),
    },
    trend: {
      ...{ committed: lbs, stretch: lbs, unit: 'lb', goalWeek: weekCount },
      actuals: readings(goal, block),
    },
  };
}
