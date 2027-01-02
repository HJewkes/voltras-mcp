// MUTATION CONTROL: `today-and-program.test.mutations.json`.

import { afterEach, describe, expect, it } from 'vitest';

import { LOCAL_USER_ID, type SessionStore } from '../../../../store/types.js';
import type { PlannerQuery, TodayLift, ViewOf } from '../../types.js';
import { createStoreSource } from '../source.js';
import * as madeUp from './made-up-store.js';
import { at, exercises, madeUpStore, nowOn, putDay, putSession, TODAY } from './made-up-store.js';

let store: SessionStore;
afterEach(() => store.close());

async function view<Q extends PlannerQuery>(query: Q, on = TODAY): Promise<ViewOf<Q>> {
  const read = await createStoreSource({ store, exercises, now: nowOn(on) }).read(query);
  if (read.kind === 'none') throw new Error(`nothing to read for ${query.page}`);
  return read.view;
}

const block = (on?: string) => view({ page: 'block', blockId: 'block-1' }, on);
const workout = (dayId: string, on?: string) => view({ page: 'workout', dayId }, on);

async function todayLift(exerciseId: string): Promise<TodayLift> {
  const { workout: day } = await view({ page: 'today' });
  return day!.lifts.find(({ lift }) => lift.exerciseId === exerciseId)!;
}

describe('what a planned number counts', () => {
  it('reads the total of a shared bar', async () => {
    store = await madeUpStore();
    const { load, stepLbs } = await todayLift(madeUp.BAR);
    expect(load).toEqual({ kind: 'chosen', lbs: 140, scale: 'bar_total', reads: 'bar_total' });
    expect(stepLbs).toBe(10);
  });

  it('reads one unit, and the whole of a barbell', async () => {
    store = await madeUpStore();
    const loadOf = async (dayId: string) => (await workout(dayId)).day.lifts[0]!.load;
    expect(await loadOf('week-1-fri')).toMatchObject({ lbs: 70, reads: 'each_unit' });
    expect(await loadOf('week-1-mon')).toMatchObject({ lbs: 185, reads: 'whole_weight' });
  });

  it('calls an old row unclear when nobody wrote down what it counts', async () => {
    store = await madeUpStore();
    const { load, since } = await todayLift(madeUp.NO_CARD);
    expect(load).toEqual({ kind: 'unclear', lbs: 20, asks: 'each_or_total' });
    expect(since).toEqual({ kind: 'not_known' });
  });

  it('calls a dumbbell number unclear: one dumbbell or the pair', async () => {
    store = await madeUpStore();
    const day = { id: 'week-3-fri', weekId: 'week-3', name: 'Pull', label: 'Friday' };
    await putDay(store, day, [{ exerciseId: madeUp.DUMBBELLS, targetWeightLbs: 50 }]);
    const { lifts } = (await workout('week-3-fri')).day;
    expect(lifts[0]!.load).toEqual({ kind: 'unclear', lbs: 50, asks: 'each_or_pair' });
  });

  it('says a row with no number has none', async () => {
    store = await madeUpStore();
    expect((await todayLift(madeUp.DUMBBELLS)).load).toEqual({ kind: 'not_set' });
  });

  it('shows a week that has not begun as an estimate', async () => {
    store = await madeUpStore();
    const { weeks } = await block();
    const kinds = weeks.map(({ days }) => days[1]!.lifts[0]!.load.kind);
    expect(kinds).toEqual(['chosen', 'chosen', 'chosen', 'projected']);
  });
});

describe("today's workout once it is done", () => {
  it('says that it is done, and so does its day', async () => {
    store = await madeUpStore();
    await madeUp.putBarSession(
      store,
      { id: 'today', on: TODAY, dayId: 'week-3-wed' },
      { total: 140, reps: [10] },
    );
    const { workout, week } = await view({ page: 'today' });
    expect(workout).toMatchObject({ dayId: 'week-3-wed', status: 'done' });
    expect(week!.days.find(({ on }) => on === TODAY)).toMatchObject({ status: 'done' });
  });
});

describe('the change since last time', () => {
  it('compares a bar total with the total lifted last time, not with one unit', async () => {
    store = await madeUpStore();
    expect((await todayLift(madeUp.BAR)).since).toEqual({ kind: 'load', byLbs: 6 });
  });

  it('counts sets when the load is the same', async () => {
    store = await madeUpStore();
    await store.patchPlannedExercise('week-3-wed-1', (row) => ({
      ...row,
      targetWeightLbs: 134,
      targetSets: 4,
    }));
    expect((await todayLift(madeUp.BAR)).since).toEqual({ kind: 'sets', by: 1 });
  });

  it('is not known for a lift never done', async () => {
    store = await madeUpStore();
    const { since, last, recent } = await todayLift(madeUp.DUMBBELLS);
    expect({ since, last, recent }).toEqual({
      since: { kind: 'not_known' },
      last: null,
      recent: [],
    });
  });

  it('compares a done day with the time before it, not with today', async () => {
    store = await madeUpStore();
    const sinceOn = async (dayId: string) => (await workout(dayId)).day.lifts[0]!.since;
    expect(await sinceOn('week-1-wed')).toEqual({ kind: 'not_known' });
    expect(await sinceOn('week-2-wed')).toEqual({ kind: 'load', byLbs: 10 });
  });
});

