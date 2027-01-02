// "Next exercise" (VW-1162) through the real runner and the real tool handlers, on synthetic
// units.
//
// MUTATION CONTROL: `next-exercise.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startDashboardServer } from '../../dashboard/server.js';
import { log } from '../../logger.js';
import type { ChannelEvent } from '../../state/channel-publisher.js';
import { readFreshness } from '../freshness.js';
import { createNextExercise } from '../next-exercise.js';
import { createDashboardControl } from '../release-load.js';
import { planLift, setUpBench, type Bench } from './fixtures/workout-bench.js';

const PRESS = 'cable-chest-press';
const FLY = 'cable-chest-fly';
const ROW = 'cable-row';
const BARBELL = 'barbell-row';

let bench: Bench;
let next: ReturnType<typeof createNextExercise>;
/** Every method called on a unit's client, whatever its name. */
let calls: string[];

beforeEach(async () => {
  bench = await setUpBench();
  calls = [];
  next = createNextExercise();
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  await planLift(bench.state, 'day-a', FLY, 2);
  await planLift(bench.state, 'day-a', ROW, 3);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

function spyOnUnit(slotId: string): void {
  const slot = bench.state.slots.get(slotId)!;
  slot.client = new Proxy(slot.client, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key);
      if (value !== undefined && typeof value !== 'function') return value;
      return () => Promise.resolve(void calls.push(`${String(key)}:${slotId}`));
    },
  });
}

/** Open a session as the coach does, linked to `day-a` unless told otherwise. */
async function open(slot: string, exerciseId = PRESS, workoutId: string | null = 'day-a') {
  bench.connect(slot);
  await bench.deps.handlers['session.start']({ slot, exerciseId });
  const { sessionId } = bench.live(slot).session!;
  const link = { sessionId, workoutTemplateId: workoutId };
  if (workoutId !== null) await bench.deps.handlers['plan.attach_to_session'](link);
  spyOnUnit(slot);
}

const openBoth = async () => [await open('left'), await open('right')];
const at = (...slots: string[]) => slots.map((slot) => bench.live(slot).session?.exerciseId);
const point = (slot: string, exerciseId: string) =>
  bench.deps.handlers['session.set_exercise']({ slot, exerciseId });
const tap = (exerciseId: string, extra: object = {}) =>
  bench.tap(next.command, { exerciseId, ...extra });
const screen = () => readFreshness(bench.state.slots.values(), 'boot-1', Date.now());

async function refuses(shown: string, error: string): Promise<void> {
  const slots = [...bench.state.slots.keys()];
  const before = at(...slots);
  expect(await tap(shown)).toMatchObject({ outcome: 'refused', error });
  expect(at(...slots)).toEqual(before);
}

/** The right unit's repoint fails once, before it changes anything. */
function failRightOnce(): void {
  vi.spyOn(bench.live('right'), 'setSessionExercise').mockImplementationOnce(() => {
    throw new Error('synthetic failure');
  });
}

describe('next exercise', () => {
  it('moves both units to the lift the snapshot shows, and says the load was not changed', async () => {
    await openBoth();
    expect(await next.read(bench.state)).toEqual({ id: FLY, name: expect.any(String) as string });
    const unit = { exerciseId: FLY, exerciseName: (await next.read(bench.state))!.name };
    const report = await tap(FLY);
    expect(report).toMatchObject({ outcome: 'ok', command: 'control.next_exercise' });
    expect((report as { result: unknown }).result).toEqual({
      workoutId: 'day-a',
      loadChanged: false,
      units: [
        { slot: 'left', ...unit },
        { slot: 'right', ...unit },
      ],
    });
    expect(at('left', 'right')).toEqual([FLY, FLY]);
  });

  it('calls nothing on a unit, and opens no set', async () => {
    await openBoth();
    calls = [];
    expect(await tap(FLY)).toMatchObject({ outcome: 'ok' });
    expect([calls, bench.writes]).toEqual([[], []]);
    expect([bench.live('left').set, bench.live('right').set]).toEqual([undefined, undefined]);
  });

  it('is refused when the screen showed another lift, or sends any other field', async () => {
    await openBoth();
    await refuses(ROW, 'next_changed');
    expect(await tap(FLY, { weightLbs: 50 })).toMatchObject({ kind: 'invalid' });
    expect(at('left', 'right')).toEqual([PRESS, PRESS]);
  });

  it('moves one lift when tapped twice, one after the other', async () => {
    await openBoth();
    const freshness = screen();
    expect(await tap(FLY, { freshness })).toMatchObject({ outcome: 'ok' });
    const second = await tap(FLY, { freshness });
    expect(second).toMatchObject({ outcome: 'refused', error: 'exercise_changed' });
    await refuses(FLY, 'next_changed');
    expect(at('left', 'right')).toEqual([FLY, FLY]);
  });

  it('moves one lift when tapped twice at once', async () => {
    await openBoth();
    const freshness = screen();
    const reports = await Promise.all([tap(FLY, { freshness }), tap(FLY, { freshness })]);
    const outcomes = reports.map((report) => 'outcome' in report && report.outcome);
    expect(outcomes.sort()).toEqual(['ok', 'refused']);
    expect(at('left', 'right')).toEqual([FLY, FLY]);
  });

  it('is refused with a set open', async () => {
    await openBoth();
    const set = { setId: 's', startedAt: new Date().toISOString(), reps: [], status: 'active' };
    bench.live('right').startSet(set as never);
    await refuses(FLY, 'set_open');
  });
});

