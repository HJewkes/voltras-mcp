// "Connect" (VW-1280) on synthetic units: which side each one gets, what every side is told, and
// what else may run meanwhile. The commands are the ones the server installs.
//
// MUTATION CONTROL: `connect-units.test.mutations.json`.

import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BluetoothUnavailableError, VoltraManager } from '@voltras/node-sdk';

import { createClientConnection } from '../../client-connection.js';
import { loadConfig } from '../../config.js';
import { log } from '../../logger.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import { claimBeforeRadioUse, UnitOwner } from '../../state/unit-owner.js';
import { UNIT_LIMIT_MS } from '../connect-units.js';
import { buildSnapshotWithRev } from '../../dashboard/snapshot-builder.js';
import { installDashboardControl } from '../install.js';
import { coded, gate, setUpConnectBench, type ConnectBench } from './fixtures/connect-bench.js';

let bench: ConnectBench;

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpConnectBench();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await bench.close();
});

const connect = (fields: object = {}) => bench.tap('connect', fields);
const side = (name: string, result: string, mayBeLoaded = true) =>
  expect.objectContaining({ side: name, result, mayBeLoaded }) as unknown;
const sides = (...expected: unknown[]) => ({
  result: expect.objectContaining({ sides: expected }) as unknown,
});
const REFUSE = () => Promise.reject(coded('CONNECTION_REFUSED'));
const startTap = () => bench.tap('start-workout', { workoutId: 'any' });

/** Two saved units, both on. */
function bothOn(): void {
  bench.save({ alpha: 'left', beta: 'right' });
  bench.turnOn('alpha', 'beta');
}

/** Tap, and wait until the left unit is asking the lifter to accept. */
async function whileConnecting(meanwhile: () => Promise<void>) {
  bothOn();
  const asking = gate();
  bench.answers.set('alpha', () => asking.wait);
  const tapped = connect();
  await vi.waitFor(() => expect(bench.calls).toContain('connect:alpha'));
  await meanwhile();
  asking.open();
  return tapped;
}

describe('which side', () => {
  it('is the saved one, whatever order the units are found in', async () => {
    bench.save({ alpha: 'right', beta: 'left' });
    bench.turnOn('alpha', 'beta');

    expect(await connect()).toMatchObject({
      outcome: 'ok',
      ...sides(side('left', 'connected'), side('right', 'connected')),
    });
    expect(bench.units()).toEqual({ left: 'beta', right: 'alpha' });
  });

  it('is asked for when nothing is saved, and no unit is touched', async () => {
    bench.turnOn('alpha', 'beta');

    const answer = await connect();
    expect(answer).toMatchObject({
      outcome: 'failed',
      error: 'connect_incomplete',
      ...sides(side('left', 'side_unknown'), side('right', 'side_unknown')),
      result: { unknownUnits: 2 },
    });
    expect(answer.result!.sides[0]!.message).toBe(
      'A unit is on that has no saved side. Turn on only the left unit, then tap Left.',
    );
    expect(bench.calls).toEqual(['scan']);
  });

  it('is asked for on the side that is left over, and not worked out from the other', async () => {
    bench.save({ alpha: 'left' });
    bench.turnOn('alpha', 'beta');

    expect(await connect()).toMatchObject(
      sides(side('left', 'connected'), side('right', 'side_unknown')),
    );
    expect(bench.units()).toEqual({ left: 'alpha' });
    expect(bench.state.slotBindings.get('beta')).toBeNull();
  });

  it('is asked for when two units are saved as the same one', async () => {
    bench.save({ alpha: 'left', beta: 'left' });
    bench.turnOn('alpha', 'beta');
    expect(await connect()).toMatchObject(sides(side('left', 'side_unknown')));
    expect(bench.calls).toEqual(['scan']);
  });

  it('is saved when the lifter turns on one unit and names it', async () => {
    bench.turnOn('beta');
    expect(await connect({ onlySide: 'left' })).toMatchObject({
      outcome: 'ok',
      ...sides(side('left', 'connected')),
    });
    expect(bench.units()).toEqual({ left: 'beta' });
    expect(bench.state.slotBindings.get('beta')).toMatchObject({ physicalSide: 'left' });
  });

  it('is not saved from a tap with two units on, or for a unit that was not accepted', async () => {
    bench.turnOn('alpha', 'beta');
    expect(await connect({ onlySide: 'left' })).toMatchObject(sides(side('left', 'side_unknown')));
    expect(bench.calls).toEqual(['scan']);

    bench.turnOn('alpha');
    bench.answers.set('alpha', REFUSE);
    const answer = await connect({ onlySide: 'left' });
    expect(answer).toMatchObject(sides(side('left', 'not_accepted')));
    expect(answer.result!.sides[0]!.message).toBe('Accept on the left unit, then tap Left again.');
    expect(bench.state.slotBindings.list()).toEqual([]);
  });

  it('is not changed when the one unit that is on is saved as the other', async () => {
    bench.save({ alpha: 'right' });
    bench.turnOn('alpha');
    expect(await connect({ onlySide: 'left' })).toMatchObject(sides(side('left', 'other_side')));
    expect(bench.state.slotBindings.get('alpha')).toMatchObject({ physicalSide: 'right' });
    expect(bench.calls).toEqual(['scan']);
  });

  it('names nothing missing for a lifter with one unit', async () => {
    bench.save({ alpha: 'left' });
    bench.turnOn('alpha');
    expect(await connect()).toMatchObject({ outcome: 'ok', ...sides(side('left', 'connected')) });
  });
});

