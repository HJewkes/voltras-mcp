// What the lifter changed on the phone for today is what the units train (VW-1298): changed through
// the planner's own source, then started and run through the real commands, on synthetic units.
//
// MUTATION CONTROL: `todays-changes.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSnapshotWithRev } from '../../dashboard/snapshot-builder.js';
import { readTodaysWorkout } from '../../dashboard/read-models/todays-workout.js';
import { LOCAL_USER_ID } from '../../store/types.js';
import { nextWorkout } from '../../tools/plan-tools.js';
import { createStoreSource } from '../../ui/planner/store/source.js';
import type { PlannerSource } from '../../ui/planner/source.js';
import type { PlannerAnswer, TodayWorkout } from '../../ui/planner/types.js';
import { createNextExercise, ownerSessions, readPlace } from '../next-exercise.js';
import { readOfferedLoad } from '../read-offer.js';
import { readRestNext } from '../rest-next.js';
import { readWorkoutOffer, startWorkoutCommand } from '../start-workout.js';
import { confirmCard, HANDLES, planPress, PRESS, seedTraining } from './fixtures/offered-lift.js';
import { planLift, setUpBench, type Bench } from './fixtures/workout-bench.js';

const ROW = 'cable-row';
const PRESS_ROW = 'day-a-1';

let bench: Bench;
let phone: PlannerSource;
let taps = 0;

beforeEach(async () => {
  bench = await setUpBench();
  const { store, exercises } = bench.state;
  await planPress(bench, { targetWeightLbs: 40, targetWeightScale: 'each_unit', notes: 'Slow.' });
  await planLift(bench.state, 'day-a', ROW, 2);
  await confirmCard(bench, HANDLES);
  await seedTraining(bench, 3, 40);
  await store.putTrainingProfile({
    ...{ userId: LOCAL_USER_ID, updatedAt: '2026-01-01T00:00:00Z', avoid: [] },
    gear: { units: 2, bar: true, freeWeights: ['barbell', 'dumbbell'] },
  });
  phone = createStoreSource({ store, exercises, now: () => new Date() });
});

afterEach(async () => {
  vi.useRealTimers();
  await bench.state.store.close();
});

async function shown(): Promise<TodayWorkout> {
  const read = await phone.read({ page: 'today' });
  if (read.kind === 'none' || read.view.workout === null) throw new Error('no workout today');
  return read.view.workout;
}
async function change(answer: object): Promise<void> {
  const whole = { dayId: 'day-a', rowId: PRESS_ROW, ...answer } as PlannerAnswer;
  expect(await phone.answer(whole, `change-${String((taps += 1))}`)).toEqual({ outcome: 'done' });
}
const eachUnit = (lbs: number) => ({ lbs, scale: 'each_unit', reads: 'each_unit' });
async function swapPress(): Promise<string> {
  const press = (await shown()).lifts.find(({ rowId }) => rowId === PRESS_ROW)!;
  const to = press.swaps.find(({ lift }) => lift.freeWeight === null)!.lift.exerciseId;
  await change({ kind: 'swap_today', to });
  return to;
}
async function start(): Promise<void> {
  bench.connect('left', 'right');
  const started = await bench.tap(startWorkoutCommand(), { workoutId: 'day-a' });
  expect(started).toMatchObject({ outcome: 'ok' });
}
const inHand = () => bench.live('left').session!.exerciseId;

describe('a workout started after changes on the phone', () => {
  it('offers the load the lifter chose, not the planned one', async () => {
    await change({ kind: 'load_today', load: eachUnit(30) });
    await start();
    expect(await readOfferedLoad(bench.state)).toMatchObject({ kind: 'offer', perUnitLbs: 30 });
  });

  it('offers the sets the lifter chose', async () => {
    bench.connect('left');
    expect(await readWorkoutOffer(bench.state)).toMatchObject({ exercises: 3, sets: 9 });
    await change({ kind: 'sets_today', sets: 5 });
    expect(await readWorkoutOffer(bench.state)).toMatchObject({ exercises: 3, sets: 11 });
  });

  it('opens on the lift that was swapped in, with its own load', async () => {
    const to = await swapPress();
    const lift = (await shown()).lifts.find(({ rowId }) => rowId === PRESS_ROW)!;
    expect(lift).toMatchObject({ lift: { exerciseId: to }, load: { kind: 'find_it' } });
    await start();
    expect(inHand()).toBe(to);
    // Nobody has lifted it, so there is no number to send.
    expect(await readOfferedLoad(bench.state)).toMatchObject({ kind: 'none' });
  });

  it('shows every screen and the coach the same rows', async () => {
    const to = await swapPress();
    await change({ kind: 'sets_today', sets: 5 });
    const offered = await nextWorkout(bench.state, {});
    const rows = 'plannedExercises' in offered ? offered.plannedExercises : [];
    expect(rows[1]).toMatchObject({ id: PRESS_ROW, exerciseId: to });
    // The note and the weight were about the press.
    expect(rows[1]).not.toHaveProperty('notes');
    expect(rows[1]).not.toHaveProperty('targetWeightLbs');
    await start();
    const wall = await readTodaysWorkout(bench.state, new Date());
    expect(wall!.exercises.map(({ exerciseId }) => exerciseId)).toContain(to);
    const snapshot = await buildSnapshotWithRev(bench.state);
    expect(snapshot.sessionPace).toMatchObject({ plannedSetsRemaining: 11 });
  });
});

