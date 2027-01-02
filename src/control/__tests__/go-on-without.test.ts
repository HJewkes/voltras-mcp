// "Go on without this unit" (VW-1301) through the real runner and handlers, on synthetic units. The
// left unit dropped while it was loaded and is not coming back. The right one still works.
//
// MUTATION CONTROL: `go-on-without.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../logger.js';
import { handOverLoadMark } from '../../state/device-load-marks.js';
import { noteSlotDisconnect, readSlotLoadState } from '../../state/load-state.js';
import { mayAnyUnitBeLoaded } from '../../state/server-state.js';
import { setAsideUnit } from '../../state/set-aside.js';
import { finalizeSet } from '../../tools/set-tools.js';
import { applyLoadCommand, stepLoadCommand } from '../apply-load.js';
import { endWorkoutCommand } from '../end-workout.js';
import { createNextExercise } from '../next-exercise.js';
import type { LoadOffer } from '../offered-load.js';
import { readOfferedLoad } from '../read-offer.js';
import { createDashboardControl } from '../release-load.js';
import { startWorkoutCommand } from '../start-workout.js';
import { takeLoads, type LoadUnit } from './fixtures/load-units.js';
import { BAR, confirmCard, HANDLES, openPress, planPress, PRESS } from './fixtures/offered-lift.js';
import { planLift, setUpBench, type Bench } from './fixtures/workout-bench.js';

const ROW = 'cable-row';
let bench: Bench;
let left: LoadUnit;
let right: LoadUnit;

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
  await planPress(bench, { targetWeightLbs: 40, targetWeightScale: 'each_unit' });
  await confirmCard(bench, HANDLES);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

const slotOf = (side: string) => bench.state.slots.get(side)!;
function giveLoads(): void {
  left = takeLoads(bench, 'left', 20);
  right = takeLoads(bench, 'right', 20);
  for (const side of ['left', 'right'])
    bench.live(side).applySettings({ deviceId: `unit-${side}` });
}

function dropLeft(): void {
  left.client.isConnected = false;
  left.client.motorState = 'unknown';
  noteSlotDisconnect(slotOf('left'), true);
}

/** Both units are in the press, and the left one drops. */
async function dropInPress(): Promise<void> {
  for (const side of ['left', 'right']) await openPress(bench, side);
  giveLoads();
  dropLeft();
}

/** No workout is open, and the left unit drops. */
function dropBefore(): void {
  bench.connect('left', 'right');
  giveLoads();
  dropLeft();
}

const goOn = () => setAsideUnit(bench.state, 'unit-left');
const start = () => bench.tap(startWorkoutCommand(), { workoutId: 'day-a' });
const end = () => bench.tap(endWorkoutCommand());
const step = (shownLbs = 20) => bench.tap(stepLoadCommand(), { deltaLbs: -5, shownLbs });
const apply = async () => {
  const { id, perUnitLbs } = (await readOfferedLoad(bench.state)) as Partial<LoadOffer>;
  return bench.tap(applyLoadCommand(), { offerId: id ?? 'none', shownLbs: perUnitLbs ?? 0 });
};
const next = (exerciseId: string) => bench.tap(createNextExercise().command, { exerciseId });
const engaged = { outcome: 'refused', error: 'engaged' };
const barRefused = { outcome: 'refused', error: 'bar_needs_both_units' };

describe('before the lifter says so, a unit that dropped loaded refuses', () => {
  it('a start', async () => {
    dropBefore();
    expect(await start()).toMatchObject(engaged);
  });

  it('the next exercise', async () => {
    await planLift(bench.state, 'day-a', ROW, 2);
    await dropInPress();
    expect(await next(ROW)).toMatchObject(engaged);
  });

  it('a step of the load, and the end of the workout', async () => {
    await dropInPress();
    expect(await step()).toMatchObject(engaged);
    expect(await end()).toMatchObject(engaged);
    expect(bench.writes).toEqual([]);
  });
});

