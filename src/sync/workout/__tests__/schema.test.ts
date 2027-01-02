import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { RIR_REPORT_KIND } from '../../../store/types.js';
import { sha256 } from '../../__tests__/sha256.js';
import { openVersion, sealVersion, verifyVersion } from '../../document/version.js';
import {
  arrangeWorkout,
  EFFORT_REPORT_KIND,
  WORKOUT_DOCUMENT,
  WORKOUT_SCHEMA,
  WORKOUT_UPGRADES,
  workoutProblems,
  type DeletedWorkout,
  type WorkoutBody,
  type WorkoutContents,
} from '../schema.js';
import { madeUpSet, madeUpWorkout } from './made-up-workout.js';

const AT = '2026-03-02T12:00:00.000Z';
const seal = (body: WorkoutBody) =>
  sealVersion(WORKOUT_DOCUMENT, { docId: 'session-1', body, parents: [] }, sha256);

const backwards = <T>(rows: readonly T[]): T[] => [...rows].reverse();

/** The same workout with every list the other way round and every row's keys in another order. */
function shuffled(body: WorkoutContents): WorkoutContents {
  const turned = {
    ...body,
    sets: backwards(body.sets).map((set) => ({ ...set, reps: backwards(set.reps) })),
    deletedSets: backwards(body.deletedSets),
    reports: backwards(body.reports),
    links: backwards(body.links),
    deletedLinks: backwards(body.deletedLinks),
    idleReps: backwards(body.idleReps),
    rigs: backwards(body.rigs),
  };
  return JSON.parse(JSON.stringify(turned), (_key, value: unknown) =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).reverse())
      : value,
  ) as WorkoutContents;
}

describe('a workout document', () => {
  it('hashes the same for the same content in any order', async () => {
    const body = madeUpWorkout();

    expect(await seal(shuffled(body))).toEqual(await seal(body));
  });

  it('hashes differently when any one thing in it changes', async () => {
    const [first, ...others] = madeUpWorkout().sets;
    const withFirst = (change: object) =>
      madeUpWorkout({ sets: [{ ...first!, ...change }, ...others] });
    const bodies: WorkoutBody[] = [
      madeUpWorkout(),
      withFirst({ row: { ...first!.row, limb: 'right' } }),
      withFirst({ statedEffort: null }),
      withFirst({ statedEffort: { kind: 'exact', rir: 4 } }),
      withFirst({ statedEffort: { kind: 'at_least', rir: 4 } }),
      withFirst({ reps: first!.reps.slice(1) }),
      madeUpWorkout({ deletedSets: [] }),
      madeUpWorkout({ links: [] }),
    ];

    const hashes = await Promise.all(bodies.map(async (body) => (await seal(body)).bodyHash));

    expect(new Set(hashes).size).toBe(bodies.length);
  });

  it('carries JSON columns as their exact text, spacing and key order included', async () => {
    const version = await seal(madeUpWorkout());

    const result = await openVersion(WORKOUT_DOCUMENT, JSON.parse(JSON.stringify(version)), sha256);

    if (!result.ok || result.body.deleted) throw new Error('the workout did not open');
    expect(result.body.sets[2]!.row.settings_json).toBe('{"z": 1, "a": 2}');
    expect(result.body.sets[0]!.reps[0]!.payload).toBe('{"b":1.0, "a":"é"}');
  });

  it('puts reps in rep order, not id order', () => {
    const set = {
      ...madeUpSet('set-a'),
      reps: [
        { id: 'a', rep_index: 10, payload: '{}' },
        { id: 'b', rep_index: 2, payload: '{}' },
      ],
    };

    const body = arrangeWorkout(madeUpWorkout({ sets: [set], rigs: [] })) as WorkoutContents;

    expect(body.sets[0]!.reps.map((rep) => rep.rep_index)).toEqual([2, 10]);
  });

  it('seals a deleted workout with the sets it had', async () => {
    const body: DeletedWorkout = {
      deleted: true,
      deletedAt: AT,
      deletedSets: [{ id: 'set-a', deletedAt: AT }],
    };

    expect((await seal(body)).body).toEqual(body);
  });
});

