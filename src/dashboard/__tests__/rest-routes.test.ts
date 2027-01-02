// `POST /api/rest/extend` and `/api/rest/skip` over real HTTP, on a real in-memory store
// (VW-1128). Every value is synthetic.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rep } from '@voltras/workout-analytics';

import type { ChannelEvent } from '../../state/channel-publisher.js';
import { LiveSignalHub, type LiveSignalEvent } from '../../state/live-signal.js';
import type { ActiveSet } from '../../state/live-state.js';
import { RestAdjustment } from '../../state/rest-adjustment.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { SqliteSessionStore } from '../../store/sqlite-store.js';
import {
  startDashboardServer,
  type DashboardServerHandle,
  type DashboardServerState,
} from '../server.js';
import { initialAccumulatorState, reduceSnapshot, type Snapshot } from '../spa/adapter.js';
import { mapStoreToDashboardModel } from '../spa/panels/live-view.js';
import { WRITE_TOKEN_HEADER } from '../write-guard.js';

const ENDED_AT = '2026-09-18T12:01:00.000Z';
const REP = {
  repNumber: 1,
  concentric: { samples: [], peakVelocity: 1, _totalVelocity: 1, _movementSampleCount: 1 },
  eccentric: { samples: [] },
} as unknown as Rep;

function closedSet(setId: string, reps: Rep[] = [REP]): ActiveSet {
  return {
    setId,
    sessionId: 'sess-1',
    exerciseId: 'row',
    startedAt: '2026-09-18T12:00:00.000Z',
    endedAt: ENDED_AT,
    status: 'ended',
    reps,
  };
}

const OPEN_SET: ActiveSet = {
  ...closedSet('set-open', []),
  endedAt: undefined,
  status: 'active',
};

let store: SessionStore;
let handle: DashboardServerHandle;
let nowMs: number;
let live: { completed: ActiveSet[]; open?: ActiveSet; sessionOpen: boolean };
let events: LiveSignalEvent[];
const cancelTicks = vi.fn();
const deviceCalls = vi.fn();
const toolCalls = vi.fn();
const channelCalls = vi.fn();

/** What the snapshot reads of a client to say whether the cable is loaded. None of it is a call. */
const CLIENT_STATUS = {
  isConnected: true,
  guidedLoadState: { phase: 'idle' },
  isRowingActive: false,
  motorState: 'unloaded',
};

/** A slot whose client records any other use at all, so a device call cannot pass unseen. */
function slot() {
  const client = new Proxy(CLIENT_STATUS, {
    get: (status, key) =>
      key in status ? (Reflect.get(status, key) as unknown) : (deviceCalls(key) as unknown),
  }) as never;
  return {
    client,
    live: {
      snapshotDevice: () => ({ connected: true }),
      snapshotSession: () =>
        live.sessionOpen
          ? {
              sessionId: 'sess-1',
              startedAt: '2026-09-18T12:00:00.000Z',
              exerciseId: 'row',
              setIds: [],
              status: 'active' as const,
            }
          : undefined,
      snapshotSet: () => live.open,
      snapshotCompletedSets: () =>
        live.completed.map((set) => ({ set, device: { connected: true } })),
    },
  };
}

function makeState(): DashboardServerState {
  const state = {
    slots: new Map([['primary', slot()]]),
    store,
    liveSignals: new LiveSignalHub(),
    restAdjustment: new RestAdjustment(() => nowMs),
    restTimers: { cancel: cancelTicks },
    actionTools: new Map(
      ['timer.start', 'timer.cancel', 'timer.wait'].map((name) => [
        name,
        { paramsShape: {}, handler: toolCalls, handlerOn: () => toolCalls },
      ]),
    ),
    channels: { publish: channelCalls },
  };
  state.liveSignals.subscribe((event) => events.push(event));
  return state as unknown as DashboardServerState;
}

beforeEach(async () => {
  vi.clearAllMocks();
  store = openTestStore({ path: ':memory:' });
  nowMs = Date.parse(ENDED_AT) + 40_000;
  live = { completed: [closedSet('set-1')], sessionOpen: true };
  events = [];
  handle = await startDashboardServer({ port: 0, state: makeState() });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await handle.close();
  await store.close();
});

const origin = (): string => `http://127.0.0.1:${String(handle.port)}`;

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

