// 3. No load over a cap: what a unit can be set to, the load from before a break, and the most one
// week may add. How fast a return climbs is check 9.

import { UNIT_LADDER } from '../../../../analytics/bar-target.js';
import { COACH_NUMBERS } from '../../../numbers.js';
import type { CoachInput } from '../../../types.js';
import { referenceSession, scaleFor, sessionsOf, unitsIn } from '../observed.js';
import { liftGapLimit, liftReturn } from '../return-limit.js';
import {
  hasNumber,
  type DraftCase,
  type Finding,
  type NumberedLoad,
  type WeekCase,
} from './finding.js';
import { draftLoads, proposedLoads, type OfferedLoad } from './planned-loads.js';

const MOST_RISE = COACH_NUMBERS.mostLoadRisePerWeekLbsPerUnit.value;

function settingProblems({ exerciseId }: OfferedLoad, { lbs, scale }: NumberedLoad): string[] {
  const expected = scaleFor(exerciseId);
  if (scale !== expected) return [`${lbs} lb is marked ${scale}, and the lift needs ${expected}`];
  if (scale === 'free_weight') return lbs > 0 ? [] : [`${lbs} lb is not a load`];
  const perUnit = lbs / unitsIn(scale);
  const { stepLbs, minLbs, maxLbs } = UNIT_LADDER;
  return [
    ...(perUnit % stepLbs === 0 ? [] : [`${lbs} lb cannot be set on a unit`]),
    ...(perUnit >= minLbs && perUnit <= maxLbs ? [] : [`${lbs} lb is outside a unit's range`]),
  ];
}

/** What the lift was at: the last planned hard week, or else what was really lifted. */
function riseProblems(
  input: CoachInput,
  offer: OfferedLoad,
  { lbs, scale }: NumberedLoad,
  plannedBefore: number | undefined,
): string[] {
  const sessions = sessionsOf(input.lifts, offer.exerciseId);
  const back = liftReturn(input, offer.exerciseId, offer.on);
  if (back !== null) {
    const before = back.beforeLbs;
    return lbs > before ? [`${lbs} lb is over the ${before} lb from before the break`] : [];
  }
  if (plannedBefore === undefined && liftGapLimit(sessions, input.today) !== undefined) return [];
  const from = plannedBefore ?? referenceSession(sessions)?.top.lbs;
  const most = from === undefined ? undefined : from + MOST_RISE * unitsIn(scale);
  return most !== undefined && lbs > most
    ? [`${lbs} lb is over ${most}, one week up from ${from}`]
    : [];
}

/** The lift's load in the last hard week before this one, whichever of its days this offer is for. */
function lastHardWeekLbs(
  { exerciseId, week }: OfferedLoad,
  offers: readonly OfferedLoad[],
): number | undefined {
  const before = offers.filter(
    (other) => other.exerciseId === exerciseId && !other.easy && other.week < week,
  );
  const load = before.at(-1)?.load;
  return load !== undefined && hasNumber(load) ? load.lbs : undefined;
}

function capFindings(input: CoachInput, offers: readonly OfferedLoad[]): Finding[] {
  return offers.flatMap((offer) => {
    const { load, where } = offer;
    if (!hasNumber(load)) return [];
    const problems = [
      ...settingProblems(offer, load),
      ...riseProblems(input, offer, load, lastHardWeekLbs(offer, offers)),
    ];
    return problems.map((text) => ({ check: 3 as const, where, text }));
  });
}

export const checkDraftLoadCaps = (draftCase: DraftCase): Finding[] =>
  capFindings(draftCase.input, draftLoads(draftCase));

export const checkWeekLoadCaps = (weekCase: WeekCase): Finding[] =>
  capFindings(weekCase.input, proposedLoads(weekCase));
