import type { TitanMuscleGroup } from '../../../src/exercises/muscle-map';
import type { MuscleSets, PlanWeek } from '../../../src/ui/planner/types';

/** Stand-in until the shared one lands. */
export const muscleName = (muscle: TitanMuscleGroup): string => {
  const words = muscle.replace('_', ' ').replace('delts', 'shoulders');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
export const weekMuscles = (week: PlanWeek): readonly MuscleSets[] =>
  (week as { muscles?: readonly MuscleSets[] }).muscles ?? [];
