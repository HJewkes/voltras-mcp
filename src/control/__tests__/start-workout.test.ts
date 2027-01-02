// "Start workout" (VW-1143, slice C5) through the real runner and the real tool handlers, on
// synthetic units.
//
// MUTATION CONTROL: `start-workout.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTrainingDay } from '../../__tests__/fixtures/training-day.js';
import { log } from '../../logger.js';
import type { ServerState } from '../../state/server-state.js';
import { LOCAL_USER_ID, type SessionStore } from '../../store/types.js';
import { nextWorkout } from '../../tools/plan-tools.js';
import { endWorkoutCommand } from '../end-workout.js';
import { startDashboardServer } from '../../dashboard/server.js';
import { createDashboardControl } from '../release-load.js';
import { readWorkoutOffer, startWorkoutCommand } from '../start-workout.js';
import { failStore, planLift, setUpBench, units, type Bench } from './fixtures/workout-bench.js';

const HOUR_MS = 3_600_000;

let bench: Bench;

beforeEach(async () => {
  bench = await setUpBench();
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

const start = (workoutId = 'day-a') => bench.tap(startWorkoutCommand(), { workoutId });
const end = () => bench.tap(endWorkoutCommand());

/** The owner's last training was long ago, and the return is not cleared. */
async function holdTheReturn(): Promise<void> {
  Object.assign(bench.state, { config: { ...bench.state.config, adapter: 'node' } });
  const longAgo = new Date(Date.now() - 60 * 24 * HOUR_MS).toISOString();
  await seedTrainingDay(bench.state.store, { id: 'old', startedAt: longAgo, endedAt: longAgo });
  await bench.state.store.putTrainingProfile({
    userId: LOCAL_USER_ID,
    updatedAt: longAgo,
    returnClearance: { answer: 'not_yet', answeredOn: longAgo.slice(0, 10) },
  });
}

describe('start workout', () => {
  it('opens one session on each connected unit, on the first cable lift, linked to the plan', async () => {
    bench.connect('left', 'right');
    const result = { workoutId: 'day-a', units: units(true, true) };
    expect(await start()).toMatchObject({ outcome: 'ok', result });
    const sessions = ['left', 'right'].map((slotId) => bench.live(slotId).session!);
    expect(new Set(sessions.map(({ sessionId }) => sessionId)).size).toBe(2);
    expect(sessions.map(({ exerciseId }) => exerciseId)).toEqual(
      Array(2).fill('cable-chest-press'),
    );
    const ids = (await bench.linked()).map(({ sessionId }) => sessionId);
    expect(ids.sort()).toEqual(sessions.map(({ sessionId }) => sessionId).sort());
  });

  it('sends nothing to a unit, startRecording included, and opens no set', async () => {
    bench.connect('left', 'right');
    expect(await start()).toMatchObject({ outcome: 'ok' });
    expect(await end()).toMatchObject({ outcome: 'ok' });
    expect(bench.writes).toEqual([]);
    expect([bench.live('left').set, bench.live('right').set]).toEqual([undefined, undefined]);
  });

  it('is refused for any workout but the one offered today', async () => {
    bench.connect('left');
    expect(await start('day-b')).toMatchObject({ outcome: 'refused', error: 'workout_changed' });
    expect(await bench.openRows()).toEqual([]);
  });

  it('is refused with no unit connected, or no cable lift in the workout', async () => {
    expect(await start()).toMatchObject({ outcome: 'refused', error: 'no_unit' });
    bench.connect('left');
    await bench.state.store.deletePlannedExercise('day-a-1');
    expect(await start()).toMatchObject({ outcome: 'refused', error: 'no_cable_lift' });
    expect(await bench.openRows()).toEqual([]);
  });

  it('is refused before anything starts while a return is not cleared', async () => {
    bench.connect('left', 'right');
    await holdTheReturn();
    expect(await start()).toMatchObject({ outcome: 'refused', error: 'RETURN_NOT_CLEARED' });
    expect(await bench.openRows()).toEqual([]);
  });

  it('is harmless when repeated', async () => {
    bench.connect('left', 'right');
    await start();
    const before = [await bench.openRows(), await bench.linked()];
    expect(await start()).toMatchObject({ outcome: 'refused', error: 'session_open' });
    expect([await bench.openRows(), await bench.linked()]).toEqual(before);
  });

  it('replaces a session nobody ended, as session.start does', async () => {
    bench.connect('left');
    await start();
    const forgotten = bench.live('left').session!;
    forgotten.startedAt = new Date(Date.now() - 7 * HOUR_MS).toISOString();
    await planLift(bench.state, 'day-b', 'cable-chest-fly', 0);
    expect(await start('day-b')).toMatchObject({ outcome: 'ok' });
    expect(bench.live('left').session!.sessionId).not.toBe(forgotten.sessionId);
  });

  it('leaves an idle session alone when the other unit fails, and says it is open', async () => {
    bench.connect('right');
    await start();
    const idle = bench.live('right').session!;
    idle.startedAt = new Date(Date.now() - 7 * HOUR_MS).toISOString();
    await planLift(bench.state, 'day-b', 'cable-chest-fly', 0);
    await bench.state.store.putSession({ id: idle.sessionId, startedAt: idle.startedAt });
    // The slots are tried in the order they were added, so the new unit goes first.
    const right = bench.state.slots.get('right')!;
    bench.state.slots.delete('right');
    bench.connect('left');
    bench.state.slots.set('right', right);

    failStore(bench.state, 'putSession', 1);
    const message = 'The workout did not start. Every session it opened has ended.';
    const failed = { error: 'start_failed', message, result: { units: units(false, true) } };
    expect(await start('day-b')).toMatchObject(failed);
    expect((await bench.openRows()).map(({ id }) => id)).toEqual([idle.sessionId]);

    expect(await start('day-b')).toMatchObject({ outcome: 'ok' });
    const ended = await bench.state.store.getSession(idle.sessionId);
    expect(ended).toMatchObject({ endedAt: idle.startedAt, closedBy: 'rule:idle' });
  });

  it('never counts an old session on a disconnected unit as part of the new workout', async () => {
    bench.connect('left', 'right');
    const lift = { slot: 'right', exerciseId: 'cable-chest-press' };
    await bench.deps.handlers['session.start'](lift);
    const old = bench.live('right').session!;
    old.startedAt = new Date(Date.now() - 7 * HOUR_MS).toISOString();
    Object.assign(bench.state.slots.get('right')!.client, { isConnected: false });

    expect(await start()).toMatchObject({ outcome: 'ok' });
    const { sessionId } = bench.live('left').session!;
    bench.closeSet('left');
    expect(await end()).toMatchObject({ outcome: 'ok', result: { workoutId: 'day-a' } });
    expect((await bench.linked()).map((link) => link.sessionId)).toEqual([sessionId]);
    const ended = await bench.state.store.getSession(old.sessionId);
    expect(ended).toMatchObject({ endedAt: old.startedAt, closedBy: 'rule:idle' });
  });

  it('ends the first session when the second unit fails, and can be tapped again', async () => {
    bench.connect('left', 'right');
    failStore(bench.state, 'putSession', 2);
    const result = { workoutId: 'day-a', units: units(false, false) };
    expect(await start()).toMatchObject({ outcome: 'failed', error: 'start_failed', result });
    expect([await bench.openRows(), await bench.linked()]).toEqual([[], []]);
    expect(await start()).toMatchObject({ outcome: 'ok' });
  });

  it('says so when the first session cannot be ended either, and End workout finishes', async () => {
    bench.connect('left', 'right');
    // The second start, then the end of the first.
    failStore(bench.state, 'putSession', 2, 2);
    const result = { units: units(true, false) };
    expect(await start()).toMatchObject({ outcome: 'failed', error: 'start_not_undone', result });
    expect(await end()).toMatchObject({ outcome: 'ok', result: { workoutId: null } });
    expect([await bench.openRows(), await bench.linked()]).toEqual([[], []]);
  });

  it('ends both sessions when neither can be linked to the plan', async () => {
    bench.connect('left');
    failStore(bench.state, 'putProgramAssignmentIfAbsent', 1);
    expect(await start()).toMatchObject({ outcome: 'failed', error: 'start_failed' });
    expect(await bench.openRows()).toEqual([]);
  });

  it('keeps both sessions when one is not linked, and End workout links it', async () => {
    bench.connect('left', 'right');
    failStore(bench.state, 'putProgramAssignmentIfAbsent', 2);
    const result = { units: units(true, true) };
    expect(await start()).toMatchObject({ outcome: 'failed', error: 'link_failed', result });
    expect(await bench.linked()).toHaveLength(1);
    bench.closeSet('right');
    expect(await end()).toMatchObject({ outcome: 'ok' });
    expect(await bench.linked()).toHaveLength(2);
  });
});

/** All a polled offer may read: the plan and what is linked to it. */
const PLAN_READS = [
  'getAssignmentsForTemplate',
  'getLiveBlockSchedule',
  'getPlannedExercisesForTemplate',
  'getTrainingBlocksForProgram',
  'getTrainingWeeksForBlock',
  'getWorkoutTemplatesForWeek',
  // A day the lifter dropped from the week is not offered.
  'listAdvisoryDecisions',
  'listOpenSessions',
  'listTrainingPrograms',
];

/** The same store, noting the name of each method called on it. */
function recordCalls(store: SessionStore, calls: Set<string>): SessionStore {
  return new Proxy(store, {
    get(target, name) {
      const member: unknown = Reflect.get(target, name);
      if (typeof member !== 'function') return member;
      return (...args: unknown[]): unknown => {
        calls.add(String(name));
        return Reflect.apply(member, target, args);
      };
    },
  });
}

const declarePriority = ({ store }: ServerState) =>
  store.putPriority({
    id: 'priority',
    userId: LOCAL_USER_ID,
    blockId: 'before',
    horizonWeeks: 6,
    kind: 'lift',
    ref: 'cable-chest-press',
    level: 'specialize',
    declaredAt: '2026-01-01T00:00:00Z',
    mesosHeld: 0,
  });

describe('the workout a screen may offer to start', () => {
  const offer = () => readWorkoutOffer(bench.state);
  const DAY_A = { id: 'day-a', name: 'day-a · Block', exercises: 2, sets: 6 };

  it('names the workout a tap would open, and counts its lifts and sets', async () => {
    bench.connect('left', 'right');
    const shown = await offer();
    expect(shown).toEqual(DAY_A);
    expect(await start(shown!.id)).toMatchObject({ outcome: 'ok' });
  });

  it('is null with no unit connected, a session open, or no cable lift in the workout', async () => {
    expect(await offer()).toBeNull();
    bench.connect('left');
    await start();
    expect(await offer()).toBeNull();
    await end();
    await bench.state.store.deletePlannedExercise('day-a-1');
    expect(await offer()).toBeNull();
  });

  it('moves to the next workout once one is done, and is null once all are', async () => {
    bench.connect('left');
    await planLift(bench.state, 'day-b', 'cable-chest-fly', 0);
    const train = async (workoutId: string): Promise<void> => {
      await start(workoutId);
      bench.closeSet('left');
      expect(await end()).toMatchObject({ outcome: 'ok', result: { workoutId } });
    };
    await train('day-a');
    expect(await offer()).toEqual({ id: 'day-b', name: 'day-b · Block', exercises: 1, sets: 3 });
    await train('day-b');
    expect(await offer()).toBeNull();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('stays while a return is not cleared, because the refusal says what to do', async () => {
    bench.connect('left');
    await holdTheReturn();
    expect(await offer()).toEqual(DAY_A);
  });

  it('is null, and logged, when the plan cannot be read', async () => {
    bench.connect('left');
    const broken = new Error('synthetic failure');
    vi.spyOn(bench.state.store, 'getPlannedExercisesForTemplate').mockRejectedValue(broken);
    expect(await offer()).toBeNull();
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it('reads the plan alone, even for the first workout of a later block', async () => {
    bench.connect('left');
    const { state } = bench;
    const block = { programId: 'prog', weeksCount: 1 };
    await state.store.putTrainingBlock({ ...block, id: 'block', orderIndex: 1, name: 'Block' });
    await state.store.putTrainingBlock({ ...block, id: 'before', orderIndex: 0, name: 'Before' });
    await declarePriority(state);
    const reads = new Set<string>();
    state.store = recordCalls(state.store, reads);

    expect(await offer()).toEqual(DAY_A);
    expect([...reads].sort()).toEqual(PLAN_READS);

    expect(await nextWorkout(state, {})).toMatchObject({ blockBoundary: { crossed: true } });
    expect(reads).toContain('listPriorities');
  });

  it('is on the snapshot from level workout up', async () => {
    bench.connect('left');
    const { state } = bench;
    const shownAt = async (dashboardControl: 'release' | 'workout' | 'load'): Promise<unknown> => {
      const config = { ...state.config, dashboardControl };
      state.control = createDashboardControl(config, state, [], undefined, undefined, offer);
      const server = await startDashboardServer({ port: 0, state });
      try {
        const response = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
        return ((await response.json()) as { workoutOffer: unknown }).workoutOffer;
      } finally {
        await server.close();
      }
    };
    expect(await shownAt('release')).toBeNull();
    expect(await shownAt('workout')).toEqual(DAY_A);
    expect(await shownAt('load')).toEqual(DAY_A);
  });
});
