// A block's weeks as rows of equal cells, one cell for each workout.

import { shortNames } from '../../../src/ui/planner/short-names';
import type { BlockView, DayStatus } from '../../../src/ui/planner/types';
import { weekNow } from './places';

export interface WorkoutCell {
  readonly dayId: string;
  /** Short enough for the cell. */
  readonly name: string;
  /** What a screen reader says: the whole name and the state. */
  readonly label: string;
  readonly status: DayStatus;
}
export interface WeekCells {
  readonly weekId: string;
  readonly index: number;
  readonly isNow: boolean;
  readonly isEasy: boolean;
  readonly cells: readonly WorkoutCell[];
}

/** A row names its week by number, so a block with an away or return week cannot use them. */
export const isNumbered = ({ weeks }: BlockView): boolean =>
  weeks.every(({ index, kind }) => index !== null && (kind === 'normal' || kind === 'easy'));

export function weekCells(view: BlockView): WeekCells[] {
  const now = weekNow(view);
  return view.weeks.flatMap((week) => {
    const { weekId, index, kind, days } = week;
    if (index === null) return [];
    const names = shortNames(days.map(({ name }) => name));
    const cells = days.map(({ dayId, name, status }, i) => ({
      ...{ dayId, status, name: names[i] ?? name },
      label: `${name} workout, ${status}`,
    }));
    return [{ weekId, index, isNow: week === now, isEasy: kind === 'easy', cells }];
  });
}
