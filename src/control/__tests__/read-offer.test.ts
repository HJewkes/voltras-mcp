// What an offered load is read from (VW-1143): a real store, real cards and synthetic units.
//
// MUTATION CONTROL: `read-offer.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startDashboardServer } from '../../dashboard/server.js';
import { log } from '../../logger.js';
import { LOCAL_USER_ID, type SetupCard, type StoredPlannedExercise } from '../../store/types.js';
import { suggestProgressionOn, toppedOutSet } from '../../tools/__tests__/fixtures/stale-basis.js';
import type { LoadOffer } from '../offered-load.js';
import { readOfferedLoad } from '../read-offer.js';
import { createDashboardControl } from '../release-load.js';
import {
  BAR,
  confirmCard,
  daysAgo,
  HANDLES,
  openPress,
  planPress,
  PRESS,
  seedSet,
  seedTraining,
  type Technique,
} from './fixtures/offered-lift.js';
import { setUpBench, type Bench } from './fixtures/workout-bench.js';

const NOW = '2026-03-20T12:00:00.000Z';

let bench: Bench;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
  await plan({ targetWeightLbs: 90, targetWeightScale: 'bar_total' });
  await card(BAR);
  await trained(3, 60);
  await openBoth();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await bench.state.store.close();
});

const plan = (changes: Partial<StoredPlannedExercise>, id?: string) =>
  planPress(bench, changes, id);
const card = (stated: SetupCard, confirmedAt?: string) => confirmCard(bench, stated, confirmedAt);
const trained = (days: number, weightLbs: number, exerciseId?: string, how?: Technique) =>
  seedTraining(bench, days, weightLbs, exerciseId, how);
const lifted = (sessionId: string, startedAt: string, weightLbs: number) =>
  seedSet(bench, sessionId, startedAt, weightLbs);
const open = (slot: string) => openPress(bench, slot);
const openBoth = async () => [await open('left'), await open('right')];
const read = () => readOfferedLoad(bench.state);
const idNow = async () => ((await read()) as LoadOffer).id;

describe('the offer read from the store', () => {
  it('is half a planned bar total on each unit, and the same until something changes', async () => {
    const offer = await read();
    expect(offer).toMatchObject({ kind: 'offer', perUnitLbs: 45, totalLbs: 90 });
    expect(offer).toMatchObject({ basis: 'planned', slots: ['left', 'right'] });
    expect(await read()).toEqual(offer);
    expect(bench.writes).toEqual([]);
  });

  it('changes its id with the row, and with the card', async () => {
    const first = await idNow();
    await plan({ targetWeightLbs: 91, targetWeightScale: 'bar_total' });
    const second = await idNow();
    await card(BAR, '2026-01-02T00:00:00.000Z');
    expect(new Set([first, second, await idNow()]).size).toBe(3);
  });

  it('is gone once the card says the handles are separate', async () => {
    await card(HANDLES);
    expect(await read()).toMatchObject({ kind: 'none', reason: 'scale_mismatch' });
  });

  it('is not made for two units from a row with no scale', async () => {
    await plan({ targetWeightLbs: 140 });
    await card(HANDLES);
    expect(await read()).toMatchObject({ kind: 'none', reason: 'scale_not_stored' });
  });

  it('is gone when a unit drops, or leaves the workout', async () => {
    bench.live('right').endSession();
    expect(await read()).toMatchObject({ kind: 'none', reason: 'session_missing' });
    bench.state.slots.get('right')!.client = { isConnected: false } as never;
    expect(await read()).toMatchObject({ kind: 'none', reason: 'unit_missing' });
  });

  it.each<[string, () => void]>([
    ['on the same lift', () => undefined],
    ['on another lift', () => bench.live('right').setSessionExercise('cable-crunch', undefined)],
    ['with a guest', () => bench.live('right').setSessionLifter('guest')],
  ])('does not count a unit whose session has been idle for hours, %s', async (_what, change) => {
    change();
    bench.live('right').session!.startedAt = new Date(Date.now() - 7 * 3_600_000).toISOString();
    expect(await read()).toMatchObject({ kind: 'none', reason: 'session_missing' });
    await card({ anchor: 'low', units: 1, unitSlot: 'right' });
    await plan({ targetWeightLbs: 40, targetWeightScale: 'each_unit' });
    expect(await read()).toMatchObject({ kind: 'none', reason: 'session_missing' });
  });

  it('uses the lifter limit for each unit', async () => {
    const { config } = bench.state;
    bench.state.config = { ...config, loadLimitLbs: 44 };
    expect(await read()).toMatchObject({ kind: 'none', reason: 'over_load_limit' });
  });
});

