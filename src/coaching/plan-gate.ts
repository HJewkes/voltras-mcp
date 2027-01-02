// Every plan check, run over a drafted block before anyone sees it (VW-1300).

import { lintFreeWeightInReturnWindow } from '../plan/lint-free-weight-window.js';
import {
  lintPlan,
  lintPriorityMuscleChangedMidBlock,
  lintSameMuscleHighVolumeConsecutiveDays,
  lintWeekWithoutOffDay,
  lintWeeklyVolume,
  type LintPlanExercise,
  type PlanWarning,
} from '../plan/lint-plan.js';
import { lintBeginnerRotation } from '../plan/lint-rotation.js';
import { addDays } from '../plan/block-calendar.js';
import { lintMuscleFrequency } from '../plan/muscle-frequency.js';
import { lintSpecializedMuscleExercises } from '../plan/specialization.js';
import { isLoggedLift } from '../exercises/logged-lift.js';
import { targetMuscles } from '../exercises/muscle-attribution.js';
import { attributionOfExercise } from '../exercises/seed-attribution.js';
import { COACH_CATALOG, priorityMuscles } from './pick-lifts.js';
import type { BlockDraftInput, DraftDay, DraftWeek } from './types.js';

const liftById = (exerciseId: string) => COACH_CATALOG.find(({ id }) => id === exerciseId);

function linted({ lifts }: DraftDay, dayIndex: number): LintPlanExercise[] {
  return lifts.map(({ exerciseId, sets }) => {
    const lift = liftById(exerciseId);
    const muscleGroups = lift === undefined ? [] : targetMuscles(attributionOfExercise(lift));
    return { exerciseId, targetSets: sets, muscleGroups, dayIndex };
  });
}

const exercisesIn = ({ days }: DraftWeek): LintPlanExercise[] => days.flatMap(linted);

function weekWarnings(input: BlockDraftInput, week: DraftWeek): PlanWarning[] {
  const read = { tier: input.tier, confidence: input.tierConfidence };
  const exercises = exercisesIn(week);
  const templates = week.days.map((day, at) => ({
    name: day.name,
    dayLabel: day.weekday,
    exercises: linted(day, at),
  }));
  const specialized = priorityMuscles(input.priorities);
  const freeWeightRows = exercises
    .filter(({ exerciseId }) => isLoggedLift(liftById(exerciseId)))
    .map(({ exerciseId }) => ({ exerciseId, name: liftById(exerciseId)?.name ?? exerciseId }));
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
      freeWeightRows,
      weekStartsOn: addDays(input.startsOn, (week.index - 1) * 7),
      windowEndsOn: input.returning?.windowEndsOn ?? null,
    }),
  ];
}

function blockWarnings(input: BlockDraftInput, weeks: readonly DraftWeek[]): PlanWarning[] {
  const [first, ...later] = weeks;
  if (first === undefined) return [];
  return [
    ...later.flatMap((week) =>
      lintPriorityMuscleChangedMidBlock({
        week1Exercises: exercisesIn(first),
        laterWeekExercises: exercisesIn(week),
        laterWeekOrderIndex: week.index - 1,
      }),
    ),
    ...lintBeginnerRotation({
      previousBlockExerciseIds: input.pastBlocks.at(-1)?.exerciseIds ?? [],
      blockExerciseIds: weeks.flatMap((week) => exercisesIn(week).map((e) => e.exerciseId)),
      tier: input.tier,
      confidence: input.tierConfidence,
    }),
  ];
}

/** What the plan checks say about a block, each thing once however many weeks repeat it. */
export function planWarnings(
  input: BlockDraftInput,
  weeks: readonly DraftWeek[],
): readonly PlanWarning[] {
  const all = [
    ...weeks.flatMap((week) => weekWarnings(input, week)),
    ...blockWarnings(input, weeks),
  ];
  return [...new Map(all.map((warning) => [warning.message, warning])).values()];
}