describe('what each side is told', () => {
  it('may be loaded until its own unit reports, and nothing is sent to load it', async () => {
    bothOn();
    const answer = await connect();
    expect(answer).toMatchObject(sides(side('left', 'connected'), side('right', 'connected')));
    expect(bench.control.mayBeLoaded()).toBe(true);
    expect(bench.calls).toEqual(['scan', 'connect:alpha', 'connect:beta']);

    bench.state.slots.get('left')!.client = Object.assign(bench.clients.get('alpha')!, {
      motorState: 'unloaded',
    }) as never;
    expect(await connect()).toMatchObject({
      outcome: 'ok',
      ...sides(side('left', 'already_connected', false), side('right', 'already_connected')),
    });
    // Both are connected, so it did not even look.
    expect(bench.calls.filter((call) => call === 'scan')).toHaveLength(1);
  });

  it('keeps the unit that connected when the other one is refused, and tries neither again', async () => {
    bothOn();
    bench.answers.set('alpha', REFUSE);
    const answer = await connect();
    expect(answer).toMatchObject({
      outcome: 'failed',
      error: 'connect_incomplete',
      message: 'Accept on the left unit, then tap Connect again.',
      ...sides(side('left', 'not_accepted'), side('right', 'connected')),
    });
    expect(bench.units()).toEqual({ right: 'beta' });
    expect(bench.calls).toEqual(['scan', 'connect:alpha', 'connect:beta']);

    bench.answers.clear();
    await connect();
    expect(bench.units()).toEqual({ left: 'alpha', right: 'beta' });
    expect(bench.calls.slice(3)).toEqual(['scan', 'connect:alpha']);
  });

  it('says which saved unit is not on, and that a search with nothing found found nothing', async () => {
    expect(await connect()).toMatchObject(
      sides(side('left', 'not_found'), side('right', 'not_found')),
    );
    bothOn();
    bench.turnOn('alpha');
    expect(await connect()).toMatchObject(
      sides(side('left', 'connected'), side('right', 'not_found')),
    );
  });

  it('says so when another server owns the units, before the search or after it', async () => {
    bothOn();
    const inUse = {
      outcome: 'failed',
      error: 'units_in_use',
      message:
        'Another Voltras server on this computer has the units. Stop that one, then try again.',
      ...sides(side('left', 'units_in_use'), side('right', 'units_in_use')),
    };
    bench.manager.connect.mockRejectedValue(coded('UNITS_IN_USE'));
    expect(await connect()).toMatchObject(inUse);

    const lock = join(dirname(bench.state.config.slotBindingsPath), 'unit-owner.lock');
    const other = new UnitOwner(lock, 'serve');
    other.claim();
    claimBeforeRadioUse(bench.state.manager, new UnitOwner(lock, 'session'));
    bench.calls.length = 0;
    expect(await connect()).toMatchObject(inUse);
    expect(bench.calls).toEqual([]);
    other.release();
  });

  it('says that Bluetooth is not ready, and not that the units were not found', async () => {
    bothOn();
    bench.manager.scan.mockRejectedValue(new BluetoothUnavailableError('synthetic'));
    expect(await connect()).toMatchObject({
      outcome: 'failed',
      error: 'bluetooth_not_ready',
      message: expect.stringContaining('click Allow') as string,
      ...sides(side('left', 'bluetooth_not_ready'), side('right', 'bluetooth_not_ready')),
    });
  });

  it('gives up on a unit that never answers, goes on to the next, and lets taps through', async () => {
    bothOn();
    const silent = gate();
    bench.answers.set('alpha', () => silent.wait);
    vi.useFakeTimers();
    const tapped = connect();
    await vi.advanceTimersByTimeAsync(UNIT_LIMIT_MS);
    expect(await tapped).toMatchObject(sides(side('left', 'failed'), side('right', 'connected')));
    expect(bench.state.lease.commands.isBusy()).toBe(false);

    // The first try is still out, so a second one beside it would be two at once.
    expect(await connect()).toMatchObject(
      sides(side('left', 'failed'), side('right', 'already_connected')),
    );
    expect(bench.calls.filter((call) => call === 'connect:alpha')).toHaveLength(1);
    silent.fail(coded('CONNECTION_FAILED'));
    await vi.advanceTimersByTimeAsync(0);
    bench.answers.clear();
    expect(await connect()).toMatchObject({ outcome: 'ok' });
  });
});

