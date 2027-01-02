// VW-1005: two units on one bar unload together. Synthetic slots and clients;
// each client records its unload write and every read of its motor state, so
// the tests can see whether both writes went out before either read-back.

import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

vi.mock('@voltras/node-sdk', () => ({
  TrainingMode: { Idle: 0, WeightTraining: 1, Damper: 4 },
  TrainingModeNames: {},
  VoltraSDKError: class extends Error {},
  VoltraClient: class {},
}));

vi.mock('../../state/event-bridge.js', () => ({
  wireBridgeForSlot: vi.fn(() => vi.fn()),
}));

const { registerDeviceTools } = await import('../device-tools.js');
const { makeVoiceSafety } = await import('../voice-safety.js');
const { startBarUnload } = await import('../../state/device-exit.js');
const { handOverLoadMark } = await import('../../state/device-load-marks.js');
const { removeSlot } = await import('../../state/slot-manager.js');
const { noteSlotDisconnect } = await import('../../state/load-state.js');

const T0 = '2026-01-05T10:00:00.000Z';

interface FakeClient {
  isConnected: boolean;
  connectionState: string;
  guidedLoadState: { phase: string; countdownRemainingMs: null };
  isRowingActive: boolean;
  readonly motorState: string;
  unloadDevice: Mock<() => Promise<void>>;
  exitGuidedLoad: Mock<() => Promise<void>>;
}

interface SideSpec {
  setStartedAt?: string;
  session?: { sessionId: string; startedAt: string; exerciseId?: string; lifter?: string };
  releasePartner?: string;
  connected?: boolean;
  unload?: 'confirms' | 'unconfirmed' | 'rejects';
}

interface Rig {
  state: { slots: Map<string, Record<string, unknown>> };
  events: string[];
  client: (slotId: string) => FakeClient;
}

function makeClient(slotId: string, spec: SideSpec, events: string[]): FakeClient {
  let motorState = 'unknown';
  return {
    isConnected: spec.connected ?? true,
    connectionState: 'connected',
    guidedLoadState: { phase: 'idle', countdownRemainingMs: null },
    isRowingActive: false,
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
  };
}

function makeRig(sides: Record<string, SideSpec>): Rig {
  const events: string[] = [];
  const slots = new Map<string, Record<string, unknown>>();
  for (const [slotId, spec] of Object.entries(sides)) {
    const set =
      spec.setStartedAt === undefined
        ? undefined
        : { setId: `set-${slotId}`, startedAt: spec.setStartedAt, status: 'active' };
    slots.set(slotId, {
      slotId,
      client: makeClient(slotId, spec, events),
      live: {
        set,
        session: spec.session,
        snapshotSet: () => set,
        snapshotDevice: () => ({ connected: true }),
      },
      modeRevertGuard: {},
      ...(spec.releasePartner === undefined
        ? {}
        : {
            motorRelease: {
              status: 'pending',
              setId: `set-${slotId}`,
              requestedAt: 0,
              partner: { slotId: spec.releasePartner, setId: `set-${spec.releasePartner}` },
            },
          }),
    });
  }
  const client = (slotId: string): FakeClient => slots.get(slotId)!.client as FakeClient;
  return { state: { slots }, events, client };
}

const PAIRED: Record<string, SideSpec> = {
  left: { setStartedAt: T0 },
  right: { setStartedAt: '2026-01-05T10:00:01.200Z' },
};

