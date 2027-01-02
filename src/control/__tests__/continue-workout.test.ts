// "Continue" after a restart (VW-1282): a second server on the same store file, with synthetic
// units. `continue-after-kill.test.ts` kills the real program.
//
// MUTATION CONTROL: `continue-workout.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readTodaysWorkout } from '../../dashboard/read-models/todays-workout.js';
import { rep } from '../../docs/personas/rep.js';
import { log } from '../../logger.js';
import { rememberedLoads } from '../../state/load-record.js';
import { LOCAL_USER_ID, LOGGED_DAY_SESSION_NAME, type StoredSet } from '../../store/types.js';
import { continueWorkoutCommand, readUnfinishedWorkout } from '../continue-workout.js';
import { endWorkoutCommand } from '../end-workout.js';
import { createNextExercise } from '../next-exercise.js';
import { readRestNext } from '../rest-next.js';
import { readWorkoutOffer, startWorkoutCommand } from '../start-workout.js';
import { failStore, planLift, setUpBench, units, type Bench } from './fixtures/workout-bench.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const PRESS = 'cable-chest-press';
const FLY = 'cable-chest-fly';
const NOW = new Date('2026-03-20T12:00:00.000Z');

let dir: string;
let bench: Bench;
let setCount = 0;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), 'vmcp-continue-unit-'));
  bench = await setUpBench(join(dir, 'store.sqlite'));
  setCount = 0;
  await planLift(bench.state, 'day-a', FLY, 2);
  await planLift(bench.state, 'day-b', FLY, 0);
});
afterEach(async () => {
  expect(bench.writes).toEqual([]);
  vi.restoreAllMocks();
  vi.useRealTimers();
  await bench.state.store.close();
  rmSync(dir, { recursive: true, force: true });
});

const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** The server is gone and a new one opens the same store, `ms` later. */
async function restart(ms = MINUTE_MS): Promise<void> {
  await bench.state.store.close();
  wait(ms);
  bench = await setUpBench(join(dir, 'store.sqlite'));
}

function pairUnit(slot: string, deviceId = `unit-${slot}`): void {
  bench.connect(slot);
  Object.assign(bench.state.slots.get(slot)!.client, { connectedDeviceId: deviceId });
}
const plugIn = (...slots: string[]): void => slots.forEach((slot) => pairUnit(slot));

const start = (workoutId = 'day-a') => bench.tap(startWorkoutCommand(bench.deps), { workoutId });
const offer = () => readUnfinishedWorkout(bench.state);
const continueIt = async (id?: string) =>
  bench.tap(continueWorkoutCommand(bench.deps), { id: id ?? (await offer())?.id ?? 'none' });
const endIt = async () =>
  bench.tap(endWorkoutCommand(bench.deps), { unfinishedId: (await offer())?.id ?? 'none' });
const moveTo = (slot: string, exerciseId: string) =>
  bench.deps.handlers['session.set_exercise']({ slot, exerciseId });
const sessionIds = (...slots: string[]) => slots.map((s) => bench.live(s).session?.sessionId);

/** One finished set, as the server stores it when it closes. */
async function did(slot: string, over: Partial<StoredSet> = {}): Promise<void> {
  const { sessionId, exerciseId } = bench.live(slot).session!;
  const startedAt = new Date().toISOString();
  wait(30_000);
  const id = `set-${String((setCount += 1))}`;
  await bench.state.store.putSet({
    ...{ id, sessionId, exerciseId, slot, startedAt, endedAt: new Date().toISOString() },
    ...{ deviceId: `unit-${slot}`, side: slot, partial: false, userId: LOCAL_USER_ID },
    ...{ firmwareRepCount: 1, weightLbs: 40, reps: [rep(id, 0, 0.5)], purposeStated: true },
    ...over,
  } as unknown as StoredSet);
}

async function didBoth(pair: string): Promise<void> {
  await did('left', { bilateralGroupId: pair, groupSource: 'live' });
  await did('right', { bilateralGroupId: pair, groupSource: 'live' });
}

const nextSet = async () => {
  const next = await createNextExercise(bench.deps).read();
  const rest = await readRestNext(bench.state, next);
  return rest && [rest.exerciseId, rest.setNumber];
};

