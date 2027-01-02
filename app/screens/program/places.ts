// What Program opens on, and the routes its parts go to. Pure.

import type { BlockView, PlanDay, PlanWeek } from '../../../src/ui/planner/types';
import type { ProgramRoute } from '../../src/frame/routes';

export const YEAR: ProgramRoute = { screen: 'program', at: 'year' };
export const toBlock = (blockId: string): ProgramRoute => ({
  ...{ screen: 'program', at: 'block', blockId },
});
export const toWeek = (blockId: string, weekId: string): ProgramRoute => ({
  ...{ screen: 'program', at: 'week', blockId, weekId },
});
export const toWorkout = (dayId: string): ProgramRoute => ({
  ...{ screen: 'program', at: 'workout', dayId },
});

const holds = ({ startsOn, endsOn }: PlanWeek, day: string): boolean =>
  startsOn <= day && day <= endsOn;

export const weekNow = ({ weeks, today }: BlockView): PlanWeek | undefined =>
  weeks.find((week) => holds(week, today));

/** The week to open a block on: this week, the last of a finished block, or the first. */
export function weekToOpen(view: BlockView): PlanWeek | undefined {
  return weekNow(view) ?? view.weeks.at(view.block.status === 'done' ? -1 : 0);
}

/** The workout to open beside a week: the next one still to do, or the first. */
export const dayToOpen = (week: PlanWeek | undefined): PlanDay | undefined =>
  week?.days.find(({ status }) => status === 'today' || status === 'planned') ?? week?.days[0];

/** What an iPad shows in its two columns for a route. */
export function openIn(
  view: BlockView,
  route: ProgramRoute,
): { week: PlanWeek | undefined; day: PlanDay | undefined } {
  if (route.at === 'workout') {
    const inWeek = (week: PlanWeek): boolean => week.days.some((day) => day.dayId === route.dayId);
    const week = view.weeks.find(inWeek);
    return { week, day: week?.days.find((day) => day.dayId === route.dayId) };
  }
  const named =
    route.at === 'week' ? view.weeks.find(({ weekId }) => weekId === route.weekId) : undefined;
  const week = named ?? weekToOpen(view);
  return { week, day: dayToOpen(week) };
}