describe('while it connects', () => {
  it('refuses a second tap and every other one, in words about the units', async () => {
    const answer = await whileConnecting(async () => {
      for (const other of [await connect(), await startTap()]) {
        expect(other).toMatchObject({
          outcome: 'refused',
          error: 'connecting',
          message: 'The units are still connecting. Wait for that to finish, then try again.',
        });
      }
    });
    expect(answer).toMatchObject({ outcome: 'ok' });
    expect(bench.calls).toEqual(['scan', 'connect:alpha', 'connect:beta']);
    // It is over, so the next refusal is about the cables again.
    expect(await startTap()).toMatchObject({ outcome: 'refused', error: 'engaged' });
  });

  it('still releases the load on a unit that is connected', async () => {
    bench.save({ alpha: 'left', beta: 'right' });
    bench.turnOn('alpha', 'beta');
    const asking = gate();
    bench.answers.set('beta', () => asking.wait);
    const tapped = connect();
    await vi.waitFor(() => expect(bench.calls).toContain('connect:beta'));

    expect(await bench.control.releaseLoad()).toEqual({
      ok: true,
      sides: [{ slot: 'left', verdict: 'confirmed' }],
    });
    expect(bench.calls).toContain('release:alpha');
    asking.open();
    expect(await tapped).toMatchObject(
      sides(side('left', 'connected', false), side('right', 'connected')),
    );
  });

  it('connects no further unit once another session starts to take the units', async () => {
    const answer = await whileConnecting(async () => {
      bench.state.lease.beginTransfer();
      bench.state.lease.steal('other');
      await Promise.resolve();
    });
    expect(answer).toMatchObject(sides(side('left', 'connected'), side('right', 'failed')));
    expect(bench.calls).not.toContain('connect:beta');
  });
});

