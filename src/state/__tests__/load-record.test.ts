// The load each unit was last seen with, across a restart (VW-1281). The SDK's own client and
// mock device, and a store in a file.
//
// MUTATION CONTROL: `load-record.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  connectUnit,
  offerTwoUnits,
  report,
  unitId,
} from '../../__tests__/fixtures/practice-units.js';
import { captureTools } from '../../actions/capture-handlers.js';
import { loadConfig } from '../../config.js';
import { log } from '../../logger.js';
import { registerDeviceTools } from '../../tools/device-tools.js';
import {
  readLoadMemory,
  recordLoadStarting,
  recordLoads,
  rememberedLoads,
  shownLoadState,
  startLoadRecorder,
  unitsThatMayBeLoaded,
} from '../load-record.js';
import { bootstrapState } from '../bootstrap-state.js';
import type { ServerState } from '../server-state.js';

const DAY_MS = 24 * 60 * 60 * 1000;

let dir: string;
let state: ServerState;

const dbPath = () => join(dir, 'store.sqlite');
const slot = (side: 'left' | 'right') => state.slots.get(side)!;
const stored = () => state.store.listLoadRecords();

async function boot(): Promise<void> {
  state = await bootstrapState(
    loadConfig({
      VOLTRA_ADAPTER: 'mock',
      VMCP_DB_PATH: dbPath(),
      VMCP_SLOT_BINDINGS_PATH: join(dir, 'slot-bindings.json'),
    }),
  );
}

/** The process ends with no disconnect and no last word, as in a crash. */
async function crashAndRestart(): Promise<void> {
  await state.store.close();
  await boot();
}

async function connectLoaded(side: 'left' | 'right', weightLbs: number): Promise<void> {
  await connectUnit(state, side);
  report(state, side, 'engaged', weightLbs);
  recordLoads(state);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-load-record-'));
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  offerTwoUnits();
  await boot();
  vi.useFakeTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  state.manager.dispose();
  await state.store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('with no record', () => {
  it('a unit that is not connected reads unknown, never unloaded', () => {
    const first = [...state.slots.values()][0]!;
    expect(shownLoadState(state, first)).toBe('unknown');
    expect(rememberedLoads(state)).toEqual([]);
  });

  it('a store that cannot be read puts every unit with a saved side in doubt', async () => {
    state.slotBindings.bind(unitId('left'), 'left');
    state.slotBindings.bind(unitId('right'), 'right');
    vi.spyOn(state.store, 'listLoadRecords').mockRejectedValue(new Error('disk I/O error'));
    state.loadMemory = await readLoadMemory(state.store, 'mock');
    expect(rememberedLoads(state)).toEqual([
      { side: 'left', weightLbs: null, ageMs: null },
      { side: 'right', weightLbs: null, ageMs: null },
    ]);
  });

  it('a store that cannot be read, with no unit ever saved, still leaves one in doubt', async () => {
    vi.spyOn(state.store, 'listLoadRecords').mockRejectedValue(new Error('disk I/O error'));
    state.loadMemory = await readLoadMemory(state.store, 'mock');
    expect(unitsThatMayBeLoaded(state)).toEqual([{ side: null, isConnected: false }]);
  });
});

describe('a record', () => {
  it('survives a crash with the side, the weight and its age', async () => {
    await connectLoaded('left', 40);
    await crashAndRestart();
    const [load] = rememberedLoads(state, Date.now() + 120_000);
    expect(load).toMatchObject({ side: 'left', weightLbs: 40 });
    expect(load!.ageMs).toBeGreaterThanOrEqual(120_000);
  });

  it('is written before the unit reports the load that a start puts on', async () => {
    await connectUnit(state, 'left');
    report(state, 'left', 'released', 55);
    recordLoads(state);
    expect(await stored()).toEqual([]);
    recordLoadStarting(state, slot('left'));
    await crashAndRestart();
    expect(rememberedLoads(state)).toMatchObject([{ side: 'left', weightLbs: 55 }]);
  });

  it('stays while the unit still reads released between a start and its report', async () => {
    await connectUnit(state, 'left');
    report(state, 'left', 'released', 55);
    recordLoadStarting(state, slot('left'));
    slot('left').setStartInFlight = true;
    recordLoads(state);
    expect(await stored()).toHaveLength(1);
  });

  it('goes when the unit reports its release', async () => {
    await connectLoaded('left', 40);
    report(state, 'left', 'released');
    recordLoads(state);
    await crashAndRestart();
    expect(rememberedLoads(state)).toEqual([]);
  });

  it('is not cleared by a disconnect', async () => {
    await connectLoaded('left', 40);
    await slot('left').client.disconnect();
    recordLoads(state);
    expect(await stored()).toHaveLength(1);
    expect(shownLoadState(state, slot('left'))).toBe('unknown');
    await crashAndRestart();
    expect(rememberedLoads(state)).toMatchObject([{ side: 'left', weightLbs: 40 }]);
  });

  it('from yesterday still says the unit may be loaded', async () => {
    await connectLoaded('left', 40);
    await crashAndRestart();
    expect(rememberedLoads(state, Date.now() + DAY_MS)).toMatchObject([
      { side: 'left', weightLbs: 40 },
    ]);
  });

  it('whose details cannot be read still says the unit may be loaded', async () => {
    await connectLoaded('left', 40);
    const raw = new DatabaseSync(dbPath());
    raw.prepare(`UPDATE device_events SET detail_json = '{"weig', at = 'x'`).run();
    raw.close();
    await crashAndRestart();
    expect(rememberedLoads(state)).toEqual([{ side: 'left', weightLbs: null, ageMs: null }]);
  });

  it('of two units is one each, and one release clears only its own', async () => {
    await connectLoaded('left', 40);
    await connectLoaded('right', 50);
    await slot('right').client.disconnect();
    report(state, 'left', 'released');
    recordLoads(state);
    expect(unitsThatMayBeLoaded(state)).toEqual([{ side: 'right', isConnected: false }]);
    await crashAndRestart();
    expect(rememberedLoads(state)).toMatchObject([{ side: 'right', weightLbs: 50 }]);
  });

  it('is not shown beside the same unit once it is connected again', async () => {
    await connectLoaded('left', 40);
    await crashAndRestart();
    await connectUnit(state, 'left');
    expect(rememberedLoads(state)).toEqual([]);
  });

  it('is kept up to date by the recorder, once a second', async () => {
    await connectUnit(state, 'left');
    const stop = startLoadRecorder(state);
    report(state, 'left', 'engaged', 45);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await stored()).toMatchObject([{ deviceId: unitId('left'), weightLbs: 45 }]);
    stop();
  });
});

it('device.get_state says what was last seen, not unloaded', async () => {
  await connectLoaded('left', 40);
  await crashAndRestart();
  const getState = captureTools(state, [registerDeviceTools]).get('device.get_state')!;
  const answer = await getState.handler({});
  const { text } = answer.content[0] as { text: string };
  expect(JSON.parse(text)).toMatchObject({
    load_state: 'unknown',
    load_note: expect.stringContaining('Last seen: left: 40 lb, 0 min ago') as string,
  });
});
