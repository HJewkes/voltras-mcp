// What a device derives from pulled workouts, whatever order they came in (VW-1304). Made-up data.
//
// MUTATION CONTROL: see the sibling `.mutations.json`. Skipping the setups of a workout that arrives
// late but was done early fails "gives what training in order gives, whatever order they arrive in".

import { EMPTY_PHASE, type Phase } from '@voltras/workout-analytics';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bodySideField } from '../../../store/body-side.js';
import { inferExerciseSetups, setupRowId } from '../../../store/exercise-setups.js';
import { type SqlDriver } from '../../../store/driver.js';
import { openNodeDriver } from '../../../store/node-driver.js';
import { SqliteSessionStore } from '../../../store/sqlite-store.js';
import { LOCAL_USER_ID, type StoredRep, type StoredSet } from '../../../store/types.js';
import { seededRandom } from '../../testing/random.js';
import { type WorkoutBody } from '../../workout/schema.js';
import { rederive } from '../rederive.js';
import { markedDocuments } from '../sync-state.js';
import { WorkoutSyncStore } from '../workout-store.js';

const NOW = new Date('2026-03-30T12:00:00.000Z');
const RUNS = Number(process.env.SYNC_RUNS ?? 8);
const RUNS_TIMEOUT_MS = 5_000 + RUNS * 2_000;

interface Side {
  readonly db: SqlDriver;
  readonly rows: SqliteSessionStore;
  readonly sync: WorkoutSyncStore;
}

const sides: Side[] = [];

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(async () => {
  vi.useRealTimers();
  for (const { rows } of sides.splice(0)) await rows.close();
});

function openSide(): Side {
  const db = openNodeDriver(':memory:');
  const rows = SqliteSessionStore.openOn(db, ':memory:');
  const sync = new WorkoutSyncStore({
    store: rows,
    isWorkoutOpen: () => false,
    rederive: (ids) => rederive(rows, ids),
  });
  const side = { db, rows, sync };
  sides.push(side);
  return side;
}

interface MadeUpSet extends Partial<StoredSet> {
  readonly id: string;
  /** How far the handle travels, in metres. */
  readonly rom: number;
  /** Each rep's speed, in m/s. */
  readonly speeds: readonly number[];
  readonly rir?: number;
}

interface MadeUpWorkout {
  readonly id: string;
  readonly day: number;
  readonly sets: readonly MadeUpSet[];
}

/** Slows down enough to count as a failure, for any small `end`. */
const toFailure = (end: number): number[] => [0.6, 0.62, 0.55, end + 0.08, end];
const EASY = [0.6, 0.62, 0.61, 0.6, 0.6];

const at = (day: number, minute = 0): string =>
  new Date(Date.UTC(2026, 2, day, 9, minute)).toISOString();

function rep(setId: string, index: number, speed: number, rom: number): StoredRep {
  const phase: Phase = { ...EMPTY_PHASE, endPosition: rom, peakVelocity: speed };
  const moved = { _totalVelocity: speed * 4, _movementSampleCount: 4, endTime: 900 + index * 10 };
  return {
    id: `${setId}-${index}`,
    setId,
    index,
    repNumber: index + 1,
    concentric: { ...phase, ...moved },
    eccentric: { ...phase, ...moved },
  };
}

function storedSet(workout: MadeUpWorkout, made: MadeUpSet, place: number): StoredSet {
  const { rom, speeds, rir: _rir, ...fields } = made;
  return {
    sessionId: workout.id,
    userId: LOCAL_USER_ID,
    exerciseId: 'made-up-row',
    startedAt: at(workout.day, place * 5),
    endedAt: at(workout.day, place * 5 + 1),
    partial: false,
    weightLbs: 40,
    trainingMode: 'Weight Training',
    setIndexInSession: place + 1,
    reps: speeds.map((speed, index) => rep(made.id, index, speed, rom)),
    ...fields,
  };
}