describe('a workout on two units, cut off after two sets', () => {
  let before: (string | undefined)[];
  beforeEach(async () => {
    plugIn('left', 'right');
    expect(await start()).toMatchObject({ outcome: 'ok' });
    await didBoth('pair-1');
    await didBoth('pair-2');
    before = sessionIds('left', 'right');
    await restart();
  });

  it('goes on in the same sessions, with its finished sets and the right next set', async () => {
    plugIn('right', 'left');
    const shown = { workoutId: 'day-a', setsDone: 2, isGuest: false, canContinue: true };
    expect(await offer()).toMatchObject({ ...shown, blocked: null });
    const result = { workoutId: 'day-a', units: expect.arrayContaining(units(true, true)) };
    expect(await continueIt()).toMatchObject({ outcome: 'ok', result });
    expect(sessionIds('left', 'right')).toEqual(before);
    expect(await nextSet()).toEqual([PRESS, 3]);
    for (const side of ['left', 'right']) {
      const sets = bench.live(side).snapshotCompletedSets();
      expect(sets.map((one) => [one.side, one.device.weightLbs, one.bilateralGroupId])).toEqual([
        [side, 40, 'pair-1'],
        [side, 40, 'pair-2'],
      ]);
      expect(bench.live(side).session!.setIds).toHaveLength(2);
    }
    expect(await bench.openRows()).toHaveLength(2);
    expect(await offer()).toBeNull();
  });

  it('is offered in place of the next planned workout, which cannot be started', async () => {
    plugIn('left', 'right');
    expect(await readWorkoutOffer(bench.state)).toBeNull();
    expect(await start('day-b')).toMatchObject({ error: 'workout_unfinished' });
    expect((await readTodaysWorkout(bench.state))?.id).toBe('day-a');
  });

  it('waits for a unit that is not connected, and names it', async () => {
    const both = 'Connect every unit it used, then continue.';
    expect((await offer())?.blocked).toEqual({ error: 'unit_missing', message: both });
    plugIn('left');
    const message = 'Connect the right unit, then continue.';
    expect((await offer())?.blocked).toEqual({ error: 'unit_missing', message });
    expect(await continueIt()).toMatchObject({ outcome: 'refused', error: 'unit_missing' });
    expect(bench.live('left').session).toBeUndefined();
    plugIn('right');
    expect(await continueIt()).toMatchObject({ outcome: 'ok' });
  });

  it('follows each unit to the slot it is on now', async () => {
    pairUnit('left', 'unit-right');
    pairUnit('right', 'unit-left');
    expect(await continueIt()).toMatchObject({ outcome: 'ok' });
    expect(sessionIds('right', 'left')).toEqual(before);
  });

  it('is harmless when sent twice', async () => {
    plugIn('left', 'right');
    const { id } = (await offer())!;
    await continueIt();
    expect(await continueIt(id)).toMatchObject({ outcome: 'refused', error: 'session_open' });
    expect(sessionIds('left', 'right')).toEqual(before);
  });

  it('is refused for a workout the screen did not show', async () => {
    plugIn('left', 'right');
    expect(await continueIt('other')).toMatchObject({ error: 'workout_changed' });
  });

  it('goes on while a unit still has its load on', async () => {
    plugIn('left', 'right');
    Object.assign(bench.state.slots.get('left')!.client, { motorState: 'engaged' });
    expect(await continueIt()).toMatchObject({ outcome: 'ok' });
  });

  it('gives no unit its session when a handover or another session comes in between', async () => {
    plugIn('left', 'right');
    const { id } = (await offer())!;
    const read = bench.state.store.getSetsInBilateralGroup.bind(bench.state.store);
    vi.spyOn(bench.state.store, 'getSetsInBilateralGroup').mockImplementation((group) => {
      if (bench.live('right').session === undefined) {
        const startedAt = new Date().toISOString();
        bench
          .live('right')
          .startSession({ sessionId: 'coach', startedAt, setIds: [], status: 'active' });
      }
      return read(group);
    });
    expect(await continueIt(id)).toMatchObject({ outcome: 'refused', error: 'units_changed' });
    expect(sessionIds('left', 'right')).toEqual([undefined, 'coach']);
  });

  it('can be ended without continuing, at its last rep and with no unit connected', async () => {
    const lastSet = (await bench.state.store.getSet('set-3'))!;
    expect(await endIt()).toMatchObject({ outcome: 'ok', result: { workoutId: 'day-a' } });
    expect(await bench.openRows()).toEqual([]);
    const ended = await bench.state.store.getSession(before[0]!);
    expect(ended).toMatchObject({ endedAt: lastSet.endedAt, closedBy: 'manual' });
    expect(await bench.linked()).toHaveLength(2);
    plugIn('left');
    expect((await readWorkoutOffer(bench.state))?.id).toBe('day-b');
  });

  it('says so when it could not be ended, and a new tap finishes', async () => {
    failStore(bench.state, 'putSession', 2);
    expect(await endIt()).toMatchObject({ outcome: 'failed', error: 'end_failed' });
    expect(await endIt()).toMatchObject({ outcome: 'ok' });
    expect(await bench.openRows()).toEqual([]);
  });

  it('is not ended by a plain End workout, which names no workout', async () => {
    expect(await bench.tap(endWorkoutCommand(bench.deps))).toMatchObject({ error: 'no_session' });
    expect(await bench.openRows()).toHaveLength(2);
  });
});

