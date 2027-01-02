// The command runner (VW-1143, slice C4), driven by test-only commands on synthetic units.
//
// MUTATION CONTROL: `run-command.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { captureActionHandlers } from '../../actions/capture-handlers.js';
import { loadConfig } from '../../config.js';
import { log } from '../../logger.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';
import { fence } from '../../state/lease-fence.js';
import { bindUnits, CONTROL_TOOLS } from '../capture-device-handlers.js';
import { readFreshness, type Freshness } from '../freshness.js';
import {
  CommandRunner,
  controlCommand,
  type CommandResult,
  type CommandSource,
} from '../run-command.js';
import type { WorkoutDeps } from '../workout-sessions.js';
import { addUnit } from './fixtures/release-units.js';

const BOOT = 'boot-1';
const WALL: CommandSource = { surface: 'wall' };
const PHONE: CommandSource = { surface: 'phone', deviceId: 'phone-1' };

let state: ServerState;
let runner: CommandRunner;
type Input = { shownLbs?: number | undefined };
const run = vi.fn<(input: Input, units: WorkoutDeps) => Promise<CommandResult>>();

const command = controlCommand({
  name: 'control.test',
  path: '/api/control/test',
  level: 'load',
  input: { shownLbs: z.number().optional() },
  run,
});