/** Trains a workout as the tools do: each set's close works out its setup, verdict and baseline. */
async function train({ rows }: Side, workout: MadeUpWorkout): Promise<void> {
  const session = { id: workout.id, startedAt: at(workout.day), kind: 'training' as const };
  await rows.putSession(session);
  for (const [place, made] of workout.sets.entries()) {
    const set = storedSet(workout, made, place);
    await rows.putSet(set);
    if (set.lifter !== undefined) continue;
    const key = { userId: LOCAL_USER_ID, exerciseId: set.exerciseId! };
    await inferExerciseSetups(rows, key);
    await rows.harvestFailureAnchor(set);
    await rows.recalcBaseline({ ...key, ...bodySideField(set) });
    if (made.rir !== undefined) await rows.putReportedRir(set, made.rir);
  }
  await rows.putSession({ ...session, endedAt: at(workout.day, 59) });
}

async function pull(from: Side, to: Side, docIds: readonly string[]): Promise<void> {
  for (const docId of docIds) {
    const { body } = await from.sync.read(docId);
    await apply(to, docId, body!);
  }
}

/** One workout in a run of its own, so that the next one finds everything worked out. */
async function apply({ sync }: Side, docId: string, body: WorkoutBody): Promise<void> {
  const outcome = await sync.apply({
    docId,
    body,
    agreed: { versionId: `version of ${docId}`, bodyHash: 'hash' },
    notes: [],
    resend: false,
    take: [],
  });
  expect(outcome).toBe('applied');
  await sync.tidyUp();
}

/** What the owner's sets give, without the times of the work itself or rows that say nothing. */
function derived({ db }: Side): unknown {
  const all = (sql: string): unknown[] => db.prepare(sql).all();
  return {
    grouping: all(`SELECT id, setup_id FROM sets WHERE exercise_id IS NOT NULL ORDER BY id`),
    setups: all(`SELECT id, label FROM exercise_setups WHERE retired_at IS NULL ORDER BY id`),
    verdicts: all(
      `SELECT set_id, exercise_id, setup_id, side, observed_at, terminal_velocity_mps,
              load_lbs, rep_count, set_index_in_session, session_position_sec, filter_inputs_json,
              filter_verdict, self_reported_rir
         FROM failure_anchors
        WHERE (filter_verdict <> 'not_candidate' OR self_reported_rir IS NOT NULL)
          AND lifter IS NULL AND set_id IN (SELECT id FROM sets WHERE exercise_id IS NOT NULL)
        ORDER BY set_id`,
    ),
    baselines: all(
      `SELECT id, side, setup_id, state, confidence, observed_sessions, anchor_count, anchor_spread,
              last_anchor_at, first_observed_at, invalidation_reason, algorithm_version,
              optimal_mvt, optimal_mvt_error_pct, optimal_mvt_sample_size, optimal_mvt_observed_v1rm
         FROM exercise_baselines WHERE state <> 'COLD' ORDER BY id`,
    ),
  };
}

const baselineOf = ({ rows }: Side, side?: 'left' | 'right') =>
  rows.getBaseline({
    userId: LOCAL_USER_ID,
    exerciseId: 'made-up-row',
    ...(side === undefined ? {} : { side }),
  });

const setupId = (index: number): string =>
  setupRowId({ userId: LOCAL_USER_ID, exerciseId: 'made-up-row' }, index);

const setupOf = async ({ rows }: Side, setId: string): Promise<string | undefined> =>
  (await rows.getSet(setId))?.setupId;

const marks = ({ db }: Side): readonly string[] => markedDocuments(db, 'workout');