describe('the coach', () => {
  it('hears one event for each tap, and whether both units moved', async () => {
    await openBoth();
    const heard: Record<string, string>[] = [];
    const channels = { publish: ({ meta }: ChannelEvent) => void heard.push(meta) };
    bench.state.channels = { ...channels, forSlot: () => bench.state.channels };
    failRightOnce();
    await tap(FLY);
    await tap(FLY);
    const taps = heard.filter(({ event_type: type }) => type === 'ui_action');
    const action = 'control.next_exercise';
    expect(taps).toMatchObject([
      { action, confirmed: 'false' },
      { action, confirmed: 'true' },
    ]);
  });
});

describe('the lift is saved after both units have moved', () => {
  const stored = async () => {
    const rows = await bench.openRows();
    return rows.map(({ exerciseId }) => exerciseId);
  };

  it.each([
    ['another client takes the units', () => void bench.state.lease.steal('other')],
    ['a handover begins', () => bench.state.lease.beginTransfer()],
  ])('leaves no unit behind when %s during a save', async (_how, loseLoan) => {
    await openBoth();
    bench.state.lease.tryAcquire('coach');
    const { store } = bench.state;
    const save = store.patchSession.bind(store);
    vi.spyOn(store, 'patchSession').mockImplementationOnce(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      loseLoan();
      return save(...args);
    });
    const units = [
      { slot: 'left', exerciseId: FLY },
      { slot: 'right', exerciseId: FLY },
    ];
    const report = await tap(FLY);
    expect(report).toMatchObject({ outcome: 'failed', error: 'LEASE_LOST', result: { units } });
    expect(at('left', 'right')).toEqual([FLY, FLY]);
    expect(await stored()).toEqual([FLY, FLY]);
  });

  it('goes on when no save works, with the older lift in the store until the next one', async () => {
    await openBoth();
    const save = vi.spyOn(bench.state.store, 'patchSession');
    save.mockRejectedValue(new Error('synthetic failure'));
    expect(await tap(FLY)).toMatchObject({ outcome: 'ok' });
    expect(at('left', 'right')).toEqual([FLY, FLY]);
    expect(await point('left', FLY)).toMatchObject({ outcome: 'ok' });
    expect(await stored()).toEqual([PRESS, PRESS]);
    save.mockRestore();
    expect(await tap(ROW)).toMatchObject({ outcome: 'ok' });
    expect(await stored()).toEqual([ROW, ROW]);
  });
});

