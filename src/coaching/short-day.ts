// Which lifts a short day leaves out (VW-1298).
//
// A lift stays when it trains what the lifter put first, when it is the day's first one for any
// muscle it trains, or when it was begun already. Everything else goes, the last one first. So a
// short day takes sets from a muscle and never the whole muscle, and a day with nothing to spare
// stays as it is.

import type { TitanMuscleGroup } from '../exercises/muscle-map.js';
import { isLiftPriority, priorityMuscles } from './pick-lifts.js';
import type { CoachPriority, Reason } from './types.js';

export interface ShortDayLift {
  readonly exerciseId: string;
  /** Empty: the catalog does not know the lift, so nobody can say that another one covers it. */
  readonly muscles: readonly TitanMuscleGroup[];
  readonly isBegun: boolean;
}

export interface ShortDayDrops<T> {
  /** The first to go comes first. */
  readonly drops: readonly T[];
  /** Null when nothing goes. */
  readonly reason: Reason | null;
}

/** `lifts`: in the order they are done. */
export function shortDay<T extends ShortDayLift>(
  lifts: readonly T[],
  priorities: readonly CoachPriority[],
): ShortDayDrops<T> {
  const first = new Set(priorityMuscles(priorities));
  const firstLifts = new Set(priorities.filter(isLiftPriority).map(({ ref }) => ref));
  const trained = new Set<TitanMuscleGroup>();
  const drops: T[] = [];
  for (const lift of lifts) {
    const { exerciseId, muscles, isBegun } = lift;
    const isFirst = firstLifts.has(exerciseId) || muscles.some((one) => first.has(one));
    const isOnlyOne = muscles.length === 0 || muscles.some((one) => !trained.has(one));
    if (!isBegun && !isFirst && !isOnlyOne) drops.push(lift);
    else for (const muscle of muscles) trained.add(muscle);
  }
  return { drops: drops.reverse(), reason: drops.length === 0 ? null : SHORT_DAY };
}

const SHORT_DAY: Reason = {
  code: 'short_day',
  text: 'The first lift for each muscle stays, and so does everything you put first.',
  numbers: [],
};