describe('the lift in hand', () => {
  it('is the one the lifter had moved to', async () => {
    plugIn('left');
    await start();
    for (let i = 0; i < 3; i += 1) await did('left');
    await moveTo('left', FLY);
    await restart();
    plugIn('left');
    await continueIt();
    expect(bench.live('left').session!.exerciseId).toBe(FLY);
    await did('left');
    expect(await nextSet()).toEqual([FLY, 2]);
  });

  it('still moves when the move cannot be stored', async () => {
    plugIn('left');
    await start();
    vi.spyOn(bench.state.store, 'patchSession').mockRejectedValue(new Error('synthetic failure'));
    expect(await moveTo('left', FLY)).toMatchObject({ outcome: 'ok' });
    expect(bench.live('left').session!.exerciseId).toBe(FLY);
  });
});

describe('a workout from long ago', () => {
  // A server that started soon after the workout stopped, and ran on: its boot closed nothing.
  const leaveForDays = async (): Promise<void> => {
    plugIn('left');
    await start();
    await did('left');
    await restart();
    wait(3 * 24 * HOUR_MS);
    plugIn('left');
  };

  it('can only be ended, and does not stand in the way of a new one', async () => {
    await leaveForDays();
    const blocked = { error: 'workout_too_old' };
    expect(await offer()).toMatchObject({ canContinue: false, blocked });
    expect(await continueIt()).toMatchObject({ outcome: 'refused', ...blocked });
    expect((await readWorkoutOffer(bench.state))?.id).toBe('day-b');
    expect((await readTodaysWorkout(bench.state))?.id).toBe('day-b');
    expect(await endIt()).toMatchObject({ outcome: 'ok' });
    expect(await offer()).toBeNull();
  });

  it('is measured from its last rep, before and after it goes on', async () => {
    plugIn('left');
    await start();
    wait(5 * HOUR_MS);
    await did('left');
    await restart(2 * HOUR_MS);
    plugIn('left');
    expect(await continueIt()).toMatchObject({ outcome: 'ok' });
    // Were the idle rule to count from the start, this session would already be over.
    expect(await nextSet()).toEqual([PRESS, 2]);
  });
});

