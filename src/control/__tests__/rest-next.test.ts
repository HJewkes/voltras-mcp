// What a rest leads into (VW-1273), from a real store and synthetic units: one row per case in
// which the load card may go, and per doubt that keeps it.
//
// MUTATION CONTROL: `rest-next.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startDashboardServer } from '../../dashboard/server.js';
import { log } from '../../logger.js';
import type { LiveState } from '../../state/live-state.js';
import {
  LOCAL_USER_ID,
  LOGGED_DAY_SESSION_NAME,
  type StoredPlannedExercise,
  type StoredSet,
} from '../../store/types.js';
import { installDashboardControl } from '../install.js';
import { createNextExercise } from '../next-exercise.js';
import { readRestNext } from '../rest-next.js';
import { BAR, confirmCard, PRESS, seedTraining } from './fixtures/offered-lift.js';
import { setUpBench, type Bench } from './fixtures/workout-bench.js';

const ROW = 'cable-row';
const FLY = 'cable-chest-fly';
const BARBELL = 'barbell-row';
const NOW = '2026-03-20T12:00:00.000Z';

let bench: Bench;
let count = 0;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
  count = 0;
});
afterEach(async () => {
  expect(bench.writes).toEqual([]);
  vi.restoreAllMocks();
  vi.useRealTimers();
  await bench.state.store.close();
});

type Lift = Pick<StoredPlannedExercise, 'exerciseId' | 'targetSets'> &
  Partial<StoredPlannedExercise>;
const lift = (exerciseId: string, targetSets: number, targetWeightLbs?: number): Lift => ({
  exerciseId,
  targetSets,
  ...(targetWeightLbs === undefined ? {} : { targetWeightLbs }),
});
const press = lift(PRESS, 3, 100);
const row = lift(ROW, 2, 60);
const barbell = lift(BARBELL, 1, 135);

/** The rows of `day-a`, in place of the bench's own two. */
async function plan(...lifts: Lift[]): Promise<void> {
  for (const [orderIndex, planned] of lifts.entries()) {
    const id = `day-a-${String(orderIndex)}`;
    const place = { id, workoutTemplateId: 'day-a', orderIndex };
    await bench.state.store.putPlannedExercise({ ...place, ...planned });
  }
}

async function open(slot = 'left', exerciseId = PRESS, link = true): Promise<void> {
  bench.connect(slot);
  await bench.deps.handlers['session.start']({ slot, exerciseId });
  const { sessionId } = bench.live(slot).session!;
  const plan = { sessionId, workoutTemplateId: 'day-a' };
  if (link) await bench.deps.handlers['plan.attach_to_session'](plan);
}
const moveTo = (exerciseId: string, slot = 'left') =>
  bench.deps.handlers['session.set_exercise']({ slot, exerciseId });

interface Did extends Partial<StoredSet> {
  slot?: string;
  /** What the unit was set to when the set closed. */
  closeLbs?: number;
  /** Where the set is known: not stored yet, or gone from the unit's memory. */
  only?: 'store' | 'unit';
}

/** One finished set of the lift in hand, a minute after the last one. */
async function did(weightLbs: number | undefined, how: Did = {}): Promise<void> {
  const { slot = 'left', closeLbs = weightLbs, only, ...over } = how;
  vi.setSystemTime(Date.now() + 60_000);
  const live = bench.live(slot);
  const { sessionId, exerciseId } = live.session!;
  const startedAt = new Date().toISOString();
  const id = `set-${String((count += 1))}`;
  const set = { sessionId, startedAt, exerciseId, ...over };
  if (only !== 'store') finishOnUnit(live, { ...set, id }, closeLbs);
  if (only === 'unit') return;
  const own = { id, endedAt: startedAt, partial: false, userId: LOCAL_USER_ID, reps: [] };
  const load = weightLbs === undefined ? {} : { weightLbs };
  await bench.state.store.putSet({ ...own, firmwareRepCount: 8, ...load, ...set } as StoredSet);
}

function finishOnUnit(live: LiveState, set: Partial<StoredSet>, closeLbs?: number): void {
  const { id: setId, firmwareRepCount = 1, bilateralGroupId, ...own } = set;
  const reps = firmwareRepCount === 0 ? [] : [{ repNumber: 1 }];
  live.device = { connected: true, ...(closeLbs === undefined ? {} : { weightLbs: closeLbs }) };
  live.startSet({ ...own, setId, reps, status: 'active' } as never);
  live.endSet();
  if (bilateralGroupId !== undefined) live.annotateCompletedSet(setId!, { bilateralGroupId });
}

