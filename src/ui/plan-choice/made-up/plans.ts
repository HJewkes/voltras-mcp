// Made-up plans for the plan question page. Every name, lift and number here is invented.

import { PLAN_COLUMNS, type PlanRow, type PlanTable } from '../../../sync/plan/columns.js';
import { arrangePlan, type PlanBody } from '../../../sync/plan/schema.js';
import type { LiftLookup } from '../changes.js';

const AT = '2027-01-04T12:00:00.000Z';
const LIFTS: Record<string, string> = {
  squat: 'Squat',
  press: 'Chest press',
  row: 'Cable row',
  curl: 'Curl',
  'split-squat': 'Split squat',
};

export const madeUpLift: LiftLookup = (id) => ({
  name: LIFTS[id] ?? id,
  units: id === 'squat' ? 'shared_bar' : id === 'split-squat' ? 'two_dumbbells' : 'one_unit',
});

/** Every column of a row null, then the given ones. */
function rowOf<Table extends PlanTable>(
  table: Table,
  values: Partial<PlanRow<Table>>,
): PlanRow<Table> {
  const nulls = Object.entries(PLAN_COLUMNS[table])
    .filter(([, rule]) => rule.use === 'synced')
    .map(([name]) => [name, null]);
  return { ...Object.fromEntries(nulls), ...values } as PlanRow<Table>;
}

type Exercise = PlanRow<'planned_exercises'>;
const exercise = (workout: string, lift: string, values: Partial<Exercise>): Exercise =>
  rowOf('planned_exercises', {
    ...{ id: `${workout}-${lift}`, workout_template_id: workout, exercise_id: lift },
    ...{ order_index: 0, target_sets: 3, target_reps_low: 8, target_reps_high: 10 },
    ...{ rest_sec: 120, rest_learning: 1, ...values },
  });

/** A program with one block of four weeks, two workouts a week. */
export function madeUpProgram(name: string, startsOn: string): PlanBody {
  const weeks = [1, 2, 3, 4];
  const days = weeks.flatMap((week) =>
    ['Legs', 'Upper body'].map((day, i) => ({ week, day, i, id: `w${week}-d${i + 1}` })),
  );
  return arrangePlan({
    program: rowOf('training_programs', { name, created_at: AT }),
    blocks: [
      rowOf('training_blocks', { id: 'base', order_index: 0, name: 'Base', weeks_count: 4 }),
    ],
    schedules: [
      rowOf('block_schedules', {
        ...{ id: 'dates', block_id: 'base', seq: 1, starts_on: startsOn, weeks_count: 4 },
        ...{ skips_json: '[]', kind: 'planned', changed_by: 'user', declared_at: AT },
      }),
    ],
    weeks: weeks.map((week) =>
      rowOf('training_weeks', {
        ...{ id: `w${week}`, block_id: 'base', order_index: week - 1 },
        is_deload: week === 4 ? 1 : 0,
      }),
    ),
    workouts: days.map(({ id, week, day, i }) =>
      rowOf('workout_templates', { id, week_id: `w${week}`, name: day, order_index: i }),
    ),
    exercises: days.flatMap(({ id, i }) =>
      i === 0
        ? [
            exercise(id, 'squat', { target_weight_lbs: 180, target_weight_scale: 'bar_total' }),
            exercise(id, 'split-squat', { order_index: 1, target_weight_lbs: 30 }),
          ]
        : [
            exercise(id, 'press', { target_weight_lbs: 70, target_weight_scale: 'each_unit' }),
            exercise(id, 'row', { order_index: 1, target_weight_lbs: 85 }),
          ],
    ),
    deleted: [],
  });
}

/** `plan` with these columns changed wherever it has `lift`, in the given weeks. */
export const withLift = (
  plan: PlanBody,
  lift: string,
  values: Partial<Exercise>,
  weeks: readonly number[] = [1, 2, 3, 4],
): PlanBody => ({
  ...plan,
  exercises: plan.exercises.map((row) =>
    row.exercise_id === lift && weeks.some((week) => row.id.startsWith(`w${week}-`))
      ? { ...row, ...values }
      : row,
  ),
});

export const withCurls = (plan: PlanBody): PlanBody =>
  arrangePlan({
    ...plan,
    exercises: [
      ...plan.exercises,
      ...[1, 2, 3].map((week) => exercise(`w${week}-d2`, 'curl', { order_index: 2 })),
    ],
  });

export const startingOn = (plan: PlanBody, startsOn: string): PlanBody => ({
  ...plan,
  schedules: plan.schedules.map((row) => ({ ...row, starts_on: startsOn })),
});
