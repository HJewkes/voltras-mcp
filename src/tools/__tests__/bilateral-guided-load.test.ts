// VW-1005: a guided load on the two units of one bar. Synthetic slots, a fake
// clock and a scripted phase timeline stand in for the units; the prepare and
// poll-fence steps are injected, so only the pairing is under test here.

import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

const { startPairedGuidedLoad } = await import('../bilateral-guided-load.js');
const { noteSlotDisconnect, readSlotLoadState } = await import('../../state/load-state.js');

interface FakeClient {
  isConnected: boolean;
  guidedLoadState: { phase: string; countdownRemainingMs: null };
  isRowingActive: boolean;
  motorState: string;
  unloadDevice: Mock<() => Promise<void>>;
  exitGuidedLoad: Mock<() => Promise<void>>;
}

interface Step {
  atMs: number;
  slot: string;
  phase?: string;
  /** The link drops; the SDK keeps whatever phase it last read. */
  drop?: true;
}

interface SideSpec {
  triggerRejects?: boolean;
  unload?: 'confirms' | 'unconfirmed' | 'rejects';
}

function makeClient(spec: SideSpec): FakeClient {
  const client: FakeClient = {
    isConnected: true,
    guidedLoadState: { phase: 'idle', countdownRemainingMs: null },
    isRowingActive: false,
    motorState: 'unknown',
    unloadDevice: vi.fn(async () => {
      if (spec.unload === 'rejects') throw new Error('write failed');
      if (spec.unload !== 'unconfirmed') client.motorState = 'unloaded';
    }),
    exitGuidedLoad: vi.fn(async () => {
      client.guidedLoadState.phase = 'exited';
    }),
  };
  return client;
}

function makeRig(sides: Record<string, SideSpec>, timeline: Step[]) {
  let clock = 0;
  const writes: Array<{ slot: string; atMs: number }> = [];
  const slots = new Map<string, Record<string, unknown>>();
  for (const [slotId, spec] of Object.entries(sides)) {
    slots.set(slotId, { slotId, client: makeClient(spec), live: { set: undefined } });
  }
  const client = (slotId: string): FakeClient => slots.get(slotId)!.client as FakeClient;
  // What the event bridge does on a drop (VW-1012): mark the slot uncertain while it may hold load.
  const dropLink = (slotId: string): void => {
    const slot = slots.get(slotId)!;
    noteSlotDisconnect(slot as never, true, clock);
    client(slotId).isConnected = false;
  };
  const apply = (): void => {
    for (const step of timeline) {
      if (step.atMs > clock) continue;
      if (step.phase !== undefined) client(step.slot).guidedLoadState.phase = step.phase;
      if (step.drop === true && client(step.slot).isConnected) dropLink(step.slot);
    }
  };
  const state = {
    slots,
    lease: { generation: () => 1, isTransferring: () => false, onChange: () => () => undefined },
    channels: { forSlot: () => ({ publish: vi.fn() }) },
    store: { putSession: vi.fn(), putSet: vi.fn() },
  };
  const sleep = vi.fn(async (ms: number) => {
    clock += ms;
    apply();
  });
  const deps = {
    prepare: vi.fn(async (input: { slot?: string }) => {
      const slotId = input.slot!;
      return () => {
        writes.push({ slot: slotId, atMs: clock });
        if (sides[slotId].triggerRejects === true)
          return Promise.reject(new Error('trigger failed'));
        client(slotId).guidedLoadState.phase = 'armed';
        // The write takes time on the wire, so a trigger awaited before the next shows up.
        return Promise.resolve().then(() => {
          clock += 100;
        });
      };
    }),
    fencePoll: vi.fn(async () => undefined),
    checkLoadLimit: vi.fn((_input: { slot?: string }) => undefined),
    now: () => clock,
    sleep,
  };
  const run = (extra: Record<string, unknown> = {}) =>
    startPairedGuidedLoad(state as never, { targetWeightLbs: 20, ...extra } as never, deps);
  return { run, client, writes, sleep, state, deps, clock: () => clock };
}

const BOTH = { left: {}, right: {} };

type Report = {
  ok: boolean;
  warning?: string;
  reason?: string;
  sides: Array<{ slot: string; release?: string; load_state?: string; engaged?: boolean }>;
};

