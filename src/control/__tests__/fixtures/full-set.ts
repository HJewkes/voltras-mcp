// One whole set on both units, for the test that a command leaves nothing behind (VW-1301): the
// lifter's own reps open it, a rep that stalls is released, and the units close it. Synthetic
// numbers. It runs on the real event bridge, as frames from a unit do.

import { vi } from 'vitest';

import type { ClientConnection } from '../../../client-connection.js';
import { wireBridgeForSlot } from '../../../state/event-bridge.js';
import type { ServerState, SlotState } from '../../../state/server-state.js';
import { FRAME_MS, SEVENTY_PCT_M, Trace } from '../../../state/__tests__/fixtures/stall-traces.js';

export const LIFT = 'vts-bench-press';
const STALL_MS = 8000;
const STALE_MS = 3_600_000;
const EVENTS = ['StateDump', 'SetSummary', 'InProgress', 'PerRep', 'Summary', 'Frame', 'RawFrame'];
const LISTENERS = [...EVENTS, 'ConnectionStateChange', 'GuidedLoadState', 'SettingsUpdate'];
const READ = /^(get|list|find|count|describe)/;

type Fire = (event: string, payload: unknown) => void;

/** Let the event bridge hear these units. Call it before a command, as a real connect is. */
export function hearUnits(state: ServerState): ReadonlyMap<string, Fire> {
  const connected = [...state.slots.values()].filter(({ client }) => client.isConnected);
  return new Map(connected.map((slot) => [slot.slotId, hearUnit(state, slot)]));
}

function hearUnit(state: ServerState, slot: SlotState): Fire {
  const heard = new Map<string, (payload: unknown) => void>();
  const client = slot.client as unknown as Record<string, unknown>;
  for (const event of LISTENERS) {
    client[`on${event}`] ??= (listener: (payload: unknown) => void) => {
      heard.set(event, listener);
      return () => undefined;
    };
  }
  slot.unwireBridge?.();
  slot.unwireBridge = wireBridgeForSlot(state, slot);
  return (event, payload) => heard.get(event)?.(payload);
}

/**
 * What the set did, as lists in order: one for each unit, with its writes and events, and one for
 * the store. The two units close side by side, so the order between the lists says nothing.
 */
export async function runFullSet(
  state: ServerState,
  coach: ClientConnection,
  units: ReadonlyMap<string, Fire>,
): Promise<Record<string, string[]>> {
  for (const slotId of units.keys()) await openLift(state, coach, slotId);
  const log: string[] = [];
  watch(state, log);
  for (const slotId of units.keys()) {
    Object.assign(state.slots.get(slotId)!.client, { motorState: 'engaged' });
  }
  await lift(units);
  closeSets(state, units);
  await vi.advanceTimersByTimeAsync(3000);
  for (const slotId of units.keys()) {
    const { live, client } = state.slots.get(slotId)!;
    const set = live.set === undefined ? 'no set' : 'a set';
    log.push(`${slotId} has ${set} open, and its motor is ${client.motorState}`);
  }
  return listsOf(log);
}

function listsOf(log: readonly string[]): Record<string, string[]> {
  const lists: Record<string, string[]> = {};
  for (const line of log) {
    const [who] = line.split(' ', 1);
    (lists[who] ??= []).push(line.slice(who.length + 1));
  }
  return lists;
}

/** The coach goes on with what the command left, and through the guard of its own tools. */
async function openLift(state: ServerState, coach: ClientConnection, slot: string): Promise<void> {
  const { live } = state.slots.get(slot)!;
  const openedAt = live.session?.startedAt;
  const isFresh = openedAt !== undefined && Date.now() - Date.parse(openedAt) < STALE_MS;
  if (openedAt !== undefined && !isFresh) await coachCalls(coach, 'session.end', { slot });
  const tool = isFresh ? 'session.set_exercise' : 'session.start';
  await coachCalls(coach, tool, { slot, exerciseId: LIFT });
  live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'Weight Training' });
}

async function coachCalls(coach: ClientConnection, name: string, args: object): Promise<void> {
  const handler = coach.placeholders.get(name)!.handler as unknown as (
    args: object,
    extra: object,
  ) => Promise<{ isError?: boolean; content: [{ text: string }] }>;
  const answer = handler(args, {});
  await vi.advanceTimersByTimeAsync(1000);
  const { isError, content } = await answer;
  if (isError === true) throw new Error(`${name}: ${content[0].text}`);
}

function watch(state: ServerState, log: string[]): void {
  state.store = tell(state.store, (method, [row]) => {
    if (READ.test(method)) return;
    const { reps } = (row ?? {}) as { reps?: unknown[] };
    log.push(`store ${method}${reps === undefined ? '' : `, ${String(reps.length)} reps`}`);
  });
  for (const slot of state.slots.values()) {
    slot.client = tell(slot.client, (method) => {
      if (!/^on[A-Z]/.test(method)) log.push(`${slot.slotId} ${method}`);
    });
  }
  const channelOf = (slotId: string): ServerState['channels'] => ({
    publish: ({ meta }) => void log.push(`${slotId} event ${meta.event_type}`),
    forSlot: channelOf,
  });
  state.channels = channelOf('no unit');
  for (const slot of state.slots.values()) rewire(state, slot);
}

/** The bridge keeps the channels it was wired with, and the frames still come from `units`. */
function rewire(state: ServerState, slot: SlotState): void {
  slot.unwireBridge?.();
  slot.unwireBridge = wireBridgeForSlot(state, slot);
}

function tell<T extends object>(target: T, hear: (method: string, args: unknown[]) => void): T {
  return new Proxy(target, {
    get: (from, key) => {
      const value: unknown = Reflect.get(from, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        hear(String(key), args);
        return value.apply(from, args) as unknown;
      };
    },
  });
}

/** Three reps, and a fourth that stops short of the top. */
async function lift(units: ReadonlyMap<string, Fire>): Promise<void> {
  const trace = new Trace().rep().rep().rep().move(SEVENTY_PCT_M, 1000).hold(STALL_MS);
  let phase = 1;
  for (const [sequence, { sample }] of trace.frames.entries()) {
    if (sample.velocityMps !== 0) phase = sample.velocityMps > 0 ? 1 : 3;
    const frame = {
      sequence,
      timestamp: Date.now(),
      phase,
      position: sample.positionM * 1000,
      velocity: Math.abs(sample.velocityMps) * 1000,
      force: sample.forceLbs * 10,
    };
    for (const fire of units.values()) fire('Frame', frame);
    await vi.advanceTimersByTimeAsync(FRAME_MS);
  }
}

function closeSets(state: ServerState, units: ReadonlyMap<string, Fire>): void {
  for (const [slotId, fire] of units) {
    const repCount = state.slots.get(slotId)!.live.set?.reps.length ?? 0;
    const load = { targetWeightTenths: 1000, totalPullMovingTimeMs: 3000 };
    fire('SetSummary', { schemaVersion: 1, repCount, ...load, raw: new Uint8Array() });
  }
}
