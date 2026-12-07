// VW-1018: a lease surrender releases every held slot together, so two units on
// one bar never go slack one after the other. Synthetic slots and clients; the
// finalize is faked so each side's save can be made slow or failing, and every
// device write and read-back is logged in order.

import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

vi.mock('@voltras/node-sdk', () => ({
  TrainingMode: { Idle: 0, WeightTraining: 1, Damper: 4 },
  TrainingModeNames: {},
  VoltraSDKError: class extends Error {},
  VoltraClient: class {},
}));

const finalizeSet = vi.fn();
vi.mock('../set-tools.js', () => ({ finalizeSet }));

const { surrenderDevice } = await import('../device-surrender.js');

const T0 = '2026-01-05T10:00:00.000Z';
const T0_PLUS = '2026-01-05T10:00:01.200Z';

type Save = 'saves' | 'rejects' | 'throws' | 'holds';

interface SideSpec {
  setStartedAt?: string;
  releasePartner?: string;
  connected?: boolean;
  unload?: 'confirms' | 'unconfirmed' | 'rejects';
  save?: Save;
  uncertain?: boolean;
}

interface FakeSlot {
  slotId: string;
  client: { unloadDevice: Mock<() => Promise<void>>; isConnected: boolean };
  live: { set?: { setId: string; startedAt: string } };
  motorRelease?: unknown;
  loadUncertainty?: unknown;
}

interface Rig {
  state: { slots: Map<string, FakeSlot>; setWatchdog: object };
  events: string[];
  holds: Map<string, () => void>;
  slot: (slotId: string) => FakeSlot;
}

function makeClient(slotId: string, spec: SideSpec, events: string[]): FakeSlot['client'] {
  let motorState = 'unknown';
  return {
    isConnected: spec.connected ?? true,
    guidedLoadState: { phase: 'idle', countdownRemainingMs: null },
    get motorState() {
      events.push(`read:${slotId}`);
      return motorState;
    },
    unloadDevice: vi.fn(async () => {
      events.push(`write:${slotId}`);
      await Promise.resolve();
      if (spec.unload === 'rejects') throw new Error('write failed');
      if (spec.unload !== 'unconfirmed') motorState = 'unloaded';
    }),
    exitGuidedLoad: vi.fn(async () => undefined),
  } as unknown as FakeSlot['client'];
}

function makeSlot(slotId: string, spec: SideSpec, events: string[]): FakeSlot {
  const slot: FakeSlot = {
    slotId,
    client: makeClient(slotId, spec, events),
    live:
      spec.setStartedAt === undefined
        ? {}
        : { set: { setId: `set-${slotId}`, startedAt: spec.setStartedAt } },
  };
  if (spec.releasePartner !== undefined) {
    slot.motorRelease = {
      status: 'pending',
      setId: `set-${slotId}`,
      requestedAt: 0,
      partner: { slotId: spec.releasePartner, setId: `set-${spec.releasePartner}` },
    };
  }
  if (spec.uncertain === true) {
    slot.loadUncertainty = { reason: 'disconnect', since: 0, motorStateAtTimeout: 'unknown' };
  }
  return slot;
}

/** The fake finalize reads the device and closes the set synchronously, like the real one. */
function fakeFinalize(rig: Rig, specs: Record<string, SideSpec>) {
  return (_state: unknown, slotId: string): Promise<{ id: string } | undefined> => {
    const slot = rig.slot(slotId);
    const set = slot.live.set;
    if (set === undefined) return Promise.resolve(undefined);
    rig.events.push(`finalize:${slotId}`);
    const save = specs[slotId]?.save ?? 'saves';
    if (save === 'throws') throw new Error('store unavailable');
    delete slot.live.set;
    if (save === 'rejects') return Promise.reject(new Error('store unavailable'));
    if (save === 'holds') {
      return new Promise((resolve) => rig.holds.set(slotId, () => resolve({ id: set.setId })));
    }
    return Promise.resolve({ id: set.setId });
  };
}

function makeRig(specs: Record<string, SideSpec>): Rig {
  const events: string[] = [];
  const slots = new Map<string, FakeSlot>();
  for (const [slotId, spec] of Object.entries(specs)) {
    slots.set(slotId, makeSlot(slotId, spec, events));
  }
  const rig: Rig = {
    state: { slots, setWatchdog: {} },
    events,
    holds: new Map(),
    slot: (slotId) => slots.get(slotId)!,
  };
  finalizeSet.mockReset();
  finalizeSet.mockImplementation(fakeFinalize(rig, specs));
  return rig;
}

