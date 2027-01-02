// Skipping a lift on one bar while the lifter goes on without a unit (VW-1301), through the real
// runner and handlers, on synthetic units.
//
// MUTATION CONTROL: `skip-exercise.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../logger.js';
import { noteSlotDisconnect } from '../../state/load-state.js';
import { setAsideUnit } from '../../state/set-aside.js';
import { createNextExercise } from '../next-exercise.js';
import { readRestNext } from '../rest-next.js';
import { readSkippable, skipExerciseCommand } from '../skip-exercise.js';
import { startWorkoutCommand } from '../start-workout.js';
import { takeLoads } from './fixtures/load-units.js';
import { BAR, HANDLES, PRESS } from './fixtures/offered-lift.js';
import { planLift, setUpBench, type Bench } from './fixtures/workout-bench.js';

const ROW = 'cable-row';
const CURL = 'cable-bicep-curl';
const FLY = 'cable-chest-fly';
let bench: Bench;

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

const card = (exerciseId: string, setup = BAR) =>
  bench.state.store.putExerciseSetup({
    id: `setup-${exerciseId}`,
    userId: 'local',
    exerciseId,
    label: 'setup 1',
    detectedAt: '2026-01-01T00:00:00.000Z',
    confirmedAt: '2026-01-01T00:00:00.000Z',
    card: setup,
  });
const plan = async (...lifts: string[]) => {
  for (const [index, lift] of lifts.entries())
    await planLift(bench.state, 'day-a', lift, index + 2);
};
const start = (input: object = {}) =>
  bench.tap(startWorkoutCommand(), { workoutId: 'day-a', ...input });
const skip = (exerciseId: string) => bench.tap(skipExerciseCommand(), { exerciseId });
const next = (exerciseId: string) => bench.tap(createNextExercise().command, { exerciseId });
const readNext = () => createNextExercise().read(bench.state);
const nameOf = (id: string) => bench.state.exercises.getById(id)!.name;
const lift = (id: string) => ({ id, name: nameOf(id) });
const refused = (error: string) => ({ outcome: 'refused', error });

function goOnWithoutLeft(): void {
  for (const side of ['left', 'right']) {
    takeLoads(bench, side, 20);
    bench.live(side).applySettings({ deviceId: `unit-${side}` });
  }
  const left = bench.state.slots.get('left')!;
  Object.assign(left.client, { isConnected: false, motorState: 'unknown' });
  noteSlotDisconnect(left, true);
  setAsideUnit(bench.state, 'unit-left');
}

/** Both units are in the press. The left one drops, and the lifter goes on without it. */
async function inPressWithoutLeft(): Promise<void> {
  bench.connect('left', 'right');
  await start();
  goOnWithoutLeft();
}

const marks = async (side = 'right') => {
  const { sessionId } = bench.live(side).session!;
  return bench.state.store.getSelfReportsForSession(sessionId, 'exercise_skipped');
};
const skippedLifts = async () => (await marks()).map(({ valueText }) => valueText);

describe('the next lift needs both units on one bar', () => {
  beforeEach(async () => {
    await plan(ROW, CURL, FLY);
    await card(ROW);
    await inPressWithoutLeft();
  });

  it('the refusal names it as plain data', async () => {
    const report = await next(ROW);
    expect(report).toMatchObject(refused('bar_needs_both_units'));
    expect(report).toMatchObject({ result: { exercise: lift(ROW) } });
    expect(await readSkippable(bench.state)).toEqual(lift(ROW));
  });

  it('reading it, or trying to go on, skips nothing', async () => {
    await readSkippable(bench.state);
    await next(ROW);
    expect(await marks()).toEqual([]);
    expect(await readNext()).toBeNull();
  });

  it('a skip marks it, stays on the lift in hand, and offers the one after it', async () => {
    const report = await skip(ROW);
    expect(report).toMatchObject({ outcome: 'ok', result: { skipped: lift(ROW) } });
    expect(await skippedLifts()).toEqual([ROW]);
    expect(bench.live('right').session?.exerciseId).toBe(PRESS);
    expect(await readNext()).toEqual(lift(CURL));
    expect(await readSkippable(bench.state)).toBeNull();
    expect(await next(CURL)).toMatchObject({ outcome: 'ok' });
  });

  it('a skip records no set and sends nothing to a unit', async () => {
    const { sessionId } = bench.live('right').session!;
    await skip(ROW);
    expect(await bench.state.store.getSetsForSession(sessionId)).toEqual([]);
    expect(bench.writes).toEqual([]);
  });

  it('the one after it can be skipped too, until none is left', async () => {
    await card(CURL);
    await card(FLY);
    for (const id of [ROW, CURL, FLY]) expect(await skip(id)).toMatchObject({ outcome: 'ok' });
    expect(await skippedLifts()).toEqual([ROW, CURL, FLY]);
    expect(await next(FLY)).toMatchObject(refused('last_exercise'));
    expect(await skip(FLY)).toMatchObject(refused('last_exercise'));
  });

  it('a second tap for the same lift skips no other', async () => {
    await card(CURL);
    await skip(ROW);
    expect(await skip(ROW)).toMatchObject(refused('next_changed'));
    expect(await skippedLifts()).toEqual([ROW]);
  });

  it('it stays skipped after the unit is back', async () => {
    await skip(ROW);
    Object.assign(bench.state.slots.get('left')!.client, {
      isConnected: true,
      motorState: 'unloaded',
    });
    expect(await readNext()).toEqual(lift(CURL));
  });

  it('a skip that could not be stored is not a skip', async () => {
    vi.spyOn(bench.state.store, 'putSelfReport').mockRejectedValue(new Error('synthetic'));
    expect(await skip(ROW)).toMatchObject({ outcome: 'failed', error: 'skip_not_saved' });
    expect(await readSkippable(bench.state)).toEqual(lift(ROW));
  });

  it('not when a rep opens a set while the plan is read', async () => {
    const { store } = bench.state;
    const real = store.getPlannedExercisesForTemplate.bind(store);
    vi.spyOn(store, 'getPlannedExercisesForTemplate').mockImplementation((id) => {
      const startedAt = new Date().toISOString();
      bench.live('right').startSet({ setId: 's', startedAt, reps: [], status: 'active' } as never);
      return real(id);
    });
    expect(await skip(ROW)).toMatchObject(refused('set_open'));
    expect(await marks()).toEqual([]);
  });
});