describe('two units that differ', () => {
  it('names each unit when only one moved, and a new tap finishes without going further', async () => {
    await openBoth();
    failRightOnce();
    const units = [
      { slot: 'left', exerciseId: FLY },
      { slot: 'right', exerciseId: PRESS },
    ];
    const half = { outcome: 'failed', error: 'half_moved', result: { units } };
    expect(await tap(FLY)).toMatchObject(half);
    expect(await next.read(bench.state)).toMatchObject({ id: FLY });
    const freshness = screen();
    expect(await tap(FLY, { freshness })).toMatchObject({ outcome: 'ok' });
    // The first unit did not move this time, so only the compared id stops the double tap.
    const again = await tap(FLY, { freshness });
    expect(again).toMatchObject({ outcome: 'refused', error: 'next_changed' });
    expect(at('left', 'right')).toEqual([FLY, FLY]);
  });

  it('says so when neither unit moved', async () => {
    await openBoth();
    vi.spyOn(bench.live('left'), 'setSessionExercise').mockImplementationOnce(() => undefined);
    expect(await tap(FLY)).toMatchObject({ outcome: 'failed', error: 'move_failed' });
    expect(at('left', 'right')).toEqual([PRESS, PRESS]);
    expect(await tap(FLY)).toMatchObject({ outcome: 'ok' });
  });

  it('are left alone when the coach set them apart, and the snapshot offers nothing', async () => {
    await openBoth();
    await point('left', FLY);
    expect(await next.read(bench.state)).toBeNull();
    await refuses(FLY, 'units_differ');
  });

  it('are refused on different workouts, and an unlinked one goes with the other', async () => {
    await planLift(bench.state, 'day-b', PRESS, 0);
    await open('left');
    await open('right', PRESS, null);
    expect(await next.read(bench.state)).toMatchObject({ id: FLY });
    const { sessionId } = bench.live('right').session!;
    const link = { sessionId, workoutTemplateId: 'day-b' };
    await bench.deps.handlers['plan.attach_to_session'](link);
    await refuses(FLY, 'units_differ');
  });
});

describe('what comes next', () => {
  it('passes over free-weight lifts and the same lift planned twice in a row', async () => {
    await open('left');
    await planLift(bench.state, 'day-a', PRESS, 2);
    await planLift(bench.state, 'day-a', BARBELL, 3);
    await planLift(bench.state, 'day-a', FLY, 4);
    expect(await next.read(bench.state)).toMatchObject({ id: FLY });
    await refuses(BARBELL, 'next_changed');
  });

  it('is refused when a repeated lift leads to two places', async () => {
    await open('left');
    await planLift(bench.state, 'day-a', PRESS, 4);
    await planLift(bench.state, 'day-a', 'cable-crunch', 5);
    await refuses(FLY, 'repeated_exercise');
  });

  it('is refused on the last cable lift', async () => {
    await open('left', ROW);
    await planLift(bench.state, 'day-a', BARBELL, 4);
    await refuses(BARBELL, 'last_exercise');
  });

  it('is refused for a lift outside the plan, or a next one the catalog does not know', async () => {
    await open('left', 'cable-crunch');
    await refuses(FLY, 'not_in_plan');
    await point('left', PRESS);
    await planLift(bench.state, 'day-a', 'synthetic-unknown', 2);
    await refuses('synthetic-unknown', 'unknown_exercise');
  });

  it('is refused with no session, no linked plan, or a guest lifting', async () => {
    expect(await tap(FLY)).toMatchObject({ outcome: 'refused', error: 'no_session' });
    await open('left', PRESS, null);
    await refuses(FLY, 'no_linked_plan');
    bench.live('left').setSessionLifter('guest');
    await refuses(FLY, 'guest_session');
  });

  it('leaves out a session idle for hours', async () => {
    await openBoth();
    bench.live('right').session!.startedAt = new Date(Date.now() - 7 * 3_600_000).toISOString();
    expect(await tap(FLY)).toMatchObject({ outcome: 'ok', result: { units: [{ slot: 'left' }] } });
    expect(at('left', 'right')).toEqual([FLY, PRESS]);
  });
});

describe('the snapshot', () => {
  it('carries the lift a tap would move to, and null when a tap would be refused', async () => {
    const { state } = bench;
    state.control = createDashboardControl(state.config, state, [next.command], () =>
      next.read(state),
    );
    const server = await startDashboardServer({ port: 0, state });
    const read = async (): Promise<unknown> => {
      const response = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
      return ((await response.json()) as { nextExercise: unknown }).nextExercise;
    };
    try {
      expect(await read()).toBeNull();
      await openBoth();
      expect(await read()).toEqual(await next.read(bench.state));
      expect(await read()).toMatchObject({ id: FLY });
    } finally {
      await server.close();
    }
  });
});
