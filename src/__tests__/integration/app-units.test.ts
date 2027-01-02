// The app's own unit parts (`app/runtime/`) on the real engine (VW-1301): its lease, its slots, its
// connect command and its store, with synthetic units. The app's own tests use made-up parts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Leaving } from '../../../app/runtime/leaving.js';
import { Units } from '../../../app/runtime/units.js';
import {
  setUpConnectBench,
  type ConnectBench,
} from '../../control/__tests__/fixtures/connect-bench.js';
import { log } from '../../logger.js';
import { recordLoads } from '../../state/load-record.js';
import { noteSlotDisconnect } from '../../state/load-state.js';
import { setAsideUnit } from '../../state/set-aside.js';
import { swapSlots } from '../../state/slot-manager.js';
import { finalizeSet } from '../../tools/set-tools.js';

type Side = 'left' | 'right';
let bench: ConnectBench;
let units: Units;
let saved: string | undefined;
const stops: (() => void)[] = [];

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  saved = undefined;
  bench = await setUpConnectBench();
  const { state } = bench;
  units = new Units({
    slots: () => state.slots.values(),
    sides: state.slotBindings,
    loadRecords: () => state.loadMemory?.records.values() ?? [],
    connect: (onlySide) => bench.tap('connect', onlySide === undefined ? {} : { onlySide }),
    lease: state.lease,
    swapSlots: () => swapSlots(state),
    keepSet,
    setAside: {
      ids: () => state.setAsideUnits ?? [],
      add: (deviceId) => setAsideUnit(state, deviceId),
    },
    saved: { read: () => saved, write: (text) => void (saved = text) },
  });
  stops.push(units.start());
});

afterEach(async () => {
  stops.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
  await bench.close();
});

const keepSet = (slotId: string) =>
  finalizeSet(bench.state, slotId, { cause: 'tool', disengageMotor: false });
const unit = (id: string) => units.current().units.find(({ deviceId }) => deviceId === id);
const client = (id: string) =>
  bench.clients.get(id)! as unknown as {
    isConnected: boolean;
    connectedDeviceId: string | null;
    motorState: string;
  };

async function connectBoth(): Promise<void> {
  bench.turnOn('a', 'b');
  bench.save({ a: 'left', b: 'right' });
  await units.connect();
  client('a').motorState = client('b').motorState = 'unloaded';
}

function drop(id: string, side: Side): void {
  Object.assign(client(id), { isConnected: false, connectedDeviceId: null, motorState: 'unknown' });
  noteSlotDisconnect(bench.state.slots.get(side)!, true);
}

async function openSet(side: Side): Promise<void> {
  const { live } = bench.state.slots.get(side)!;
  const startedAt = new Date().toISOString();
  const session = { id: `session-${side}`, kind: 'training' as const, startedAt };
  await bench.state.store.putSession(session);
  const open = {
    setId: `set-${side}`,
    sessionId: session.id,
    startedAt,
    reps: [],
    status: 'active',
  };
  live.startSet(open as never);
}

describe('the units of the app on the real engine', () => {
  it('connects each saved unit on its own side', async () => {
    await connectBoth();
    expect(units.current().answer).toMatchObject({ outcome: 'ok' });
    expect(units.current().units).toMatchObject([
      { deviceId: 'a', side: 'left', slotId: 'left', link: 'connected' },
      { deviceId: 'b', side: 'right', slotId: 'right', link: 'connected' },
    ]);
  });

  it('asks which side an unknown unit is, and saves the answer', async () => {
    bench.turnOn('new');
    await units.connect();
    expect(units.current().question).toMatchObject({ unknownUnits: 1 });
    expect(bench.manager.connect).not.toHaveBeenCalled();
    await units.connect('right');
    expect(unit('new')).toMatchObject({ side: 'right', link: 'connected' });
    expect(units.current().question).toBeNull();
  });

  it('swaps the sides and saves that, but not while a unit may be loaded', async () => {
    await connectBoth();
    client('b').motorState = 'engaged';
    expect(await units.swapSides()).toEqual({ outcome: 'refused', error: 'engaged' });
    client('b').motorState = 'unloaded';
    expect(await units.swapSides()).toEqual({ outcome: 'ok' });
    expect(bench.units()).toEqual({ left: 'b', right: 'a' });
    expect(bench.state.slotBindings.get('a')?.physicalSide).toBe('right');
  });

  it('goes on without a unit that dropped with a set open, until it is connected again', async () => {
    await connectBoth();
    await openSet('left');
    drop('a', 'left');
    const refusal = () => bench.state.lease.borrow(() => Promise.resolve('ran'));
    expect(await refusal()).toEqual({ ok: false, reason: 'engaged' });

    expect(await units.goOnWithout('a')).toEqual({ outcome: 'ok', openSet: 'saved' });
    expect(await refusal()).toEqual({ ok: true, value: 'ran' });
    expect(await bench.state.store.getSet('set-left')).not.toBeNull();
    expect(unit('a')).toMatchObject({ link: 'lost', load: 'unknown', isSetAside: true });
    expect(saved).toBe('["a"]');

    await units.connect();
    expect(unit('a')).toMatchObject({ link: 'connected', load: 'unknown', isSetAside: false });
    expect(saved).toBe('[]');
    expect(await refusal()).toEqual({ ok: false, reason: 'engaged' });
  });
});

describe('leaving the app on the real engine', () => {
  it('ends the loan, keeps the set, and lends again once the unit has answered', async () => {
    await connectBoth();
    await openSet('left');
    const { state } = bench;
    for (const id of ['a', 'b']) answerWhenAsked(id);
    let isInFront = true;
    let tell: (isInFront: boolean) => void = () => undefined;
    const leaving = new Leaving({
      app: {
        isInFront: () => isInFront,
        onChange: (listener) => {
          tell = listener;
          return () => undefined;
        },
      },
      lease: state.lease,
      units: () => state.slots.values(),
      keepSet,
      recordLoads: () => recordLoads(state, true),
      runningConnect: units.runningConnect,
    });
    stops.push(leaving.start());
    bench.calls.length = 0;
    const running = state.lease.borrow(() => new Promise(() => undefined));
    running.catch(() => undefined);

    tell((isInFront = false));
    await vi.waitFor(() => expect(leaving.current()?.sets[0]?.status).toBe('saved'));
    expect(state.slots.get('left')!.live.set).toBeUndefined();
    expect(await state.lease.borrow(() => Promise.resolve('ran'))).toMatchObject({ ok: false });
    expect(bench.calls).toEqual([]);

    tell((isInFront = true));
    await vi.waitFor(() => expect(leaving.current()?.areCommandsHeld).toBe(false));
    expect(leaving.current()?.units.map(({ load }) => load)).toEqual(['unloaded', 'unloaded']);
    expect(await state.lease.borrow(() => Promise.resolve('ran'))).toMatchObject({ ok: true });
  });
});

/** As the SDK: the report comes to the listeners by itself, after the question went out. */
function answerWhenAsked(id: string): void {
  const listeners = new Set<(report: object) => void>();
  Object.assign(client(id), {
    onSettingsUpdate: (listener: (report: object) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refreshDeviceState: () => {
      setTimeout(() => listeners.forEach((listener) => listener({ motorState: 'released' })), 1);
      return Promise.resolve();
    },
  });
}