describe('after the lifter says so', () => {
  it('a workout starts on the other unit alone', async () => {
    dropBefore();
    goOn();
    expect(await start()).toMatchObject({ outcome: 'ok' });
    expect(bench.live('left').session).toBeUndefined();
    expect(bench.live('right').session?.exerciseId).toBe(PRESS);
  });

  it('the next exercise comes', async () => {
    await planLift(bench.state, 'day-a', ROW, 2);
    await dropInPress();
    goOn();
    expect(await next(ROW)).toMatchObject({ outcome: 'ok' });
    expect(bench.live('right').session?.exerciseId).toBe(ROW);
  });

  it('the load changes on the other unit only, and is confirmed', async () => {
    await dropInPress();
    goOn();
    expect(await step()).toMatchObject({ outcome: 'ok', result: { slots: ['right'] } });
    expect(await apply()).toMatchObject({ outcome: 'ok', result: { slots: ['right'] } });
    expect(right.settings.weight).toBe(40);
    expect(bench.writes.filter((write) => write.includes(':left'))).toEqual([]);
  });

  it('the workout ends, and it warns that the unit may still be loaded', async () => {
    await dropInPress();
    goOn();
    const mayStillBeLoaded = [{ deviceId: 'unit-left', slot: 'left' }];
    expect(await end()).toMatchObject({ outcome: 'ok', result: { mayStillBeLoaded } });
    expect(bench.live('right').session).toBeUndefined();
    expect(await bench.openRows()).toEqual([]);
  });

  it('the workout end is not called done when the other unit may be loaded', async () => {
    await dropInPress();
    goOn();
    const { store } = bench.state;
    const putSession = store.putSession.bind(store);
    vi.spyOn(store, 'putSession').mockImplementation(async (row) => {
      await putSession(row);
      right.client.motorState = 'engaged';
    });
    expect(await end()).toMatchObject({
      outcome: 'failed',
      error: 'may_be_loaded',
      result: { mayStillBeLoaded: [{ deviceId: 'unit-left' }] },
    });
  });

  it('a workout that ends with no unit left out has no such warning', async () => {
    for (const side of ['left', 'right']) await openPress(bench, side);
    const report = await end();
    expect(report).toMatchObject({ outcome: 'ok' });
    expect(report).not.toHaveProperty('result.mayStillBeLoaded');
  });

  it('the unit is never called unloaded', async () => {
    await dropInPress();
    goOn();
    const control = createDashboardControl({ dashboardControl: 'load' }, bench.state);
    expect(readSlotLoadState(slotOf('left'))).toBe('unknown');
    expect(mayAnyUnitBeLoaded(bench.state)).toBe(true);
    expect(control.mayBeLoaded()).toBe(true);
  });

  it('a release still goes to the other unit, and does not read as done for this one', async () => {
    await dropInPress();
    goOn();
    const unloadDevice = vi.fn(() => Promise.resolve());
    Object.assign(slotOf('right').client, { unloadDevice });
    const control = createDashboardControl({ dashboardControl: 'load' }, bench.state);
    const { ok, sides } = await control.releaseLoad();
    expect(unloadDevice).toHaveBeenCalledTimes(1);
    expect(ok).toBe(false);
    expect(sides.find(({ slot }) => slot === 'left')?.verdict).not.toBe('confirmed');
  });
});