function surrender(rig: Rig): ReturnType<typeof surrenderDevice> {
  return surrenderDevice(rig.state as never);
}

const PAIRED: Record<string, SideSpec> = {
  left: { setStartedAt: T0 },
  right: { setStartedAt: T0_PLUS },
};

function withSides(overrides: Record<string, SideSpec>): Record<string, SideSpec> {
  return {
    left: { ...PAIRED.left, ...overrides.left },
    right: { ...PAIRED.right, ...overrides.right },
  };
}

function writesBeforeFirstRead(events: string[]): string[] {
  const firstRead = events.findIndex((event) => event.startsWith('read:'));
  return events.slice(0, firstRead).filter((event) => event.startsWith('write:'));
}

describe('surrender on a live pair', () => {
  it('saves both sides, then writes both unloads before either read-back', async () => {
    const rig = makeRig(PAIRED);

    const result = await surrender(rig);

    expect(rig.events.slice(0, 4)).toEqual([
      'finalize:left',
      'finalize:right',
      'write:left',
      'write:right',
    ]);
    expect(writesBeforeFirstRead(rig.events)).toEqual(['write:left', 'write:right']);
    expect(result.slots).toEqual([
      { slotId: 'left', finalizedSetId: 'set-left', unloaded: true },
      { slotId: 'right', finalizedSetId: 'set-right', unloaded: true },
    ]);
    expect(result.anyUnloadFailed).toBe(false);
  });

  it('closes each set without a separate motor stop, since the unload releases it', async () => {
    const rig = makeRig(PAIRED);

    await surrender(rig);

    for (const [, , opts] of finalizeSet.mock.calls) {
      expect(opts).toMatchObject({ disengageMotor: false });
    }
  });

  it('releases both sides while one side is still saving', async () => {
    const rig = makeRig(withSides({ left: { save: 'holds' } }));

    const pending = surrender(rig);
    await vi.waitFor(() => expect(rig.events).toContain('read:right'));

    expect(rig.events).toContain('read:left');
    expect(rig.slot('left').client.unloadDevice).toHaveBeenCalledTimes(1);
    expect(rig.slot('right').client.unloadDevice).toHaveBeenCalledTimes(1);
    rig.holds.get('left')!();
    const result = await pending;
    expect(result.slots.map((slot) => slot.finalizedSetId)).toEqual(['set-left', 'set-right']);
  });

  it.each<Save>(['rejects', 'throws'])(
    'still releases both sides when one save %s',
    async (save) => {
      const rig = makeRig(withSides({ left: { save } }));

      const result = await surrender(rig);

      expect(writesBeforeFirstRead(rig.events)).toEqual(['write:left', 'write:right']);
      const [left, right] = result.slots;
      expect(left).toMatchObject({ finalizedSetId: null, unloaded: true });
      expect(left!.error).toMatch(/^failed to finalize the active set/);
      expect(right).toEqual({ slotId: 'right', finalizedSetId: 'set-right', unloaded: true });
      expect(result.anyUnloadFailed).toBe(false);
    },
  );

  it('releases the other side when one side rejects its unload', async () => {
    const rig = makeRig(withSides({ right: { unload: 'rejects' } }));

    const result = await surrender(rig);

    expect(writesBeforeFirstRead(rig.events)).toEqual(['write:left', 'write:right']);
    const [left, right] = result.slots;
    expect(left).toEqual({ slotId: 'left', finalizedSetId: 'set-left', unloaded: true });
    expect(right).toMatchObject({ finalizedSetId: 'set-right', unloaded: false });
    expect(right!.error).toMatch(/^failed to unload/);
    expect(result.anyUnloadFailed).toBe(true);
    expect(result.allUnloadsFailed).toBe(false);
  });

  it('releases the connected side and saves both when one side is offline', async () => {
    const rig = makeRig(withSides({ right: { connected: false, releasePartner: 'left' } }));

    const result = await surrender(rig);

    expect(rig.slot('left').client.unloadDevice).toHaveBeenCalledTimes(1);
    expect(rig.slot('right').client.unloadDevice).not.toHaveBeenCalled();
    expect(rig.slot('right').motorRelease).toBeUndefined();
    expect(result.slots).toEqual([
      { slotId: 'left', finalizedSetId: 'set-left', unloaded: true },
      { slotId: 'right', finalizedSetId: 'set-right', unloaded: true },
    ]);
    expect(result.allUnloadsFailed).toBe(false);
  });

  it('clears a pending between-sets release on both sides', async () => {
    const rig = makeRig({ left: { releasePartner: 'right' }, right: { releasePartner: 'left' } });

    await surrender(rig);

    expect(rig.slot('left').motorRelease).toBeUndefined();
    expect(rig.slot('right').motorRelease).toBeUndefined();
    expect(writesBeforeFirstRead(rig.events)).toEqual(['write:left', 'write:right']);
  });

  it("clears a side's load uncertainty only on that side's own confirmed release", async () => {
    const rig = makeRig(
      withSides({ left: { uncertain: true }, right: { uncertain: true, unload: 'unconfirmed' } }),
    );

    const result = await surrender(rig);

    expect(rig.slot('left').loadUncertainty).toBeUndefined();
    expect(rig.slot('right').loadUncertainty).toBeDefined();
    expect(result.slots[1]!.error).toMatch(/did not confirm the release/);
  });
});

