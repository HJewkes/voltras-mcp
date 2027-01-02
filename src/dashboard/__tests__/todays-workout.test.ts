// Today's list on the start screen: what it says with no unit connected, and when it says nothing
// about a change rather than guess.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  planLift,
  setUpBench,
  type Bench,
} from '../../control/__tests__/fixtures/workout-bench.js';
import { readWorkoutOffer, startWorkoutCommand } from '../../control/start-workout.js';
import { rep } from '../../docs/personas/rep.js';
import type { LiftUnits } from '../../plan/lift-units.js';
import type { StoredPlannedExercise } from '../../store/types.js';
import { loadChange } from '../read-models/load-change.js';
import { readTodaysWorkout } from '../read-models/todays-workout.js';
import type { SessionSummaryPreviousSet } from '../read-models/session-summary-view.js';

const DAY_MS = 86_400_000;
const NOW = new Date('2026-03-10T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY_MS).toISOString();

const planned = (over: Partial<StoredPlannedExercise>): StoredPlannedExercise => ({
  id: 'row',
  workoutTemplateId: 'day-a',
  exerciseId: 'cable-squat',
  orderIndex: 0,
  targetSets: 3,
  ...over,
});
const EACH = planned({ targetWeightLbs: 40, targetWeightScale: 'each_unit' });
const TOTAL = planned({ targetWeightLbs: 80, targetWeightScale: 'bar_total' });
const did = (
  weightLbs: number | null,
  side: 'left' | 'right' | null = null,
  isBarTotal = false,
): SessionSummaryPreviousSet => ({ weightLbs, loadLabel: '', repCount: 8, side, isBarTotal });

describe('the change since last time', () => {
  it.each<[string, StoredPlannedExercise, LiftUnits, SessionSummaryPreviousSet[], number?]>([
    ['up on one unit', EACH, 'one_unit', [did(35)], 5],
    ['same on one unit', EACH, 'one_unit', [did(40), did(35)], 0],
    ['down on two handles', EACH, 'separate', [did(45, 'left'), did(45, 'right')], -5],
    ['a bar compares totals', TOTAL, 'shared_bar', [did(70, null, true)], 10],
    ['a bar last done on one unit', TOTAL, 'shared_bar', [did(70)]],
    ['one unit last done as a bar total', EACH, 'one_unit', [did(80, null, true)]],
    ['two handles last done on one', EACH, 'separate', [did(80)]],
    ['one unit last done on two', EACH, 'one_unit', [did(20, 'left'), did(20, 'right')]],
    ['two sides that differed', EACH, 'separate', [did(40, 'left'), did(35, 'right')]],
    ['a set with no load', EACH, 'one_unit', [did(35), did(null)]],
    ['no planned load', planned({}), 'one_unit', [did(35)]],
    [
      'a scale nobody stated',
      planned({ targetWeightLbs: 80 }),
      'shared_bar',
      [did(70, null, true)],
    ],
  ])('%s', (_name, row, lift, last, change) => {
    expect(loadChange(row, lift, last)).toBe(change);
  });
});

describe("today's workout", () => {
  let bench: Bench;
  beforeEach(async () => {
    bench = await setUpBench();
  });
  afterEach(() => bench.state.store.close());

  const makePlan = (createdAt: string) =>
    bench.state.store.putTrainingProgram({ id: 'prog', name: 'Plan', createdAt });

  it('lists every lift with no unit connected, and still offers no start', async () => {
    const today = await readTodaysWorkout(bench.state, NOW);
    expect(today).toMatchObject({ id: 'day-a' });
    expect(today!.exercises.map(({ exerciseId }) => exerciseId)).toEqual([
      'barbell-row',
      'cable-chest-press',
    ]);
    expect(today!.exercises.every((lift) => !('changeLbs' in lift))).toBe(true);
    expect(await readWorkoutOffer(bench.state)).toBeNull();
  });

  it('names the same workout as the Start button', async () => {
    bench.connect('left');
    const offer = await readWorkoutOffer(bench.state);
    const today = await readTodaysWorkout(bench.state, NOW);
    expect({ id: today!.id, name: today!.name }).toEqual({ id: offer!.id, name: offer!.name });
  });

  it('dates a plan nobody has used for weeks, and no other', async () => {
    await makePlan(ago(60));
    expect((await readTodaysWorkout(bench.state, NOW))!.oldPlanFrom).toBe(ago(60).slice(0, 10));
    await bench.state.store.putSession({ id: 's', startedAt: ago(3), endedAt: ago(3) });
    const link = { id: 'link', sessionId: 's', workoutTemplateId: 'day-a', assignedAt: ago(3) };
    await bench.state.store.putProgramAssignment(link);
    expect(await readTodaysWorkout(bench.state, NOW)).not.toHaveProperty('oldPlanFrom');
    await makePlan(ago(2));
    expect(await readTodaysWorkout(bench.state, NOW)).not.toHaveProperty('oldPlanFrom');
  });

  describe('the look at it', () => {
    const PRESS = 'cable-chest-press';
    /** A done set of the press, in a session that answers `templateId`. */
    async function done(id: string, days: number, templateId: string | null, lbs?: number) {
      const { store } = bench.state;
      const at = { startedAt: ago(days), endedAt: ago(days) };
      await store.putSession({ id, ...at, exerciseId: PRESS, kind: 'training' });
      await store.putSet({
        id: `${id}-set`,
        sessionId: id,
        userId: 'local',
        exerciseId: PRESS,
        ...at,
        partial: false,
        setPurpose: 'working',
        ...(lbs === undefined ? {} : { weightLbs: lbs }),
        reps: [0, 1].map((index) => rep(`${id}-set`, index, 0.5)),
      });
      if (templateId === null) return;
      const link = { id: `${id}-link`, sessionId: id, workoutTemplateId: templateId };
      await store.putProgramAssignment({ ...link, assignedAt: ago(days) });
    }
    /** Two earlier workouts of the same name, and one of another. */
    async function addEarlierWeek() {
      const { store } = bench.state;
      await store.putTrainingWeek({ id: 'w0', blockId: 'block', orderIndex: -1, isDeload: false });
      await store.putWorkoutTemplate({ id: 'old-a', weekId: 'w0', name: 'Day-A ', orderIndex: 0 });
      await store.putWorkoutTemplate({ id: 'old-c', weekId: 'w0', name: 'day-c', orderIndex: 1 });
      await store.putWorkoutTemplate({ id: 'first', weekId: 'w0', name: 'day-a', orderIndex: 2 });
    }
    const readLook = async () => (await readTodaysWorkout(bench.state, NOW))!.look;

    it('has the muscles the lifts target, most sets first, and the estimate of the clock', async () => {
      await planLift(bench.state, 'day-a', PRESS, 2);
      const today = (await readTodaysWorkout(bench.state, NOW))!;
      expect(today.look.muscles[0]).toEqual({ muscle: 'chest', sets: 6 });
      expect(today.plannedMinutes).toBeGreaterThan(0);
    });

    it('has no last time and no history with nothing logged', async () => {
      const { look, exercises } = (await readTodaysWorkout(bench.state, NOW))!;
      expect(look.lastTime).toBeNull();
      const none = { isBarTotal: false, weeks: [], last: null };
      expect(exercises.map(({ history }) => history)).toEqual([none, none]);
    });

    it('gives a lift its own last session and weeks, whatever workout they were in', async () => {
      const today = Math.round((Date.now() - NOW.getTime()) / DAY_MS);
      await done('older', 10 - today, null, 100);
      await done('newer', 3 - today, null, 110);
      const { exercises } = (await readTodaysWorkout(bench.state, new Date()))!;
      const { history } = exercises.find(({ exerciseId }) => exerciseId === PRESS)!;
      expect(history.weeks.map(({ lbs }) => lbs)).toEqual([100, 110]);
      expect(history.last).toMatchObject({ sets: 1, reps: 2, volumeLbs: 220 });
    });

    it('has no weeks for a lift last done long ago, and still its last time', async () => {
      await done('old', 200, null, 100);
      const { exercises } = (await readTodaysWorkout(bench.state, NOW))!;
      const { history } = exercises.find(({ exerciseId }) => exerciseId === PRESS)!;
      expect(history).toMatchObject({ weeks: [], last: { sets: 1 } });
    });

    it('takes the last time from the newest workout of the same name', async () => {
      await addEarlierWeek();
      await done('older', 14, 'first', 100);
      await done('newer', 7, 'old-a', 110);
      await done('other', 2, 'old-c', 200);
      await done('loose', 1, null, 300);
      expect((await readLook()).lastTime).toEqual({
        startedAt: ago(7),
        sets: 1,
        reps: 2,
        volumeLbs: 220,
        leftOutSets: 0,
      });
    });

    it('counts a set with no load as left out, and gives no total from it', async () => {
      await addEarlierWeek();
      await done('s', 7, 'old-a');
      await done('t', 7, 'old-c', 50);
      expect((await readLook()).lastTime).toMatchObject({ volumeLbs: null, leftOutSets: 1 });
    });
  });

  it('stays on the workout that is open', async () => {
    bench.connect('left');
    const tapped = await bench.tap(startWorkoutCommand(bench.deps), { workoutId: 'day-a' });
    expect(tapped).toMatchObject({ outcome: 'ok' });
    expect(await readTodaysWorkout(bench.state)).toMatchObject({ id: 'day-a' });
  });

  it('is null while a session with no planned workout is open', async () => {
    bench.connect('left');
    await bench.deps.handlers['session.start']({ slot: 'left', exerciseId: 'cable-chest-press' });
    expect(bench.live('left').session).toBeDefined();
    expect(await readTodaysWorkout(bench.state)).toBeNull();
  });

  it('is null when every planned workout is done', async () => {
    await bench.state.store.putSession({ id: 's', startedAt: ago(1), endedAt: ago(1) });
    for (const id of ['day-a', 'day-b']) {
      const link = { id, sessionId: 's', workoutTemplateId: id, assignedAt: ago(1) };
      await bench.state.store.putProgramAssignment(link);
    }
    expect(await readTodaysWorkout(bench.state, NOW)).toBeNull();
  });

  it('keeps the plan order when a lift is planned twice', async () => {
    await planLift(bench.state, 'day-a', 'barbell-row', 2);
    const { exercises } = (await readTodaysWorkout(bench.state, NOW))!;
    expect(exercises.map(({ order }) => order)).toEqual([0, 1, 2]);
  });
});
