// What the coach hears about a workout command (VW-1143, slice C8), through the real runner and
// the real tool handlers, on synthetic units. "Release load" has no runner: its events are in
// `dashboard/__tests__/release-load-route.test.ts`.
//
// MUTATION CONTROL: `coach-event.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { log } from '../../logger.js';
import type { ChannelEvent } from '../../state/channel-publisher.js';
import { endWorkoutCommand } from '../end-workout.js';
import { readFreshness, type Freshness } from '../freshness.js';
import { CommandRunner, controlCommand, type ControlCommand } from '../run-command.js';
import { startWorkoutCommand } from '../start-workout.js';
import { failStore, setUpBench, type Bench } from './fixtures/workout-bench.js';

const BOOT = 'boot-1';

let bench: Bench;
let runner: CommandRunner;
let heard: ChannelEvent[];

beforeEach(async () => {
  bench = await setUpBench();
  bench.connect('left', 'right');
  runner = new CommandRunner(bench.state, BOOT);
  heard = [];
  hearWith((event) => void heard.push(event));
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

function hearWith(publish: (event: ChannelEvent) => void): void {
  bench.state.channels = { publish, forSlot: () => bench.state.channels };
}

function body(actionId: string, input: object = {}, shown: Partial<Freshness> = {}) {
  const freshness = readFreshness(bench.state.slots.values(), BOOT, Date.now());
  return { actionId, freshness: { ...freshness, ...shown }, ...input };
}

async function send(command: ControlCommand, sent: unknown) {
  const submission = await runner.submit(command, sent, { surface: 'phone', deviceId: 'phone-1' });
  if (submission.kind !== 'report') throw new Error(submission.kind);
  return submission.report;
}

const DAY = { workoutId: 'day-a' };
const start = (id = 'start-1') => send(startWorkoutCommand(bench.deps), body(id, DAY));
const end = (id = 'end-1') => send(endWorkoutCommand(bench.deps), body(id));
const summary = ({ content }: ChannelEvent) => (JSON.parse(content) as { summary: string }).summary;

function leaveLoadUnknown(): void {
  const { store, slots } = bench.state;
  const real = store.putSession.bind(store);
  vi.spyOn(store, 'putSession').mockImplementation((session) => {
    Object.assign(slots.get('left')!.client, { motorState: 'unknown' });
    return real(session);
  });
}

describe('a command that worked', () => {
  it('is one event each, with the session it opened or ended', async () => {
    await start();
    const { sessionId } = bench.live('left').session!;
    await end();

    const meta = { source: 'voltras', event_type: 'ui_action', surface: 'phone' };
    const known = { ...meta, session_id: sessionId, confirmed: 'true' };
    expect(heard.map((event) => event.meta)).toEqual([
      { ...known, action: 'control.start_workout' },
      { ...known, action: 'control.end_workout' },
    ]);
    expect(heard.map(summary)).toEqual([
      'Workout started from the phone',
      'Workout ended from the phone',
    ]);
  });
});

describe('a command that may have changed something', () => {
  it.each([
    ['link_failed', () => failStore(bench.state, 'putProgramAssignmentIfAbsent', 2), start],
    ['start_failed', () => failStore(bench.state, 'putSession', 2), start],
    ['start_not_undone', () => failStore(bench.state, 'putSession', 2, 2), start],
    ['complete_failed', () => failStore(bench.state, 'putProgramAssignmentIfAbsent', 1), end],
    ['end_failed', () => failStore(bench.state, 'putSession', 2), end],
    ['may_be_loaded', leaveLoadUnknown, end],
  ])('is one not-confirmed event after %s', async (error, breakIt, tap) => {
    if (tap === end) {
      await start('before');
      bench.closeSet('left');
    }
    heard.length = 0;
    breakIt();

    expect(await tap()).toMatchObject({ outcome: 'failed', error });
    expect(heard).toHaveLength(1);
    expect(heard[0]!.meta.confirmed).toBe('false');
    expect(summary(heard[0]!)).toMatch(/^Not confirmed: .*Read the current state before/);
  });

  it('is one not-confirmed event with no load in it when the command throws', async () => {
    const command = controlCommand({
      name: 'control.end_workout',
      path: '/api/control/end-workout',
      level: 'workout',
      input: { shownLbs: z.number() },
      run: () => Promise.reject(new Error('137 lb was not set')),
    });
    const report = await send(command, body('tap-1', { shownLbs: 137 }));

    expect(report).toMatchObject({ outcome: 'failed' });
    expect(heard).toHaveLength(1);
    expect(heard[0]!.meta.confirmed).toBe('false');
    expect(JSON.stringify(heard)).not.toMatch(/\d/);
  });
});

describe('nothing is sent', () => {
  it('for a repeat of the same id, whether it worked or not', async () => {
    const command = startWorkoutCommand(bench.deps);
    failStore(bench.state, 'putSession', 2);
    const failing = body('tap-1', DAY);
    await send(command, failing);
    await send(command, failing);
    expect(heard).toHaveLength(1);

    const working = body('tap-2', DAY);
    await Promise.all([send(command, working), send(command, working)]);
    await send(command, working);
    expect(heard).toHaveLength(2);
  });

  it('for an id an earlier server run already took', async () => {
    const sent = body('tap-1', DAY);
    await send(startWorkoutCommand(bench.deps), sent);
    runner = new CommandRunner(bench.state, BOOT);
    const report = await send(startWorkoutCommand(bench.deps), sent);
    expect(report).toMatchObject({ outcome: 'unknown' });
    expect(heard).toHaveLength(1);
  });

  it('for a refusal or a stale screen', async () => {
    expect(await end()).toMatchObject({ outcome: 'refused', error: 'no_session' });
    const stale = body('tap-2', DAY, { lastSetId: 'gone' });
    const report = await send(startWorkoutCommand(bench.deps), stale);
    expect(report).toMatchObject({ outcome: 'refused', error: 'set_changed' });
    expect(heard).toEqual([]);
  });

  it("for the coach's own call of the same tools", async () => {
    const { handlers } = bench.deps;
    await handlers['session.start']({ slot: 'left', exerciseId: 'cable-chest-press' });
    await handlers['session.end']({ slot: 'left' });
    expect(heard.filter(({ meta }) => meta.event_type === 'ui_action')).toEqual([]);
  });
});

describe('a publisher that throws', () => {
  it('changes neither the answer nor the record, and is logged', async () => {
    hearWith(() => {
      throw new Error('synthetic publish failure');
    });
    expect(await start()).toMatchObject({ outcome: 'ok', result: DAY });
    expect(await bench.state.store.getUiAction('start-1')).toMatchObject({ resultStatus: 'ok' });
    const logged = expect.stringContaining('ui_action event failed') as unknown;
    expect(log.warn).toHaveBeenCalledWith(logged, expect.anything());
  });
});
