// 4. No avoided movement and no missing gear, in any week or swap.

import type { CoachInput, PlannedWeek } from '../../../types.js';
import { missingGear, type MovementLookup } from '../lift-facts.js';
import { plannedWeeks } from '../plan-view.js';
import type { DraftCase, Finding, WeekCase } from './finding.js';

/** A lift the lookup does not know is reported: silence would pass an avoided one. */
function liftProblems(input: CoachInput, exerciseId: string, movementOf: MovementLookup): string[] {
  const movement = movementOf(exerciseId);
  const gear = missingGear(exerciseId, input.gear);
  return [
    ...(movement === undefined ? [`${exerciseId} has no movement`] : []),
    ...(movement !== undefined && input.avoid?.includes(movement)
      ? [`${exerciseId} is ${movement}, which the lifter avoids`]
      : []),
    ...(gear === null ? [] : [`${exerciseId} needs ${gear}`]),
  ];
}

export function weekLiftFindings(
  input: CoachInput,
  week: PlannedWeek,
  movementOf: MovementLookup,
): Finding[] {
  return week.days.flatMap((day) =>
    day.lifts.flatMap(({ exerciseId }) =>
      liftProblems(input, exerciseId, movementOf).map((text) => ({
        check: 4 as const,
        where: `week ${week.index} ${day.weekday}`,
        text,
      })),
    ),
  );
}

export const checkAllowedLifts = ({ input, draft, movementOf }: DraftCase): Finding[] =>
  plannedWeeks(draft, input.startsOn).flatMap((week) => weekLiftFindings(input, week, movementOf));

export function checkAllowedSwaps({ input, proposal, movementOf }: WeekCase): Finding[] {
  return proposal.changes.flatMap((change) =>
    change.kind !== 'swap'
      ? []
      : liftProblems(input, change.to, movementOf).map((text) => ({
          check: 4 as const,
          where: `change ${change.key}`,
          text,
        })),
  );
}
