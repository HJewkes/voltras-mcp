// A command that never finishes gives the units back (VW-1166), on a fake clock.
//
// Each test holds one step open past the limit, lets the coach work, and then lets the old
// command go on. Nothing it does after that may reach a unit or the coach's session.
//
// MUTATION CONTROL: `loan-limit.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrainingMode } from '@voltras/node-sdk';

import { createClientConnection, type ClientConnection } from '../../client-connection.js';
import { log } from '../../logger.js';
import { CASCADE_READ_BACK_TIMEOUT_MS } from '../../state/cascade-read-back.js';
import { fence } from '../../state/lease-fence.js';
import { MODE_REVERT_WINDOW_MS } from '../../state/mode-revert-guard.js';
import { MAX_SLOTS } from '../../state/server-state.js';
import { LOAN_LIMIT_MS } from '../../state/write-lease.js';
import { BUSY_TIMEOUT_MS } from '../../store/busy-timeout.js';
import { endWorkoutCommand } from '../end-workout.js';
import { RELEASE_ANSWER_MS, releaseLoad } from '../release-load.js';
import { controlCommand, type CommandResult } from '../run-command.js';
import type { WorkoutDeps } from '../workout-sessions.js';
import { startWorkoutCommand } from '../start-workout.js';
import { setUpBench, type Bench } from './fixtures/workout-bench.js';

const CASCADE = { mode: 'WeightTraining', weightLbs: 40, eccentricOverloadLbs: 0, chainsLbs: 0 };
const EXPIRED = { outcome: 'failed', error: 'LOAN_EXPIRED' };

let bench: Bench;
let coach: ClientConnection;

beforeEach(async () => {
  vi.useFakeTimers();
  bench = await setUpBench();
  bench.connect('left', 'right');
  coach = createClientConnection('coach');
  coach.activate(bench.state);
  bench.state.lease.tryAcquire('coach');
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await bench.state.store.close();
});

/** A step that waits until `finish` is called. */
function held(): { step: () => Promise<void>; finish: () => Promise<void> } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => (resolve = done));
  const finish = async () => {
    resolve();
    await vi.advanceTimersByTimeAsync(MODE_REVERT_WINDOW_MS + CASCADE_READ_BACK_TIMEOUT_MS);
  };
  return { step: () => promise, finish };
}

const command = (run: (units: WorkoutDeps) => Promise<CommandResult>) =>
  controlCommand({
    name: 'control.end_workout',
    path: '/api/control/t',
    level: 'load',
    input: {},
    run: (_input, units) => run(units),
  });

const cascade = () => command(({ handlers }) => handlers['bilateral.cascade'](CASCADE));
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function coachCalls(name: string, args: object): Promise<{ code?: string }> {
  const handler = coach.placeholders.get(name)!.handler as unknown as (
    args: object,
    extra: object,
  ) => Promise<{ content: [{ text: string }] }>;
  return JSON.parse((await handler(args, {})).content[0].text) as { code?: string };
}

function stub(slotId: string, methods: Record<string, unknown>): void {
  Object.assign(bench.state.slots.get(slotId)!.client, methods);
}

/** Record every setter on both units, and hold `name` on the left one. */
function holdSetter(name: string): { finish: () => Promise<void> } {
  const { step, finish } = held();
  for (const slotId of ['left', 'right']) {
    for (const setter of ['setMode', 'setWeight', 'setEccentric', 'setChains']) {
      const isHeld = slotId === 'left' && setter === name;
      const write = (value: number) => {
        bench.writes.push(`${setter}:${slotId}:${String(value)}`);
        return isHeld && value !== 30 ? step() : Promise.resolve();
      };
      stub(slotId, { [setter]: write });
    }
    const guard = bench.state.slots.get(slotId)!.modeRevertGuard;
    vi.spyOn(guard, 'echoedMode').mockReturnValue(TrainingMode.WeightTraining);
  }
  return { finish };
}