describe('surrender on an unpaired slot', () => {
  it('saves and unloads it as before', async () => {
    const rig = makeRig({ primary: { setStartedAt: T0 } });

    const result = await surrender(rig);

    expect(rig.events.slice(0, 3)).toEqual(['finalize:primary', 'write:primary', 'read:primary']);
    expect(result).toEqual({
      slots: [{ slotId: 'primary', finalizedSetId: 'set-primary', unloaded: true }],
      setStartsSettled: true,
      anyUnloadFailed: false,
      allUnloadsFailed: false,
    });
  });

  it('reports a dangerous surrender when its only unload fails', async () => {
    const rig = makeRig({ primary: { unload: 'rejects' } });

    const result = await surrender(rig);

    expect(result.allUnloadsFailed).toBe(true);
    expect(result.slots[0]).toMatchObject({ finalizedSetId: null, unloaded: false });
  });
});

// VW-1025: an offline unit gets no unload write, so it is reported released
// only when its link dropped with nothing on the cable.
describe('surrender with an offline unit', () => {
  it('reports a unit that dropped while it may be loaded as still loaded', async () => {
    const rig = makeRig({ primary: { connected: false, uncertain: true } });

    const result = await surrender(rig);

    expect(rig.slot('primary').client.unloadDevice).not.toHaveBeenCalled();
    expect(result.slots[0]).toMatchObject({ slotId: 'primary', unloaded: false });
    expect(result.slots[0]!.error).toMatch(/may still hold the load.*unit's own controls/);
    expect(result.anyUnloadFailed).toBe(true);
    expect(result.allUnloadsFailed).toBe(true);
  });

  it('neither blocks nor warns for a unit that held nothing', async () => {
    const rig = makeRig({ primary: { connected: false } });

    const result = await surrender(rig);

    expect(result).toEqual({
      slots: [{ slotId: 'primary', finalizedSetId: null, unloaded: true }],
      setStartsSettled: true,
      anyUnloadFailed: false,
      allUnloadsFailed: false,
    });
  });

  it('releases the connected side at once while the offline side reports its load', async () => {
    const rig = makeRig(withSides({ right: { connected: false, uncertain: true } }));

    const result = await surrender(rig);

    expect(rig.events.slice(0, 3)).toEqual(['finalize:left', 'finalize:right', 'write:left']);
    expect(writesBeforeFirstRead(rig.events)).toEqual(['write:left']);
    const [left, right] = result.slots;
    expect(left).toEqual({ slotId: 'left', finalizedSetId: 'set-left', unloaded: true });
    expect(right).toMatchObject({ finalizedSetId: 'set-right', unloaded: false });
    expect(right!.error).toMatch(/unit's own controls/);
    expect(rig.slot('right').loadUncertainty).toBeDefined();
    expect(result.anyUnloadFailed).toBe(true);
    expect(result.allUnloadsFailed).toBe(false);
  });
});