describe('a short day', () => {
  const FLY = 'cable-chest-fly';
  beforeEach(() => planLift(bench.state, 'day-a', FLY, 3));

  it('leaves out of the workout what it leaves out on the phone', async () => {
    const { shortDrops } = await shown();
    expect(shortDrops.map(({ exerciseId }) => exerciseId)).toEqual([FLY, ROW]);
    await change({ kind: 'short_today', isShort: true });
    bench.connect('left');
    expect(await readWorkoutOffer(bench.state)).toMatchObject({ exercises: 2, sets: 6 });
  });

  it('keeps what the lifter put first', async () => {
    const chest = { kind: 'muscle', ref: 'chest', level: 'specialize' } as const;
    const dates = { declaredAt: '2026-01-01T00:00:00Z', mesosHeld: 0, horizonWeeks: 6 };
    await bench.state.store.putPriority({ id: 'first', userId: LOCAL_USER_ID, ...chest, ...dates });
    const { shortDrops } = await shown();
    expect(shortDrops.map(({ exerciseId }) => exerciseId)).toEqual([ROW]);
  });

  it('moves on past a lift it left out, also from that lift', async () => {
    await start();
    await change({ kind: 'short_today', isShort: true });
    const next = createNextExercise();
    expect(await next.read(bench.state)).toBeNull();
    await change({ kind: 'short_today', isShort: false });
    expect(await next.read(bench.state)).toMatchObject({ id: ROW });
  });
});

describe('a change while the workout runs', () => {
  it('is offered from then on', async () => {
    await start();
    expect(await readOfferedLoad(bench.state)).toMatchObject({ perUnitLbs: 40 });
    await change({ kind: 'load_today', load: eachUnit(45) });
    expect(await readOfferedLoad(bench.state)).toMatchObject({ perUnitLbs: 45 });
  });

  it('leads from the lift in hand to the one that took its place', async () => {
    await start();
    expect(inHand()).toBe(PRESS);
    const to = await swapPress();
    const next = createNextExercise();
    expect(await next.read(bench.state)).toMatchObject({ id: to });
    expect(await bench.tap(next.command, { exerciseId: to })).toMatchObject({ outcome: 'ok' });
    expect(inHand()).toBe(to);
    expect(await next.read(bench.state)).toMatchObject({ id: ROW });
    expect(await readRestNext(bench.state, null)).not.toMatchObject({ exerciseId: PRESS });
  });

  it('is for the day it was begun, also when it goes on past midnight', async () => {
    const late = new Date().setHours(23, 50, 0, 0);
    vi.useFakeTimers({ toFake: ['Date'], now: late });
    await change({ kind: 'load_today', load: eachUnit(30) });
    await start();
    vi.useFakeTimers({ toFake: ['Date'], now: late + 20 * 60_000 });
    const { rows } = await readPlace(bench.state, ownerSessions(bench.state));
    expect(rows.find(({ id }) => id === PRESS_ROW)).toMatchObject({ targetWeightLbs: 30 });
  });
});

it('leaves the plan as it was', async () => {
  const { store } = bench.state;
  const before = await store.getPlannedExercisesForTemplate('day-a');
  await change({ kind: 'load_today', load: eachUnit(30) });
  await change({ kind: 'sets_today', sets: 5 });
  await swapPress();
  expect(await store.getPlannedExercisesForTemplate('day-a')).toEqual(before);
});