describe('what a workout body may not hold', () => {
  const [first, ...others] = madeUpWorkout().sets;
  const withRow = (change: object): object => ({
    sets: [{ ...first!, row: { ...first!.row, ...change } }, ...others],
  });
  const { limb: _limb, ...noLimb } = first!.row;
  const report = madeUpWorkout().reports[0]!;

  it.each<[string, object, string]>([
    [
      'a missing column',
      { sets: [{ ...first!, row: noLimb }] },
      'body.sets[0].row.limb is missing',
    ],
    ['an unlisted column', withRow({ setup_id: 's' }), 'row.setup_id is not a known field'],
    ['a NULL that cannot be', withRow({ started_at: null }), 'row.started_at is not text'],
    ['text for a number', withRow({ weight_lbs: '40' }), 'weight_lbs is not a number or null'],
    ['parsed JSON', withRow({ settings_json: {} }), 'settings_json is not text or null'],
    [
      'a workout still open',
      { session: { ...madeUpWorkout().session, ended_at: null } },
      'ended_at',
    ],
    ['a set that is also deleted', { deletedSets: [{ id: 'set-a', deletedAt: AT }] }, 'deleted'],
    [
      'a link that is also deleted',
      { deletedLinks: [{ target: 'planned_exercise', targetId: 'planned-1', deletedAt: AT }] },
      'deleted',
    ],
    ['the same set twice', { sets: [first, first, ...others] }, 'holds a key twice'],
    ['the same rep in two sets', { sets: [first, { ...others[0]!, reps: first!.reps }] }, 'rep id'],
    ['effort as a report', { reports: [{ ...report, kind: 'rir' }] }, 'reports[0].kind'],
    [
      'a bound other than 4',
      { sets: [{ ...first!, statedEffort: { kind: 'at_least', rir: 3 } }] },
      'bound other than 4',
    ],
    ['a rig no set names', { sets: others }, 'a rig no set names'],
    ['an unknown part', { baselines: [] }, 'body.baselines is not a known field'],
  ])('refuses %s', (_name, change, problem) => {
    expect(workoutProblems({ ...madeUpWorkout(), ...change }).join()).toContain(problem);
  });

  it('answers for any value at all without throwing', () => {
    for (const value of [null, undefined, 3, 'x', [], {}, { deleted: true }, { sets: [null] }]) {
      expect(workoutProblems(value)).not.toEqual([]);
    }
  });

  it('never quotes a value', () => {
    const problems = workoutProblems({ ...madeUpWorkout(), deletedSets: 'private words' });

    expect(problems).toEqual(['body.deletedSets is not a list']);
  });

  it('uses the store’s own word for an effort report', () => {
    expect(EFFORT_REPORT_KIND).toBe(RIR_REPORT_KIND);
  });
});

// Saved as written by the build that introduced each schema. Never edit a saved example: a change
// that fails here has changed the format, and needs a new schema number and an upgrade step.
describe('saved examples', () => {
  const pathOf = (schema: number): URL =>
    new URL(`./fixtures/workout-schema-${schema}.json`, import.meta.url);
  const schemas = Array.from({ length: WORKOUT_SCHEMA }, (_, i) => i + 1);

  it('has an upgrade step for every older schema', () => {
    expect(WORKOUT_UPGRADES.map((step) => step.from).sort()).toEqual(schemas.slice(0, -1));
  });

  it.each(schemas)('still opens the one for schema %i', async (schema) => {
    expect(existsSync(pathOf(schema))).toBe(true);
    const saved: unknown = JSON.parse(readFileSync(pathOf(schema), 'utf8'));

    expect(await verifyVersion(saved, sha256)).toMatchObject({ ok: true, version: { schema } });
    expect(await openVersion(WORKOUT_DOCUMENT, saved, sha256)).toMatchObject({ ok: true });
  });

  it('writes the current one again with the same ids', async () => {
    const saved = JSON.parse(readFileSync(pathOf(WORKOUT_SCHEMA), 'utf8')) as {
      body: WorkoutBody;
    };

    expect(await seal(saved.body)).toEqual(saved);
  });
});
