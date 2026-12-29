// VW-1188: on the single-unit paths, a guided-load exit that failed must leave
// the slot reading `unknown`, and must never pass for a failed or a confirmed
// unload. Synthetic slots and clients.

import { beforeEach, describe, expect, it, vi } from 'vitest';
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
const { surrenderDevice } = await import('../device-surrender.js');
const { unloadSingleSlot } = await import('../../state/device-exit.js');
const { markGuidedLoadExitFailed, markGuidedLoadTimeout, readSlotLoadState } =
  await import('../../state/load-state.js');

type Slot = Parameters<typeof readSlotLoadState>[0];
type Payload = Record<string, unknown> & { message?: string; warning?: string };

/** What the next writes do; `drops` also takes the link down, as the SDK does on a failed write. */
let unload: 'confirms' | 'rejects' | 'drops';
let exit: 'sends' | 'rejects' | 'drops';
let writes: string[];
let client: {
  isConnected: boolean;
  guidedLoadState: { phase: string };
  isRowingActive: boolean;
  motorState: string;
  unloadDevice: Mock<() => Promise<void>>;
  exitGuidedLoad: Mock<() => Promise<void>>;
};
let slot: Slot & { live: Record<string, unknown> };
let state: { slots: Map<string, unknown> };

function write(name: string, how: string): void {
  writes.push(name);
  if (how === 'drops') client.isConnected = false;
  if (how === 'rejects' || how === 'drops') throw new Error(`${name} failed`);
}

beforeEach(() => {
  unload = 'confirms';
  exit = 'rejects';
  writes = [];
  client = {
    isConnected: true,
    guidedLoadState: { phase: 'countdown' },
    isRowingActive: false,
    motorState: 'unloaded',
    unloadDevice: vi.fn(async () => {
      client.motorState = 'unknown';
      write('unload', unload);
      client.motorState = 'unloaded';
    }),
    exitGuidedLoad: vi.fn(async () => {
      write('exit', exit);
      client.guidedLoadState.phase = 'exited';
    }),
  };
  const live = { set: undefined, session: undefined, snapshotSet: () => undefined };
  slot = { slotId: 'primary', client, live, modeRevertGuard: {} } as never;
  state = { slots: new Map([['primary', slot]]) };
});

async function call(name: string): Promise<{ isError: boolean; payload: Payload }> {
  type Callback = (args: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }>;
  const reg = {
    callback: undefined as unknown as Callback,
    update: (updates: { callback?: Callback }) => {
      if (updates.callback) reg.callback = updates.callback;
    },
  };
  registerDeviceTools({ tool: vi.fn() } as never, state as never, new Map([[name, reg]]) as never);
  const result = await reg.callback({});
  return {
    isError: result.isError === true,
    payload: JSON.parse(result.content[0].text) as Payload,
  };
}

describe('unloading one unit when the guided-load exit fails', () => {
  it.each(['rejects', 'drops'] as const)(
    'reads unconfirmed and marks the slot when the exit %s',
    async (how) => {
      exit = how;

      await expect(unloadSingleSlot(state as never, 'primary')).resolves.toBe('unconfirmed');

      expect(writes).toEqual(['unload', 'exit']);
      expect(readSlotLoadState(slot)).toBe('unknown');
    },
  );

  it('still tries the exit when the unload write fails, and rejects with the unload error', async () => {
    unload = 'rejects';
    exit = 'sends';

    await expect(unloadSingleSlot(state as never, 'primary')).rejects.toThrow('unload failed');

    expect(writes).toEqual(['unload', 'exit']);
    expect(client.guidedLoadState.phase).toBe('exited');
  });

  it('leaves an offline unit reading unknown when a failed unload write took the link down', async () => {
    unload = 'drops';

    await expect(unloadSingleSlot(state as never, 'primary')).rejects.toThrow('unload failed');

    expect(client.isConnected).toBe(false);
    expect(readSlotLoadState(slot)).toBe('unknown');
  });

  it('does not turn a failed scaffold clean-up into a failed unload', async () => {
    exit = 'sends';
    slot.live.session = { autoCreatedBy: 'guided_load' };
    slot.live.endSession = () => {
      throw new Error('clean-up failed');
    };

    await expect(unloadSingleSlot(state as never, 'primary')).resolves.toBe('confirmed');
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });

  it('device.unload says the unit may still engage, not that the release went unreported', async () => {
    markGuidedLoadExitFailed(slot);
    client.guidedLoadState.phase = 'idle';

    const { payload } = await call('device.unload');

    expect(payload.read_back).toMatchObject({
      verdict: 'unconfirmed',
      observed_load_state: 'unknown',
      unconfirmed_reason: expect.stringContaining('may still engage') as unknown,
    });
  });

  it('bilateral.unload reports the side as unconfirmed with the hands-off warning', async () => {
    const { payload } = await call('bilateral.unload');

    expect(payload.ok).toBe(false);
    expect(payload.warning).toContain('May still engage: primary.');
    expect(payload.warning).toContain('hands off the bar once it is racked');
    const [side] = payload.sides as { verdict: string; note: string }[];
    expect(side.verdict).toBe('unconfirmed');
    expect(side.note).toContain('may still engage');
    expect(side.note).not.toContain('could not be sent');
    expect(side.note).not.toContain('did not report');
  });

  it('a lease surrender does not count the unit as released', async () => {
    const result = await surrenderDevice(state as never);

    expect(result.anyUnloadFailed).toBe(true);
    expect(result.slots[0]).toMatchObject({
      unloaded: false,
      error: expect.stringContaining('may still engage') as unknown,
    });
  });
});