/** Each lift keeps to one way of using the units; `made-up-press` is done one side at a time. */
function randomWorkouts(seed: number): MadeUpWorkout[] {
  const random = seededRandom(seed);
  const { pick } = random;
  return Array.from({ length: 7 }, (_, w) => ({
    id: `w${w}`,
    day: 8 + w * 3,
    sets: Array.from({ length: 1 + random.below(4) }, (_unused, s): MadeUpSet => {
      const exerciseId = pick(['made-up-row', 'made-up-row', 'made-up-press']);
      const limb = pick(['left', 'right'] as const);
      return {
        id: `w${w}-${String.fromCharCode(122 - s)}`,
        exerciseId,
        rom: pick([0.3, 0.33, 0.36, 0.42, 0.6]),
        speeds: pick([EASY, toFailure(0.3), toFailure(0.33), toFailure(0.31)]),
        weightLbs: pick([40, 50, 60]),
        // Two sets of one workout may start at the same moment, one on each unit.
        startedAt: at(8 + w * 3, 5 * Math.max(0, s - random.below(2))),
        ...(exerciseId === 'made-up-press' ? { limb, side: limb } : {}),
        ...(random.chance(1 / 6) ? { setPurpose: 'warmup' as const } : {}),
        ...(random.chance(1 / 8) ? { lifter: 'guest' } : {}),
        ...(random.chance(1 / 4) ? { rir: random.below(3) } : {}),
      };
    }),
  }));
}

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const random = seededRandom(seed);
  const rest = [...items];
  return items.map(() => rest.splice(random.below(rest.length), 1)[0]!);
}

describe('workouts that arrive in any order (P12)', () => {
  it(
    'gives what training in order gives, whatever order they arrive in',
    async () => {
      for (let seed = 1; seed <= RUNS; seed += 1) {
        const workouts = randomWorkouts(seed);
        const [trained, pulled] = [openSide(), openSide()];
        for (const workout of workouts) await train(trained, workout);

        await pull(
          trained,
          pulled,
          shuffled(workouts, seed).map(({ id }) => id),
        );

        expect(derived(pulled), `seed ${seed}`).toEqual(derived(trained));
      }
    },
    RUNS_TIMEOUT_MS,
  );

  it(
    'agrees between two devices on a lift done both with and without a side',
    async () => {
      for (let seed = 1; seed <= RUNS; seed += 1) {
        const workouts = randomWorkouts(seed).map((workout) => ({
          ...workout,
          sets: workout.sets.map((set) => ({ ...set, exerciseId: 'made-up-row' })),
        }));
        const [trained, first, second] = [openSide(), openSide(), openSide()];
        for (const workout of workouts) await train(trained, workout);

        const ids = workouts.map(({ id }) => id);
        await pull(trained, first, ids);
        await pull(trained, second, shuffled(ids, seed));

        expect(derived(second), `seed ${seed}`).toEqual(derived(first));
      }
    },
    RUNS_TIMEOUT_MS,
  );

  it(
    'gives what the last versions give, when workouts were changed after the first pull',
    async () => {
      for (let seed = 1; seed <= RUNS; seed += 1) {
        const workouts = randomWorkouts(seed);
        const ids = workouts.map(({ id }) => id);
        const [trained, updated, fresh] = [openSide(), openSide(), openSide()];
        for (const workout of workouts) await train(trained, workout);
        await pull(trained, updated, shuffled(ids, seed));

        changeSets(trained, seed);
        await pull(trained, updated, shuffled(ids, seed + 1));
        await pull(trained, fresh, ids);

        expect(derived(updated), `seed ${seed}`).toEqual(derived(fresh));
      }
    },
    RUNS_TIMEOUT_MS,
  );
});

const CHANGES = [
  `UPDATE sets SET set_purpose = 'warmup' WHERE id = ?`,
  `UPDATE sets SET lifter = 'guest' WHERE id = ?`,
  `UPDATE sets SET limb = 'left', side = 'left' WHERE id = ?`,
  `UPDATE sets SET exercise_id = 'made-up-curl' WHERE id = ?`,
  `UPDATE sets SET exercise_id = NULL WHERE id = ?`,
  `UPDATE sets SET chains_lbs = 20 WHERE id = ?`,
  `DELETE FROM reps WHERE rep_index > 1 AND set_id = ?`,
  `DELETE FROM sets WHERE id = ?`,
];

