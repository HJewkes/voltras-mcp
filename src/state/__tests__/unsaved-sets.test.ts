// A finished set is never lost to a store that will not take it (VW-1306).
//
// The store refuses every other caller while one transaction is open. A set that closed in that
// time used to be gone: it had left the live state, and its write failed once.
// Practice unit, in-memory store, synthetic rows.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { leaveUnits } from '../../serve-stop.js';
import { loadConfig } from '../../config.js';
import { log } from '../../logger.js';
import type { ChannelEvent } from '../channel-publisher.js';
import { finalizeSet } from '../../tools/set-tools.js';
import { captureTools, type CapturedTools } from '../../actions/capture-handlers.js';
import { registerSessionTools } from '../../tools/session-tools.js';
import * as motorRelease from '../motor-release.js';
import { BilateralReconciler } from '../bilateral-reconciler.js';
import { bootstrapState } from '../bootstrap-state.js';
import { getSlot, type ServerState } from '../server-state.js';
import { createSlot } from '../slot-manager.js';
import { saveHeldSets, SET_SAVE_RETRY_MS } from '../unsaved-sets.js';

const AT = '2026-09-20T18:00:00.000Z';
const ALL_RETRIES_MS = SET_SAVE_RETRY_MS.reduce((sum, ms) => sum + ms, 0);
const savedEnv = { ...process.env };

let state: ServerState;
let tools: CapturedTools;
let events: ChannelEvent[];

beforeEach(async () => {
  process.env.VOLTRA_ADAPTER = 'mock';
  process.env.VMCP_DB_PATH = ':memory:';
  process.env.VMCP_DASHBOARD_PORT = 'off';
  state = await bootstrapState(loadConfig());
  tools = captureTools(state, [registerSessionTools]);
  events = [];
  const channels = { publish: (event: ChannelEvent) => void events.push(event) };
  state.channels = { ...channels, forSlot: () => state.channels };
  for (const level of ['warn', 'error'] as const) {
    vi.spyOn(log, level).mockImplementation(() => undefined);
  }
  await state.store.putSession({ id: 'sess-1', startedAt: AT, kind: 'training' });
  getSlot(state).live.startSession({ sessionId: 'sess-1', startedAt: AT, setIds: [] });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await state.store.close();
  process.env = { ...savedEnv };
});

