import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { type MergeSide } from '../../workout/merge.js';
import { choosePlan, copyPlan, keepForgottenRows, mergePlans } from '../choice.js';
import { arrangePlan, planProblems, type PlanBody } from '../schema.js';
import {
  deleteExercise,
  editExercise,
  madeUpExercise,
  madeUpPlan,
  madeUpSchedule,
} from './made-up-plan.js';

const AT = '2026-03-02T14:00:00.000Z';
const base = madeUpPlan();
const four = editExercise(base, 'exercise-1', { target_sets: 4 });
const five = editExercise(base, 'exercise-1', { target_sets: 5 });
const side = (body: PlanBody, seq: number): MergeSide<PlanBody> => ({
  versionId: String(seq),
  rank: seq,
  seq,
  body,
});
const merge = (shared: PlanBody | null, a: PlanBody, b: PlanBody) =>
  mergePlans(shared, side(a, 1), side(b, 2));
const idsOf = (rows: readonly { readonly id: string }[]): string[] => rows.map((row) => row.id);

describe('two open versions of a plan', () => {
  it('are never mixed or settled by age when both changed', () => {
    const elsewhere = editExercise(base, 'exercise-3', { target_sets: 5 });

    expect(merge(base, four, five)).toBeNull();
    expect(merge(base, five, four)).toBeNull();
    expect(merge(base, four, elsewhere)).toBeNull();
    expect(merge(null, four, base)).toBeNull();
  });

  it('need no choice when they are equal or only one changed', () => {
    expect(merge(null, four, { ...four, weeks: [...four.weeks].reverse() })!.body).toEqual(four);
    expect(merge(base, base, four)!.body).toEqual(four);
    expect(merge(base, four, base)!.body).toEqual(four);
  });
});

describe('two plans and the reasons for their loads', () => {
  const why = (code: string): string => `{"code": "${code}",  "data":{"b":1,"a":2.50}}`;
  const because = (body: PlanBody, code: string): PlanBody =>
    editExercise(body, 'exercise-1', { load_reason_json: why(code) });

  it('need no choice when only the reasons differ, and every device takes the same plan', () => {
    const [a, b] = [because(four, 'a'), because(four, 'b')];

    expect(merge(base, a, b)!.body).toEqual(a);
    expect(merge(base, b, a)!.body).toEqual(a);
    expect(merge(null, b, a)!.body).toEqual(a);
  });

  it('take the changed plan whole when the other changed only a reason', () => {
    expect(merge(base, because(base, 'a'), four)!.body).toEqual(four);
    expect(merge(base, four, because(base, 'a'))!.body).toEqual(four);
  });

  it('keep a reason that changed on one device alone', () => {
    expect(merge(base, base, because(base, 'a'))!.body).toEqual(because(base, 'a'));
  });

  it('still ask when the training differs too', () => {
    expect(merge(base, because(four, 'a'), because(five, 'b'))).toBeNull();
  });
});

describe('the chosen plan', () => {
  const extra = {
    ...five,
    exercises: [...five.exercises, madeUpExercise('exercise-9', 'workout-2')],
  };

  it('holds the chosen rows, and marks deleted what only the other had', () => {
    const chosen = choosePlan(four, [{ body: extra, receivedAt: AT }]);

    expect(chosen.exercises).toEqual(four.exercises);
    expect(chosen.deleted).toEqual([
      ...base.deleted,
      { part: 'exercises', id: 'exercise-9', deletedAt: AT },
    ]);
    expect(planProblems(chosen)).toEqual([]);
  });

  it('keeps a row that the other had deleted, and a deletion of its own', () => {
    const without = deleteExercise(base, 'exercise-2', AT);

    const kept = choosePlan(base, [{ body: without, receivedAt: 'later' }]);
    const gone = choosePlan(without, [{ body: base, receivedAt: 'later' }]);

    expect(idsOf(kept.exercises)).toContain('exercise-2');
    expect(idsOf(gone.exercises)).not.toContain('exercise-2');
    expect(gone.deleted).toContainEqual({ part: 'exercises', id: 'exercise-2', deletedAt: AT });
    expect([planProblems(kept), planProblems(gone)]).toEqual([[], []]);
  });

  it('is the same whichever order the others come in', () => {
    const others = [
      { body: extra, receivedAt: AT },
      { body: { ...extra, deleted: [] }, receivedAt: '2026-01-01' },
    ];

    expect(choosePlan(four, others)).toEqual(choosePlan(four, [...others].reverse()));
  });
});

describe('a pulled plan that forgot rows', () => {
  it('gets them back, but not below a parent that was deleted', () => {
    const forgot = { ...base, exercises: [] };
    const weekGone = arrangePlan({
      ...base,
      weeks: base.weeks.slice(1),
      workouts: [],
      exercises: [],
      deleted: [...base.deleted, { part: 'weeks', id: 'week-1', deletedAt: AT }],
    });

    expect(keepForgottenRows(base, forgot).exercises).toEqual(base.exercises);
    const kept = arrangePlan(keepForgottenRows(base, weekGone));
    expect(idsOf(kept.exercises)).toEqual(['exercise-3']);
    expect(planProblems(kept)).toEqual([]);
  });

  it('is returned as it is when it forgot nothing', () => {
    const pulled = deleteExercise(base, 'exercise-1');

    expect(keepForgottenRows(base, pulled)).toBe(pulled);
    expect(keepForgottenRows(null, pulled)).toBe(pulled);
  });

  it('loses no schedule when two have the same number', () => {
    const own = [...base.schedules, madeUpSchedule('mine', 'block-1', 2, '2026-03-09')];
    const pulled = [...base.schedules, madeUpSchedule('theirs', 'block-1', 2, '2026-03-16')];

    const kept = keepForgottenRows({ ...base, schedules: own }, { ...base, schedules: pulled });

    expect(kept.schedules.map(({ id, seq }) => [id, seq])).toEqual([
      ['schedule-1', 1],
      ['mine', 2],
      ['theirs', 3],
    ]);
  });
});

describe('keeping the other plan as a program of its own', () => {
  const plan = { versionId: 'v'.repeat(64), docId: 'program-1', body: five, receivedAt: AT };

  it('copies every row under new ids, and shares none with the original', async () => {
    const { docId, body } = await copyPlan(plan, 'The other one', sha256);

    expect(docId).not.toBe('program-1');
    expect(planProblems(body)).toEqual([]);
    const before = new Set([five.blocks, five.weeks, five.workouts, five.exercises].flatMap(idsOf));
    const after = [body.blocks, body.weeks, body.workouts, body.exercises].flatMap(idsOf);
    expect(after).toHaveLength(before.size);
    expect(after.filter((id) => before.has(id))).toEqual([]);
    expect(body.exercises.map((row) => row.target_sets).sort()).toEqual([3, 3, 5]);
    expect([...body.workouts, ...body.exercises].map((row) => row.external_id)).toEqual(
      Array(5).fill(null),
    );
  });

  it('is archived, and the same on every device', async () => {
    const first = await copyPlan(plan, 'The other one', sha256);

    expect(first.body.program).toMatchObject({ name: 'The other one', archived_at: AT });
    expect(await copyPlan(plan, 'The other one', sha256)).toEqual(first);
  });
});