function changeSets({ db }: Side, seed: number): void {
  const random = seededRandom(seed);
  for (const { id } of db.prepare('SELECT id FROM sets ORDER BY id').all() as { id: string }[]) {
    if (random.chance(1 / 2)) db.prepare(random.pick(CHANGES)).run(id);
  }
}

describe('a workout that arrives late but was done early', () => {
  const LOW = 0.3;
  const HIGH = 0.5;
  const done = (id: string, day: number, ...roms: number[]): MadeUpWorkout => ({
    id,
    day,
    sets: roms.map((rom, s) => ({ id: `${id}-${s}`, rom, speeds: EASY })),
  });

  async function confirm({ rows }: Side, index: number, label: string): Promise<void> {
    const setup = (await rows.getExerciseSetup(setupId(index)))!;
    await rows.putExerciseSetup({ ...setup, label, confirmedAt: NOW.toISOString() });
  }

  const labels = async ({ rows }: Side): Promise<unknown> =>
    (await rows.listExerciseSetups({ userId: LOCAL_USER_ID, exerciseId: 'made-up-row' }))
      .map(({ id, label }) => [id, label])
      .sort();

  /** A device that trained on the high bench, and another that used the low one before it. */
  async function twoBenches(): Promise<{ here: Side; there: Side }> {
    const [here, there] = [openSide(), openSide()];
    await train(here, done('late', 20, HIGH));
    await train(there, done('early', 10, LOW, HIGH));
    return { here, there };
  }

  it('numbers its setups as if it had come first, when the lifter has named none', async () => {
    const { here, there } = await twoBenches();

    await pull(there, here, ['early']);

    expect(await setupOf(here, 'early-0')).toBe(setupId(0));
    expect(await setupOf(here, 'early-1')).toBe(setupId(1));
    expect(await setupOf(here, 'late-0')).toBe(setupId(1));
  });

  it('leaves a confirmed setup its sets and gets no setup itself', async () => {
    const { here, there } = await twoBenches();
    await confirm(here, 0, 'high bench');

    await pull(there, here, ['early']);

    expect(await setupOf(here, 'late-0')).toBe(setupId(0));
    expect(await setupOf(here, 'early-0')).toBeUndefined();
    expect(await setupOf(here, 'early-1')).toBeUndefined();
    expect(await labels(here)).toEqual([[setupId(0), 'high bench']]);
  });

  it('still counts for the baseline when it gets no setup', async () => {
    const { here, there } = await twoBenches();
    await confirm(here, 0, 'high bench');

    await pull(there, here, ['early']);

    expect(await baselineOf(here)).toMatchObject({ observedSessions: 2, state: 'SHAPE_ONLY' });
  });

  it('leaves the name in place when the next set closes, which joins or opens a setup', async () => {
    const { here, there } = await twoBenches();
    await confirm(here, 0, 'high bench');
    await pull(there, here, ['early']);

    await train(here, done('next', 25, HIGH, LOW));

    expect(await setupOf(here, 'late-0')).toBe(setupId(0));
    expect(await setupOf(here, 'next-0')).toBe(setupId(0));
    expect(await setupOf(here, 'next-1')).toBe(setupId(1));
    expect(await setupOf(here, 'early-0')).toBeUndefined();
    expect(await labels(here)).toEqual([
      [setupId(0), 'high bench'],
      [setupId(1), 'setup 2'],
    ]);
  });

  it('joins a confirmed setup when that moves no other set', async () => {
    const [here, there] = [openSide(), openSide()];
    await train(here, done('late', 20, HIGH));
    await confirm(here, 0, 'high bench');
    await train(there, done('early', 10, HIGH));

    await pull(there, here, ['early']);

    expect(await setupOf(here, 'early-0')).toBe(setupId(0));
    expect(await setupOf(here, 'late-0')).toBe(setupId(0));
  });
});