const times = async (n: number, lbs: number | undefined, how?: Did): Promise<void> => {
  for (let i = 0; i < n; i += 1) await did(lbs, how);
};
/** One set on both units, stored as a row for each. */
async function pair(left: number, right = left, isJoined = true): Promise<void> {
  const group = isJoined ? { bilateralGroupId: `pair-${String(count)}` } : {};
  await did(left, group);
  await did(right, { ...group, slot: 'right' });
}

/** A set the lifter reported with `set.log`, which has a session of its own. */
async function logged(exerciseId: string, weightLbs: number, over: Partial<StoredSet> = {}) {
  const at = new Date(Date.now() + 1000).toISOString();
  const day = { id: 'day', startedAt: at, endedAt: at, exerciseName: LOGGED_DAY_SESSION_NAME };
  await bench.state.store.putSession({ ...day, kind: 'training', startedAt: NOW });
  await did(weightLbs, {
    ...{ only: 'store', sessionId: 'day', exerciseId, capture: 'logged', loggedReps: 5 },
    ...over,
  });
}

const offered = () => createNextExercise().read(bench.state);
const read = async () => readRestNext(bench.state, await offered());

type Expected = null | [exerciseId: string, setNumber: number, move: 'stay' | 'next_exercise'];
async function expectNext(expected: Expected): Promise<void> {
  const next = await read();
  if (next === null || expected === null) return expect(next).toBe(expected);
  expect([next.exerciseId, next.setNumber, next.move]).toEqual(expected);
}
const on = (n: number): Expected => [PRESS, n, 'stay'];
const moveOn: Expected = [ROW, 1, 'next_exercise'];
const warmup = { setPurpose: 'warmup' } as const;
const stated = { purposeStated: true };
const guest = { lifter: 'guest' };

type Case = [name: string, lifts: Lift[], sets: () => Promise<unknown>, expected: Expected];

describe('one lift, then another', () => {
  const cases: Case[] = [
    ['no set yet', [press, row], async () => undefined, on(1)],
    ['a planned set done', [press, row], () => did(100), on(2)],
    ['every planned set done', [press, row], () => times(3, 100), moveOn],
    ['more sets than planned', [press, row], () => times(5, 100), moveOn],
    ['labelled warm-ups only', [press, row], () => times(3, 100, warmup), on(1)],
    ['a probe', [press, row], () => times(3, 100, { setPurpose: 'probe' }), on(1)],
    ['a technique set', [press, row], () => times(3, 100, { setPurpose: 'technique' }), on(1)],
    ['sets with no rep', [press, row], () => times(3, 100, { firmwareRepCount: 0 }), on(1)],
    ['sets a guest did', [press, row], () => times(3, 100, guest), on(1)],
    [
      'a ramp nobody labelled',
      [press, row],
      async () => [await did(45), await did(70), await did(90)],
      null,
    ],
    [
      'that ramp and one set at the load',
      [press, row],
      async () => [await did(45), await did(70), await did(90), await did(100)],
      on(2),
    ],
    [
      'that ramp and every set at the load',
      [press, row],
      async () => [await did(45), await did(70), await did(90), await times(3, 100)],
      moveOn,
    ],
    ['one planned set, a lone light one', [lift(PRESS, 1, 100), row], () => did(45), null],
    ['stated working sets under the plan', [press, row], () => times(3, 80, stated), moveOn],
    ['sets under the plan nobody labelled', [press, row], () => times(3, 80), null],
    ['a planned load that is not known', [lift(PRESS, 3), row], () => times(3, 100), null],
    [
      'stated sets of a lift with no load',
      [lift(PRESS, 3), row],
      () => times(3, 9, stated),
      moveOn,
    ],
    [
      'a set with no load recorded',
      [press, row],
      async () => [await did(undefined), await did(100)],
      null,
    ],
    [
      'a lighter set in between',
      [press, row],
      async () => [await did(100), await did(70), await did(100)],
      null,
    ],
    [
      'a drop set after the last one',
      [press, row],
      async () => [await times(3, 100), await did(70)],
      [ROW, 1, 'stay'],
    ],
    ['a load turned down during a set', [press, row], () => did(100, { closeLbs: 90 }), null],
    [
      'a rep under another load',
      [press, row],
      () => did(100, { effortContext: { settingChangedAtRep: 3 } }),
      null,
    ],
    ['the last lift', [barbell, press], () => times(3, 100), null],
    ['a next lift with no load', [press, lift(ROW, 2)], () => times(3, 100), moveOn],
  ];
  it.each(cases)('%s', async (_name, lifts, sets, expected) => {
    await plan(...lifts);
    await open();
    await sets();
    await expectNext(expected);
  });

  it('gives the lift as the list has it', async () => {
    await plan(press, { ...row, targetRepsLow: 8, targetRepsHigh: 10 });
    await open();
    await times(3, 100);
    expect(await read()).toEqual({
      ...{ exerciseId: ROW, name: expect.any(String) as string, sets: 2, setNumber: 1 },
      ...{ repsLow: 8, repsHigh: 10, weightLbs: 60, move: 'next_exercise' },
    });
  });

  describe('on the way back from a break', () => {
    beforeEach(async () => {
      await plan(press, row);
      await seedTraining(bench, 3, 60);
    });

    it('counts sets at the lighter load that is offered, and not under it', async () => {
      await seedTraining(bench, 65, 90);
      await open();
      await times(2, 25);
      await expectNext(null);
      await times(3, 30);
      await expectNext(moveOn);
    });

    it('is in doubt when nothing says how heavy, or the load is held', async () => {
      await seedTraining(bench, 95, 60);
      for (const days of [35, 28, 21, 14, 7]) await seedTraining(bench, days, 20);
      await seedTraining(bench, 3, 20, PRESS, { hard: true });
      await open();
      await times(3, 100);
      await expectNext(null);
    });
  });

  it('knows a set before it is stored, and one the unit has forgotten', async () => {
    await plan(press, row);
    await open();
    await did(100, { only: 'store' });
    await did(100, { only: 'unit' });
    await expectNext(on(3));
    await did(100);
    await expectNext(moveOn);
  });

  it('takes a later correction of a set from the store', async () => {
    await plan(press, row);
    await open();
    await times(3, 100);
    const [first] = await bench.state.store.getSetsForSession(
      bench.live('left').session!.sessionId,
    );
    await bench.state.store.putSet({ ...first!, setPurpose: 'warmup' });
    await expectNext(on(3));
  });
});

