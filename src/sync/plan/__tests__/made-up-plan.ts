// A made-up program for tests. Every id, lift and number here is invented.

import { PLAN_COLUMNS, type PlanRow, type PlanTable } from '../columns.js';
import { type PlanBody } from '../schema.js';

const AT = '2026-03-02T12:00:00.000Z';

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

export const madeUpExercise = (
  id: string,
  workoutId: string,
  values: Partial<PlanRow<'planned_exercises'>> = {},
): PlanRow<'planned_exercises'> =>
  rowOf('planned_exercises', {
    id,
    workout_template_id: workoutId,
    exercise_id: 'made-up-row',
    order_index: 0,
    target_sets: 3,
    rest_learning: 1,
    ...values,
  });

export const madeUpSchedule = (
  id: string,
  blockId: string,
  seq: number,
  startsOn: string,
): PlanRow<'block_schedules'> =>
  rowOf('block_schedules', {
    id,
    block_id: blockId,
    seq,
    starts_on: startsOn,
    weeks_count: 2,
    skips_json: '[]',
    kind: 'planned',
    changed_by: 'user',
    declared_at: AT,
  });

/** One block of two weeks, each with one workout of one or two exercises. Arranged. */
export function madeUpPlan(changes: Partial<PlanBody> = {}): PlanBody {
  return {
    program: rowOf('training_programs', { name: 'Made-up program', created_at: AT }),
    blocks: [
      rowOf('training_blocks', { id: 'block-1', order_index: 0, name: 'Base', weeks_count: 2 }),
    ],
    schedules: [madeUpSchedule('schedule-1', 'block-1', 1, '2026-03-02')],
    weeks: [0, 1].map((n) =>
      rowOf('training_weeks', {
        id: `week-${n + 1}`,
        block_id: 'block-1',
        order_index: n,
        is_deload: 0,
      }),
    ),
    workouts: [1, 2].map((n) =>
      rowOf('workout_templates', {
        id: `workout-${n}`,
        week_id: `week-${n}`,
        name: 'Pull',
        order_index: 0,
        external_id: `outside-${n}`,
      }),
    ),
    exercises: [
      madeUpExercise('exercise-1', 'workout-1', {
        target_weight_lbs: 42.5,
        load_reason_json: '{"code":"load_last_block","data":{"isLevel":true}}',
        target_load_basis: 'dumbbell_each',
      }),
      madeUpExercise('exercise-2', 'workout-1', { order_index: 1, exercise_id: 'made-up-curl' }),
      madeUpExercise('exercise-3', 'workout-2', { external_id: 'outside-item' }),
    ],
    deleted: [{ part: 'exercises', id: 'exercise-0', deletedAt: AT }],
    ...changes,
  };
}

export const editExercise = (
  body: PlanBody,
  id: string,
  values: Partial<PlanRow<'planned_exercises'>>,
): PlanBody => ({
  ...body,
  exercises: body.exercises.map((row) => (row.id === id ? { ...row, ...values } : row)),
});

export const deleteExercise = (body: PlanBody, id: string, at = AT): PlanBody => ({
  ...body,
  exercises: body.exercises.filter((row) => row.id !== id),
  deleted: [...body.deleted, { part: 'exercises', id, deletedAt: at }],
});
