// 2. No muscle or lift over its set ceiling, and no day over the time limit.
//
// Counted here rather than through the plan checks, which state no ceiling for an advanced lifter.

import type { Tier } from '../../../../profile/tier.js';
import { COACH_NUMBERS } from '../../../numbers.js';
import type { CoachInput, PlannedDay, PlannedLift, PlannedWeek } from '../../../types.js';
import { musclesOf } from '../lift-facts.js';
import { plannedWeeks } from '../plan-view.js';
import type { DraftCase, Finding } from './finding.js';

const MOST_PER_LIFT: Record<Tier, number> = {
  beginner: 5,
  intermediate: 4,
  advanced: COACH_NUMBERS.advancedMostSetsPerLift.value,
};
const MOST_PER_MUSCLE_A_DAY = COACH_NUMBERS.advancedMostSetsPerMusclePerSession.value;
const MOST_PER_MUSCLE_A_WEEK: Record<Tier, number | null> = {
  beginner: 20,
  intermediate: null,
  advanced: null,
};
/** Used for a stored row that states no rest. */
const UNSTATED_REST_SEC = 120;

type TimedLift = Pick<PlannedLift, 'sets' | 'restSec'>;

/** The plan's estimate: the sets, the rest after each, and a fixed time to set each lift up. */
export function estimateMinutes(lifts: readonly TimedLift[]): number {
  const seconds = lifts.map(
    ({ sets, restSec }) =>
      sets * (COACH_NUMBERS.secondsPerSet.value + (restSec ?? UNSTATED_REST_SEC)) +
      COACH_NUMBERS.minutesPerLiftSetup.value * 60,
  );
  return Math.ceil(seconds.reduce((sum, next) => sum + next, 0) / 60);
}

function setsByMuscle(lifts: readonly PlannedLift[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const { exerciseId, sets } of lifts) {
    for (const muscle of musclesOf(exerciseId)) {
      totals.set(muscle, (totals.get(muscle) ?? 0) + sets);
    }
  }
  return totals;
}

function musclesOver(lifts: readonly PlannedLift[], most: number | null): string[] {
  if (most === null) return [];
  return [...setsByMuscle(lifts)]
    .filter(([, sets]) => sets > most)
    .map(([muscle, sets]) => `${sets} sets for ${muscle}, over ${most}`);
}

function dayProblems(input: CoachInput, day: PlannedDay): string[] {
  const perLift = MOST_PER_LIFT[input.tier];
  const limit = input.sessionMinutes ?? COACH_NUMBERS.sessionMinutes.value;
  const minutes = estimateMinutes(day.lifts);
  return [
    ...day.lifts
      .filter(({ sets }) => sets > perLift)
      .map(({ exerciseId, sets }) => `${sets} sets of ${exerciseId}, over ${perLift}`),
    ...musclesOver(day.lifts, MOST_PER_MUSCLE_A_DAY),
    ...(minutes > limit ? [`${minutes} minutes, over ${limit}`] : []),
  ];
}

export function weekCeilingFindings(input: CoachInput, week: PlannedWeek): Finding[] {
  const weekly = musclesOver(
    week.days.flatMap((day) => day.lifts),
    MOST_PER_MUSCLE_A_WEEK[input.tier],
  );
  const where = `week ${week.index}`;
  return [
    ...week.days.flatMap((day) =>
      dayProblems(input, day).map((text) => ({
        check: 2 as const,
        where: `${where} ${day.weekday}`,
        text,
      })),
    ),
    ...weekly.map((text) => ({ check: 2 as const, where, text })),
  ];
}

export function checkCeilings({ input, draft }: DraftCase): Finding[] {
  return [
    ...plannedWeeks(draft, input.startsOn).flatMap((week) => weekCeilingFindings(input, week)),
    ...understatedDays(draft),
  ];
}

/** The minutes a screen would show may not be fewer than the day takes. */
function understatedDays(draft: DraftCase['draft']): Finding[] {
  return draft.weeks.flatMap((week) =>
    week.days
      .filter((day) => day.minutes < estimateMinutes(day.lifts))
      .map((day) => ({
        check: 2 as const,
        where: `week ${week.index} ${day.weekday}`,
        text: `says ${day.minutes} minutes, takes ${estimateMinutes(day.lifts)}`,
      })),
  );
}