/** Opens a transaction that stays open, across event-loop turns, until it is released. */
async function holdStore(): Promise<() => Promise<void>> {
  let finish!: () => void;
  let held!: Promise<void>;
  await new Promise<void>((opened) => {
    held = state.store.transaction(() => {
      opened();
      return new Promise<void>((resolve) => (finish = resolve));
    });
  });
  await nextTurn();
  return () => {
    finish();
    return held;
  };
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function openSet(setId: string, slotId = 'primary'): void {
  getSlot(state, slotId).live.startSet({
    setId,
    sessionId: 'sess-1',
    startedAt: AT,
    status: 'active',
    reps: [],
  });
}

const closeSet = (slotId = 'primary') =>
  finalizeSet(state, slotId, { cause: 'device_signal', disengageMotor: false });
const outcome = (run: Promise<unknown>) =>
  run.then(
    () => 'saved',
    (err: unknown) => err,
  );
const stored = async (id: string) => (await state.store.getSet(id)) !== undefined;
const told = (type: string) => events.filter(({ meta }) => meta?.event_type === type);

/** A set that closed while the store refused every try, so it is held in memory. */
async function holdSet(setId: string): Promise<void> {
  const release = await holdStore();
  openSet(setId);
  const close = outcome(closeSet());
  await vi.advanceTimersByTimeAsync(ALL_RETRIES_MS);
  expect(await close).toMatchObject({ code: 'SET_NOT_SAVED' });
  await release();
}

describe('a set that closes while another caller holds the store', () => {
  it('is saved once, and closes as usual, when the store frees up during the retries', async () => {
    const release = await holdStore();
    const putSet = vi.spyOn(state.store, 'putSet');
    openSet('set-1');

    const close = closeSet();
    await nextTurn();
    await release();
    await vi.advanceTimersByTimeAsync(ALL_RETRIES_MS);

    expect((await close)?.id).toBe('set-1');
    expect(await stored('set-1')).toBe(true);
    expect(putSet).toHaveBeenCalledTimes(1);
    expect(told('set_ended')).toHaveLength(1);
    expect(told('set_not_saved')).toHaveLength(0);
    expect(state.unsavedSets?.size).toBe(0);
  });

  it('is kept and reported in plain words when every retry is refused', async () => {
    await holdSet('set-1');

    expect([...state.unsavedSets!.keys()]).toEqual(['set-1']);
    const [event] = told('set_not_saved');
    expect(JSON.parse(event!.content)).toEqual({
      summary: expect.stringContaining('kept in memory'),
    });
    expect(event!.meta).toMatchObject({ set_id: 'set-1', session_id: 'sess-1' });
  });

  it('lets a new set start at once, and is saved behind that set', async () => {
    const release = await holdStore();
    openSet('set-1');
    const close = outcome(closeSet());
    await nextTurn();

    openSet('set-2');
    expect(getSlot(state).live.set?.setId).toBe('set-2');

    await vi.advanceTimersByTimeAsync(ALL_RETRIES_MS);
    await close;
    await release();
    const putSet = vi.spyOn(state.store, 'putSet');
    await closeSet();
    await closeNothing();

    expect(await Promise.all(['set-1', 'set-2'].map(stored))).toEqual([true, true]);
    expect(putSet.mock.calls.map(([set]) => set.id)).toEqual(['set-2', 'set-1']);
    expect(told('set_saved_late')).toHaveLength(1);
  });
});

/** Nothing is open and nothing is held, so nothing may be written again. */
async function closeNothing(): Promise<void> {
  expect(await closeSet()).toBeUndefined();
  expect(await saveHeldSets(state)).toBe(0);
}

describe('a held set', () => {
  it('is saved when the session ends', async () => {
    await holdSet('set-1');

    const answer = await tools.get('session.end')!.handler({});

    expect(answer.isError).not.toBe(true);
    expect(answer.content[0]).not.toMatchObject({ text: expect.stringContaining('unsaved') });
    expect(await stored('set-1')).toBe(true);
  });

  it('is named in the answer when the session ends and it still cannot be saved', async () => {
    await holdSet('set-1');
    vi.spyOn(state.store, 'putSet').mockRejectedValue(new Error('synthetic failure'));

    const answer = await tools.get('session.end')!.handler({});

    const [{ text }] = answer.content as { text: string }[];
    expect(JSON.parse(text)).toMatchObject({ ok: true, unsaved_sets: 1 });
    expect(state.unsavedSets?.has('set-1')).toBe(true);
  });

  it('is saved as the server stops', async () => {
    await holdSet('set-1');

    const leaving = leaveUnits(state);
    await vi.advanceTimersByTimeAsync(5_000);
    await leaving;

    expect(await stored('set-1')).toBe(true);
  });

  it('is waited for when the server stops during its retries', async () => {
    const release = await holdStore();
    openSet('set-1');
    const close = outcome(closeSet());
    await nextTurn();

    const leaving = leaveUnits(state);
    await release();
    await vi.advanceTimersByTimeAsync(5_000);
    await leaving;

    expect(await close).toBe('saved');
    expect(await stored('set-1')).toBe(true);
  });

  it('does not hold up another caller while its own save is stuck', async () => {
    vi.spyOn(state.store, 'putSet').mockReturnValueOnce(new Promise(() => undefined));
    openSet('set-stuck');
    void closeSet();
    await nextTurn();

    expect(await saveHeldSets(state)).toBe(0);
  });

  it('is written once by two callers at the same moment', async () => {
    await holdSet('set-1');
    const putSet = vi.spyOn(state.store, 'putSet');

    await Promise.all([saveHeldSets(state), saveHeldSets(state)]);

    expect(putSet).toHaveBeenCalledTimes(1);
    expect(told('set_saved_late')).toHaveLength(1);
  });

  it('takes the group its partner side gives it', async () => {
    createSlot(state, 'left', getSlot(state).client);
    createSlot(state, 'right', getSlot(state).client);
    state.bilateralReconciler = new BilateralReconciler();
    const putSet = state.store.putSet.bind(state.store);
    const failing = vi.spyOn(state.store, 'putSet').mockRejectedValueOnce(new Error('disk full'));
    openSet('set-left', 'left');
    expect(await outcome(closeSet('left'))).toMatchObject({ code: 'SET_NOT_SAVED' });
    failing.mockImplementation(putSet);

    openSet('set-right', 'right');
    await closeSet('right');

    const sides = await Promise.all(['set-left', 'set-right'].map((id) => state.store.getSet(id)));
    expect(sides[0]?.bilateralGroupId).toBeDefined();
    expect(sides[0]?.bilateralGroupId).toBe(sides[1]?.bilateralGroupId);
  });
});

describe('a store that fails, rather than refuses', () => {
  it('is not tried again at once, since each try on a locked file blocks the process', async () => {
    const putSet = vi
      .spyOn(state.store, 'putSet')
      .mockRejectedValue(new Error('database is locked'));
    openSet('set-1');

    expect(await outcome(closeSet())).toMatchObject({ code: 'SET_NOT_SAVED' });

    expect(putSet).toHaveBeenCalledTimes(1);
    expect(state.unsavedSets?.has('set-1')).toBe(true);
  });
});

describe('the release of the cable', () => {
  it('is asked for while the save is still being refused', async () => {
    const asked = vi.spyOn(motorRelease, 'requestReleaseWhenStill');
    const release = await holdStore();
    openSet('set-1');

    const close = finalizeSet(state, 'primary', {
      cause: 'tool',
      disengageMotor: true,
      releaseWhenStill: true,
    });
    const askedBeforeAnyWait = asked.mock.calls.length;
    await release();
    await vi.advanceTimersByTimeAsync(60_000);
    await close;

    expect(askedBeforeAnyWait).toBe(1);
  });
});
