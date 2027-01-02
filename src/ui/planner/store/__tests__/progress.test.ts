// The Progress pages read from a made-up plan and log (VW-1298).
//
// MUTATION CONTROL. See the sibling `.mutations.json`.

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { HISTORY_SEED_EXERCISES } from '../../../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../../../exercises/seed-catalog.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredGoalTarget,
} from '../../../../store/types.js';
import { openTestStore } from '../../../../store/__tests__/open-test-store.js';
import type { PlannerQuery, ViewOf } from '../../types.js';
import { createStoreSource } from '../source.js';
import {
  at,
  BAR,
  BARBELL,
  BLOCK_START,
  DUMBBELLS,
  exercises,
  HANDLES,
  LOGGED,
  madeUpStore,
  NO_CARD,
  nowOn,
  putBarSession,
  putSession,
  TODAY,
} from './made-up-store.js';

let store: SessionStore;
beforeAll(() => setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]));
afterEach(() => store.close());

const read = <Q extends PlannerQuery>(query: Q, on = TODAY) =>
  createStoreSource({ store, exercises, now: nowOn(on) }).read(query);

async function view<Q extends PlannerQuery>(query: Q, on = TODAY): Promise<ViewOf<Q>> {
  const found = await read(query, on);
  if (found.kind === 'none') throw new Error(`nothing to read for ${query.page}`);
  return found.view;
}

const row = (lbs: number, reps: number) => ({ exerciseId: HANDLES, lbs, reps: [reps] });
const weigh = (on: string, bodyweightLbs: number) =>
  store.putBodyMetric({ userId: LOCAL_USER_ID, measuredAt: at(on, '08:00'), bodyweightLbs });

describe('a workout on practice units', () => {
  const calendarOf = (isPractice?: boolean) =>
    createStoreSource({ store, exercises, now: nowOn(TODAY), isPractice }).read({
      page: 'calendar',
    });

  it('shows on the pages that look back of a practice app, and nowhere else', async () => {
    store = await madeUpStore();
    const all = await view({ page: 'calendar' });
    await store.setSessionKind([all.workouts[0]!.sessionId], 'test');

    expect(await calendarOf(true)).toEqual({ kind: 'found', view: all });
    expect(await calendarOf()).toMatchObject({ view: { workouts: all.workouts.slice(1) } });
  });
});

