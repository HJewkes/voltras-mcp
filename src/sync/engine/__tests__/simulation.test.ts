// The engine on made-up devices, in random order. To run a failing seed alone, or many more seeds:
//   SYNC_SEED=123 npx vitest run src/sync/engine/__tests__/simulation.test.ts
//   SYNC_RUNS=5000 npx vitest run src/sync/engine/__tests__/simulation.test.ts

import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import {
  contentsWithoutTimes,
  Simulation,
  type SimulationOptions,
} from '../../testing/simulator.js';

const ONE_SEED = process.env['SYNC_SEED'];
const RUNS = Number(process.env['SYNC_RUNS'] ?? 150);
const TIMEOUT_MS = Math.max(60_000, RUNS * 200);
const seeds = (runs: number): number[] =>
  ONE_SEED === undefined ? Array.from({ length: runs }, (_, i) => i + 1) : [Number(ONE_SEED)];

type Setup = Omit<SimulationOptions, 'seed' | 'sha256'>;

async function simulate(seed: number, setup: Setup): Promise<Simulation> {
  const simulation = new Simulation({ seed, sha256, ...setup });
  await simulation.run().catch((error: unknown) => {
    throw new Error(`seed ${seed}\n${simulation.log.join('\n')}`, { cause: error });
  });
  return simulation;
}

async function expectNoProblems(seed: number, setup: Setup): Promise<Simulation> {
  const simulation = await simulate(seed, setup);
  const problems = await simulation.problems();
  const story = problems.length === 0 ? '' : simulation.log.join('\n');
  expect({ seed, problems, story }).toEqual({ seed, problems: [], story: '' });
  return simulation;
}

describe('devices that train, edit, die and sync in random order', () => {
  it.each([2, 3])(
    'lose no set and end up the same, with %i devices',
    async (devices) => {
      for (const seed of seeds(RUNS)) await expectNoProblems(seed, { devices, steps: 60 });
    },
    TIMEOUT_MS,
  );

  it(
    'lose no set when one runs an older app, which is updated at the end',
    async () => {
      for (const seed of seeds(RUNS)) {
        await expectNoProblems(seed, { devices: 3, steps: 60, mixedApps: true });
      }
    },
    TIMEOUT_MS,
  );

  it(
    'end with the same contents whether or not their clocks are right',
    async () => {
      for (const seed of seeds(Math.ceil(RUNS / 2))) {
        const setup = { devices: 3, steps: 60 };
        const wrong = await simulate(seed, setup);
        const right = await simulate(seed, { ...setup, rightClocks: true });

        expect(contentsWithoutTimes(wrong.devices[0]!), `seed ${seed}`).toBe(
          contentsWithoutTimes(right.devices[0]!),
        );
      }
    },
    TIMEOUT_MS,
  );
});