describe('a lift before today', () => {
  it('counts the two units of a bar as one set at the total', async () => {
    store = await madeUpStore();
    const { last, recent } = await todayLift(madeUp.BAR);
    const load = { lbs: 134, scale: 'bar_total', reads: 'bar_total' };
    expect(last).toMatchObject({ on: '2026-10-07', isRecord: true, isEasy: false });
    expect(last!.sets).toEqual([10, 9, 8].map((reps) => ({ reps, load, repsLeft: null })));
    expect(recent.map(({ on }) => on)).toEqual(['2026-09-30', '2026-10-07']);
  });

  it('counts a rep one unit of a bar missed, when both cables made it', async () => {
    store = await madeUpStore();
    const one = { total: 134, reps: [10] };
    await madeUp.putBarSession(store, { id: 'missed-rep', on: '2026-10-09' }, one);
    const ends = Array.from({ length: 10 }, (_, i) => ({ ts: (i + 1) * 3_000 }));
    for (const [side, seen] of [
      ['left', ends],
      ['right', ends.filter((_, i) => i !== 4)],
    ] as const) {
      const set = (await store.getSet(`missed-rep-${side}-0`))!;
      const firmwareRepsJson = JSON.stringify(seen);
      await store.putSet({ ...set, firmwareRepCount: seen.length, firmwareRepsJson });
    }
    const { last } = await todayLift(madeUp.BAR);
    expect(last).toMatchObject({ on: '2026-10-09', sets: [{ reps: 10 }] });
  });

  it('marks an easy week, and never calls it a record', async () => {
    store = await madeUpStore();
    const done = { total: 300, reps: [10] };
    await madeUp.putBarSession(store, { id: 'easy', on: '2026-10-21', dayId: 'week-4-wed' }, done);
    const { done: past } = await workout('week-4-wed', '2026-10-22');
    expect(past).toMatchObject({ isEasy: true, sets: 1 });
  });

  it('gives the reps left the lifter stated', async () => {
    store = await madeUpStore();
    const { done } = await workout('week-1-mon');
    expect(done!.lifts[0]!.sets[0]).toMatchObject({ reps: 8, repsLeft: 2 });
  });
});

describe('a planned day', () => {
  it('is done, missed, today or still planned', async () => {
    store = await madeUpStore();
    const { weeks } = await block();
    const statuses = weeks.map(({ days }) => days.map(({ status }) => status).join(' '));
    expect(statuses).toEqual([
      'done done done',
      'done done done',
      'missed today planned',
      'planned planned planned',
    ]);
  });

  it('keeps the day it was planned for when it was done on another', async () => {
    store = await madeUpStore();
    const squat = { exerciseId: madeUp.BARBELL, lbs: 185, reps: [8] };
    await putSession(store, { id: 'late', on: '2026-10-13', dayId: 'week-3-mon' }, [squat]);
    const { day, done } = await workout('week-3-mon');
    expect(day).toMatchObject({ on: '2026-10-13', plannedOn: '2026-10-12', status: 'done' });
    expect(day.minutes).toBe(60);
    expect(done).toMatchObject({ sessionId: 'late', name: 'Legs', sets: 1 });
  });

  it('has no date when its label names none, and is offered as today is', async () => {
    store = await madeUpStore();
    for (const key of ['mon', 'wed', 'fri']) {
      const id = `week-3-${key}`;
      await putDay(store, { id, weekId: 'week-3', name: key, label: null }, [
        { exerciseId: madeUp.BARBELL },
      ]);
    }
    const { workout: day, news } = await view({ page: 'today' });
    expect(day).toMatchObject({ dayId: 'week-3-mon', on: null, plannedOn: null, status: 'today' });
    expect(news).toEqual([]);
  });

  it('in a week taken off is skipped, not missed', async () => {
    store = await madeUpStore();
    await store.appendBlockSchedule({
      ...{ blockId: 'block-1', startsOn: madeUp.BLOCK_START, weeksCount: 4, kind: 'week_skipped' },
      skips: [{ weekOf: '2026-10-12', mode: 'hold', reason: 'Travelling' }],
      ...{ changedBy: 'user', declaredAt: at(TODAY, '08:00') },
    });
    const week = (await block('2026-10-15')).weeks[2]!;
    expect(week).toMatchObject({ kind: 'away', note: { text: 'Travelling' } });
    expect(week.days.map(({ status }) => status)).toEqual(['skipped', 'skipped', 'skipped']);
  });
});

