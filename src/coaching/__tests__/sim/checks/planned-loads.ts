// The loads a case offers, each with the day it would first be lifted. Checks 3, 5 and 9 read these.

import { addDays } from '../../../../plan/block-calendar.js';
import type { Load, PlannedWeek } from '../../../types.js';
import { dayOffset } from '../plan-view.js';
import type { DraftCase, WeekCase } from './finding.js';

export interface OfferedLoad {
  readonly exerciseId: string;
  readonly load: Load;
  /** From 1. */
  readonly week: number;
  readonly easy: boolean;
  readonly on: string;
  readonly where: string;
}

export function draftLoads({ input, draft }: DraftCase): OfferedLoad[] {
  return draft.weeks.flatMap(({ index, easy, days }) =>
    days.flatMap(({ weekday, lifts }) =>
      lifts.map(({ exerciseId, load }) => ({
        exerciseId,
        load,
        week: index,
        easy,
        on: addDays(input.startsOn, (index - 1) * 7 + dayOffset(weekday)),
        where: `week ${index} ${weekday} ${exerciseId}`,
      })),
    ),
  );
}

/** The week the changes are for, or `undefined` after the block's last week. */
export const weekAfter = ({ input }: WeekCase): PlannedWeek | undefined =>
  input.plan.find((week) => week.index === input.finished + 1);

export function proposedLoads(weekCase: WeekCase): OfferedLoad[] {
  const week = weekAfter(weekCase);
  if (week === undefined) return [];
  return weekCase.proposal.changes.flatMap((change) => {
    if (change.kind !== 'load' && change.kind !== 'swap') return [];
    const exerciseId = change.kind === 'load' ? change.exerciseId : change.to;
    return {
      exerciseId,
      load: change.kind === 'load' ? change.to : change.load,
      week: week.index,
      easy: week.easy,
      on: week.startsOn,
      where: `change ${change.key}`,
    };
  });
}
