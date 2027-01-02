// One workout: the lifter does the planned sets, and finds a weight for a lift that has none.

import { UNIT_LADDER } from '../../../analytics/bar-target.js';
import { daysBetween } from '../../../analytics/re-entry.js';
import { feelerScaledTopLoad } from '../../../analytics/feeler-ramp.js';
import { COACH_NUMBERS } from '../../numbers.js';
import type { LiftHistory, PlannedLift } from '../../types.js';
import type { HiddenBody, ObservedSet } from './hidden-body.js';
import {
  lightestFor,
  referenceSession,
  scaleFor,
  sessionsOf,
  setDown,
  unitsIn,
} from './observed.js';

const TEST_REPS = 5;
const MOST_TEST_SETS = 12;
const REPS_WHEN_UNSTATED = 8;
/** With this many spare reps a test set says too little, so the lifter adds weight and repeats. */
const TOO_EASY_RIR = 6;

/**
 * Light test sets, a little heavier each time, until one is hard enough to scale from. Only the
 * sets that follow count as the workout's own.
 */
function findWeight(body: HiddenBody, exerciseId: string): number {
  const scale = scaleFor(exerciseId);
  const units = unitsIn(scale);
  const ladder = { stepLbs: UNIT_LADDER.stepLbs * units, minLbs: lightestFor(scale) };
  const topSetRir = COACH_NUMBERS.findItTopSetRir.value;
  const most = UNIT_LADDER.maxLbs * units;
  let weightLbs = ladder.minLbs;
  for (let tries = 1; ; tries += 1) {
    const set = body.perform({ exerciseId, loadLbs: weightLbs, reps: TEST_REPS });
    if (set.reportedRir < TOO_EASY_RIR || tries === MOST_TEST_SETS) {
      const feeler = { weightLbs, reps: Math.max(1, set.repsDone), rir: set.reportedRir };
      return feelerScaledTopLoad({ feeler, topSetRir, capLbs: most, ladder });
    }
    weightLbs = Math.min(most, setDown(weightLbs * 1.3 + 2 * units, scale));
  }
}

const RECENT_DAYS = COACH_NUMBERS.recentHistoryDays.value;

/** The plan's weight, else what the lifter used lately, else a new one. */
function loadFor(
  body: HiddenBody,
  { exerciseId, weight }: PlannedLift,
  lifts: readonly LiftHistory[],
  on: string,
): number {
  if (weight !== null) return weight.lbs;
  const sessions = sessionsOf(lifts, exerciseId);
  const last = sessions.at(-1);
  if (last !== undefined && daysBetween(last.on, on) <= RECENT_DAYS) {
    return referenceSession(sessions)?.top.lbs ?? last.top.lbs;
  }
  return findWeight(body, exerciseId);
}

export function doWorkout(
  body: HiddenBody,
  planned: readonly PlannedLift[],
  lifts: readonly LiftHistory[],
  on: string,
): ObservedSet[] {
  return planned.flatMap((lift) => {
    const { exerciseId } = lift;
    const loadLbs = loadFor(body, lift, lifts, on);
    const reps = lift.repsHigh ?? lift.repsLow ?? REPS_WHEN_UNSTATED;
    const sets = Array.from({ length: lift.sets }, () =>
      body.perform({ exerciseId, loadLbs, reps }),
    );
    body.adapt(exerciseId);
    return sets;
  });
}
