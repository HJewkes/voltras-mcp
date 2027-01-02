import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { openVersion, sealVersion, verifyVersion } from '../../document/version.js';
import {
  PLAN_DOCUMENT,
  PLAN_PART_NAMES,
  PLAN_SCHEMA,
  PLAN_UPGRADES,
  planProblems,
  type PlanBody,
} from '../schema.js';
import { madeUpExercise, madeUpPlan, madeUpSchedule } from './made-up-plan.js';

const seal = (body: PlanBody) =>
  sealVersion(PLAN_DOCUMENT, { docId: 'program-1', body, parents: [] }, sha256);

describe('a plan document', () => {
  it('hashes the same for the same rows in any order', async () => {
    const body = madeUpPlan({
      schedules: [
        madeUpSchedule('z', 'block-1', 1, '2026-03-02'),
        madeUpSchedule('a', 'block-1', 2, '2026-03-09'),
      ],
    });
    const parts = PLAN_PART_NAMES.map((part) => [part, [...body[part]].reverse()]);

    const turned = { ...body, ...Object.fromEntries(parts) } as PlanBody;

    expect(await seal(turned)).toEqual(await seal(body));
  });

  const plan = madeUpPlan();
  const { target_sets: _sets, ...noSets } = plan.exercises[0]!;
  const AT = 'x';
  it.each<[string, object, string]>([
    ['a missing column', { exercises: [noSets] }, 'body.exercises[0].target_sets is missing'],
    [
      'a word for dumbbells that the store would refuse',
      { exercises: [{ ...plan.exercises[0]!, target_load_basis: 'both' }] },
      'target_load_basis is not what a dumbbell weight counts',
    ],
    [
      'a row whose parent is gone',
      { weeks: plan.weeks.slice(1) },
      'body.workouts holds a row whose',
    ],
    ['a row twice', { weeks: [plan.weeks[0], ...plan.weeks] }, 'body.weeks is out of order'],
    [
      'two schedules with one number',
      { schedules: ['a', 'b'].map((id) => madeUpSchedule(id, 'block-1', 1, '2026-03-02')) },
      'body.schedules is out of order',
    ],
    [
      'a row that is also deleted',
      { deleted: [{ part: 'weeks', id: 'week-1', deletedAt: AT }] },
      'also marked deleted',
    ],
    [
      'an unknown part',
      { deleted: [{ part: 'sessions', id: 'x', deletedAt: AT }] },
      'deleted[0].part is not a part of a plan',
    ],
  ])('refuses %s', (_name, change, problem) => {
    expect(planProblems(plan)).toEqual([]);
    expect(planProblems({ ...plan, ...change }).join()).toContain(problem);
  });

  it('answers for any value at all without throwing, and never quotes one', () => {
    for (const value of [null, undefined, 3, 'private words', [], {}, { weeks: [null] }]) {
      const problems = planProblems(value);
      expect(problems).not.toEqual([]);
      expect(problems.join()).not.toContain('private');
    }
  });

  it('tells parts apart: one id may be used in two of them', () => {
    const shared = madeUpPlan({
      exercises: [madeUpExercise('week-1', 'workout-1')],
      deleted: [{ part: 'exercises', id: 'workout-1', deletedAt: AT }],
    });

    expect(planProblems(shared)).toEqual([]);
  });
});

// Saved as written by the build that introduced each schema. Never edit a saved example: a change
// that fails here has changed the format, and needs a new schema number and an upgrade step.
describe('saved examples', () => {
  const pathOf = (schema: number): URL =>
    new URL(`./fixtures/plan-schema-${schema}.json`, import.meta.url);
  const schemas = Array.from({ length: PLAN_SCHEMA }, (_, i) => i + 1);

  it('has an upgrade step for every older schema', () => {
    expect(PLAN_UPGRADES.map((step) => step.from).sort()).toEqual(schemas.slice(0, -1));
  });

  it.each(schemas)('still opens the one for schema %i', async (schema) => {
    expect(existsSync(pathOf(schema))).toBe(true);
    const saved: unknown = JSON.parse(readFileSync(pathOf(schema), 'utf8'));

    expect(await verifyVersion(saved, sha256)).toMatchObject({ ok: true, version: { schema } });
    expect(await openVersion(PLAN_DOCUMENT, saved, sha256)).toMatchObject({ ok: true });
  });

  it('writes the current one again with the same ids', async () => {
    const saved = JSON.parse(readFileSync(pathOf(PLAN_SCHEMA), 'utf8')) as { body: PlanBody };

    expect(await seal(saved.body)).toEqual(saved);
  });
});
