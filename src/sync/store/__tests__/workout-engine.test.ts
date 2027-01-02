// The real engine on the real store (VW-1304): its contract, then random runs of two and three
// devices. To run a failing seed alone:
//   SYNC_SEED=123 npx vitest run src/sync/store/__tests__/workout-engine.test.ts

import { afterEach, describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { engineContract } from '../../engine/__tests__/engine-contract.js';
import { contentsWithoutTimes, Simulation } from '../../testing/simulator.js';
import { SqliteDeviceStore } from './sqlite-device-store.js';

const ONE_SEED = process.env['SYNC_SEED'];
const RUNS = Number(process.env['SYNC_RUNS'] ?? 15);
const seeds =
  ONE_SEED === undefined ? Array.from({ length: RUNS }, (_, i) => i + 1) : [Number(ONE_SEED)];
const TIMEOUT_MS = Math.max(60_000, RUNS * 4000);

const opened: SqliteDeviceStore[] = [];
const makeStore = (): SqliteDeviceStore => {
  const store = new SqliteDeviceStore();
  opened.push(store);
  return store;
};

afterEach(async () => {
  for (const store of opened.splice(0)) await store.close();
});

describe('the engine contract on the real store', { timeout: TIMEOUT_MS }, () => {
  engineContract({ makeStore, canUpdate: false });
});

describe('devices with real stores, in random order', { timeout: TIMEOUT_MS }, () => {
  const simulate = async (
    seed: number,
    devices: number,
    rightClocks = false,
    oneOnlyFetches = false,
  ) => {
    const options = { seed, devices, steps: 60, sha256, makeStore, rightClocks, oneOnlyFetches };
    const simulation = new Simulation(options);
    await simulation.run().catch((error: unknown) => {
      throw new Error(`seed ${seed}\n${simulation.log.join('\n')}`, { cause: error });
    });
    const problems = await simulation.problems();
    const story = problems.length === 0 ? '' : simulation.log.join('\n');
    expect({ seed, problems, story }).toEqual({ seed, problems: [], story: '' });
    return contentsWithoutTimes(simulation.devices[0]!);
  };

  it.each([2, 3])('lose no set and end up the same, with %i devices', async (devices) => {
    for (const seed of seeds) await simulate(seed, devices);
  });

  it('lose no set when one of them only fetches for a while', async () => {
    for (const seed of seeds) await simulate(seed, 3, false, true);
  });

  it('end with the same contents whether or not their clocks are right', async () => {
    for (const seed of seeds.slice(0, 8)) {
      expect(await simulate(seed, 2), `seed ${seed}`).toBe(await simulate(seed, 2, true));
    }
  });
});