describe('with no offer, the units a step down goes to', () => {
  const ONE = { anchor: 'low', units: 1, unitSlot: 'right' } as const;

  it('are only the one the card names, with two connected', async () => {
    await card(ONE);
    await plan({});
    expect(await read()).toMatchObject({ kind: 'none', slots: ['right'] });
  });

  it('are both units of a bar', async () => {
    await plan({ targetWeightLbs: 140 });
    expect(await read()).toMatchObject({ kind: 'none', slots: ['left', 'right'] });
  });

  it('are known even when the plan cannot be read', async () => {
    vi.spyOn(bench.state.store, 'getPlannedExercisesForTemplate').mockRejectedValue(new Error('x'));
    expect(await read()).toMatchObject({ reason: 'offer_unreadable', slots: ['left', 'right'] });
  });

  it('are left out when a unit is missing, or the units are on different lifts', async () => {
    bench.live('right').setSessionExercise('cable-crunch', undefined);
    expect(await read()).not.toHaveProperty('slots');
    bench.state.slots.get('right')!.client = { isConnected: false } as never;
    expect(await read()).not.toHaveProperty('slots');
  });
});

describe('the lift in hand', () => {
  it('has no offer when it is planned twice, or not at all', async () => {
    await plan({ targetWeightLbs: 40, targetWeightScale: 'bar_total', orderIndex: 5 }, 'again');
    expect(await read()).toMatchObject({ kind: 'none', reason: 'repeated_exercise' });
    for (const slot of ['left', 'right']) {
      bench.live(slot).setSessionExercise('cable-crunch', undefined);
    }
    expect(await read()).toMatchObject({ kind: 'none', reason: 'not_in_plan' });
  });

  it('has no offer when the units are on different lifts', async () => {
    bench.live('right').setSessionExercise('cable-crunch', undefined);
    expect(await read()).toMatchObject({ kind: 'none', reason: 'units_differ' });
  });

  it('has no offer when it changes while the offer is being read', async () => {
    const { store } = bench.state;
    const real = store.listExerciseSetups.bind(store);
    vi.spyOn(store, 'listExerciseSetups').mockImplementation(async (key) => {
      for (const slot of ['left', 'right']) {
        bench.live(slot).setSessionExercise('cable-crunch', undefined);
      }
      return real(key);
    });
    expect(await read()).toMatchObject({ kind: 'none', reason: 'exercise_changed' });
  });

  it('has no offer when it was started by name, with no catalog entry', async () => {
    for (const slot of ['left', 'right']) {
      bench.live(slot).setSessionExercise(undefined, 'Synthetic press');
    }
    expect(await read()).toMatchObject({ kind: 'none', reason: 'unknown_exercise' });
  });

  it('has no offer for a guest, or with no session', async () => {
    bench.live('right').setSessionLifter('guest');
    expect(await read()).toMatchObject({ kind: 'none', reason: 'guest_session' });
    for (const slot of ['left', 'right']) bench.live(slot).endSession();
    expect(await read()).toMatchObject({ kind: 'none', reason: 'no_session' });
  });

  it('has no offer, and no error on the screen, when the store cannot be read', async () => {
    vi.spyOn(bench.state.store, 'getPlannedExercisesForTemplate').mockRejectedValue(new Error('x'));
    expect(await read()).toMatchObject({ kind: 'none', reason: 'offer_unreadable' });
  });
});

describe('one unit alone', () => {
  beforeEach(() => void bench.state.slots.delete('right'));

  it('is offered a marked number, when a card says the lift uses it', async () => {
    await card({ anchor: 'low', units: 1, unitSlot: 'left' });
    await plan({ targetWeightLbs: 40, targetWeightScale: 'each_unit' });
    expect(await read()).toMatchObject({ kind: 'offer', perUnitLbs: 40, slots: ['left'] });
  });

  it('is not offered an old number that may have been a bar total', async () => {
    await card({ anchor: 'low', units: 1, unitSlot: 'left' });
    await plan({ targetWeightLbs: 140 });
    expect(await read()).toMatchObject({ kind: 'none', reason: 'scale_not_stored' });
  });

  it('is not asked how units are joined, and is still not offered a number with no scale', async () => {
    await card({ anchor: 'low' });
    await plan({ targetWeightLbs: 140 });
    const offer = await read();
    expect(offer).toMatchObject({ reason: 'scale_not_stored', first: { slots: ['left'] } });
    expect(offer).not.toHaveProperty('ask');
  });
});