describe('what cannot be skipped', () => {
  it('a lift one unit can do', async () => {
    await plan(ROW);
    await card(ROW, HANDLES);
    await inPressWithoutLeft();
    expect(await skip(ROW)).toMatchObject(refused('not_skippable'));
    expect(await marks()).toEqual([]);
  });

  it('a lift on one bar while both units are there', async () => {
    await plan(ROW);
    await card(ROW);
    bench.connect('left', 'right');
    await start();
    expect(await skip(ROW)).toMatchObject(refused('not_skippable'));
    expect(await readSkippable(bench.state)).toBeNull();
    expect(await next(ROW)).toMatchObject({ outcome: 'ok' });
  });

  it('a lift later in the plan', async () => {
    await plan(ROW, CURL);
    await card(ROW);
    await card(CURL);
    await inPressWithoutLeft();
    expect(await skip(CURL)).toMatchObject(refused('next_changed'));
  });

  it('anything, with no workout open', async () => {
    bench.connect('right');
    expect(await skip(ROW)).toMatchObject(refused('no_session'));
  });
});

describe('the rest screen', () => {
  it('leads past a skipped lift', async () => {
    await plan(ROW, CURL);
    await card(ROW);
    await inPressWithoutLeft();
    await skip(ROW);
    const { sessionId } = bench.live('right').session!;
    const startedAt = new Date().toISOString();
    const sets = ['a', 'b', 'c'].map((id) => ({
      id,
      sessionId,
      exerciseId: PRESS,
      startedAt,
      endedAt: startedAt,
      setPurpose: 'working',
      purposeStated: true,
      firmwareRepCount: 8,
      reps: [],
    }));
    vi.spyOn(bench.state.store, 'getSetsForSession').mockImplementation((id) =>
      Promise.resolve(id === sessionId ? (sets as never) : []),
    );
    const after = await readRestNext(bench.state, await readNext());
    expect(after).toMatchObject({ exerciseId: CURL });
  });
});

describe('a workout whose first lift needs both units on one bar', () => {
  beforeEach(async () => {
    await plan(ROW, CURL);
    await card(PRESS);
    bench.connect('left', 'right');
    goOnWithoutLeft();
  });

  it('is refused, and the refusal names the lift', async () => {
    const report = await start();
    expect(report).toMatchObject(refused('bar_needs_both_units'));
    expect(report).toMatchObject({ result: { exercise: lift(PRESS) } });
  });

  it('starts on the next lift once the tap names the first', async () => {
    expect(await start({ skipExerciseIds: [PRESS] })).toMatchObject({ outcome: 'ok' });
    expect(bench.live('right').session?.exerciseId).toBe(ROW);
    expect(await skippedLifts()).toEqual([PRESS]);
    expect(bench.writes).toEqual([]);
  });

  it('asks again when the next one needs a bar too', async () => {
    await card(ROW);
    const again = await start({ skipExerciseIds: [PRESS] });
    expect(again).toMatchObject({ outcome: 'refused', result: { exercise: lift(ROW) } });
    expect(await start({ skipExerciseIds: [PRESS, ROW] })).toMatchObject({ outcome: 'ok' });
    expect(bench.live('right').session?.exerciseId).toBe(CURL);
    expect(await skippedLifts()).toEqual([PRESS, ROW]);
  });

  it('does not start when nothing is left', async () => {
    await card(ROW);
    await card(CURL);
    const report = await start({ skipExerciseIds: [PRESS, ROW, CURL] });
    expect(report).toMatchObject(refused('nothing_left'));
    expect(await bench.openRows()).toEqual([]);
  });

  it('starts, and says so, when the skip could not be stored', async () => {
    vi.spyOn(bench.state.store, 'putSelfReport').mockRejectedValue(new Error('synthetic'));
    const report = await start({ skipExerciseIds: [PRESS] });
    expect(report).toMatchObject({ outcome: 'failed', error: 'skip_not_saved' });
    expect(bench.live('right').session?.exerciseId).toBe(ROW);
  });
});

it('a start never skips a lift the units can do', async () => {
  await plan(ROW);
  bench.connect('left', 'right');
  await start({ skipExerciseIds: [PRESS] });
  expect(bench.live('right').session?.exerciseId).toBe(PRESS);
  expect(await marks()).toEqual([]);
});