describe('the limit', () => {
  it('is longer than the slowest command that still works', () => {
    const stopConfirmMs = 2 * 2000;
    expect(LOAN_LIMIT_MS).toBeGreaterThan(MAX_SLOTS * stopConfirmMs + BUSY_TIMEOUT_MS);
    const cascadeMs = MODE_REVERT_WINDOW_MS + CASCADE_READ_BACK_TIMEOUT_MS;
    expect(LOAN_LIMIT_MS).toBeGreaterThan(cascadeMs + BUSY_TIMEOUT_MS);
  });

  it('gives the holder its device commands back, and not before', async () => {
    const tap = bench.tap(command(held().step as never));
    await pass(LOAN_LIMIT_MS - 1);
    expect((await coachCalls('device.set_weight', { lbs: 30, slot: 'left' })).code).toBe('BUSY');
    await pass(1);
    expect(await tap).toMatchObject(EXPIRED);
    await coachCalls('device.set_weight', { lbs: 30, slot: 'left' });
    expect(bench.writes).toEqual(['setWeight:left']);
  });

  it('leaves the holder and its counter alone, and lets the next tap run', async () => {
    const { lease } = bench.state;
    const generation = lease.generation();
    const rest = fence(bench.state, 'timer.wait').signal();
    let inside: AbortSignal | undefined;
    const tap = bench.tap(
      command(({ state }) => {
        inside = fence(state, 'test').signal();
        return held().step() as never;
      }),
    );
    await pass(LOAN_LIMIT_MS);
    await tap;
    expect([lease.isHeldBy('coach'), lease.generation()]).toEqual([true, generation]);
    expect([rest.aborted, inside?.aborted]).toEqual([false, true]);
    const next = await bench.tap(command(async () => ({ outcome: 'ok', result: null })));
    expect(next).toMatchObject({ outcome: 'ok' });
  });

  it('does not end a later loan when an earlier one, taken over, reaches it', async () => {
    const first = bench.tap(command(held().step as never));
    await pass(LOAN_LIMIT_MS - 1);
    bench.state.lease.steal('other');
    const second = bench.tap(command(held().step as never));
    await pass(1);
    expect(await first).toMatchObject(EXPIRED);
    expect(bench.state.lease.isLent()).toBe(true);
    await pass(LOAN_LIMIT_MS);
    expect(await second).toMatchObject(EXPIRED);
  });
});

describe('a command that was given up', () => {
  it('stays failed when it ends well later, and the coach hears it is not confirmed', async () => {
    const events = vi.spyOn(bench.state.channels, 'publish');
    const { step, finish } = held();
    const tap = bench.tap(command(() => step().then(() => ({ outcome: 'ok', result: null }))));
    await pass(LOAN_LIMIT_MS);
    const report = await tap;
    await finish();
    expect(report).toMatchObject(EXPIRED);
    expect(await bench.state.store.getUiAction('tap-1')).toMatchObject({
      resultStatus: 'error',
      resultCode: 'LOAN_EXPIRED',
    });
    expect(events.mock.calls.map(([event]) => event.meta.confirmed)).toEqual(['false']);
  });

  it('writes nothing more when its mode write settles, and arms no guard', async () => {
    const { finish } = holdSetter('setMode');
    const tap = bench.tap(cascade());
    await pass(LOAN_LIMIT_MS);
    expect(await tap).toMatchObject(EXPIRED);
    const slot = bench.state.slots.get('left')!;
    const arm = vi.spyOn(slot.modeRevertGuard, 'arm');
    const published = vi.spyOn(bench.state.channels, 'forSlot');
    const before = [...bench.writes];
    await finish();
    expect(bench.writes).toEqual(before);
    expect(before.filter((write) => write.includes(':left:'))).toHaveLength(1);
    expect(arm).not.toHaveBeenCalled();
    expect(published).not.toHaveBeenCalled();
  });

  it('has no write queued behind the one that hung', async () => {
    const { finish } = holdSetter('setWeight');
    const register = vi.spyOn(bench.state.slots.get('left')!.coercionWatch, 'register');
    const tap = bench.tap(cascade());
    await pass(LOAN_LIMIT_MS);
    await tap;
    await coachCalls('device.set_weight', { lbs: 30, slot: 'left' });
    register.mockClear();
    await finish();
    const left = bench.writes.filter((write) => write.includes(':left:'));
    expect(left.map((write) => write.split(':')[0])).toEqual(['setMode', 'setWeight', 'setWeight']);
    expect(left.at(-1)).toBe('setWeight:left:30');
    expect(register).not.toHaveBeenCalled();
  });

  it('starts no other handler', async () => {
    const { step, finish } = held();
    let late: CommandResult | undefined;
    const run = async ({ handlers }: WorkoutDeps): Promise<CommandResult> => {
      await step();
      return (late = await handlers['session.start']({ slot: 'left' }));
    };
    void bench.tap(command(run));
    await pass(LOAN_LIMIT_MS);
    await finish();
    expect(late).toMatchObject({ outcome: 'failed', error: 'LEASE_LOST' });
    expect(bench.live('left').session).toBeUndefined();
  });
});