type Callback = (args: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;

function tools(rig: Rig): (name: string) => Callback {
  const placeholders = new Map<string, { callback: Callback; update: Mock }>();
  for (const name of ['device.unload', 'bilateral.unload']) {
    const reg = {
      callback: (async () => ({ content: [{ text: '{}' }], isError: true })) as Callback,
      update: vi.fn((updates: { callback?: Callback }) => {
        if (updates.callback) reg.callback = updates.callback;
      }),
    };
    placeholders.set(name, reg);
  }
  registerDeviceTools({ tool: vi.fn() } as never, rig.state as never, placeholders as never);
  return (name) => placeholders.get(name)!.callback;
}

async function call(rig: Rig, name: string, args: unknown): Promise<Record<string, unknown>> {
  const result = await tools(rig)(name)(args);
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

function sideVerdicts(payload: Record<string, unknown>): Array<[string, string]> {
  const sides = payload.sides as Array<{ slot: string; verdict: string }>;
  return sides.map((side) => [side.slot, side.verdict]);
}

describe('device.unload on one slot of a live pair', () => {
  it('issues both unload writes before either read-back', async () => {
    const rig = makeRig(PAIRED);

    const pending = tools(rig)('device.unload')({ slot: 'left' });
    const issuedBeforeFirstAwait = [...rig.events];
    await pending;

    expect(issuedBeforeFirstAwait).toEqual(['write:left', 'write:right']);
    const firstRead = rig.events.findIndex((event) => event.startsWith('read:'));
    expect(rig.events.slice(0, firstRead)).toEqual(['write:left', 'write:right']);
  });

  it('reports a confirmed verdict for each side', async () => {
    const rig = makeRig(PAIRED);

    const payload = await call(rig, 'device.unload', { slot: 'left' });

    expect(payload.ok).toBe(true);
    expect(payload.warning).toBeUndefined();
    expect(sideVerdicts(payload)).toEqual([
      ['left', 'confirmed'],
      ['right', 'confirmed'],
    ]);
    expect((payload.read_back as { verdict: string }).verdict).toBe('confirmed');
  });

  it('still unloads the named side when the partner fails to release, and says so first', async () => {
    const rig = makeRig({ ...PAIRED, right: { ...PAIRED.right, unload: 'rejects' } });

    const payload = await call(rig, 'device.unload', { slot: 'left' });

    expect(rig.client('left').unloadDevice).toHaveBeenCalledTimes(1);
    expect(payload.ok).toBe(false);
    expect(Object.keys(payload)[1]).toBe('warning');
    expect(payload.warning).toContain('right (failed)');
    expect(sideVerdicts(payload)).toEqual([
      ['right', 'failed'],
      ['left', 'confirmed'],
    ]);
  });

  it('puts an unconfirmed partner ahead of the confirmed named side', async () => {
    const rig = makeRig({ ...PAIRED, right: { ...PAIRED.right, unload: 'unconfirmed' } });

    const payload = await call(rig, 'device.unload', { slot: 'left' });

    expect(sideVerdicts(payload)).toEqual([
      ['right', 'unconfirmed'],
      ['left', 'confirmed'],
    ]);
  });

  it('unloads the partner even when the named side rejects', async () => {
    const rig = makeRig({ ...PAIRED, left: { ...PAIRED.left, unload: 'rejects' } });

    const payload = await call(rig, 'device.unload', { slot: 'left' });

    expect(rig.client('right').unloadDevice).toHaveBeenCalledTimes(1);
    expect(sideVerdicts(payload)).toEqual([
      ['left', 'failed'],
      ['right', 'confirmed'],
    ]);
  });

  it('reports an offline partner without holding up the named side', async () => {
    const rig = makeRig({ ...PAIRED, right: { ...PAIRED.right, connected: false } });

    const payload = await call(rig, 'device.unload', { slot: 'left' });

    expect(rig.client('left').unloadDevice).toHaveBeenCalledTimes(1);
    expect(rig.client('right').unloadDevice).not.toHaveBeenCalled();
    expect(sideVerdicts(payload)).toEqual([
      ['right', 'offline'],
      ['left', 'confirmed'],
    ]);
  });

  it('clears a pending between-sets release on both sides', async () => {
    const rig = makeRig({ left: { releasePartner: 'right' }, right: { releasePartner: 'left' } });

    await call(rig, 'device.unload', { slot: 'left' });

    expect(rig.state.slots.get('left')!.motorRelease).toBeUndefined();
    expect(rig.state.slots.get('right')!.motorRelease).toBeUndefined();
    expect(rig.client('right').unloadDevice).toHaveBeenCalledTimes(1);
  });
});

const CURL = 'cable-curl';
const APART = '2026-01-05T10:00:40.000Z';

/** Two sets that began 40 s apart, each in an open session on `exerciseId`. */
function setsApart(exerciseId: string, left?: string, right?: string): Rig {
  const session = (lifter: string | undefined): SideSpec['session'] => ({
    sessionId: 'session-1',
    startedAt: new Date().toISOString(),
    exerciseId,
    ...(lifter === undefined ? {} : { lifter }),
  });
  return makeRig({
    left: { setStartedAt: T0, session: session(left) },
    right: { setStartedAt: APART, session: session(right) },
  });
}

describe('two sets that began well apart (VW-1326)', () => {
  const rightUnloads = (rig: Rig): number => rig.client('right').unloadDevice.mock.calls.length;

  it.each([
    ['a catalog bar lift', setsApart('vts-bench-press')],
    ['a catalog bar lift with two names', setsApart('vts-bench-press', 'Sam', 'Jordan')],
    ['a lift nobody described', setsApart(CURL)],
    ['a lift with a name on one unit only', setsApart(CURL, 'Sam')],
    ['a lift with the same name on both', setsApart(CURL, 'Sam', 'Sam')],
  ])('release both units on %s, and say so', async (_, rig) => {
    const payload = await call(rig, 'device.unload', { slot: 'left' });

    expect(rightUnloads(rig)).toBe(1);
    expect(payload).toMatchObject({ ok: true, message: 'Released both units.' });
  });

  it.each([
    ['says the units are apart', 'apart', 0],
    ['says the units share a bar', 'bar', 1],
    ['is still being read', undefined, 1],
  ] as const)('when the setup card %s', async (_, join, unloads) => {
    const rig = setsApart(CURL);
    Object.assign(rig.state, { liftJoins: new Map([[CURL, { join }]]) });

    await call(rig, 'device.unload', { slot: 'left' });

    expect(rightUnloads(rig)).toBe(unloads);
  });

  it('release one unit when each was given its own name in this workout', async () => {
    const rig = setsApart(CURL, 'Sam', 'Jordan');

    const payload = await call(rig, 'device.unload', { slot: 'left' });

    expect(rightUnloads(rig)).toBe(0);
    expect(Object.keys(payload).sort()).toEqual(['ok', 'read_back']);
  });

  it('release both when one of the names is from a workout nobody ended', async () => {
    const rig = setsApart(CURL, 'Sam', 'Jordan');
    const right = rig.state.slots.get('right')!;
    const session = { sessionId: 'old', startedAt: T0, exerciseId: CURL, lifter: 'Jordan' };
    right.live = { ...(right.live as object), set: undefined, session };

    await call(rig, 'device.unload', { slot: 'left' });

    expect(rightUnloads(rig)).toBe(1);
  });

  it('say the second unit may be loaded when it does not confirm', async () => {
    const rig = setsApart(CURL);
    rig.client('right').unloadDevice.mockResolvedValue(undefined);

    const payload = await call(rig, 'device.unload', { slot: 'left' });

    expect(payload).not.toHaveProperty('message');
    expect(payload.warning).toMatch(/right \(unconfirmed\).*may be loaded/s);
  });
});

describe('a unit with no other unit beside it', () => {
  it('returns the single-slot shape, and ignores a slot no unit has used', async () => {
    const rig = makeRig({ left: { setStartedAt: T0 }, primary: { connected: false } });

    const payload = await call(rig, 'device.unload', { slot: 'left' });

    expect(rig.client('primary').unloadDevice).not.toHaveBeenCalled();
    expect(Object.keys(payload).sort()).toEqual(['ok', 'read_back']);
  });
});

describe('startBarUnload on a pair', () => {
  it('writes the partner in the same tick and resolves with the named side alone', async () => {
    const rig = makeRig(PAIRED);

    const release = startBarUnload(rig.state as never, 'right').named;
    const issued = [...rig.events];

    expect(issued).toEqual(['write:right', 'write:left']);
    await expect(release).resolves.toBe('confirmed');
  });
});

describe('bilateral.unload', () => {
  it('writes every bound slot before any read-back and reports each', async () => {
    const rig = makeRig({ left: {}, right: { unload: 'unconfirmed' } });

    const pending = tools(rig)('bilateral.unload')({});
    const issuedBeforeFirstAwait = [...rig.events];
    const payload = JSON.parse((await pending).content[0].text) as Record<string, unknown>;

    expect(issuedBeforeFirstAwait).toEqual(['write:left', 'write:right']);
    expect(sideVerdicts(payload)).toEqual([
      ['right', 'unconfirmed'],
      ['left', 'confirmed'],
    ]);
    expect(payload.warning).toContain('right (unconfirmed)');
  });

  it('refuses an unknown slot before writing anything', async () => {
    const rig = makeRig({ left: {} });

    const result = await tools(rig)('bilateral.unload')({ slots: ['left', 'middle'] });

    expect(result.isError).toBe(true);
    expect(rig.client('left').unloadDevice).not.toHaveBeenCalled();
  });
});

// VW-1217, VW-1222: the unload is waiting on one unit when that unit leaves its slot.
describe('a unit that leaves its slot during the unload', () => {
  type Leave = (rig: Rig) => FakeClient | undefined;
  const removed: Leave = (rig) => {
    removeSlot(rig.state as never, 'right');
    return undefined;
  };
  const replaced: Leave = (rig) => {
    const slot = rig.state.slots.get('right')!;
    const other = Object.assign(makeClient('other', {}, rig.events), {
      connectedDeviceId: 'unit-other',
    });
    handOverLoadMark(rig.state as never, slot as never, other as never);
    slot.client = other;
    return other;
  };
  const LEAVES: Array<[string, Leave]> = [
    ['removed', removed],
    ['replaced', replaced],
  ];

  /** Call the tool, take the right unit away while its unload is on the wire, then let both end. */
  async function unloadWhileRightLeaves(
    tool: 'bilateral.unload' | 'device.unload',
    leave: Leave,
    { flowMayRun, named = 'left' }: { flowMayRun: boolean; named?: 'left' | 'right' },
  ) {
    const rig = makeRig(PAIRED);
    for (const [slotId, slot] of rig.state.slots) {
      Object.assign(slot.client as object, { connectedDeviceId: `unit-${slotId}` });
    }
    const right = rig.client('right');
    if (flowMayRun) {
      rig.state.slots.get('right')!.loadUncertainty = {
        reason: 'guided_load_exit_failed',
        since: 0,
        motorStateAtTimeout: 'unknown',
        flowMayRun: true,
      };
    }
    let drop = (): void => undefined;
    right.unloadDevice.mockImplementation(
      () => new Promise((_, reject) => (drop = () => reject(new Error('the link dropped')))),
    );
    right.exitGuidedLoad.mockRejectedValue(new Error('the link dropped'));

    const pending = call(rig, tool, tool === 'device.unload' ? { slot: named } : {});
    await Promise.resolve();
    right.isConnected = false;
    const other = leave(rig);
    drop();
    return { rig, other, payload: await pending };
  }

  describe.each(['bilateral.unload', 'device.unload'] as const)('%s', (tool) => {
    it.each(LEAVES)('still reports both sides when one is %s', async (_, leave) => {
      const { payload, other } = await unloadWhileRightLeaves(tool, leave, { flowMayRun: false });

      expect(payload.ok).toBe(false);
      expect(payload.sides).toMatchObject([
        { slot: 'right', verdict: 'failed', observed_load_state: 'unknown' },
        { slot: 'left', verdict: 'confirmed', observed_load_state: 'unloaded' },
      ]);
      expect(payload.warning).toContain('Not confirmed released: right (failed)');
      expect(payload.warning).toContain(
        'The unit on right is no longer connected here, so bilateral.unload cannot reach it. ' +
          "Release it with the unit's own controls.",
      );
      expect(payload.warning).not.toContain('May still engage');
      if (other !== undefined) expect(other.unloadDevice).not.toHaveBeenCalled();
    });

    it.each(LEAVES)('says the unit that was %s may still engage', async (_, leave) => {
      const { payload } = await unloadWhileRightLeaves(tool, leave, { flowMayRun: true });

      expect(payload.warning).toContain('May still engage: right.');
      const [side] = payload.sides as Array<{ slot: string; note: string }>;
      expect(side).toMatchObject({ slot: 'right', observed_load_state: 'unknown' });
      expect(side.note).toContain('may still engage');
    });
  });

  // VW-1227: the slot the call named can be the one that goes.
  it.each(LEAVES)('device.unload reports both sides when its own slot is %s', async (_, leave) => {
    const { payload } = await unloadWhileRightLeaves('device.unload', leave, {
      flowMayRun: false,
      named: 'right',
    });

    expect(payload.sides).toMatchObject([
      { slot: 'right', verdict: 'failed', observed_load_state: 'unknown' },
      { slot: 'left', verdict: 'confirmed', observed_load_state: 'unloaded' },
    ]);
  });

  it('names both units when both have left', async () => {
    const rig = makeRig({ left: { unload: 'rejects' }, right: { unload: 'rejects' } });
    const pending = call(rig, 'bilateral.unload', {});
    rig.state.slots.clear();
    expect((await pending).warning).toContain(
      'The units on left and right are no longer connected here, so bilateral.unload cannot ' +
        "reach them. Release them with the units' own controls.",
    );
  });

  it('does not report the new unit on the slot as the one that left', async () => {
    const { rig, payload } = await unloadWhileRightLeaves(
      'bilateral.unload',
      (r) => {
        const other = replaced(r)!;
        r.state.slots.get('right')!.loadUncertainty = {
          reason: 'guided_load_exit_failed',
          since: 0,
          motorStateAtTimeout: 'unknown',
          flowMayRun: true,
        };
        return other;
      },
      { flowMayRun: false },
    );

    expect(rig.state.slots.get('right')!.loadUncertainty).toBeDefined();
    expect(payload.warning).not.toContain('May still engage');
  });
});

describe('the voice stop stays single-sided', () => {
  it('unloads only the slot it names: its own sweep already covers every connected slot', async () => {
    const rig = makeRig(PAIRED);

    await makeVoiceSafety(rig.state as never).unload('left');

    expect(rig.client('right').unloadDevice).not.toHaveBeenCalled();
  });
});

// VW-1012: each side of a paired unload settles its own disconnect
// uncertainty, and only on its own confirmed release.
describe('a paired unload and an uncertain load after a link drop', () => {
  async function unloadPairFromLeft(sides: Record<string, SideSpec>): Promise<Rig> {
    const rig = makeRig(sides);
    for (const slot of rig.state.slots.values()) noteSlotDisconnect(slot as never, true);
    const bar = startBarUnload(rig.state as never, 'left');
    await Promise.allSettled([bar.named, bar.partners]);
    return rig;
  }

  const uncertainty = (rig: Rig, slotId: string): unknown =>
    rig.state.slots.get(slotId)!.loadUncertainty;

  it('clears only the side whose release the device confirmed', async () => {
    const rig = await unloadPairFromLeft({
      left: { ...PAIRED.left },
      right: { ...PAIRED.right, unload: 'unconfirmed' },
    });

    expect(uncertainty(rig, 'left')).toBeUndefined();
    expect(uncertainty(rig, 'right')).toMatchObject({ reason: 'disconnect' });
  });

  it('leaves the named side standing when its own write fails, while the partner clears', async () => {
    const rig = await unloadPairFromLeft({
      left: { ...PAIRED.left, unload: 'rejects' },
      right: { ...PAIRED.right },
    });

    expect(uncertainty(rig, 'left')).toMatchObject({ reason: 'disconnect' });
    expect(uncertainty(rig, 'right')).toBeUndefined();
  });

  it('leaves an offline partner standing: no write reached it', async () => {
    const rig = await unloadPairFromLeft({
      left: { ...PAIRED.left },
      right: { ...PAIRED.right, connected: false },
    });

    expect(uncertainty(rig, 'left')).toBeUndefined();
    expect(uncertainty(rig, 'right')).toMatchObject({ reason: 'disconnect' });
  });
});