describe('bilateral.start_guided_load', () => {
  it('sends both trigger writes in the same tick', async () => {
    const rig = makeRig(BOTH, [
      { atMs: 4000, slot: 'left', phase: 'active' },
      { atMs: 4500, slot: 'right', phase: 'active' },
    ]);

    await rig.run();

    expect(rig.writes).toEqual([
      { slot: 'left', atMs: 0 },
      { slot: 'right', atMs: 0 },
    ]);
  });

  it('reports engaged without an abort when both engage inside the limit', async () => {
    const rig = makeRig(BOTH, [
      { atMs: 4000, slot: 'left', phase: 'active' },
      { atMs: 5200, slot: 'right', phase: 'active' },
    ]);

    const report = (await rig.run()) as Report & { skew_ms: number };

    expect(report.ok).toBe(true);
    expect(report.skew_ms).toBe(1200);
    expect(rig.client('left').unloadDevice).not.toHaveBeenCalled();
    expect(rig.client('right').unloadDevice).not.toHaveBeenCalled();
  });

  it('does not call off a good start that waits out a long countdown', async () => {
    const rig = makeRig(BOTH, [
      { atMs: 1000, slot: 'left', phase: 'countdown' },
      { atMs: 1000, slot: 'right', phase: 'countdown' },
      { atMs: 12_000, slot: 'left', phase: 'active' },
      { atMs: 12_300, slot: 'right', phase: 'active' },
    ]);

    const report = (await rig.run()) as Report;

    expect(report.ok).toBe(true);
  });

  it('unloads both at the limit when the other side never engages, and says why', async () => {
    const rig = makeRig({ left: {}, right: { unload: 'unconfirmed' } }, [
      { atMs: 1000, slot: 'right', phase: 'countdown' },
      { atMs: 4000, slot: 'left', phase: 'active' },
    ]);

    const report = (await rig.run()) as Report;

    expect(rig.clock()).toBe(6000);
    expect(report.ok).toBe(false);
    expect(Object.keys(report)[1]).toBe('warning');
    expect(report.reason).toBe('skew');
    expect(report.warning).toContain('left engaged but right had not within 2 s');
    expect(report.warning).toContain('Not confirmed released: right');
    expect(report.sides).toEqual([
      { slot: 'right', engaged: false, release: 'unconfirmed', load_state: 'unknown' },
      { slot: 'left', engaged: true, release: 'confirmed', load_state: 'unloaded' },
    ]);
    expect(rig.client('left').unloadDevice).toHaveBeenCalledTimes(1);
    expect(rig.client('right').unloadDevice).toHaveBeenCalledTimes(1);
  });

  it('leaves an unconfirmed side reading unknown after the abort', async () => {
    const rig = makeRig({ left: {}, right: { unload: 'unconfirmed' } }, [
      { atMs: 4000, slot: 'left', phase: 'active' },
    ]);

    await rig.run();

    expect(rig.state.slots.get('right')!.loadUncertainty).toBeDefined();
    expect(rig.state.slots.get('left')!.loadUncertainty).toBeUndefined();
  });

  it('unloads both at once when one trigger write fails, without waiting', async () => {
    const rig = makeRig({ left: {}, right: { triggerRejects: true } }, []);

    const report = (await rig.run()) as Report;

    expect(rig.sleep).not.toHaveBeenCalled();
    expect(report.reason).toBe('trigger_rejected');
    expect(rig.client('left').unloadDevice).toHaveBeenCalledTimes(1);
    expect(rig.client('right').unloadDevice).toHaveBeenCalledTimes(1);
    expect(rig.client('right').exitGuidedLoad).toHaveBeenCalled();
  });

  it('ends the flow of a side that timed out, so it cannot engage late', async () => {
    const rig = makeRig(BOTH, [
      { atMs: 1000, slot: 'left', phase: 'countdown' },
      { atMs: 3000, slot: 'right', phase: 'timeout' },
    ]);

    const report = (await rig.run()) as Report;

    expect(report.reason).toBe('flow_ended');
    expect(rig.client('right').exitGuidedLoad).toHaveBeenCalledTimes(1);
    expect(rig.client('left').exitGuidedLoad).toHaveBeenCalledTimes(1);
  });

  it('ends the flow of a side that engages while the abort is in flight', async () => {
    const rig = makeRig(BOTH, [{ atMs: 4000, slot: 'left', phase: 'active' }]);
    const right = rig.client('right');
    right.guidedLoadState.phase = 'idle';
    right.unloadDevice.mockImplementation(async () => {
      right.guidedLoadState.phase = 'active';
    });

    const report = (await rig.run()) as Report;

    expect(right.exitGuidedLoad).toHaveBeenCalled();
    expect(report.sides[0]).toMatchObject({ slot: 'right', load_state: 'unknown' });
  });

  it('still unloads and ends the other side when one unload write fails', async () => {
    const rig = makeRig({ left: { unload: 'rejects' }, right: {} }, [
      { atMs: 4000, slot: 'left', phase: 'active' },
    ]);

    const report = (await rig.run()) as Report;

    expect(rig.client('right').unloadDevice).toHaveBeenCalledTimes(1);
    expect(rig.client('right').exitGuidedLoad).toHaveBeenCalled();
    expect(report.sides[0]).toMatchObject({
      slot: 'left',
      release: 'failed',
      load_state: 'unknown',
    });
  });

  it('aborts the other side when one drops mid-load, and the dropped side reads unknown after reconnect', async () => {
    const rig = makeRig(BOTH, [
      { atMs: 1000, slot: 'left', phase: 'countdown' },
      { atMs: 1000, slot: 'right', phase: 'countdown' },
      { atMs: 2000, slot: 'right', drop: true },
    ]);

    const report = (await rig.run()) as Report;

    expect(report.reason).toBe('flow_ended');
    expect(rig.client('left').unloadDevice).toHaveBeenCalledTimes(1);
    expect(report.sides[0]).toMatchObject({
      slot: 'right',
      release: 'offline',
      load_state: 'unknown',
    });
    const right = rig.state.slots.get('right') as { loadUncertainty?: { reason: string } };
    expect(right.loadUncertainty?.reason).toBe('disconnect');

    rig.client('right').isConnected = true;
    rig.client('right').motorState = 'unknown';
    expect(readSlotLoadState(right as never)).toBe('unknown');
  });

  it('refuses a single connected slot before preparing anything', async () => {
    const rig = makeRig({ left: {} }, []);

    await expect(rig.run()).rejects.toThrow(/two distinct connected slots/);
  });
});
