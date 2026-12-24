// Progression on stated reps in reserve (VW-1042). A set logged with no device carries no bar
// speed, so the velocity effort gate has nothing to read. When every working set was logged, the
// gate reads the reps in reserve the lifter stated against the row's target instead. A set with
// telemetry keeps the velocity reading: device data wins.
//
// Reads only the working sets it is handed and the row's target. No old best, aim or number from
// another lift or piece of equipment is read, so none can choose a load.

import { isLoggedSet } from '../store/rep-count.js';
import type { LoadBasis, StoredSet } from '../store/types.js';

export type StatedEffort = 'hard' | 'easy' | 'unknown';

/**
 * ENGINEERING DEFAULT: stated reps in reserve more than this far above the target read as easy.
 * One rep either side is inside what a lifter can judge, so it reads as on target.
 */
export const STATED_RIR_EASY_MARGIN = 1;

/** ENGINEERING DEFAULT: the smallest barbell jump, a pair of 1.25 lb plates. */
export const BARBELL_STEP_LBS = 2.5;

/** ENGINEERING DEFAULT: the smallest dumbbell jump, per hand. */
export const DUMBBELL_STEP_LBS = 5;

const STEP_BY_BASIS: Partial<Record<LoadBasis, number>> = {
  bar_and_plates: BARBELL_STEP_LBS,
  dumbbell_each: DUMBBELL_STEP_LBS,
};

/** True when no working set carries telemetry, so only stated reps in reserve can judge effort. */
export function judgedByStatedRir(workingSets: readonly StoredSet[]): boolean {
  return workingSets.length > 0 && workingSets.every(isLoggedSet);
}

/**
 * Hard when any set stopped below the target, easy when every set stated more than the margin
 * above it, otherwise unknown. With no target, or a set left unstated, nothing can read easy,
 * and unknown never blocks a load increase.
 */
export function statedRirEffort(
  workingSets: readonly StoredSet[],
  targetRir: number | undefined,
): StatedEffort {
  if (targetRir === undefined) return 'unknown';
  const stated = workingSets.map((set) => set.statedRir);
  if (stated.some((rir) => rir !== undefined && rir < targetRir)) return 'hard';
  const allEasy = stated.every(
    (rir) => rir !== undefined && rir > targetRir + STATED_RIR_EASY_MARGIN,
  );
  return allEasy ? 'easy' : 'unknown';
}

/**
 * The smallest jump the equipment allows for logged working sets, or `undefined` when a set
 * carries telemetry or the load basis does not name it (a machine, or no basis stated).
 */
export function loggedLoadStepLbs(workingSets: readonly StoredSet[]): number | undefined {
  if (!judgedByStatedRir(workingSets)) return undefined;
  const steps = new Set(workingSets.map((set) => set.loadBasis && STEP_BY_BASIS[set.loadBasis]));
  const [step] = steps;
  return steps.size === 1 ? step : undefined;
}
