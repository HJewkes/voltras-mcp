// When a unit last had a load set and read back (VW-1143), through the real cascade on synthetic
// units. A screen ends "Not confirmed" on it, so what must not count matters most here.
//
// MUTATION CONTROL: `confirmed-load.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startDashboardServer } from '../../dashboard/server.js';
import { log } from '../../logger.js';
import { readConfirmedLoadAt } from '../../state/confirmed-load.js';
import { applyLoadCommand } from '../apply-load.js';
import type { LoadOffer } from '../offered-load.js';
import { readOfferedLoad } from '../read-offer.js';
import { createDashboardControl } from '../release-load.js';
import { swapUnits, takeLoads, type LoadUnit } from './fixtures/load-units.js';
import { BAR, confirmCard, openPress, planPress } from './fixtures/offered-lift.js';
import { setUpBench, type Bench } from './fixtures/workout-bench.js';

const START = Date.parse('2026-03-20T12:00:00.000Z');

let bench: Bench;
let left: LoadUnit;
let right: LoadUnit;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
  await planPress(bench, { targetWeightLbs: 90, targetWeightScale: 'bar_total' });
  await confirmCard(bench, BAR);
  for (const side of ['left', 'right']) await openPress(bench, side);
  left = takeLoads(bench, 'left', 20);
  right = takeLoads(bench, 'right', 20);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await bench.state.store.close();
});

const slot = (id: string) => bench.state.slots.get(id)!;
const times = () => ['left', 'right'].map((id) => readConfirmedLoadAt(slot(id)));
/** The coach's own tool, as a command also runs it. */
const cascade = (slots: string[], weightLbs: number) =>
  bench.deps.handlers['bilateral.cascade']({
    slots,
    mode: 'WeightTraining',
    weightLbs,
    chainsLbs: 0,
    eccentricOverloadLbs: 0,
  });
async function tapApply() {
  const { id, perUnitLbs } = (await readOfferedLoad(bench.state)) as LoadOffer;
  const report = await bench.tap(applyLoadCommand(bench.deps), {
    offerId: id,
    shownLbs: perUnitLbs,
  });
  return report as { outcome: string; result: { endedAt?: number } };
}

describe('the time a load was confirmed', () => {
  it('is noted on each unit the cascade set, and on no other', async () => {
    await cascade(['left'], 45);
    expect(times()).toEqual([START, undefined]);
    vi.setSystemTime(START + 5);
    await tapApply();
    expect(times()).toEqual([START + 5, START + 5]);
  });

  it.each<[string, () => void]>([
    ['one unit reports nothing', () => (right.answers.setWeight = () => undefined)],
    ['one write fails', () => (right.answers.setWeight = () => Promise.reject(new Error('x')))],
    [
      'a cable engages, since the unit then still holds the old load',
      () =>
        (left.answers.setChains = (report) => {
          left.client.motorState = 'engaged';
          report();
        }),
    ],
    [
      'another client takes the units',
      () =>
        (right.answers.setChains = (report) => {
          report();
          bench.state.lease.steal('other');
        }),
    ],
  ])('is gone from both units when %s', async (_name, happen) => {
    await cascade(['left', 'right'], 40);
    happen();
    expect(await cascade(['left', 'right'], 45)).toBeDefined();
    expect(times()).toEqual([undefined, undefined]);
  });

  it('never hides the answer when it cannot be noted', async () => {
    right.answers.setChains = (report) => {
      report();
      vi.spyOn(slot('left').live, 'snapshotSet').mockImplementation(() => {
        throw new Error('synthetic failure');
      });
    };
    expect(await cascade(['left', 'right'], 45)).toMatchObject({ outcome: 'ok' });
    expect(times()).toEqual([undefined, undefined]);
  });

  it('moves with its unit when the slots swap', async () => {
    await cascade(['left'], 45);
    swapUnits(bench);
    expect(times()).toEqual([undefined, START]);
  });

  it('is gone when the slot has a new connection', async () => {
    await cascade(['left'], 45);
    slot('left').client = { ...slot('left').client } as never;
    expect(times()).toEqual([undefined, undefined]);
  });
});

describe('a tap that failed', () => {
  it('says when it was over, so a load confirmed later is newer', async () => {
    right.answers.setWeight = () => undefined;
    const { outcome, result } = await tapApply();
    expect([outcome, result.endedAt]).toEqual(['failed', START]);
    right.answers = {};
    vi.setSystemTime(START + 1);
    await cascade(['left', 'right'], 45);
    expect(times()).toEqual([START + 1, START + 1]);
  });

  it('does not say so when the cascade gave no account of its writes', async () => {
    vi.spyOn(bench.state.lease, 'isTransferring').mockReturnValue(true);
    const { outcome, result } = await tapApply();
    expect([outcome, result.endedAt]).toEqual(['failed', undefined]);
  });

  it('does not say so once its loan is over', async () => {
    right.answers.setChains = (report) => {
      report();
      bench.state.lease.steal('other');
    };
    const { outcome, result } = await tapApply();
    expect([outcome, result.endedAt]).toEqual(['failed', undefined]);
  });
});

describe('the snapshot', () => {
  it.each([
    ['load', START],
    ['workout', undefined],
  ] as const)('at the level %s has the time %s', async (level, time) => {
    await cascade(['left'], 45);
    const { state } = bench;
    state.config = { ...state.config, dashboardControl: level };
    state.control = createDashboardControl(state.config, state);
    const server = await startDashboardServer({ port: 0, state });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
      const { devices } = (await response.json()) as {
        devices: { slotId: string; loadConfirmedAt?: number }[];
      };
      expect(devices.find(({ slotId }) => slotId === 'left')?.loadConfirmedAt).toBe(time);
      expect(devices.find(({ slotId }) => slotId === 'right')).not.toHaveProperty(
        'loadConfirmedAt',
      );
    } finally {
      await server.close();
    }
  });
});
