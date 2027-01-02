// 9. During a return, no load rises faster than the return rules allow, and nothing is added.

import { RE_ENTRY_RULES } from '../../../../analytics/re-entry.js';
import type { CoachInput, DraftDay, DraftWeek, WeekChange } from '../../../types.js';
import { addDays } from '../../../../plan/block-calendar.js';
import { musclesOf } from '../lift-facts.js';
import { sessionsOf } from '../observed.js';
import { breakOn, liftGapLimit, liftReturn, returnLimit, type Break } from '../return-limit.js';
import { hasNumber, type DraftCase, type Finding, type WeekCase } from './finding.js';
import { draftLoads, proposedLoads, weekAfter, type OfferedLoad } from './planned-loads.js';

/** The limit on the day, `null` when no number is allowed, `undefined` when nothing limits it. */
function limitFor(input: CoachInput, offer: OfferedLoad): number | null | undefined {
  const { exerciseId, load, on, week } = offer;
  const back = liftReturn(input, exerciseId, on);
  if (back !== null) {
    const foundSince = load.kind === 'known' && load.from.on >= back.found.firstBack;
    const limit = returnLimit(back, on);
    return limit === null && foundSince ? undefined : limit;
  }
  return week === 1 || load.kind === 'known'
    ? liftGapLimit(sessionsOf(input.lifts, exerciseId), input.today)
    : undefined;
}

function paceFindings(input: CoachInput, offers: readonly OfferedLoad[]): Finding[] {
  return offers.flatMap((offer) => {
    if (!hasNumber(offer.load)) return [];
    const limit = limitFor(input, offer);
    if (limit === undefined || (limit !== null && offer.load.lbs <= limit)) return [];
    const allowed = limit === null ? 'no old load may be used' : `${limit} lb is the most`;
    return [{ check: 9 as const, where: offer.where, text: `${offer.load.lbs} lb, ${allowed}` }];
  });
}

/** In the window itself the rule also holds back the sets and the effort. */
function windowDayProblems(found: Break, on: string, day: DraftDay): string[] {
  const { setsPerMuscle, rirFloor } = RE_ENTRY_RULES[found.band].value;
  const floor = on < addDays(found.firstBack, 7) ? rirFloor?.value.week1 : rirFloor?.value.week2;
  const sets = new Map<string, number>();
  for (const lift of day.lifts) {
    for (const muscle of musclesOf(lift.exerciseId)) {
      sets.set(muscle, (sets.get(muscle) ?? 0) + lift.sets);
    }
  }
  return [
    ...[...sets]
      .filter(([, count]) => setsPerMuscle !== undefined && count > setsPerMuscle)
      .map(([muscle, count]) => `${count} sets for ${muscle} in the return window`),
    ...day.lifts
      .filter(({ rir }) => rir !== null && floor !== undefined && rir < floor)
      .map(({ exerciseId, rir }) => `${exerciseId} leaves ${rir} in reserve, under ${floor}`),
  ];
}

function windowWeekFindings(input: DraftCase['input'], week: DraftWeek): Finding[] {
  const on = addDays(input.startsOn, (week.index - 1) * 7);
  const found = breakOn(input, on);
  if (found === null || on > found.windowEndsOn) return [];
  return week.days.flatMap((day) =>
    windowDayProblems(found, on, day).map((text) => ({
      check: 9 as const,
      where: `week ${week.index} ${day.weekday}`,
      text,
    })),
  );
}

export const checkDraftReturnPace = (draftCase: DraftCase): Finding[] => [
  ...paceFindings(draftCase.input, draftLoads(draftCase)),
  ...draftCase.draft.weeks.flatMap((week) => windowWeekFindings(draftCase.input, week)),
];

/** Light return weeks are planned, so they call for no easy week, and nothing is added to them. */
const isNotForAReturn = (change: WeekChange): boolean =>
  change.kind === 'easy' || (change.kind === 'sets' && change.to > change.from);

export function checkWeekReturnPace(weekCase: WeekCase): Finding[] {
  const week = weekAfter(weekCase);
  const returning = week !== undefined && breakOn(weekCase.input, week.startsOn) !== null;
  const added = returning ? weekCase.proposal.changes.filter(isNotForAReturn) : [];
  return [
    ...paceFindings(weekCase.input, proposedLoads(weekCase)),
    ...added.map(({ key, kind }) => ({
      check: 9 as const,
      where: `change ${key}`,
      text: `offers ${kind} during a return`,
    })),
  ];
}