describe('"End workout" given up while a set is being saved', () => {
  /** A rep opens a set on the left unit after the last check, and saving that set never settles. */
  async function hangOnSave(): Promise<{ finish: () => Promise<void> }> {
    for (const slot of ['left', 'right']) {
      await bench.deps.handlers['session.start']({ slot, exerciseId: 'cable-chest-press' });
    }
    const { sessionId } = bench.live('left').session!;
    await bench.deps.handlers['plan.attach_to_session']({ sessionId, workoutTemplateId: 'day-a' });
    const { step, finish } = held();
    const { store } = bench.state;
    vi.spyOn(store, 'putSet').mockImplementationOnce(step as never);
    stub('left', { endSet: () => Promise.resolve() });
    const real = store.putProgramAssignmentIfAbsent.bind(store);
    vi.spyOn(store, 'putProgramAssignmentIfAbsent').mockImplementation((link) => {
      const set = { setId: 'set-1', sessionId, startedAt: new Date().toISOString(), reps: [] };
      if (bench.live('left').set === undefined) {
        bench.live('left').startSet({ ...set, status: 'active' } as never);
      }
      return real(link);
    });
    const tap = bench.tap(endWorkoutCommand());
    await pass(LOAN_LIMIT_MS);
    expect(await tap).toMatchObject(EXPIRED);
    return { finish };
  }

  it("does not end the coach's next session, or the other unit's", async () => {
    const { finish } = await hangOnSave();
    await coachCalls('session.end', { slot: 'left' });
    await coachCalls('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
    const next = bench.live('left').session?.sessionId;
    const right = bench.live('right').session?.sessionId;
    expect([next, right]).not.toContain(undefined);
    await finish();
    expect(bench.live('left').session?.sessionId).toBe(next);
    expect(bench.live('right').session?.sessionId).toBe(right);
    expect(await bench.openRows()).toHaveLength(2);
  });

  it('does not bring back a session the coach ended', async () => {
    const { finish } = await hangOnSave();
    await coachCalls('session.end', { slot: 'left' });
    await finish();
    expect(bench.live('left').session).toBeUndefined();
  });
});

it('"End workout" does not bring back an idle session whose end fails after the limit', async () => {
  await bench.deps.handlers['session.start']({ slot: 'left', exerciseId: 'cable-chest-press' });
  bench.live('left').session!.startedAt = new Date(Date.now() - 7 * 3_600_000).toISOString();
  const { step, finish } = held();
  vi.spyOn(bench.state.store, 'putSession').mockImplementationOnce(async () => {
    await step();
    throw new Error('synthetic failure');
  });
  const tap = bench.tap(endWorkoutCommand());
  await pass(LOAN_LIMIT_MS);
  expect(await tap).toMatchObject(EXPIRED);
  await finish();
  expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('persisting'), expect.anything());
  expect(bench.live('left').session).toBeUndefined();
});

it('"End workout" takes no start back once its loan is over', async () => {
  await bench.tap(startWorkoutCommand(), { workoutId: 'day-a' });
  const { step, finish } = held();
  const real = bench.state.store.putSession.bind(bench.state.store);
  const ended = vi.spyOn(bench.state.store, 'putSession').mockImplementation(async (session) => {
    if (ended.mock.calls.length === 2) await step();
    return real(session);
  });
  const tap = bench.tap(endWorkoutCommand());
  await pass(LOAN_LIMIT_MS);
  expect(await tap).toMatchObject(EXPIRED);
  await finish();
  expect(await bench.openRows()).toEqual([]);
  expect(await bench.linked()).toHaveLength(2);
});

it('a command that ends well after another client took the units is not confirmed', async () => {
  const run = async (): Promise<CommandResult> => {
    bench.state.lease.beginTransfer();
    bench.state.lease.abortTransfer();
    return { outcome: 'ok', result: 'detail' };
  };
  const lost = { outcome: 'failed', error: 'LEASE_LOST', result: 'detail' };
  expect(await bench.tap(command(run))).toMatchObject(lost);
});

it('a loan does not block "Release load", while it is out or after the limit', async () => {
  void bench.tap(command(held().step as never));
  const released = [
    { slot: 'left', verdict: 'confirmed' },
    { slot: 'right', verdict: 'confirmed' },
  ];
  expect((await releaseLoad(bench.state)).sides).toMatchObject(released);
  await pass(LOAN_LIMIT_MS);
  expect((await releaseLoad(bench.state)).sides).toMatchObject(released);
});

it('"Release load" answers in time for a unit whose own write hangs, and releases the other', async () => {
  const { step, finish } = held();
  // As in the SDK: a unit's writes go out one at a time, each once the one before has settled.
  const release = bench.state.slots.get('left')!.client.unloadDevice.bind(undefined);
  let queue = Promise.resolve();
  const inTurn = (write: () => Promise<unknown>) =>
    (queue = queue.then(write).then(() => undefined));
  stub('left', { setMode: () => inTurn(step), unloadDevice: () => inTurn(release) });

  void bench.tap(cascade());
  await pass(LOAN_LIMIT_MS);
  const answered = vi.fn();
  void releaseLoad(bench.state).then(answered);
  await pass(RELEASE_ANSWER_MS);

  const sides = [
    { slot: 'left', verdict: 'unconfirmed' },
    { slot: 'right', verdict: 'confirmed' },
  ];
  expect(answered).toHaveBeenCalledWith({ ok: false, sides });
  expect(bench.writes).toContain('write:right');
  // Behind the hung write, never beside it.
  expect(bench.writes).not.toContain('write:left');
  await finish();
  expect(bench.writes).toContain('write:left');
});