describe('working out again', () => {
  const failures: MadeUpWorkout[] = [3, 9, 15].map((day) => ({
    id: `day-${day}`,
    day: day + 5,
    sets: [
      { id: `set-${day}`, rom: 0.5, speeds: toFailure(0.3), ...(day === 3 ? { rir: 0 } : {}) },
    ],
  }));

  async function trainedAndPulled(): Promise<{ trained: Side; here: Side }> {
    const [trained, here] = [openSide(), openSide()];
    for (const workout of failures) await train(trained, workout);
    await pull(trained, here, ['day-15', 'day-3', 'day-9']);
    return { trained, here };
  }

  it('gives a pulled workout its verdicts, and so a calibrated baseline', async () => {
    const { here } = await trainedAndPulled();

    expect(await baselineOf(here)).toMatchObject({ state: 'CALIBRATED', anchorCount: 3 });
  });

  it('marks no workout to be sent', async () => {
    const { here } = await trainedAndPulled();

    await rederive(here.rows, ['made-up-row']);

    expect(marks(here)).toEqual([]);
  });

  it('changes nothing the second time', async () => {
    const { here } = await trainedAndPulled();
    const before = derived(here);

    await rederive(here.rows, ['made-up-row']);

    expect(derived(here)).toEqual(before);
  });

  it('counts a set once when an older filter had judged it too', async () => {
    const { here } = await trainedAndPulled();
    here.db.prepare(`UPDATE failure_anchors SET filter_version = 'failure-harvest@1.0.0'`).run();

    await rederive(here.rows, ['made-up-row']);

    expect(await baselineOf(here)).toMatchObject({ anchorCount: 3 });
    expect(await here.rows.getReportedRir('set-3')).toBe(0);
  });

  it('works out a setup baseline again when one is there', async () => {
    const { trained, here } = await trainedAndPulled();
    const key = { userId: LOCAL_USER_ID, exerciseId: 'made-up-row', setupId: setupId(0) };
    await here.rows.recalcBaseline(key);
    await train(trained, { id: 'more', day: 25, sets: [{ id: 'm', rom: 0.5, speeds: EASY }] });

    await pull(trained, here, ['more']);

    expect(await here.rows.getBaseline(key)).toMatchObject({ observedSessions: 4 });
  });

  it('fits the speed model again only when there is one', async () => {
    const { trained, here } = await trainedAndPulled();
    const refit = vi.spyOn(SqliteSessionStore.prototype, 'refitRirVelocityModel');
    await rederive(here.rows, ['made-up-row']);
    expect(refit).not.toHaveBeenCalled();

    here.db
      .prepare(
        `INSERT INTO rir_velocity_models (user_id, exercise_id, model_json, fitted_at, sample_size)
         VALUES (?, 'made-up-row', '{}', ?, 1)`,
      )
      .run(LOCAL_USER_ID, at(1));
    await pull(trained, here, ['day-3']);
    expect(refit).toHaveBeenCalledOnce();
    refit.mockRestore();
  });

  it('goes on with the other lifts when one fails, and is asked for all of them again', async () => {
    const { here } = await trainedAndPulled();
    here.db.prepare(`UPDATE reps SET payload = '{}' WHERE set_id = 'set-3'`).run();
    here.db.prepare(`UPDATE sets SET exercise_id = 'made-up-curl' WHERE id = 'set-9'`).run();
    const tidy = here.db.prepare('INSERT INTO sync_tidy (exercise_id) VALUES (?)');
    for (const id of ['made-up-row', 'made-up-curl']) tidy.run(id);

    await expect(here.sync.tidyUp()).rejects.toThrow('1 exercise(s) were not worked out again');

    const key = { userId: LOCAL_USER_ID, exerciseId: 'made-up-curl' };
    expect(await here.rows.getBaseline(key)).toMatchObject({ observedSessions: 1 });
    expect(here.db.prepare('SELECT * FROM sync_tidy').all()).toHaveLength(2);
  });
});