describe('it does not start', () => {
  beforeEach(bothOn);
  afterEach(() => expect(bench.calls).toEqual([]));

  it('on a tap from a screen drawn before the server restarted', async () => {
    const stale = await bench.tap('connect', {}, { bootId: 'an-earlier-boot' });
    expect(stale).toMatchObject({ outcome: 'refused', error: 'server_restarted' });
  });

  it('during a handover', async () => {
    bench.state.lease.beginTransfer();
    expect(await connect()).toMatchObject({ outcome: 'refused', error: 'transferring' });
  });

  it('while the app is left', async () => {
    bench.state.lease.appLeft();
    expect(await connect()).toMatchObject({ outcome: 'refused', error: 'app_left' });
  });

  it('while a command of the coach runs', async () => {
    const coach = gate();
    const running = bench.state.lease.commands.run(() => coach.wait);
    expect(await connect()).toMatchObject({ outcome: 'refused', error: 'command_in_flight' });
    coach.open();
    await running;
  });

  it('while another tap has the units', async () => {
    const other = gate();
    const lent = bench.state.lease.borrow(() => other.wait);
    expect(await connect()).toMatchObject({ outcome: 'refused', error: 'already_lent' });
    other.open();
    await lent;
  });
});

it('is refused during a set on a connected unit, and not for one whose link has dropped', async () => {
  bothOn();
  await connect();
  const left = bench.state.slots.get('left')!;
  left.live.startSet({ setId: 's', startedAt: '', reps: [], status: 'active' } as never);
  expect(await connect()).toMatchObject({ outcome: 'refused', error: 'set_open' });

  Object.assign(bench.clients.get('alpha')!, { isConnected: false });
  expect(await connect()).toMatchObject({ outcome: 'ok' });
});

it('leaves the lease of a coach alone', async () => {
  bothOn();
  createClientConnection('coach').activate(bench.state);
  bench.state.lease.tryAcquire('coach');
  const generation = bench.state.lease.generation();
  expect(await connect()).toMatchObject({ outcome: 'ok' });
  expect(bench.state.lease.isHeldBy('coach')).toBe(true);
  expect(bench.state.lease.generation()).toBe(generation);
});

it('never scans or connects by itself: not at the start, not when a link drops', async () => {
  const radio = [
    vi.spyOn(VoltraManager.prototype, 'scan'),
    vi.spyOn(VoltraManager.prototype, 'connect'),
  ];
  const config = loadConfig({
    VOLTRA_ADAPTER: 'mock',
    VMCP_DB_PATH: ':memory:',
    VMCP_SLOT_BINDINGS_PATH: bench.state.config.slotBindingsPath,
    VMCP_DASHBOARD_CONTROL: 'load',
  });
  bothOn();
  const restarted = await bootstrapState(config);
  const control = installDashboardControl(restarted);
  await Promise.all([control.workoutOffer(), control.nextExercise(), control.offeredLoad()]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (const call of radio) expect(call).not.toHaveBeenCalled();
  await restarted.store.close();

  await connect();
  bench.calls.length = 0;
  Object.assign(bench.clients.get('alpha')!, { isConnected: false });
  expect(await startTap()).toMatchObject({ outcome: 'refused' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(bench.calls).toEqual([]);
});

describe('what the snapshot can say meanwhile', () => {
  it('is that it looks, then which unit it waits on, and nothing once it has ended', async () => {
    const seen: unknown[] = [];
    const note = async () => void seen.push((await buildSnapshotWithRev(bench.state)).connecting);
    await note();
    bothOn();
    bench.manager.scan.mockImplementationOnce(async () => {
      await note();
      return [
        { id: 'alpha', name: 'alpha', rssi: -50 },
        { id: 'beta', name: 'beta', rssi: -50 },
      ];
    });
    bench.answers.set('alpha', async () => (await note(), REFUSE()));
    bench.answers.set('beta', note);
    await connect();
    await note();
    expect(seen).toEqual([null, { side: null }, { side: 'left' }, { side: 'right' }, null]);
  });
});
