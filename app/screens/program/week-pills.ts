// A block's weeks as the rows of titan's MesoCard.

import type { WeekRowWorkout } from '@titan-design/react-ui/workout';
import type { BlockView, DayStatus, PlanDay, PlanWeek } from '../../../src/ui/planner/types';
import { weekNow } from './places';
import { statusWord, weekSets } from './words';

const PILLS: Record<DayStatus, WeekRowWorkout['status']> = {
  done: 'completed',
  today: 'current',
  missed: 'missed',
  // titan has no skipped pill. A skip is the lifter's choice, so it never takes the missed one.
  skipped: 'upcoming',
  planned: 'upcoming',
};

/** titan paints every pill of an easy week the same, so there the words have to carry the status. */
function pillName({ name, status }: PlanDay, isEasy: boolean): string {
  const isToldByColour = !isEasy && status !== 'skipped';
  return isToldByColour || status === 'planned' ? name : `${name}, ${statusWord(status)}`;
}

/** A card numbers every week, so a block with an away or return week cannot use it. */
export const isNumbered = ({ weeks }: BlockView): boolean =>
  weeks.every(({ index, kind }) => index !== null && (kind === 'normal' || kind === 'easy'));

export function weekRows(view: BlockView, open: (dayId: string) => void) {
  const most = Math.max(1, ...view.weeks.map(weekSets));
  const now = weekNow(view);
  return view.weeks.flatMap((week: PlanWeek) => {
    if (week.index === null) return [];
    const isEasy = week.kind === 'easy';
    const workouts = week.days.map((day) => ({
      name: pillName(day, isEasy),
      status: PILLS[day.status],
      onPress: () => open(day.dayId),
    }));
    return [
      {
        weekNumber: week.index,
        totalWeeks: view.weeks.length,
        isDeload: isEasy,
        isCurrent: week === now,
        intensityLevel: weekSets(week) / most,
        workouts,
      },
    ];
  });
}