beforeEach(async () => {
  state = await bootstrapState(loadConfig({ VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:' }));
  runner = new CommandRunner(state, BOOT, 'load');
  run.mockReset().mockResolvedValue({ outcome: 'ok', result: 'first' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await state.store.close();
});

function body(actionId: string, extra: object = {}, shown: Partial<Freshness> = {}) {
  const freshness = { ...readFreshness(state.slots.values(), BOOT, Date.now()), ...shown };
  return { actionId, freshness, ...extra };
}

function submit(sent: unknown, source = WALL, on = runner) {
  return on.submit(command, sent, source);
}

/** Hold the command open until `end` is called. */
function holdRun(): { end: (result?: CommandResult) => void } {
  let end: (result: CommandResult) => void = () => undefined;
  run.mockReturnValue(new Promise((resolve) => (end = resolve)));
  return { end: (result = { outcome: 'ok', result: 'first' }) => end(result) };
}

const report = (outcome: object, replayed = false) => ({
  kind: 'report',
  replayed,
  report: expect.objectContaining(outcome) as unknown,
});

describe('one id', () => {
  it('runs once when it is sent twice at once, and both get the first result', async () => {
    const held = holdRun();
    const sent = body('tap-1');
    const both = Promise.all([submit(sent), submit(sent)]);
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    held.end();
    const first = { actionId: 'tap-1', command: 'control.test', outcome: 'ok', result: 'first' };
    expect(await both).toEqual([report(first), report(first, true)]);
    expect(run).toHaveBeenCalledOnce();
  });

  it('answers a later repeat with the first result, refusals included', async () => {
    const stale = body('tap-1', {}, { lastSetId: 'gone' });
    await submit(stale);
    expect(await submit(stale)).toEqual(report({ error: 'set_changed' }, true));
    const sent = body('tap-2');
    await submit(sent);
    run.mockResolvedValue({ outcome: 'ok', result: 'second' });
    expect(await submit(sent)).toEqual(report({ result: 'first' }, true));
    expect(run).toHaveBeenCalledOnce();
  });

  it('is refused for a different body or another device, which learn nothing', async () => {
    const sent = body('tap-1');
    await submit(sent, PHONE);
    expect(await submit({ ...sent, shownLbs: 20 }, PHONE)).toEqual({ kind: 'id_reused' });
    expect(await submit(sent, WALL)).toEqual({ kind: 'id_reused' });
    expect(run).toHaveBeenCalledOnce();
  });

  it('never runs again when its record is still pending from an earlier run', async () => {
    const held = holdRun();
    const sent = body('tap-1');
    const first = submit(sent);
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(await state.store.getUiAction('tap-1')).toMatchObject({ resultStatus: 'pending' });

    const restarted = new CommandRunner(state, BOOT, 'load');
    expect(await submit(sent, WALL, restarted)).toEqual(report({ outcome: 'unknown' }));
    expect(run).toHaveBeenCalledOnce();
    held.end();
    await first;
  });

  it('reads unknown after a restart, and does not run again', async () => {
    const sent = body('tap-1');
    await submit(sent);
    const restarted = new CommandRunner(state, 'boot-2', 'load');
    const unknown = { actionId: 'tap-1', outcome: 'unknown' };
    expect(restarted.lookup('tap-1', WALL)).toEqual(unknown);
    expect(await submit(sent, WALL, restarted)).toEqual(report(unknown));
    expect(run).toHaveBeenCalledOnce();
  });
});

describe('the record', () => {
  it('must be claimed first, or nothing runs', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    vi.spyOn(state.store, 'claimUiAction').mockRejectedValue(new Error('synthetic failure'));
    const refusal = { outcome: 'refused', error: 'not_recorded' };
    expect(await submit(body('tap-1'))).toEqual(report(refusal));
    expect(run).not.toHaveBeenCalled();
  });

  it('does not change the answer when it cannot be completed', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    vi.spyOn(state.store, 'completeUiAction').mockRejectedValue(new Error('synthetic failure'));
    expect(await submit(body('tap-1'))).toEqual(report({ outcome: 'ok' }));
  });

  it('holds no store transaction while the command runs', async () => {
    const transaction = vi.spyOn(state.store, 'transaction');
    const held = holdRun();
    const first = submit(body('tap-1'));
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    await new Promise((resolve) => setImmediate(resolve));
    // A store call from outside an open transaction throws.
    await expect(state.store.listUiActions()).resolves.toHaveLength(1);
    held.end();
    await first;
    expect(transaction).not.toHaveBeenCalled();
  });

  it('names the command and who sent it, and holds no load', async () => {
    run.mockResolvedValue({ outcome: 'ok', result: { lbs: 7531 } });
    await submit(body('tap-1', { shownLbs: 7531 }), PHONE);
    run.mockResolvedValue({ outcome: 'failed', error: 'MISMATCH', message: 'read 7531' });
    await submit(body('tap-2', { shownLbs: 20 }), PHONE);

    const rows = await state.store.listUiActions();
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain('7531');
    expect(new Set(rows.map((row) => row.inputHash)).size).toBe(1);
    const stored = { actionName: 'control.test', actor: 'user', ...PHONE, result: null };
    expect(rows).toContainEqual(expect.objectContaining({ ...stored, resultStatus: 'ok' }));
    expect(rows).toContainEqual(expect.objectContaining({ ...stored, resultCode: 'MISMATCH' }));
  });
});

describe('the body', () => {
  it.each([
    ['an unknown field', { weightLbs: 20 }],
    ['a device id', { deviceId: 'phone-1' }],
    ['a surface', { surface: 'phone' }],
    ['no freshness', { freshness: undefined }],
    ['a field of the wrong type', { shownLbs: '20' }],
    ['an id that is not one', { actionId: 'tap 1/..' }],
  ])('is refused with %s, and leaves no record', async (_name, change) => {
    expect(await submit(body('tap-1', change))).toMatchObject({ kind: 'invalid' });
    expect(run).not.toHaveBeenCalled();
    expect(await state.store.listUiActions()).toEqual([]);
  });

  it('is refused with an unknown freshness field', async () => {
    const sent = body('tap-1', {}, { phoneClock: 1 } as Partial<Freshness>);
    expect(await submit(sent)).toMatchObject({ kind: 'invalid' });
  });

  it('gives the command its own fields and nothing else', async () => {
    await submit(body('tap-1', { shownLbs: 20 }));
    expect(run.mock.calls.map(([input]) => input)).toEqual([{ shownLbs: 20 }]);
  });
});

describe('a stale screen', () => {
  it.each([
    ['server_restarted', { bootId: 'boot-0' }],
    ['session_changed', { sessionId: 'session-0' }],
    ['exercise_changed', { exercise: 'row' }],
    ['set_changed', { lastSetId: 'set-0' }],
    ['screen_too_old', { serverTime: Date.now() - 60_000 }],
  ])('is refused as %s, and nothing runs', async (error, shown) => {
    const refusal = { outcome: 'refused', error };
    expect(await submit(body('tap-1', {}, shown))).toEqual(report(refusal));
    expect(run).not.toHaveBeenCalled();
  });
});

describe('the loan', () => {
  const refusedAs = (error: string) => report({ outcome: 'refused', error });

  it('leaves the coach holding the lease, and ends after a throw', async () => {
    state.lease.tryAcquire('coach');
    const generation = state.lease.generation();
    let lentDuringRun = false;
    run.mockImplementation(() => {
      lentDuringRun = state.lease.isLent();
      return Promise.reject(new Error('synthetic failure'));
    });
    expect(await submit(body('tap-1'))).toEqual(report({ outcome: 'failed' }));
    expect([lentDuringRun, state.lease.isLent()]).toEqual([true, false]);
    expect([state.lease.isHeldBy('coach'), state.lease.generation()]).toEqual([true, generation]);
  });

  it.each(['engaged', 'unknown'] as const)('is refused while a unit reads %s', async (reading) => {
    addUnit(state, 'left', [], { motorState: reading });
    expect(await submit(body('tap-1'))).toEqual(refusedAs('engaged'));
    expect(run).not.toHaveBeenCalled();
  });

  it('is refused during a handover', async () => {
    state.lease.beginTransfer();
    expect(await submit(body('tap-1'))).toEqual(refusedAs('transferring'));
  });

  it('is refused when the app is left while the tap is still being recorded', async () => {
    const claim = state.store.claimUiAction.bind(state.store);
    vi.spyOn(state.store, 'claimUiAction').mockImplementationOnce(async (row) => {
      const claimed = await claim(row);
      state.lease.appLeft();
      return claimed;
    });
    expect(await submit(body('tap-1'))).toEqual(refusedAs('app_left'));
    expect(run).not.toHaveBeenCalled();
  });

  it('is refused while the coach is changing something, or another screen is', async () => {
    let end = (): void => undefined;
    const busy = state.lease.commands.run(() => new Promise<void>((resolve) => (end = resolve)));
    expect(await submit(body('tap-1'))).toEqual(refusedAs('command_in_flight'));
    end();
    await busy;

    const held = holdRun();
    const first = submit(body('tap-2'));
    expect(await submit(body('tap-3'), PHONE)).toEqual(refusedAs('already_lent'));
    held.end();
    await first;
    expect(run).toHaveBeenCalledOnce();
  });

  it.each([
    ['takes a free lease', () => state.lease.tryAcquire('other')],
    [
      'starts a handover and gives it up',
      () => {
        state.lease.beginTransfer();
        state.lease.abortTransfer();
      },
    ],
  ])('passes LEASE_LOST through when another client %s', async (_name, interrupt) => {
    run.mockImplementation(async (_input, units) => {
      const held = fence(units.state, 'control.test');
      await Promise.resolve();
      interrupt();
      held.check('left');
      return { outcome: 'ok', result: null };
    });
    expect(await submit(body('tap-1'))).toEqual(report({ outcome: 'failed', error: 'LEASE_LOST' }));
    expect(await state.store.getUiAction('tap-1')).toMatchObject({ resultCode: 'LEASE_LOST' });
  });
});

describe('the captured handlers', () => {
  it('are the ones a command needs, and the action layer has no way to the device one', () => {
    expect(Object.keys(bindUnits(state).handlers)).toEqual([...CONTROL_TOOLS]);
    expect(CONTROL_TOOLS).not.toContain('set.start');
    expect(captureActionHandlers(state).has('bilateral.cascade')).toBe(false);
  });

  it('run while a coach holds the lease, and keep the tool error', async () => {
    state.lease.tryAcquire('coach');
    const answers: CommandResult[] = [];
    run.mockImplementation(async (_input, { handlers }) => {
      answers.push(await handlers['session.end']({}));
      answers.push(await handlers['bilateral.cascade']({ weightLbs: 20 }));
      return { outcome: 'ok', result: null };
    });
    await submit(body('tap-1'));
    const [ended, cascade] = answers;
    expect(ended).toMatchObject({ outcome: 'failed', error: expect.any(String) as string });
    expect(ended).not.toMatchObject({ error: expect.stringMatching(/^LEASE_/) as string });
    expect(cascade).toMatchObject({ outcome: 'failed', error: 'INVALID_INPUT' });
  });
});