describe('past workouts', () => {
  it('lists each visit once, newest first, two units and all', async () => {
    store = await madeUpStore();
    const { workouts } = await view({ page: 'calendar' });
    expect(workouts.map(({ on, name, sets }) => `${on} ${name} ${sets}`)).toEqual([
      '2026-10-09 Pull 2',
      '2026-10-07 Push 3',
      '2026-10-05 Legs 3',
      '2026-10-02 Pull 2',
      '2026-09-30 Push 3',
      '2026-09-28 Legs 3',
    ]);
    expect(workouts.map(({ part }) => part)).toEqual(
      ['upper', 'upper', 'lower'].concat(['upper', 'upper', 'lower']),
    );
  });

  it("puts a day's unplanned lifts with its workout, and names a day with no plan as such", async () => {
    store = await madeUpStore();
    await putSession(store, { id: 'extra', on: '2026-10-09', time: '18:30' }, [row(30, 15)]);
    await putSession(store, { id: 'alone', on: '2026-10-10' }, [row(30, 15)]);
    const { workouts } = await view({ page: 'calendar' });
    expect(workouts.slice(0, 2)).toMatchObject([
      { on: '2026-10-10', name: 'Unplanned workout' },
      { on: '2026-10-09', name: 'Pull' },
    ]);
  });

  it('leaves out a session with no set, and one still open', async () => {
    store = await madeUpStore();
    await putSession(store, { id: 'empty', on: '2026-10-12' }, []);
    await store.putSession({ id: 'open', startedAt: at(TODAY, '14:00'), kind: 'training' });
    await store.putSet({
      ...{ id: 'open-set', sessionId: 'open', userId: LOCAL_USER_ID, exerciseId: HANDLES },
      ...{ startedAt: at(TODAY, '14:05'), endedAt: at(TODAY, '14:06'), partial: false },
      ...{ ...LOGGED, loggedReps: 5, reps: [] },
    });
    expect((await view({ page: 'calendar' })).workouts[0]!.on).toBe('2026-10-09');
  });

  it('opens from either unit, with its work and the workouts beside it', async () => {
    store = await madeUpStore();
    const past = await view({ page: 'past_workout', sessionId: 'push-1-right' });
    // 134 lb on the bar for 10, 9 and 8.
    expect(past.workout).toMatchObject({ name: 'Push', sets: 3, reps: 27, liftedLbs: 134 * 27 });
    expect(past.before).toMatchObject({ on: '2026-10-05', name: 'Legs' });
    expect(past.after).toMatchObject({ on: '2026-10-09', name: 'Pull' });
  });

  it('does not know the weight lifted when one set has no load', async () => {
    store = await madeUpStore();
    const bare = { exerciseId: HANDLES, reps: [12] };
    await putSession(store, { id: 'bare', on: '2026-10-12' }, [row(65, 10), bare]);
    const { workout } = await view({ page: 'past_workout', sessionId: 'bare' });
    expect(workout.liftedLbs).toBeNull();
  });

  it('counts both dumbbells in the weight lifted', async () => {
    store = await madeUpStore();
    const set = { ...LOGGED, loadBasis: 'dumbbell_each' } as const;
    const press = { exerciseId: DUMBBELLS, lbs: 50, reps: [10], set };
    await putSession(store, { id: 'pair', on: '2026-10-12' }, [press]);
    const { workout } = await view({ page: 'past_workout', sessionId: 'pair' });
    expect(workout).toMatchObject({ reps: 10, liftedLbs: 1000 });
    expect(workout.lifts[0]!.sets[0]!.load).toMatchObject({ lbs: 50, reads: 'each_dumbbell' });
  });

  it('is none for a session that is not there', async () => {
    store = await madeUpStore();
    expect(await read({ page: 'past_workout', sessionId: 'no' })).toEqual({ kind: 'none' });
  });
});

describe('records', () => {
  it('name the heaviest set and the best single of each lift done', async () => {
    store = await madeUpStore();
    const records = await view({ page: 'records' });
    expect(records.map(({ lift }) => lift.exerciseId).sort()).toEqual(
      [BARBELL, HANDLES, BAR].sort(),
    );
    const bar = records.find(({ lift }) => lift.exerciseId === BAR)!;
    expect(bar).toMatchObject({
      heaviest: { on: '2026-10-07', set: { reps: 10, load: { lbs: 134, reads: 'bar_total' } } },
      bestSingle: { on: '2026-10-07', estimate: { reads: 'bar_total' } },
      isNew: true,
    });
    expect(bar.bestSingle!.estimate.lbs).toBeGreaterThan(134);
  });

  it('leave easy weeks out, and the lift still lists those days', async () => {
    store = await madeUpStore();
    const heavy = { total: 300, reps: [10] };
    await putBarSession(store, { id: 'easy', on: '2026-10-21', dayId: 'week-4-wed' }, heavy);
    const { record, days } = await view({ page: 'lift', exerciseId: BAR }, '2026-10-22');
    expect(record.heaviest).toMatchObject({ on: '2026-10-07', set: { load: { lbs: 134 } } });
    expect(record.bestSingle!.on).toBe('2026-10-07');
    expect(days.at(-1)).toMatchObject({ on: '2026-10-21', isEasy: true, isRecord: false });
  });

  it('are not new a month later', async () => {
    store = await madeUpStore();
    const { record } = await view({ page: 'lift', exerciseId: BAR }, '2026-12-01');
    expect(record.isNew).toBe(false);
  });

  it('are not known for a lift with no load on record', async () => {
    store = await madeUpStore();
    await putSession(store, { id: 'bare', on: '2026-10-12' }, [
      { exerciseId: DUMBBELLS, reps: [8] },
    ]);
    const { record, days } = await view({ page: 'lift', exerciseId: DUMBBELLS });
    expect(record).toMatchObject({ heaviest: null, bestSingle: null, isNew: false });
    expect(days[0]).toMatchObject({ sessionId: 'bare', top: null, bestSingle: null });
  });

  it('of a lift never done are none', async () => {
    store = await madeUpStore();
    expect(await read({ page: 'lift', exerciseId: DUMBBELLS })).toEqual({ kind: 'none' });
  });
});