describe('what stays refused', () => {
  it.each(['engaged', 'unknown'])('the other unit reads %s', async (motorState) => {
    await dropInPress();
    goOn();
    right.client.motorState = motorState;
    expect(await step()).toMatchObject(engaged);
    expect(bench.writes).toEqual([]);
  });

  it('the other unit drops too, and nobody went on without it', async () => {
    await dropInPress();
    goOn();
    right.client.isConnected = false;
    noteSlotDisconnect(slotOf('right'), true);
    expect(await end()).toMatchObject(engaged);
  });

  it('the dropped unit still has a set open, until that set is closed', async () => {
    await dropInPress();
    const { sessionId } = bench.live('left').session!;
    const startedAt = new Date().toISOString();
    const open = { setId: 'set-1', sessionId, startedAt, reps: [], status: 'active' };
    bench.live('left').startSet(open as never);
    goOn();
    expect(await step()).toMatchObject({ outcome: 'refused', error: 'set_open' });
    await finalizeSet(bench.state, 'left', { cause: 'tool', disengageMotor: false });
    expect(await step()).toMatchObject({ outcome: 'ok' });
    expect(bench.writes.filter((write) => write.includes(':left'))).toEqual([]);
  });

  it('a unit that is connected cannot be left out', async () => {
    await dropInPress();
    Object.assign(slotOf('right').client, { connectedDeviceId: 'unit-right' });
    expect(setAsideUnit(bench.state, 'unit-right')).toBe(false);
    expect(bench.state.setAsideUnits).toBeUndefined();
  });

  it('a lift with a handle on each unit, while nobody went on without the other', async () => {
    await dropInPress();
    delete slotOf('left').loadUncertainty;
    expect(await step()).toMatchObject({ outcome: 'refused', error: 'unit_missing' });
  });
});

describe('a lift on one bar is refused', () => {
  it('when the load is stepped or applied', async () => {
    await planPress(bench, { targetWeightLbs: 80, targetWeightScale: 'bar_total' });
    await confirmCard(bench, BAR);
    await dropInPress();
    goOn();
    expect(await step()).toMatchObject({ outcome: 'refused', error: 'unit_missing' });
    expect(await apply()).toMatchObject({ outcome: 'refused', error: 'unit_missing' });
    expect(bench.writes).toEqual([]);
  });

  it('when a workout would start on it', async () => {
    await confirmCard(bench, BAR);
    dropBefore();
    goOn();
    expect(await start()).toMatchObject(barRefused);
    expect(await bench.openRows()).toEqual([]);
  });

  it('when it is next, and the screen is offered nothing', async () => {
    await planPress(bench, { orderIndex: 9 }, 'day-a-9');
    await planLift(bench.state, 'day-a', ROW, 1);
    await confirmCard(bench, BAR);
    bench.connect('left', 'right');
    await start();
    giveLoads();
    dropLeft();
    goOn();
    expect(await next(PRESS)).toMatchObject(barRefused);
    expect(await createNextExercise().read(bench.state)).toBeNull();
    expect(bench.live('right').session?.exerciseId).toBe(ROW);
  });

  it('when its card cannot be read', async () => {
    dropBefore();
    goOn();
    vi.spyOn(bench.state.store, 'listExerciseSetups').mockRejectedValue(new Error('synthetic'));
    expect(await start()).toMatchObject(barRefused);
  });

  it('but not with one unit that nobody went on without, as before', async () => {
    await confirmCard(bench, BAR);
    bench.connect('right');
    expect(await start()).toMatchObject({ outcome: 'ok' });
  });
});

describe('when the unit is connected again', () => {
  const connectAgain = (deviceId: string) =>
    handOverLoadMark(bench.state, slotOf('left'), { connectedDeviceId: deviceId });

  it('it counts again, so its next drop refuses again', async () => {
    await dropInPress();
    goOn();
    connectAgain('unit-left');
    expect(await step()).toMatchObject(engaged);
  });

  it('its doubt about the load is still there', async () => {
    await dropInPress();
    goOn();
    connectAgain('unit-left');
    expect(slotOf('left').loadUncertainty?.reason).toBe('disconnect');
  });

  it('another unit does not end it, and two units can lift the bar', async () => {
    await confirmCard(bench, BAR);
    dropBefore();
    goOn();
    connectAgain('unit-new');
    expect([...bench.state.setAsideUnits!]).toEqual(['unit-left']);
    left.client.isConnected = true;
    left.client.motorState = 'unloaded';
    expect(await start()).toMatchObject({ outcome: 'ok' });
  });
});