// VW-1196: the errors on this path carry the same advice as the replies.
describe('errors after a failed guided-load exit', () => {
  it('device.unload says hands off when the phase is still active', async () => {
    client.guidedLoadState.phase = 'countdown';

    const { isError, payload } = await call('device.unload');

    expect(isError).toBe(true);
    expect(payload.code).toBe('UNLOAD_UNCONFIRMED');
    expect(payload.message).toMatch(/may still engage.*hands off.*own controls/s);
  });

  it('a surrender says it may still engage when the unload and the exit both fail', async () => {
    unload = 'rejects';

    const { slots } = await surrenderDevice(state as never);

    expect(slots[0].unloaded).toBe(false);
    expect(slots[0].error).toMatch(/failed to unload.*may still engage.*hands off/s);
  });
});

describe('device.exit_guided_load when the exit fails', () => {
  it.each(['active', 'timeout'])('marks the slot from phase %s', async (phase) => {
    client.guidedLoadState.phase = phase;
    if (phase === 'timeout') markGuidedLoadTimeout(slot);

    const { isError } = await call('device.exit_guided_load');

    expect(isError).toBe(true);
    client.guidedLoadState.phase = 'idle';
    client.motorState = 'unloaded';
    expect(readSlotLoadState(slot)).toBe('unknown');
  });

  it('tries the exit after a timeout even when the unload write fails', async () => {
    client.guidedLoadState.phase = 'timeout';
    unload = 'rejects';

    const { isError } = await call('device.exit_guided_load');

    expect(isError).toBe(true);
    expect(writes).toEqual(['unload', 'exit']);
  });

  it('can be retried on a marked slot after a reconnect, and then reads unloaded', async () => {
    await call('device.exit_guided_load');
    client.guidedLoadState.phase = 'idle';
    exit = 'sends';

    const { isError } = await call('device.exit_guided_load');

    expect(isError).toBe(false);
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });
});

// VW-1193: the poll window is the SDK's, not the unit's, so the unit's own flow
// can still be running after a timeout.
describe('unloading a unit whose guided load timed out', () => {
  beforeEach(() => {
    client.guidedLoadState.phase = 'timeout';
    markGuidedLoadTimeout(slot);
  });

  it('ends the flow as well as releasing the motor', async () => {
    exit = 'sends';

    await expect(unloadSingleSlot(state as never, 'primary')).resolves.toBe('confirmed');

    expect(writes).toEqual(['unload', 'exit']);
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });

  it('ends it after a reconnect, when only the mark still says it timed out', async () => {
    client.guidedLoadState.phase = 'idle';
    exit = 'sends';

    await unloadSingleSlot(state as never, 'primary');

    expect(writes).toEqual(['unload', 'exit']);
  });

  it('stays unknown when the release is confirmed but the exit fails', async () => {
    await expect(unloadSingleSlot(state as never, 'primary')).resolves.toBe('unconfirmed');

    expect(readSlotLoadState(slot)).toBe('unknown');
  });

  it('leaves a set the lifter opened afterwards alone', async () => {
    exit = 'sends';
    slot.live.set = { setId: 'later-set' };
    // The first thing closing a set does.
    const closing = vi.fn();
    Object.assign(state, { setWatchdog: { cancel: closing } });

    await unloadSingleSlot(state as never, 'primary');

    expect(writes).toContain('exit');
    expect(closing).not.toHaveBeenCalled();
  });
});