describe('sets for each muscle', () => {
  it('shows the last four full weeks, done beside planned', async () => {
    store = await madeUpStore();
    const { weeks } = await view({ page: 'muscles' });
    expect(weeks.map(({ startsOn }) => startsOn)).toEqual([
      '2026-10-05',
      '2026-09-28',
      '2026-09-21',
      '2026-09-14',
    ]);
    const chest = weeks[0]!.muscles.find(({ muscle }) => muscle === 'chest');
    // Three of bench press, and the dumbbell press the plan has and nobody did.
    expect(chest).toEqual({ muscle: 'chest', done: 3, planned: 6 });
  });

  it('has no planned number for a week with no plan, and nothing at all for a week off', async () => {
    store = await madeUpStore();
    await putSession(store, { id: 'early', on: '2026-09-22' }, [row(60, 10)]);
    const { weeks } = await view({ page: 'muscles' });
    expect(weeks[2]!.muscles.length).toBeGreaterThan(0);
    expect(weeks[2]!.muscles.every(({ planned }) => planned === null)).toBe(true);
    expect(weeks[3]!.muscles).toEqual([]);
  });

  it('counts this week once it is Sunday', async () => {
    store = await madeUpStore();
    const { weeks } = await view({ page: 'muscles' }, '2026-10-11');
    expect(weeks[0]!.startsOn).toBe('2026-10-05');
  });
});