async function post(path: string, body: unknown): Promise<Reply> {
  const res = await fetch(`${origin()}${path}`, {
    method: 'POST',
    headers: {
      origin: origin(),
      'content-type': 'application/json',
      [WRITE_TOKEN_HEADER]: handle.writeToken,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const extend = (actionId: string, over: object = {}): Promise<Reply> =>
  post('/api/rest/extend', { actionId, restId: 'set-1', ...over });
const skip = (actionId: string, over: object = {}): Promise<Reply> =>
  post('/api/rest/skip', { actionId, restId: 'set-1', ...over });

async function readSnapshot(): Promise<Snapshot> {
  return (await (await fetch(`${origin()}/api/snapshot`)).json()) as Snapshot;
}

async function snapshotRest(): Promise<Snapshot['rest']> {
  return (await readSnapshot()).rest;
}

/** Open a stream and return a reader for the `rest` of each snapshot it is sent. */
async function openStream(): Promise<{
  next: () => Promise<Record<string, unknown>>;
  close: () => Promise<void>;
}> {
  const res = await fetch(`${origin()}/api/stream`);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const next = async (): Promise<Record<string, unknown>> => {
    for (;;) {
      const frame = /event: snapshot\ndata: (.*)\n\n/.exec(buffer);
      if (frame !== null) {
        buffer = buffer.slice(frame.index + frame[0].length);
        return (JSON.parse(frame[1]) as { rest: Record<string, unknown> }).rest;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('the stream closed');
      buffer += value;
    }
  };
  return { next, close: () => reader.cancel() };
}

describe('the snapshot rest', () => {
  it('names the rest and carries its elapsed time from the set that ended', async () => {
    expect(await snapshotRest()).toMatchObject({
      restId: 'set-1',
      elapsedMs: 40_000,
      seconds: 120,
      addedSeconds: 0,
      skipped: false,
    });
  });

  it('names no rest before the first set with reps', async () => {
    live.completed = [closedSet('set-0', [])];

    expect(await snapshotRest()).toMatchObject({ restId: null, elapsedMs: null, seconds: 120 });
  });

  it('names no rest while a set is open, and gives the taps back if it closes empty', async () => {
    await extend('a1');
    live.open = OPEN_SET;
    expect(await snapshotRest()).toMatchObject({
      restId: null,
      elapsedMs: null,
      seconds: 120,
      addedSeconds: 0,
    });

    live.open = undefined;
    live.completed.push(closedSet('set-2', []));
    expect(await snapshotRest()).toMatchObject({ restId: 'set-1', addedSeconds: 30 });
  });

  it('gives a page no clock and nothing to tap while a set is open', async () => {
    const resting = reduceSnapshot(initialAccumulatorState(), await readSnapshot(), nowMs);
    expect(resting.restStartMs).not.toBeNull();
    live.open = OPEN_SET;
    const snapshot = await readSnapshot();

    for (const before of [resting, initialAccumulatorState()]) {
      const accumulator = reduceSnapshot(before, snapshot, nowMs);
      const model = mapStoreToDashboardModel({
        snapshot,
        accumulator,
        live: null,
        prescription: null,
      });
      expect(accumulator.restStartMs).toBeNull();
      expect(model).toMatchObject({ rest: null, restElapsedMs: null });
    }
  });
});

describe('a rest tap', () => {
  it('adds 30 s, and records who tapped', async () => {
    const reply = await extend('a1', { surface: 'phone' });

    expect(reply).toMatchObject({
      status: 200,
      body: {
        ok: true,
        action: 'rest.extend',
        replayed: false,
        result: { restId: 'set-1', addedSeconds: 30, skipped: false },
      },
    });
    expect(await snapshotRest()).toMatchObject({ seconds: 150, addedSeconds: 30 });
    const rows = await store.listActivity({ limit: 10 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actionName: 'rest.extend', actor: 'user', surface: 'phone' });
  });

  it('gives 30 s from now when the rest has already run out', async () => {
    nowMs = Date.parse(ENDED_AT) + 200_000;

    await extend('a1');

    expect(await snapshotRest()).toMatchObject({ seconds: 230, elapsedMs: 200_000 });
  });

  it('adds once for a replayed action id', async () => {
    await extend('a1');
    const replay = await extend('a1');

    expect(replay).toMatchObject({ status: 200, body: { replayed: true } });
    expect(await snapshotRest()).toMatchObject({ addedSeconds: 30 });
    expect(events).toHaveLength(1);
  });

  it('adds 60 s for two taps sent at once', async () => {
    await Promise.all([extend('a1'), extend('a2')]);

    expect(await snapshotRest()).toMatchObject({ addedSeconds: 60, seconds: 180 });
  });

  it('skips the rest and cancels the rest_status ticks', async () => {
    expect((await skip('a1')).status).toBe(200);

    expect(await snapshotRest()).toMatchObject({ seconds: 40, skipped: true });
    expect(cancelTicks).toHaveBeenCalledExactlyOnceWith('primary', 'skipped');
  });

  it('leaves the rest_status ticks alone on +30 s', async () => {
    await extend('a1');

    expect(cancelTicks).not.toHaveBeenCalled();
  });

  it('takes +30 s after a skip only from a screen showing the skip', async () => {
    await skip('a1');

    expect(await extend('a2')).toMatchObject({ status: 409, body: { error: 'rest_changed' } });
    expect(await snapshotRest()).toMatchObject({ skipped: true });
    expect((await extend('a3', { skipped: true })).status).toBe(200);
    expect(await snapshotRest()).toMatchObject({ seconds: 70, skipped: false });
  });

  it('answers 409 rest_limit past 10 added minutes', async () => {
    for (let i = 0; i < 20; i += 1) await extend(`a${String(i)}`);

    expect(await extend('one-more')).toMatchObject({
      status: 409,
      body: { error: 'rest_limit' },
    });
    expect(await snapshotRest()).toMatchObject({ addedSeconds: 600 });
  });

  it.each<[string, () => void]>([
    ['the rest is another one', () => (live.completed = [closedSet('set-2')])],
    ['a set is open', () => (live.open = { ...closedSet('set-2'), status: 'active' })],
    ['no session is open', () => (live.sessionOpen = false)],
  ])('answers 409 rest_over when %s, on the replay too', async (_name, change) => {
    change();

    for (const replayed of [false, true]) {
      const reply = await extend('a1');
      expect(reply).toMatchObject({ status: 409, body: { error: 'rest_over', replayed } });
    }
    expect(events).toEqual([]);
  });

  it('survives a set that closes with no reps, and is dropped by the next rest', async () => {
    await extend('a1');
    live.completed.push(closedSet('set-2', []));
    expect(await snapshotRest()).toMatchObject({ restId: 'set-1', addedSeconds: 30 });

    live.completed.push(closedSet('set-3'));
    expect(await snapshotRest()).toMatchObject({ restId: 'set-3', addedSeconds: 0 });
  });

  it.each([
    ['no actionId', { restId: 'set-1' }],
    ['no restId', { actionId: 'a1' }],
    ['a skipped that is not a boolean', { actionId: 'a1', restId: 'set-1', skipped: 'yes' }],
  ])('answers 400 for %s', async (_name, body) => {
    expect(await post('/api/rest/extend', body)).toMatchObject({
      status: 400,
      body: { error: 'invalid_input' },
    });
    expect(await snapshotRest()).toMatchObject({ addedSeconds: 0 });
  });

  it('leaves no change when its transaction fails', async () => {
    await extend('a1');
    vi.spyOn(SqliteSessionStore.prototype, 'completeUiAction').mockRejectedValueOnce(
      new Error('disk full'),
    );

    expect((await extend('a2')).status).toBe(500);

    expect(await snapshotRest()).toMatchObject({ addedSeconds: 30 });
    expect(events).toHaveLength(1);
    expect((await extend('a2')).body).toMatchObject({ ok: true, replayed: false });
  });

  it('keeps the first tap when a resend of its id fails', async () => {
    await extend('a1');
    vi.spyOn(SqliteSessionStore.prototype, 'claimUiAction').mockRejectedValueOnce(
      new Error('disk full'),
    );

    expect((await extend('a1')).status).toBe(500);

    expect(await snapshotRest()).toMatchObject({ addedSeconds: 30 });
  });

  it('tells the coach once per tap, with the seconds left on the ring', async () => {
    await extend('a1', { surface: 'phone' });
    await extend('a1', { surface: 'phone' });
    await skip('a2');
    await extend('a3', { restId: 'set-0' });

    const metas = channelCalls.mock.calls.map(([event]) => (event as ChannelEvent).meta);
    expect(metas).toEqual([
      expect.objectContaining({
        action: 'rest.extend',
        surface: 'phone',
        session_id: 'sess-1',
        rest_remaining_s: '110',
      }),
      expect.objectContaining({ action: 'rest.skip', surface: 'wall', rest_remaining_s: '0' }),
    ]);
  });

  it('reaches no timer tool and no device', async () => {
    await extend('a1');
    await skip('a2');

    expect(toolCalls).not.toHaveBeenCalled();
    expect(deviceCalls).not.toHaveBeenCalled();
  });

  it('pushes the new rest to every open stream', async () => {
    const streams = await Promise.all([openStream(), openStream()]);
    for (const stream of streams) expect(await stream.next()).toMatchObject({ addedSeconds: 0 });

    await extend('a1');

    for (const stream of streams) expect(await stream.next()).toMatchObject({ addedSeconds: 30 });
    await Promise.all(streams.map((stream) => stream.close()));
  });
});