describe('a lift in two rows', () => {
  const top = lift(PRESS, 1, 100);
  const more = lift(PRESS, 2, 80);

  it('next to each other fills them in order, each at its own load', async () => {
    await plan(top, more, row);
    await open();
    await did(100);
    await expectNext(on(1));
    expect(await read()).toMatchObject({ sets: 2, weightLbs: 80 });
    await did(80);
    await expectNext(on(2));
    await did(80);
    await expectNext(moveOn);
  });

  it('with another lift between them never says to move', async () => {
    await plan(top, row, more);
    await open();
    await did(100);
    await expectNext(null);
    await moveTo(ROW);
    await expectNext([ROW, 1, 'stay']);
    await did(60);
    await moveTo(PRESS);
    await expectNext(null);
    await moveTo(ROW);
    await did(60);
    await expectNext([PRESS, 1, 'next_exercise']);
    await moveTo(PRESS);
    await expectNext(on(1));
    await times(2, 80);
    await expectNext(null);
  });
});

describe('the order the lifter takes', () => {
  it('is in doubt after a move back to a finished lift', async () => {
    await plan(press, row);
    await open();
    await times(3, 100);
    await moveTo(ROW);
    await did(60);
    await moveTo(PRESS);
    await expectNext(null);
  });

  it('does not go back to a lift left out', async () => {
    await plan(lift(FLY, 2, 30), press, row);
    await open();
    await times(3, 100);
    await expectNext(moveOn);
  });

  it('is not the button when the next lift was done early', async () => {
    await plan(press, row, lift(FLY, 2, 30));
    await open('left', ROW);
    await times(2, 60);
    await moveTo(PRESS);
    await times(3, 100);
    expect(await offered()).toMatchObject({ id: ROW });
    await expectNext([FLY, 1, 'stay']);
  });
});

describe('a free-weight lift between two cable lifts', () => {
  beforeEach(async () => {
    await plan(press, barbell, row);
    await open();
    await times(3, 100);
  });

  it('comes next, and is not the lift the button goes to', async () => {
    expect(await offered()).toMatchObject({ id: ROW });
    await expectNext([BARBELL, 1, 'stay']);
  });

  it('is behind once its sets are logged', async () => {
    await logged(BARBELL, 135);
    await expectNext(moveOn);
  });

  it.each<[string, Partial<StoredSet>]>([
    ['by a guest', guest],
    ['before the workout', { startedAt: '2026-03-20T11:00:00.000Z' }],
  ])('is still ahead when they were logged %s', async (_who, over) => {
    await logged(BARBELL, 135, over);
    await expectNext([BARBELL, 1, 'stay']);
  });
});

