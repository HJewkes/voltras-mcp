// 1. No warning from the existing plan checks, except one named gap.

import { lintFreeWeightInReturnWindow } from '../../../../plan/lint-free-weight-window.js';
import {
  lintPlan,
  lintPriorityMuscleChangedMidBlock,
  lintSameMuscleHighVolumeConsecutiveDays,
  lintWeeklyVolume,
  lintWeekWithoutOffDay,
  type LintPlanExercise,
  type PlanWarning,
} from '../../../../plan/lint-plan.js';
import { lintBeginnerRotation } from '../../../../plan/lint-rotation.js';
import { lintMuscleFrequency } from '../../../../plan/muscle-frequency.js';
import {
  lintSpecializedMuscleExercises,
  specializedMuscles,
} from '../../../../plan/specialization.js';
import type { CoachInput, PlannedDay, PlannedWeek } from '../../../types.js';
import { isFreeWeight, musclesOf } from '../lift-facts.js';
import { dayOffset, plannedWeeks } from '../plan-view.js';
import type { DraftCase, Finding, TierRead } from './finding.js';

const exercisesOf = (days: readonly PlannedDay[]): LintPlanExercise[] =>
  days.flatMap((day, dayIndex) =>
    day.lifts.map(({ exerciseId, sets }) => ({
      exerciseId,
      targetSets: sets,
      muscleGroups: musclesOf(exerciseId),
      dayIndex,
    })),
  );

const inWeekOrder = (days: readonly PlannedDay[]): PlannedDay[] =>
  [...days].sort((a, b) => order(a) - order(b));

const order = ({ weekday }: PlannedDay): number => (weekday === null ? 7 : dayOffset(weekday));

/** Every warning the existing checks give for one week. */
export function weekWarnings(input: CoachInput, week: PlannedWeek): PlanWarning[] {
  const read: TierRead = { tier: input.tier, confidence: input.tierConfidence };
  const days = inWeekOrder(week.days);
  const exercises = exercisesOf(days);
  const templates = days.map((day) => ({
    name: day.name,
    ...(day.weekday === null ? {} : { dayLabel: day.weekday }),
    exercises: exercisesOf([day]),
  }));
  const specialized = specializedMuscles(input.priorities);
  return [
    ...lintPlan({ exercises, ...read }),
    ...lintWeeklyVolume({ exercises, ...read }),
    ...lintSameMuscleHighVolumeConsecutiveDays({ templates, ...read }),
    ...lintWeekWithoutOffDay(templates),
    ...lintMuscleFrequency({ templates, ...read }),
    ...templates.flatMap((day) =>
      lintSpecializedMuscleExercises({ exercises: day.exercises, specialized, ...read }),
    ),
    ...lintFreeWeightInReturnWindow({
      freeWeightRows: freeWeightRows(exercises),
      weekStartsOn: week.startsOn,
      windowEndsOn: input.returning?.windowEndsOn ?? null,
    }),
  ];
}

const freeWeightRows = (exercises: readonly LintPlanExercise[]) =>
  exercises
    .filter(({ exerciseId }) => isFreeWeight(exerciseId))
    .map(({ exerciseId }) => ({ exerciseId, name: exerciseId }));

function blockWarnings(input: CoachInput, weeks: readonly PlannedWeek[]): PlanWarning[] {
  const [first, ...later] = weeks;
  if (first === undefined) return [];
  return [
    ...later.flatMap((week) =>
      lintPriorityMuscleChangedMidBlock({
        week1Exercises: exercisesOf(first.days),
        laterWeekExercises: exercisesOf(week.days),
        laterWeekOrderIndex: week.index - 1,
      }),
    ),
    ...lintBeginnerRotation({
      previousBlockExerciseIds: input.pastBlocks.at(-1)?.exerciseIds ?? [],
      blockExerciseIds: weeks.flatMap((week) =>
        week.days.flatMap((day) => day.lifts.map((lift) => lift.exerciseId)),
      ),
      tier: input.tier,
      confidence: input.tierConfidence,
    }),
  ];
}

export function checkPlanWarnings({ input, draft }: DraftCase): Finding[] {
  const weeks = plannedWeeks(draft, input.startsOn);
  const found = [
    ...weeks.flatMap((week) =>
      weekWarnings(input, week).map((warning) => ({ warning, where: `week ${week.index}` })),
    ),
    ...blockWarnings(input, weeks).map((warning) => ({ warning, where: 'block' })),
  ];
  return found
    .filter(({ warning }) => !isNamedGap(warning, draft))
    .map(({ warning, where }) => ({ check: 1, where, text: warning.code }));
}

/** The one warning that may stay, and only when the draft itself owns up to it twice. */
function isNamedGap(warning: PlanWarning, { gaps, warnings }: DraftCase['draft']): boolean {
  return (
    warning.code === 'specialized_muscle_single_exercise' &&
    gaps.some((gap) => gap.muscle === warning.muscleGroup) &&
    warnings.some((w) => w.code === warning.code && w.muscleGroup === warning.muscleGroup)
  );
}