describe('a set that was open when the server died', () => {
  const loadSeen = (at: number) =>
    bench.state.store.putLoadRecord({
      ...{ deviceId: 'unit-left', slotId: 'left', weightLbs: 40, isPractice: true },
      at: new Date(at).toISOString(),
    });

  it('is said to be lost, and is not made up', async () => {
    plugIn('left');
    await start();
    await did('left');
    await loadSeen(Date.now() + 90_000);
    await restart(2 * MINUTE_MS);
    expect(rememberedLoads(bench.state)).toMatchObject([{ side: 'left', weightLbs: 40 }]);
    plugIn('left');
    expect(await offer()).toMatchObject({ setsDone: 1, mayHaveLostSet: true });
    const reply = await continueIt();
    expect(reply).toMatchObject({ outcome: 'ok', result: { mayHaveLostSet: true } });
    expect(bench.live('left').set).toBeUndefined();
    expect(await nextSet()).toEqual([PRESS, 2]);
  });

  it('is not claimed when the load was last seen as the finished set ended', async () => {
    plugIn('left');
    await start();
    await did('left');
    await loadSeen(Date.now() + 1000);
    await restart(2 * MINUTE_MS);
    expect(await offer()).toMatchObject({ mayHaveLostSet: false });
  });

  it('leaves what is remembered of a load as it was', async () => {
    plugIn('left', 'right');
    await start();
    await did('left');
    await loadSeen(Date.now());
    await restart();
    pairUnit('left', 'another-unit');
    plugIn('right');
    const seen = rememberedLoads(bench.state);
    expect(seen).toHaveLength(1);
    expect(await continueIt()).toMatchObject({ outcome: 'ok' });
    expect(rememberedLoads(bench.state)).toEqual(seen);
  });
});

describe('with no set to say which unit a session was on', () => {
  it('goes on when the two sessions are alike, and when only one unit is left', async () => {
    plugIn('left', 'right');
    await start();
    await did('right');
    const before = sessionIds('left', 'right');
    await restart();
    plugIn('left', 'right');
    expect(await continueIt()).toMatchObject({ outcome: 'ok' });
    expect(sessionIds('left', 'right')).toEqual(before);
  });

  it('asks for the one unit it was on, and never guesses', async () => {
    plugIn('left');
    await start();
    await restart();
    plugIn('left', 'right');
    expect(await continueIt()).toMatchObject({ outcome: 'refused', error: 'unit_unclear' });
    expect(sessionIds('left', 'right')).toEqual([undefined, undefined]);
  });

  it('never gives a guest the owner’s session', async () => {
    plugIn('left', 'right');
    await start();
    bench.live('right').setSessionLifter('guest');
    const [, right] = sessionIds('left', 'right');
    await bench.state.store.patchSession(right!, { lifter: 'guest' });
    await restart();
    plugIn('left', 'right');
    expect(await continueIt()).toMatchObject({ outcome: 'refused', error: 'unit_unclear' });
  });

  it('is ended with the plan’s own count left as it is, and says so', async () => {
    plugIn('left');
    await start();
    await restart();
    expect(await endIt()).toMatchObject({ outcome: 'failed', error: 'still_done' });
    expect(await bench.openRows()).toEqual([]);
  });
});

describe('other sessions', () => {
  it('keeps a guest’s workout the guest’s', async () => {
    plugIn('left');
    const own = { slot: 'left', exerciseId: PRESS, lifter: 'guest' };
    await bench.deps.handlers['session.start'](own);
    await did('left', { lifter: 'guest' });
    await restart();
    plugIn('left');
    expect(await offer()).toMatchObject({ isGuest: true, workoutId: null, setsDone: 1 });
    expect(await readTodaysWorkout(bench.state)).toBeNull();
    expect(await continueIt()).toMatchObject({ outcome: 'ok' });
    expect(bench.live('left').session!.lifter).toBe('guest');
    expect(bench.live('left').snapshotCompletedSets()[0]!.set.lifter).toBe('guest');
    expect(await bench.linked()).toEqual([]);
  });

  it('leaves the free-weight sets of the day out', async () => {
    const startedAt = new Date().toISOString();
    const day = { id: 'day', startedAt, exerciseName: LOGGED_DAY_SESSION_NAME };
    await bench.state.store.putSession(day);
    expect(await offer()).toBeNull();
  });

  it('offers the newer of two workouts that ran on one unit', async () => {
    plugIn('left');
    await start();
    await did('left');
    await restart();
    plugIn('left');
    await bench.deps.handlers['session.start']({ slot: 'left', exerciseId: FLY });
    await did('left');
    const [newer] = sessionIds('left');
    await restart();
    plugIn('left');
    expect(await offer()).toMatchObject({ id: newer, workoutId: null, setsDone: 1 });
  });
});