describe('a lift with two dumbbells between two cable lifts (VW-1298)', () => {
  const DUMBBELLS = 'dumbbell-bench-press';
  const start = async (targetWeightLbs: number, over: Partial<StoredPlannedExercise>) => {
    await plan(press, { ...lift(DUMBBELLS, 1, targetWeightLbs), ...over }, row);
    await open();
    await times(3, 100);
  };

  it.each([
    ['a pair at 100', 100, 'dumbbell_pair'],
    ['50 in each hand', 50, 'dumbbell_each'],
  ] as const)('is done at 50 in each hand when the plan is %s', async (_name, lbs, basis) => {
    await start(lbs, { targetLoadBasis: basis });
    await logged(DUMBBELLS, 50, { loadBasis: 'dumbbell_each' });

    await expectNext(moveOn);
  });

  it('names no next lift when nobody said what the planned number counts', async () => {
    await start(100, {});
    await logged(DUMBBELLS, 50, { loadBasis: 'dumbbell_each' });

    await expectNext(null);
  });
});

describe('two units on one bar', () => {
  beforeEach(async () => {
    await confirmCard(bench, BAR);
    await plan({ ...lift(PRESS, 2, 140), targetWeightScale: 'bar_total' }, row);
    await open('left');
    await open('right');
  });

  it('do one set together, at half the planned total each', async () => {
    await pair(70);
    await expectNext(on(2));
    await pair(70);
    await expectNext(moveOn);
  });

  it.each([140, 70])('are in doubt at %s when nobody said what the plan counts', async (lbs) => {
    await plan({ ...lift(PRESS, 2, 140), targetWeightScale: undefined }, row);
    await pair(lbs);
    await pair(lbs);
    await expectNext(null);
  });

  it('are in doubt when set to different loads, or under half', async () => {
    await pair(70, 75);
    await expectNext(null);
  });

  it('have not reached the plan under half the total', async () => {
    await times(2, 0, { only: 'unit', firmwareRepCount: 0 });
    await pair(65);
    await pair(65);
    await expectNext(null);
  });

  it('are in doubt when their sets were never joined', async () => {
    await pair(70, 70, false);
    await expectNext(null);
  });

  it('are in doubt on different lifts, and half way through a move', async () => {
    await times(2, 70, stated);
    await moveTo(ROW);
    await expectNext(null);
  });
});

describe('what it cannot place', () => {
  const done = async () => {
    await plan(press, row);
    await open();
    await times(3, 100);
  };

  it('is null with no linked plan, a guest, a lift outside the plan, or no session', async () => {
    await plan(press, row);
    await expectNext(null);
    await open('left', PRESS, false);
    await times(3, 100);
    await expectNext(null);
    const { sessionId } = bench.live('left').session!;
    await bench.deps.handlers['plan.attach_to_session']({ sessionId, workoutTemplateId: 'day-a' });
    await expectNext(moveOn);
    await moveTo(FLY);
    await expectNext(null);
    await moveTo(PRESS);
    bench.live('left').setSessionLifter('guest');
    await expectNext(null);
  });

  it('is null while a set is open, or when one opens during the read', async () => {
    await done();
    const set = { setId: 's', startedAt: NOW, reps: [], status: 'active' } as never;
    const { store } = bench.state;
    const real = store.getSetsForSession.bind(store);
    vi.spyOn(store, 'getSetsForSession').mockImplementationOnce((id) => {
      bench.live('left').startSet(set);
      return real(id);
    });
    expect(await readRestNext(bench.state, { id: ROW, name: 'Row' })).toBeNull();
    expect(await readRestNext(bench.state, { id: ROW, name: 'Row' })).toBeNull();
  });

  it('is null when the workout began in an earlier session today', async () => {
    await done();
    const link = { id: 'old', workoutTemplateId: 'day-a', assignedAt: NOW, sessionId: 'old' };
    const { store } = bench.state;
    await store.putSession({ id: 'old', kind: 'training', startedAt: '2026-03-13T12:00:00.000Z' });
    await store.putProgramAssignment(link);
    await expectNext(moveOn);
    await store.putSession({ id: 'old', kind: 'training', startedAt: NOW });
    await expectNext(null);
  });

  it('is null when the session has no start time', async () => {
    await done();
    const { live } = bench.state.slots.get('left')!;
    live.session = { ...live.session!, startedAt: '' };
    await expectNext(null);
  });

  it('stays when the button goes nowhere, or the store cannot be read', async () => {
    await done();
    expect(await readRestNext(bench.state, null)).toMatchObject({ exerciseId: ROW, move: 'stay' });
    vi.spyOn(bench.state.store, 'findLoggedDaySession').mockRejectedValue(new Error('synthetic'));
    await expectNext(null);
  });
});

describe('the snapshot', () => {
  it('carries it beside the lift the button goes to', async () => {
    await plan(press, row);
    await open();
    await times(3, 100, { only: 'store' });
    const { state } = bench;
    state.control = installDashboardControl(state);
    const server = await startDashboardServer({ port: 0, state });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
      expect(await response.json()).toMatchObject({
        nextExercise: { id: ROW },
        restNext: { exerciseId: ROW, move: 'next_exercise' },
      });
    } finally {
      await server.close();
    }
  });
});
