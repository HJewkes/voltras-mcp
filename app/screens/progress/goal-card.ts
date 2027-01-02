// A lift goal as titan's GoalCard takes it. Pure.

import type { GoalCardProps, GoalLiftStatus } from '@titan-design/react-ui/workout';
import { daysBetween, mondayOf } from '../../../src/ui/planner/dates';
import { setText } from '../../../src/ui/planner/load-words';
import type { BlockSummary, GoalsView, LiftGoal } from '../../../src/ui/planner/types';

/**
 * `null`: titan's card does not fit. Nobody judged the goal, its best set counts something else, or
 * it was missed, which titan has no status for: "Behind" is for a block that still runs.
 */
export function statusOf({ verdict, pace, best, target }: LiftGoal): GoalLiftStatus | null {
  if (best?.load?.reads !== target.load.reads) return null;
  if (verdict === 'met') return 'goal_met';
  return verdict === 'open' ? pace : null;
}

const WHY_NOT_JUDGED: Partial<Record<LiftGoal['verdict'], string>> = {
  too_little_data: ' Too little was done to judge it.',
  not_measurable: ' It could not be measured.',
};

/** The goal and the best set, each with what its load counts. */
export function goalText({ target, best, verdict }: LiftGoal): string {
  const goal = `Goal: ${setText({ ...target, repsLeft: null })}.`;
  const done = best === null ? 'Nothing done towards it yet.' : `Best: ${setText(best)}.`;
  return `${goal} ${done}${WHY_NOT_JUDGED[verdict] ?? ''}`;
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

/** `null`: say {@link goalText} in place of the card. */
export function goalCardProps(
  goal: LiftGoal,
  block: BlockSummary,
  week: GoalsView['week'],
  size: 'full' | 'compact' = 'compact',
): GoalCardProps | null {
  const { lift, target, best } = goal;
  const status = statusOf(goal);
  if (status === null || best === null || best.load === null) return null;
  const { lbs } = target.load;
  const weekCount = week?.of ?? weekIn(block, block.endsOn);
  const actuals = readings(goal, block);
  return {
    title: lift.name,
    status,
    size,
    isPR: actuals.some(({ isPR }) => isPR),
    basis: goalText(goal),
    milestone: {
      target: { metric: 'top_load_at_reps', reps: target.reps, load: lbs, unit: 'lb' },
      ...{ weekCount, status },
      ...(week === null ? {} : { currentWeek: week.index }),
      ...(goal.verdict === 'met' ? { state: 'hit' } : {}),
      latest: { reps: best.reps, load: best.load.lbs },
    },
    trend: {
      ...{ committed: lbs, stretch: lbs, unit: 'lb', goalWeek: weekCount },
      actuals,
    },
    // No band: nothing says what each week should have reached.
    goal: {
      ...{ committed: lbs, stretch: lbs, unit: 'lb', actuals, expected: [], animate: false },
      weeks: Array.from({ length: weekCount }, (_, i) => ({ index: i + 1 })),
    },
  };
}
