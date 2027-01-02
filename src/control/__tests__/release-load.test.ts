// "Release load" on every unit (VW-848), against synthetic units on the mock adapter.
//
// MUTATION CONTROL: `release-load.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DASHBOARD_CONTROL_LEVELS, loadConfig } from '../../config.js';
import { log } from '../../logger.js';
import { controlIncludes } from '../control-level.js';
import { createDashboardControl, RELEASE_ANSWER_MS, releaseLoad } from '../release-load.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';
import { RELEASE_BODY_WAIT_MS } from '../../dashboard/control-routes.js';
import { addUnit, connectSlowUnit, dropWhileLoaded } from './fixtures/release-units.js';

let state: ServerState;
let events: string[];

beforeEach(async () => {
  events = [];
  state = await bootstrapState(loadConfig({ VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:' }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await state.store.close();
});

describe('the writes', () => {
  it('go out to both units before either answers, and before the call first yields', async () => {
    const left = addUnit(state, 'left', events, { held: true });
    const right = addUnit(state, 'right', events, { held: true });

    const released = releaseLoad(state);

    expect(events).toEqual(['write:left', 'write:right']);
    left.answer();
    right.answer();
    expect((await released).ok).toBe(true);
  });

  it('reach the second unit when the first one fails', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    addUnit(state, 'left', events, { held: true }).answer('fails');
    addUnit(state, 'right', events);

    expect(await releaseLoad(state)).toEqual({
      ok: false,
      sides: [
        { slot: 'left', verdict: 'failed' },
        { slot: 'right', verdict: 'confirmed' },
      ],
    });
  });

  it('report a unit that says nothing back as unconfirmed', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    addUnit(state, 'left', events, { held: true }).answer('stays_silent');

    expect(await releaseLoad(state)).toEqual({
      ok: false,
      sides: [{ slot: 'left', verdict: 'unconfirmed' }],
    });
  });
});

describe('the deadline on the answer', () => {
  const SILENT = { slot: 'left', verdict: 'unconfirmed' };
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('names a silent unit in time, and keeps what the other one confirmed', async () => {
    addUnit(state, 'left', events, { held: true });
    addUnit(state, 'right', events);

    const released = releaseLoad(state);
    await vi.advanceTimersByTimeAsync(RELEASE_ANSWER_MS);

    expect(await released).toEqual({
      ok: false,
      sides: [SILENT, { slot: 'right', verdict: 'confirmed' }],
    });
    expect(RELEASE_ANSWER_MS + RELEASE_BODY_WAIT_MS).toBeLessThanOrEqual(2500);
  });

  it('leaves a unit that confirms at 2 s confirmed', async () => {
    const left = addUnit(state, 'left', events, { held: true });

    const released = releaseLoad(state);
    await vi.advanceTimersByTimeAsync(2000);
    left.answer();

    expect(await released).toEqual({ ok: true, sides: [{ slot: 'left', verdict: 'confirmed' }] });
  });

  it('logs a unit that confirms after it, and counts the release until then', async () => {
    const left = addUnit(state, 'left', events, { held: true });
    const released = releaseLoad(state);
    await vi.advanceTimersByTimeAsync(RELEASE_ANSWER_MS);
    expect((await released).sides).toEqual([SILENT]);
    expect(state.lease.commands.isBusy()).toBe(true);

    left.answer();
    await vi.advanceTimersByTimeAsync(0);

    expect(state.lease.commands.isBusy()).toBe(false);
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('later read confirmed'));
  });
});

// The SDK's own client, on real time: it asks a silent unit a second time by itself.
it('answers before a slow unit is asked again, and the second ask still goes out', async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  const { write } = await connectSlowUnit(state, 'left');

  expect((await releaseLoad(state)).sides).toEqual([{ slot: 'left', verdict: 'unconfirmed' }]);
  expect(write).toHaveBeenCalledTimes(1);

  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2), { timeout: 2000 });
  await vi.waitFor(() => expect(state.lease.commands.isBusy()).toBe(false), { timeout: 4000 });
}, 20_000);

describe('which units', () => {
  it('releases a unit that already reads unloaded', async () => {
    addUnit(state, 'left', events, { motorState: 'unloaded' });

    expect(await releaseLoad(state)).toEqual({
      ok: true,
      sides: [{ slot: 'left', verdict: 'confirmed' }],
    });
    expect(events).toContain('write:left');
  });

  it('reports an offline unit that may still be loaded, first', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    addUnit(state, 'left', events);
    addUnit(state, 'right', events, { connected: false, motorState: 'unknown' });
    dropWhileLoaded(state, 'right');

    expect(await releaseLoad(state)).toEqual({
      ok: false,
      sides: [
        { slot: 'right', verdict: 'offline' },
        { slot: 'left', verdict: 'confirmed' },
      ],
    });
  });

  it('leaves out the placeholder slot no unit has used', async () => {
    addUnit(state, 'left', events);
    expect([...state.slots.keys()]).toEqual(['primary', 'left']);

    expect((await releaseLoad(state)).sides).toEqual([{ slot: 'left', verdict: 'confirmed' }]);
  });

  it('is not ok when there was nothing to release', async () => {
    expect(await releaseLoad(state)).toEqual({ ok: false, sides: [] });
  });
});

describe('who holds the device', () => {
  // Unloaded, or no loan could be out.
  beforeEach(() => {
    addUnit(state, 'left', events, { motorState: 'unloaded' });
  });

  it('does not matter: it releases while another client holds the lease, and leaves it there', async () => {
    state.lease.tryAcquire('client-a');
    const holder = state.lease.peek();
    const counter = state.lease.generation();

    expect((await releaseLoad(state)).ok).toBe(true);
    expect(state.lease.peek()).toEqual(holder);
    expect(state.lease.generation()).toBe(counter);
  });

  it('releases during a handover', async () => {
    state.lease.tryAcquire('client-a');
    state.lease.beginTransfer();

    expect((await releaseLoad(state)).ok).toBe(true);
    expect(state.lease.isTransferring()).toBe(true);
  });

  it('releases while a screen has the device on loan', async () => {
    let end = (): void => undefined;
    const loan = state.lease.borrow(() => new Promise<void>((resolve) => (end = resolve)));
    expect(state.lease.isLent()).toBe(true);

    expect((await releaseLoad(state)).ok).toBe(true);
    expect(state.lease.isLent()).toBe(true);
    end();
    expect((await loan).ok).toBe(true);
  });

  it('releases while a device command is running, and is counted as one itself', async () => {
    let end = (): void => undefined;
    const running = state.lease.commands.run(() => new Promise<void>((resolve) => (end = resolve)));
    expect((await releaseLoad(state)).ok).toBe(true);
    end();
    await running;

    const released = releaseLoad(state);
    expect(state.lease.commands.isBusy()).toBe(true);
    await released;
    expect(state.lease.commands.isBusy()).toBe(false);
  });
});

describe('the control level', () => {
  it('includes every level before it', () => {
    const release = DASHBOARD_CONTROL_LEVELS.map((level) => controlIncludes(level, 'release'));
    const load = DASHBOARD_CONTROL_LEVELS.map((level) => controlIncludes(level, 'load'));
    expect(release).toEqual([false, true, true, true]);
    expect(load).toEqual([false, false, false, true]);
  });

  it('cannot be changed once the server is up', () => {
    const control = createDashboardControl(state.config, state);
    expect(control.level).toBe('off');
    expect(() => Object.assign(control, { level: 'load' })).toThrow(TypeError);
    expect(() => Object.assign(state.config, { dashboardControl: 'load' })).toThrow(TypeError);
  });
});
