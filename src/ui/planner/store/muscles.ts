// Sets for each muscle in a week (VW-1298). What counts is the body page's rule
// (`muscle-week.ts`), and what a plan asks for is the start screen's (`todays-look.ts`).

import { localMidnightIso } from '../../../analytics/training-days.js';
import { buildMuscleWeekView } from '../../../dashboard/read-models/muscle-week.js';
import { todaysMuscles } from '../../../dashboard/read-models/todays-look.js';
import type { TitanMuscleGroup } from '../../../exercises/muscle-map.js';
import { addDays } from '../dates.js';
import type { MuscleSets, PastWorkoutSummary } from '../types.js';
import type { StoredDay, StoredWeek } from './plan.js';
import { liftOf, type Reads } from './reads.js';

export type SetsFor = (muscle: TitanMuscleGroup) => number;

/** Planned sets. A skipped day counts for nothing. */
export function plannedSets(
  reads: Reads,
  days: readonly Pick<StoredDay, 'status' | 'rows'>[],
): SetsFor {
  const rows = days.filter(({ status }) => status !== 'skipped').flatMap((day) => day.rows);
  const found = todaysMuscles(rows, (id) => reads.exercises.getById(id));
  return (muscle) => found.find((one) => one.muscle === muscle)?.sets ?? 0;
}

/** Sets done in the week from `startsOn`, for every muscle there is. */
export async function setsDone(
  reads: Reads,
  startsOn: string,
): Promise<{ muscle: TitanMuscleGroup; sets: number }[]> {
  const isAhead = startsOn > reads.today;
  return buildMuscleWeekView({
    sets: isAhead ? [] : await reads.setsBetween(startsOn, addDays(startsOn, 6)),
    catalog: (id) => reads.exercises.getById(id),
    now: new Date(localMidnightIso(startsOn)),
  }).muscles;
}

/** Only muscles with a set. `plan` is undefined when no plan covers the week. */
export async function weekMuscles(
  reads: Reads,
  plan: StoredWeek | undefined,
  startsOn: string,
): Promise<MuscleSets[]> {
  const planned = plan === undefined ? null : plannedSets(reads, plan.days);
  return (await setsDone(reads, startsOn))
    .map(({ muscle, sets }) => ({ muscle, done: sets, planned: planned && planned(muscle) }))
    .filter((one) => one.done > 0 || (one.planned ?? 0) > 0);
}

const LEGS: readonly TitanMuscleGroup[] = ['quads', 'hamstrings', 'glutes', 'calves'];
const TRUNK: readonly TitanMuscleGroup[] = ['abs', 'obliques'];

/** The half of the body the lifts train, or both. Null when a lift's muscles are not known. */
export function partOf(reads: Reads, exerciseIds: readonly string[]): PastWorkoutSummary['part'] {
  const trained = exerciseIds.map((id) => liftOf(reads, id).muscles);
  if (trained.some((muscles) => muscles.length === 0)) return null;
  const limbs = trained.flat().filter((muscle) => !TRUNK.includes(muscle));
  const legs = limbs.filter((muscle) => LEGS.includes(muscle)).length;
  if (limbs.length === 0) return null;
  if (legs === 0) return 'upper';
  return legs === limbs.length ? 'lower' : 'full';
}
