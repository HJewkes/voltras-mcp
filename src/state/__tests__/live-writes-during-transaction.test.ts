// What a live write gets when it lands while another caller's store transaction is open (VW-1301).
//
// It is refused at once and nothing tries it again, so the data is lost with a log line. That is
// how it was before transactions became explicit too: no test here uses anything newer, so this file
// gives the same answers on both. What keeps a lifter's set safe is that no audited action stays
// open across an event-loop turn, the only time a unit's event can land
// (`audited-actions-no-yield.test.ts`). Practice unit, in-memory store, synthetic rows.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../config.js';
import { log } from '../../logger.js';
import { finalizeSet } from '../../tools/set-tools.js';
import { storeGuidedLoadMark } from '../guided-load-marks.js';
import { bootstrapState } from '../bootstrap-state.js';
import { getSlot, type ServerState } from '../server-state.js';

const AT = '2026-09-20T18:00:00.000Z';
const BUSY = { code: 'STORE_TRANSACTION_BUSY' };
const savedEnv = { ...process.env };

let state: ServerState;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  process.env.VOLTRA_ADAPTER = 'mock';
  process.env.VMCP_DB_PATH = ':memory:';
  process.env.VMCP_DASHBOARD_PORT = 'off';
  state = await bootstrapState(loadConfig());
  warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  await state.store.putSession({ id: 'sess-1', startedAt: AT, kind: 'training' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await state.store.close();
  process.env = { ...savedEnv };
});

/** Opens a transaction that touches nothing, and resolves once it is open. */
async function holdStore(): Promise<{ release: () => Promise<void> }> {
  let finish!: () => void;
  let held!: Promise<void>;
  await new Promise<void>((opened) => {
    held = state.store.transaction(() => {
      opened();
      return new Promise<void>((resolve) => (finish = resolve));
    });
  });
  return {
    release: () => {
      finish();
      return held;
    },
  };
}

function openSet(setId: string): void {
  const { live } = getSlot(state);
  live.startSession({ sessionId: 'sess-1', startedAt: AT, setIds: [] });
  live.startSet({ setId, sessionId: 'sess-1', startedAt: AT, status: 'active', reps: [] });
}

const closeSet = () =>
  finalizeSet(state, 'primary', { cause: 'device_signal', disengageMotor: false });

describe('a live write while another caller holds the store', () => {
  it('refuses a set that closes, and the set is gone: its live copy was cleared first', async () => {
    openSet('set-live');
    const hold = await holdStore();

    await expect(closeSet()).rejects.toMatchObject(BUSY);
    await hold.release();

    expect(await closeSet()).toBeUndefined();
    expect(await state.store.getSet('set-live')).toBeUndefined();
  });

  it('refuses an idle rep', async () => {
    const hold = await holdStore();

    const write = state.store.putIdleRep({ id: 'idle-1' } as never);

    await expect(write).rejects.toMatchObject(BUSY);
    await hold.release();
  });

  it('refuses a unit’s guided-load mark and logs that it was not stored', async () => {
    const hold = await holdStore();

    storeGuidedLoadMark(state, { connectedDeviceId: 'practice-1' } as never);
    await new Promise((resolve) => setImmediate(resolve));
    await hold.release();

    expect(warn).toHaveBeenCalledWith(
      'a guided-load mark could not be stored',
      expect.objectContaining(BUSY),
    );
    expect(await state.store.listGuidedLoadMarks()).toEqual([]);
  });

  it('stores a set that closes once the store is free', async () => {
    const hold = await holdStore();
    await hold.release();
    openSet('set-live');

    await closeSet();

    expect(await state.store.getSet('set-live')).toBeDefined();
  });
});