describe('the question how two units are joined', () => {
  beforeEach(() => card({ anchor: 'low' }));

  it.each([
    [false, ['each_side', 'one_bar']],
    [true, ['one_bar', 'each_side']],
  ] as const)('has the likely answer first, by the gear: a bar %s', async (bar, options) => {
    const gear = { units: 2, bar, freeWeights: [] } as const;
    await bench.state.store.putTrainingProfile({
      ...{ userId: LOCAL_USER_ID, gear, updatedAt: NOW },
    } as never);
    expect(await read()).toMatchObject({ ask: { exerciseId: PRESS, options } });
  });
});

describe('a return from a break', () => {
  const FROM_THE_LOWEST = {
    ...{ kind: 'none', reason: 'return_load_unknown' },
    message: 'It has been a while, and no earlier load says how heavy to start.',
    first: { slots: ['left', 'right'], minLbs: 5, isApplied: false },
  };
  /** Back after two months: `trained(3)` closed the break. */
  const window = () => trained(65, 90);
  /** The same break, closed long enough ago that the climb back is running. */
  const ramp = async () => {
    await trained(80, 60);
    for (const days of [20, 17, 14, 11, 8]) await trained(days, 30);
  };
  const sore = () =>
    bench.state.store.putSelfReport({
      id: 'synthetic-report',
      userId: LOCAL_USER_ID,
      sessionId: 'trained-3',
      recordedAt: daysAgo(3),
      kind: 'checkin',
      questionCode: 'soreness',
      valueText: 'high',
    } as never);

  it('offers the window load when the plan is heavier, and a new id for it', async () => {
    const planned = await idNow();
    await window();
    const offer = await read();
    expect(offer).toMatchObject({ perUnitLbs: 30, totalLbs: 60, basis: 'return_load' });
    expect((offer as LoadOffer).id).not.toBe(planned);
  });

  it('offers the plan when it is the lighter one', async () => {
    await window();
    await plan({ targetWeightLbs: 50, targetWeightScale: 'bar_total' });
    expect(await read()).toMatchObject({ perUnitLbs: 25, basis: 'planned' });
  });

  it('offers the week of the climb back, unless the lifter rated the last sessions badly', async () => {
    await ramp();
    expect(await read()).toMatchObject({ perUnitLbs: 30, basis: 'return_load' });
    await sore();
    expect(await read()).toMatchObject({ kind: 'none', reason: 'return_held' });
  });

  /** Week 4 of the climb, whose own load is 60, after a last session at 20. */
  const lateRamp = async (how: { hard?: boolean; shrinking?: boolean } = {}) => {
    await trained(95, 60);
    for (const days of [35, 28, 21, 14, 7]) await trained(days, 20);
    await trained(3, 20, PRESS, how);
  };

  it('goes one step over the last session, however far on the calendar is', async () => {
    await lateRamp();
    expect(await read()).toMatchObject({ perUnitLbs: 30, basis: 'return_load' });
  });

  it('goes one step over the last session even after one that reached the old load', async () => {
    await lateRamp();
    await trained(21, 60);
    expect(await read()).toMatchObject({ perUnitLbs: 30, basis: 'return_load' });
  });

  it.each([
    ['near failure', { hard: true }],
    ['with unstable technique', { shrinking: true }],
  ])(
    'gives no offer after a last session %s, though the plan is no step up',
    async (_what, how) => {
      await lateRamp(how);
      await plan({ targetWeightLbs: 40, targetWeightScale: 'bar_total' });
      expect(await read()).toMatchObject({ kind: 'none', reason: 'return_held' });
    },
  );

  it('does not go up another step for a session from earlier today that has ended', async () => {
    await lateRamp();
    await trained(0.1, 30);
    expect(await read()).toMatchObject({ perUnitLbs: 30, basis: 'return_load' });
  });

  it('stays light for a left-out lift after a session from earlier today has ended', async () => {
    for (const days of [12, 3]) await trained(days, 90, 'cable-crunch');
    await trained(20, 50);
    await trained(0.1, 40);
    expect(await read()).toMatchObject({ perUnitLbs: 40, basis: 'return_load' });
  });

  it('stays at the window load after a session from earlier today has ended', async () => {
    await window();
    await trained(0.1, 30);
    expect(await read()).toMatchObject({ perUnitLbs: 30, basis: 'return_load' });
  });

  it('judges a session that ran past midnight by its sets from before it', async () => {
    await lateRamp();
    await trained(0.51, 20);
    const after = toppedOutSet(2, { startedAt: daysAgo(0.49), weightLbs: 30 });
    const own = { sessionId: 'trained-0.51', exerciseId: PRESS, userId: LOCAL_USER_ID };
    await bench.state.store.putSet({ ...after, ...own });
    expect(await read()).toMatchObject({ perUnitLbs: 30, basis: 'return_load' });
  });

  it('does not judge a session that is still open, though it began before midnight', async () => {
    await lateRamp();
    const { sessionId } = bench.live('left').session!;
    await lifted(sessionId, daysAgo(0.51), 30);
    await bench.state.store.setSessionKind([sessionId], 'training');
    expect(await read()).toMatchObject({ perUnitLbs: 30, basis: 'return_load' });
  });

  it.each([
    ['near failure', { hard: true }],
    ['with unstable technique', { shrinking: true }],
  ])('gives no offer in the climb back after a last session %s', async (_what, how) => {
    await lateRamp(how);
    expect(await read()).toMatchObject({ kind: 'none', reason: 'return_held' });
  });

  it('is lighter for a lift left out for weeks, while others were trained', async () => {
    for (const days of [12, 3]) await trained(days, 90, 'cable-crunch');
    await trained(20, 50);
    expect(await read()).toMatchObject({ perUnitLbs: 40, basis: 'return_load' });
  });

  it('asks for a first weight in a window or a climb back with no earlier load for the lift', async () => {
    await trained(65, 90, 'cable-crunch');
    expect(await read()).toMatchObject(FROM_THE_LOWEST);
    for (const days of [20, 17, 14, 11, 8]) await trained(days, 30, 'cable-crunch');
    expect(await read()).toMatchObject(FROM_THE_LOWEST);
  });

  it('asks for a first weight in a break the lifter declared, with none in the store', async () => {
    const at = daysAgo(1);
    const declared = { userId: LOCAL_USER_ID, returnBreakMonths: 3, createdAt: at, updatedAt: at };
    await bench.state.store.putTrainingProfile(declared as never);
    expect(await read()).toMatchObject(FROM_THE_LOWEST);
    await trained(1, 90, 'cable-crunch');
    expect(await read()).toMatchObject(FROM_THE_LOWEST);
  });

  it('asks for a first weight on the first day back, before any set', async () => {
    vi.setSystemTime(new Date(Date.parse(NOW) + 40 * 24 * 60 * 60 * 1000));
    for (const slot of ['left', 'right']) {
      bench.live(slot).session!.startedAt = new Date().toISOString();
    }
    expect(await read()).toMatchObject(FROM_THE_LOWEST);
  });
});