describe('goals', () => {
  const target = (changes: Partial<StoredGoalTarget> = {}): StoredGoalTarget => ({
    ...{ id: 'goal', priorityId: 'rows', metric: 'top_load_at_reps', exerciseId: HANDLES },
    ...{ anchorReps: 12, startValue: 65, startMeasuredAt: '2026-10-02T17:04:00.000Z' },
    ...{ blockId: 'block-1', bandLowPctPerWeek: 0.5, bandHighPctPerWeek: 1 },
    ...{ committedValue: 70, stretchValue: 75, basis: 'execution_ramp', infoLevel: 'ramp' },
    ...{ tierUsed: 'intermediate', tierProvisional: false, dietPhaseAtDerivation: 'maintenance' },
    ...{ acceptedBy: 'user', acknowledgedStretch: false },
    ...{ derivedAt: at(BLOCK_START, '09:00'), endsAt: at('2026-10-25') },
    ...changes,
  });
  async function withGoal(changes: Partial<StoredGoalTarget> = {}): Promise<void> {
    store = await madeUpStore();
    await store.putPriority({
      ...{ id: 'rows', userId: LOCAL_USER_ID, blockId: 'block-1', horizonWeeks: 4, kind: 'lift' },
      ...{ ref: HANDLES, level: 'specialize', declaredAt: at(BLOCK_START, '09:00'), mesosHeld: 0 },
    });
    await store.putGoalTarget(target(changes));
  }
  const goals = async (on = TODAY) => (await view({ page: 'goals' }, on)).goals;

  it('is open while its block runs, with the best set towards it', async () => {
    await withGoal();
    expect(await goals()).toMatchObject([
      {
        ...{ goalId: 'goal', verdict: 'open' },
        target: { load: { lbs: 70, reads: 'each_unit' }, reps: 12 },
        best: { reps: 12, load: { lbs: 65 } },
      },
    ]);
  });

  it('is met once the load is lifted for the reps', async () => {
    await withGoal();
    await putSession(store, { id: 'met', on: '2026-10-12' }, [row(70, 12)]);
    expect(await goals()).toMatchObject([{ verdict: 'met', pace: null }]);
    expect((await view({ page: 'progress' })).goals).toEqual({ met: 1, of: 1 });
  });

  it('is missed when the block ends without it', async () => {
    await withGoal();
    expect(await goals('2026-10-28')).toMatchObject([{ verdict: 'missed', pace: null }]);
  });

  it('is not missed but unjudged when the lift was never done in the block', async () => {
    await withGoal({ exerciseId: NO_CARD, startMeasuredAt: '2026-09-22T17:04:00.000Z' });
    const before = { exerciseId: NO_CARD, lbs: 65, reps: [12] };
    await putSession(store, { id: 'before', on: '2026-09-22' }, [before]);
    expect(await goals('2026-10-28')).toMatchObject([{ verdict: 'too_little_data', best: null }]);
  });

  it('leaves out one not accepted yet, and one that is no load for reps', async () => {
    await withGoal({ id: 'offered' });
    const { acceptedBy: _accepted, ...offered } = target({ id: 'only-offered' });
    await store.putGoalTarget(offered);
    await store.putGoalTarget(target({ id: 'days', metric: 'sessions_28d', committedValue: 10 }));
    expect((await goals()).map(({ goalId }) => goalId)).toEqual(['offered']);
  });

  it('says where the block is, and the workouts of the last four weeks', async () => {
    store = await madeUpStore();
    const { block, week, attendance } = await view({ page: 'goals' });
    expect(block).toMatchObject({ blockId: 'block-1' });
    expect(week).toEqual({ index: 3, of: 4 });
    // Two weeks done, and of this week the missed Monday and today.
    expect(attendance).toEqual({ done: 6, planned: 8, sets: 16 });
  });
});

describe('bodyweight', () => {
  it('has an average for each week weighed, and none for a week that was not', async () => {
    store = await madeUpStore();
    await weigh('2026-09-28', 180);
    await weigh('2026-09-30', 181);
    await weigh('2026-10-13', 179);
    const { weeks, change, days } = await view({ page: 'bodyweight' });
    expect(weeks).toEqual([
      { startsOn: '2026-09-28', averageLbs: 180.5 },
      { startsOn: '2026-10-05', averageLbs: null },
      { startsOn: '2026-10-12', averageLbs: 179 },
    ]);
    expect(change).toEqual({ byLbs: -1.5, since: '2026-09-28' });
    expect(days).toHaveLength(3);
  });

  it('has no change from one week alone', async () => {
    store = await madeUpStore();
    await weigh('2026-10-13', 179);
    expect((await view({ page: 'bodyweight' })).change).toBeNull();
  });
});

describe('the front page', () => {
  it('has one line for each part', async () => {
    store = await madeUpStore();
    expect(await view({ page: 'progress' })).toMatchObject({
      ...{ workouts: 6, since: '2026-09-28', goals: { met: 0, of: 0 } },
      newestRecord: { on: '2026-10-07' },
      mostTrained: { done: 3 },
    });
  });

  it('knows nothing in an empty store', async () => {
    store = openTestStore();
    expect(await view({ page: 'progress' })).toEqual({
      ...{ today: TODAY, workouts: 0, since: null, newestRecord: null, mostTrained: null },
      goals: { met: 0, of: 0 },
      bodyweight: { today: null, last: null, weekAverageLbs: null },
    });
    expect(await view({ page: 'goals' })).toMatchObject({ block: null, week: null, goals: [] });
    expect(await view({ page: 'records' })).toEqual([]);
    expect(await view({ page: 'bodyweight' })).toMatchObject({ days: [], weeks: [], change: null });
  });
});
