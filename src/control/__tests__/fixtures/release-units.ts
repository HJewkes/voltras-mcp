// Synthetic units for the "Release load" tests (VW-848): each records its release write, and
// answers when the test says so. No adapter and no protocol: only the fields the release reads.
// `connectSlowUnit` is the exception: the SDK's client on its mock device.

import { vi, type MockInstance } from 'vitest';
import type { VoltraClient } from '@voltras/node-sdk';

import type { ServerState } from '../../../state/server-state.js';
import { createSlot } from '../../../state/slot-manager.js';

type Write = (data: Uint8Array) => Promise<void>;
type MotorState = VoltraClient['motorState'];
export type Answer = 'confirms' | 'stays_silent' | 'fails';

export interface Unit {
  /** Let a held release write settle. */
  answer(outcome?: Answer): void;
}

export interface UnitSpec {
  connected?: boolean;
  motorState?: MotorState;
  /** Hold the write open until `answer` is called. By default it confirms at once. */
  held?: boolean;
}

/** Moves the client's second ask, 2 s after the write, past the deadline on the answer. */
const SLOW_WRITE_MS = 800;

/** Add a unit on `slotId`. Its release write is recorded in `log` as `write:<slotId>`. */
export function addUnit(
  state: ServerState,
  slotId: string,
  log: string[],
  { connected = true, motorState = 'engaged', held = false }: UnitSpec = {},
): Unit {
  let settle: (outcome: Answer) => void = () => undefined;
  const answered = new Promise<Answer>((resolve) => {
    settle = resolve;
  });
  if (!held) settle('confirms');
  const client = {
    isConnected: connected,
    connectionState: connected ? 'connected' : 'disconnected',
    isRecording: false,
    isRowingActive: false,
    guidedLoadState: { phase: 'idle' },
    motorState,
    settings: {},
    unloadDevice: async () => {
      log.push(`write:${slotId}`);
      const outcome = await answered;
      if (outcome === 'fails') throw new Error('synthetic write failure');
      client.motorState = outcome === 'confirms' ? 'unloaded' : 'unknown';
      log.push(`answer:${slotId}`);
    },
  };
  const slot = createSlot(state, slotId, new Proxy(client, STUB) as unknown as VoltraClient);
  // A connected unit's slot is seeded; nothing else in these tests reads the client.
  slot.client = client as unknown as VoltraClient;
  return { answer: (outcome = 'confirms') => settle(outcome) };
}

/** Lets the event bridge subscribe to anything: every unknown member is an inert function. */
const STUB: ProxyHandler<object> = {
  get: (target, key) =>
    key in target ? (Reflect.get(target, key) as unknown) : () => () => undefined,
};

/** Mark a slot as one whose link dropped while its cable may have been loaded. */
export function dropWhileLoaded(state: ServerState, slotId: string): void {
  state.slots.get(slotId)!.loadUncertainty = {
    reason: 'disconnect',
    since: 0,
    motorStateAtTimeout: 'unknown',
  };
}

/**
 * The SDK's own client and mock device on `slotId`. The device takes the release write slowly
 * and never reports a release, so the client's second ask goes out after the answer.
 */
export async function connectSlowUnit(
  state: ServerState,
  slotId: string,
): Promise<{ write: MockInstance<Write> }> {
  const [device] = await state.manager.scan();
  const client = await state.manager.connect(device);
  createSlot(state, slotId, client);
  const { adapter } = client as unknown as { adapter: { write: Write } };
  const send = adapter.write.bind(adapter);
  const write = vi.spyOn(adapter, 'write').mockImplementationOnce(async (data) => {
    await new Promise((resolve) => setTimeout(resolve, SLOW_WRITE_MS));
    return send(data);
  });
  return { write };
}