describe('the snapshot', () => {
  const offeredAt = async (level: 'off' | 'workout' | 'load'): Promise<unknown> => {
    const { state } = bench;
    const config = { ...state.config, dashboardControl: level };
    state.control = createDashboardControl(config, state, [], undefined, read);
    const server = await startDashboardServer({ port: 0, state });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
      return ((await response.json()) as { offeredLoad: unknown }).offeredLoad;
    } finally {
      await server.close();
    }
  };

  it('carries the offer at level load only', async () => {
    expect(await offeredAt('off')).toBeNull();
    expect(await offeredAt('workout')).toBeNull();
    expect(await offeredAt('load')).toMatchObject({ kind: 'offer', perUnitLbs: 45 });
  });
});

describe('a lift left out for weeks while others were trained (VW-1207)', () => {
  /** 90 before the gap, then one day back at each load, three days apart, the last 3 days ago. */
  const backAt = async (loads: number[], how: { hard?: boolean; shrinking?: boolean } = {}) => {
    const first = 3 * loads.length;
    for (const days of [first + 30, first + 20, first + 10])
      await trained(days, 40, 'cable-crunch');
    await trained(first + 37, 90);
    for (const [i, lbs] of loads.entries()) {
      const last = i === loads.length - 1;
      await trained(first - 3 * i, lbs, PRESS, last ? how : {});
    }
  };
  const suggested = async () => {
    const lift = { programId: 'prog', exerciseId: PRESS };
    const suggestion = await suggestProgressionOn(bench.state.store, lift, bench.state)();
    return suggestion as { delta: number; reasoning: string };
  };

  beforeEach(async () => {
    await card(HANDLES);
    await plan({ targetWeightLbs: 90, targetWeightScale: 'each_unit', targetRepsLow: 8 });
  });

  it.each([
    ['one light day', [30], 50],
    ['a second session', [30, 50], 70],
    ['a session that repeated a step', [30, 50, 50], 70],
    ['a session under the first step', [10], 30],
  ])('goes up one step after %s, and suggests the same', async (_what, loads, lbs) => {
    await backAt(loads);
    expect(await read()).toMatchObject({ perUnitLbs: lbs, basis: 'return_load' });
    expect(loads.at(-1)! + (await suggested()).delta).toBe(lbs);
  });

  it('is the plan again once a session reaches the load from before the gap', async () => {
    await backAt([30, 50, 70, 90]);
    await trained(1, 60);
    expect(await read()).toMatchObject({ perUnitLbs: 90, basis: 'planned' });
  });

  it('suggests the plain step once the weeks of the climb have passed', async () => {
    const steady = Array.from({ length: 10 }, () => 60);
    await backAt(steady);
    expect(await read()).toMatchObject({ perUnitLbs: 70, basis: 'return_load' });
    expect((await suggested()).delta).toBe(5);
    await plan({ targetRepsLow: 8 });
    expect((await suggested()).delta).toBe(5);
  });

  it('never passes the plan, and neither does the suggestion', async () => {
    await backAt([30]);
    await plan({ targetWeightLbs: 40, targetWeightScale: 'each_unit', targetRepsLow: 8 });
    expect(await read()).toMatchObject({ perUnitLbs: 40, basis: 'planned' });
    const { delta, reasoning } = await suggested();
    expect(delta).toBe(10);
    expect(reasoning).toContain('40 lb planned');
  });

  it.each([
    ['near failure', { hard: true }],
    ['with unstable technique', { shrinking: true }],
  ])('gives no offer after a last session %s, unless it is no step up', async (_what, how) => {
    await backAt([30], how);
    expect(await read()).toMatchObject({ kind: 'none', reason: 'return_held' });
    expect((await suggested()).delta).toBe(0);
    await plan({ targetWeightLbs: 30, targetWeightScale: 'each_unit' });
    expect(await read()).toMatchObject({ perUnitLbs: 30, basis: 'planned' });
  });

  const rated = (days: number, soreness: string) =>
    bench.state.store.putSelfReport({
      id: `synthetic-report-${String(days)}`,
      userId: LOCAL_USER_ID,
      sessionId: 'trained-3',
      recordedAt: daysAgo(days),
      kind: 'checkin',
      questionCode: 'soreness',
      valueText: soreness,
    } as never);

  it('gives no offer after a last session the lifter rated badly', async () => {
    await backAt([30]);
    await rated(3, 'high');
    expect(await read()).toMatchObject({ kind: 'none', reason: 'return_held' });
  });

  it('is not freed from a hold by a rating given today, and is the next day', async () => {
    await backAt([30]);
    await rated(3, 'high');
    await rated(0.1, 'low');
    expect(await read()).toMatchObject({ kind: 'none', reason: 'return_held' });
    expect((await suggested()).delta).toBe(0);
    await bench.state.store.putSelfReport({
      id: 'synthetic-report-1',
      userId: LOCAL_USER_ID,
      sessionId: 'trained-3',
      recordedAt: daysAgo(1),
      kind: 'checkin',
      questionCode: 'soreness',
      valueText: 'low',
    } as never);
    expect(await read()).toMatchObject({ perUnitLbs: 50 });
  });

  it('is held by a bad rating given today', async () => {
    await backAt([30]);
    await rated(3, 'low');
    await rated(0.1, 'high');
    expect(await read()).toMatchObject({ kind: 'none', reason: 'return_held' });
  });

  it('counts a rating from today in the suggestion for the next training day', async () => {
    await backAt([30]);
    await rated(3, 'high');
    await trained(0.1, 30);
    await rated(0.1, 'low');
    expect((await suggested()).delta).toBe(20);
  });

  it('does not go up another step for a session from earlier today', async () => {
    await backAt([30]);
    await trained(0.1, 50);
    expect(await read()).toMatchObject({ perUnitLbs: 50, basis: 'return_load' });
    expect((await suggested()).reasoning).toContain('not another set today');
  });

  it('is still held after a session from earlier today reached the old load', async () => {
    await backAt([30]);
    await trained(0.1, 90);
    expect(await read()).toMatchObject({ perUnitLbs: 50, basis: 'return_load' });
  });

  it('is held to its own step inside a window whose load is heavier', async () => {
    await trained(40, 90);
    await trained(23, 40, 'cable-crunch');
    await trained(3, 30);
    expect(await read()).toMatchObject({ perUnitLbs: 50, basis: 'return_load' });
    expect(30 + (await suggested()).delta).toBe(50);
  });
});
