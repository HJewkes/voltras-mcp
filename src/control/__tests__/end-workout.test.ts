// "End workout" (VW-1143, slice C5) through the real runner and the real tool handlers, on
// synthetic units.
//
// MUTATION CONTROL: `end-workout.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../logger.js';
import { logSet } from '../../tools/set-log-tools.js';
import { endWorkoutCommand } from '../end-workout.js';
import { startWorkoutCommand } from '../start-workout.js';
import { failStore, setUpBench, units, type Bench } from './fixtures/workout-bench.js';

let bench: Bench;

beforeEach(async () => {
  bench = await setUpBench();
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

function openSet(slotId: string): void {
  const startedAt = new Date().toISOString();
  bench.live(slotId).startSet({ setId: 'set-1', startedAt, reps: [], status: 'active' } as never);
}

/** Open a session on a unit as the coach does, linked to the plan unless told otherwise. */
async function coachStarts(slot: string, extra: object = {}, isLinked = true): Promise<void> {
  const { handlers } = bench.deps;
  await handlers['session.start']({ slot, exerciseId: 'cable-chest-press', ...extra });
  const { sessionId } = bench.live(slot).session!;
  const link = { sessionId, workoutTemplateId: 'day-a' };
  if (isLinked) await handlers['plan.attach_to_session'](link);
}

const end = () => bench.tap(endWorkoutCommand(bench.deps));

describe('end workout', () => {
  beforeEach(async () => {
    bench.connect('left', 'right');
    await coachStarts('left');
    await coachStarts('right');
  });

  it('marks the workout done and ends the session on each unit', async () => {
    const result = { workoutId: 'day-a', units: units(false, false) };
    expect(await end()).toMatchObject({ outcome: 'ok', result });
    expect(await bench.openRows()).toEqual([]);
    expect(await bench.linked()).toHaveLength(2);
  });

  it('is refused with a set open, and the set goes on', async () => {
    openSet('right');
    const refusal = { outcome: 'refused', error: 'set_open', message: 'Finish the set first.' };
    expect(await end()).toMatchObject(refusal);
    expect(bench.live('right').set).toBeDefined();
    expect(await bench.openRows()).toHaveLength(2);
  });

  it('is refused when a rep opens a set after the first check', async () => {
    const real = bench.state.store.getAssignmentsForSession.bind(bench.state.store);
    vi.spyOn(bench.state.store, 'getAssignmentsForSession').mockImplementation((id) => {
      openSet('left');
      return real(id);
    });
    expect(await end()).toMatchObject({ outcome: 'refused', error: 'set_open' });
    expect(await bench.openRows()).toHaveLength(2);
  });

  it('is harmless when repeated', async () => {
    await end();
    expect(await end()).toMatchObject({ outcome: 'refused', error: 'no_session' });
    expect(await bench.linked()).toHaveLength(2);
  });

  it('leaves one session open when its end fails, and a new tap finishes', async () => {
    failStore(bench.state, 'putSession', 2);
    const result = { workoutId: 'day-a', units: units(false, true) };
    expect(await end()).toMatchObject({ outcome: 'failed', error: 'end_failed', result });
    expect(await bench.openRows()).toHaveLength(1);
    expect(await end()).toMatchObject({ outcome: 'ok', result: { workoutId: 'day-a' } });
    expect([(await bench.openRows()).length, (await bench.linked()).length]).toEqual([0, 2]);
  });

  it('ends no session when the workout cannot be marked done', async () => {
    failStore(bench.state, 'putProgramAssignmentIfAbsent', 1);
    const result = { units: units(true, true) };
    expect(await end()).toMatchObject({ outcome: 'failed', error: 'complete_failed', result });
    expect(await bench.openRows()).toHaveLength(2);
    expect(await end()).toMatchObject({ outcome: 'ok' });
  });

  it('says so when a unit may still be loaded afterwards', async () => {
    const real = bench.state.store.putSession.bind(bench.state.store);
    vi.spyOn(bench.state.store, 'putSession').mockImplementation((session) => {
      Object.assign(bench.state.slots.get('left')!.client, { motorState: 'unknown' });
      return real(session);
    });
    const result = { units: units(false, false) };
    expect(await end()).toMatchObject({ outcome: 'failed', error: 'may_be_loaded', result });
  });

  it.each([
    ['links the second session when only the first was linked', {}, 1],
    ['never links a guest', { lifter: 'Guest' }, 0],
  ])('%s', async (_name, extra, added) => {
    await bench.deps.handlers['session.end']({ slot: 'right' });
    await coachStarts('right', extra, false);
    const before = (await bench.linked()).length;
    expect(await end()).toMatchObject({ outcome: 'ok' });
    expect((await bench.linked()).length - before).toBe(added);
  });

  it.each([
    ['unlinked', undefined],
    ['linked to another workout', 'day-old'],
  ])('ends an idle session %s at its last rep, apart from this workout', async (_name, old) => {
    await bench.deps.handlers['session.end']({ slot: 'left' });
    await coachStarts('left', {}, false);
    const idle = bench.live('left').session!;
    idle.startedAt = new Date(Date.now() - 7 * 3_600_000).toISOString();
    Object.assign(bench.state.slots.get('left')!.client, { isConnected: false });
    if (old !== undefined) {
      const template = { id: old, weekId: 'week', name: 'Old', orderIndex: 1 };
      await bench.state.store.putWorkoutTemplate(template);
      const link = { sessionId: idle.sessionId, workoutTemplateId: old };
      await bench.deps.handlers['plan.attach_to_session'](link);
    }
    const before = await bench.linked();
    expect(await end()).toMatchObject({ outcome: 'ok', result: { workoutId: 'day-a' } });
    const ended = await bench.state.store.getSession(idle.sessionId);
    expect(ended).toMatchObject({ endedAt: idle.startedAt, closedBy: 'rule:idle' });
    expect(await bench.linked()).toEqual(before);
  });

  it('leaves an idle session open when its end fails, and a new tap ends it at its last rep', async () => {
    await bench.deps.handlers['session.end']({ slot: 'right' });
    const idle = bench.live('left').session!;
    idle.startedAt = new Date(Date.now() - 7 * 3_600_000).toISOString();
    failStore(bench.state, 'putSession', 1);

    const result = { units: [{ slot: 'left', sessionOpen: true }] };
    expect(await end()).toMatchObject({ outcome: 'failed', error: 'end_failed', result });
    expect(await bench.openRows()).toHaveLength(1);

    expect(await end()).toMatchObject({ outcome: 'ok' });
    const ended = await bench.state.store.getSession(idle.sessionId);
    expect(ended).toMatchObject({ endedAt: idle.startedAt, closedBy: 'rule:idle' });
  });

  it('is refused, not failed, when the plan cannot be read', async () => {
    failStore(bench.state, 'getAssignmentsForSession', 1);
    expect(await end()).toMatchObject({ outcome: 'refused' });
    expect(await bench.openRows()).toHaveLength(2);
  });
});

describe('end workout with no set recorded', () => {
  const start = () => bench.tap(startWorkoutCommand(bench.deps), { workoutId: 'day-a' });
  const isOffered = async () => (await start()).outcome === 'ok';

  beforeEach(async () => {
    bench.connect('left', 'right');
    expect(await start()).toMatchObject({ outcome: 'ok' });
  });

  const storeSet = (sessionId: string) => {
    const at = new Date().toISOString();
    const set = { id: 'set-1', sessionId, exerciseId: 'cable-chest-press', startedAt: at };
    return bench.state.store.putSet({ ...set, endedAt: at, reps: [] } as never);
  };

  const logFreeWeight = () =>
    logSet(bench.state, { exerciseId: 'barbell-row', weightLbs: 95, reps: 8 } as never);

  it('leaves a workout that the dashboard started to be offered again', async () => {
    const result = { workoutId: null, units: units(false, false) };
    expect(await end()).toMatchObject({ outcome: 'ok', result });
    expect([await bench.openRows(), await bench.linked()]).toEqual([[], []]);
    expect(await isOffered()).toBe(true);
  });

  it('does so too when the start linked only one unit', async () => {
    await end();
    failStore(bench.state, 'putProgramAssignmentIfAbsent', 2);
    expect(await start()).toMatchObject({ error: 'link_failed' });
    expect(await end()).toMatchObject({ outcome: 'ok' });
    expect(await bench.linked()).toEqual([]);
  });

  it('does so too when the sessions were left idle for hours', async () => {
    for (const slot of ['left', 'right']) {
      bench.live(slot).session!.startedAt = new Date(Date.now() - 7 * 3_600_000).toISOString();
    }
    expect(await end()).toMatchObject({ outcome: 'ok' });
    expect(await bench.linked()).toEqual([]);
  });

  it('does so on the next tap when a session could not be ended', async () => {
    failStore(bench.state, 'putSession', 2);
    expect(await end()).toMatchObject({ outcome: 'failed', error: 'end_failed' });
    expect(await bench.linked()).toHaveLength(2);
    expect(await end()).toMatchObject({ outcome: 'ok' });
    expect(await bench.linked()).toEqual([]);
  });

  it.each([
    ['one unit recorded a set', () => storeSet(bench.live('right').session!.sessionId)],
    ['a set that closed is still being saved', () => Promise.resolve(bench.closeSet('right'))],
    ['a free-weight set was logged since the start', logFreeWeight],
    ['the coach marked it done', () => coachLinks('plan.complete_workout')],
    ['the coach attached it as well', () => coachLinks('plan.attach_to_session')],
  ])('marks it done when %s', async (_name, act) => {
    await act();
    expect(await end()).toMatchObject({ outcome: 'ok', result: { workoutId: 'day-a' } });
    expect(await bench.linked()).toHaveLength(2);
  });

  const coachLinks = (tool: 'plan.complete_workout' | 'plan.attach_to_session') =>
    bench.deps.handlers[tool]({
      sessionId: bench.live('left').session!.sessionId,
      workoutTemplateId: 'day-a',
    });

  it('marks it done when the unit that recorded a set has already ended', async () => {
    await storeSet(bench.live('left').session!.sessionId);
    await bench.deps.handlers['session.end']({ slot: 'left' });
    expect(await end()).toMatchObject({ outcome: 'ok' });
    expect(await bench.linked()).toHaveLength(2);
  });

  it('keeps the link of a session that records a set while it is ending', async () => {
    const real = bench.state.store.putSession.bind(bench.state.store);
    vi.spyOn(bench.state.store, 'putSession').mockImplementationOnce(async (session) => {
      await real(session);
      await storeSet(session.id);
    });
    expect(await end()).toMatchObject({ outcome: 'ok' });
    expect(await bench.linked()).toHaveLength(2);
  });

  it('says so when the plan still counts it as done', async () => {
    failStore(bench.state, 'removeUnusedAssignments', 1);
    const result = { workoutId: 'day-a', units: units(false, false) };
    expect(await end()).toMatchObject({ outcome: 'failed', error: 'still_done', result });
  });

  it('leaves a workout that the coach started marked done', async () => {
    await end();
    await coachStarts('left');
    expect(await end()).toMatchObject({ outcome: 'ok', result: { workoutId: 'day-a' } });
    expect(await bench.linked()).toHaveLength(1);
  });
});