describe('Today', () => {
  it('offers the free days for a missed one, and what a skip costs', async () => {
    store = await madeUpStore();
    const { news } = await view({ page: 'today' });
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({
      kind: 'missed_day',
      day: { dayId: 'week-3-mon' },
      skipCosts: { planned: 3, left: 0 },
    });
    const free = news[0]!.kind === 'missed_day' ? news[0]!.freeDays.map(({ on }) => on) : [];
    expect(free).toEqual(['2026-10-15', '2026-10-17', '2026-10-18']);
  });

  it('names the same workout last time, and the next day', async () => {
    store = await madeUpStore();
    const { workout: day, next } = await view({ page: 'today' });
    expect(day!.lastTime).toMatchObject({ on: '2026-10-07', name: 'Push', sets: 3, minutes: 60 });
    expect(day!.plannedSets).toBe(9);
    expect(next).toMatchObject({ dayId: 'week-3-fri', on: '2026-10-16' });
  });

  it('is a rest day when the plan puts nothing on it', async () => {
    store = await madeUpStore();
    expect((await view({ page: 'today' }, '2026-10-15')).workout).toBeNull();
  });

  it('adds today to the sets done this week', async () => {
    store = await madeUpStore();
    const squat = { exerciseId: madeUp.BARBELL, lbs: 185, reps: [8, 8] };
    await putSession(store, { id: 'late', on: '2026-10-13', dayId: 'week-3-mon' }, [squat]);
    const { muscles } = await view({ page: 'today' });
    expect(muscles.find(({ muscle }) => muscle === 'chest')).toMatchObject({ today: 6, week: 6 });
    expect(muscles.find(({ muscle }) => muscle === 'quads')).toMatchObject({ today: 0, week: 2 });
  });

  it('says how long the break was, and that the block goes on', async () => {
    store = await madeUpStore();
    const { news } = await view({ page: 'today' }, '2026-10-25');
    expect(news).toContainEqual(
      expect.objectContaining({ kind: 'back_after_break', daysOff: 16, blockId: 'block-1' }),
    );
  });

  it('says the block is finished once its last week is over', async () => {
    store = await madeUpStore();
    const { news, week, workout: day, next } = await view({ page: 'today' }, '2026-10-26');
    expect(news).toMatchObject([{ kind: 'block_finished', block: { blockId: 'block-1' } }]);
    expect({ week, day, next }).toEqual({ week: null, day: null, next: null });
  });

  it('knows nothing in an empty store, and shows no zero', async () => {
    store = (await import('../../../../store/__tests__/open-test-store.js')).openTestStore();
    expect(await view({ page: 'today' })).toEqual({
      ...{ today: TODAY, news: [], workout: null, muscles: [], week: null, next: null },
      bodyweight: { today: null, last: null, weekAverageLbs: null },
    });
  });

  it('gives the last weigh-in and the mean of this week, and nothing for today', async () => {
    store = await madeUpStore();
    for (const [on, lbs] of [
      ['2026-10-09', 190],
      ['2026-10-12', 180],
      ['2026-10-13', 181],
    ] as const) {
      const userId = LOCAL_USER_ID;
      await store.putBodyMetric({ userId, measuredAt: at(on, '07:00'), bodyweightLbs: lbs });
    }
    expect((await view({ page: 'today' })).bodyweight).toEqual({
      today: null,
      last: { on: '2026-10-13', lbs: 181 },
      weekAverageLbs: 180.5,
    });
  });
});

describe('Program', () => {
  it('lists the blocks with dates, and a goal only where one is stored', async () => {
    store = await madeUpStore();
    const more = { programId: 'program', orderIndex: 1, name: 'Next', weeksCount: 2 };
    await store.putTrainingBlock({ ...more, id: 'undated' });
    await store.putTrainingBlock({ ...more, id: 'block-2' });
    await store.appendBlockSchedule({
      ...{ blockId: 'block-2', startsOn: '2026-11-02', weeksCount: 2, skips: [] },
      ...{ kind: 'planned', changedBy: 'user', declaredAt: at(TODAY) },
    });
    expect((await view({ page: 'program' })).blocks).toMatchObject([
      { blockId: 'block-1', goal: 'hypertrophy', status: 'now', endsOn: '2026-10-25' },
      { blockId: 'block-2', goal: null, status: 'next' },
    ]);
  });

  it('says what a finished block gave, with no easy week in it', async () => {
    store = await madeUpStore();
    expect((await block()).result).toBeNull();
    const heavy = { total: 300, reps: [5] };
    await madeUp.putBarSession(store, { id: 'easy', on: '2026-10-21', dayId: 'week-4-wed' }, heavy);
    const { result } = await block('2026-10-26');
    expect(result!.attendance).toEqual({ done: 7, planned: 12, sets: 17 });
    const gain = (id: string) => result!.gains.find(({ lift }) => lift.exerciseId === id);
    expect(gain(madeUp.BAR)).toMatchObject({
      first: { load: { lbs: 130 } },
      best: { load: { lbs: 134 } },
    });
    expect(gain(madeUp.DUMBBELLS)).toMatchObject({ first: null, best: null });
  });

  it('reads a block or a day that is not there as none', async () => {
    store = await madeUpStore();
    const source = createStoreSource({ store, exercises, now: nowOn(TODAY) });
    expect(await source.read({ page: 'block', blockId: 'no' })).toEqual({ kind: 'none' });
    expect(await source.read({ page: 'workout', dayId: 'no' })).toEqual({ kind: 'none' });
  });
});
