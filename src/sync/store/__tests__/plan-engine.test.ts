// P11: a plan is never overwritten silently, with the real store on every device (VW-1304). To run one
// seed, or many more:
//   SYNC_SEED=123 npx vitest run src/sync/store/__tests__/plan-engine.test.ts
//   SYNC_RUNS=500 npx vitest run src/sync/store/__tests__/plan-engine.test.ts

import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { PlanSimulation } from '../../testing/plan-simulator.js';
import { SqliteDeviceStore } from './sqlite-device-store.js';

const ONE_SEED = process.env['SYNC_SEED'];
const RUNS = Number(process.env['SYNC_RUNS'] ?? 20);
const seeds =
  ONE_SEED === undefined ? Array.from({ length: RUNS }, (_, i) => i + 1) : [Number(ONE_SEED)];

/** Runs one seed, and answers whether it ended in a question. */
async function simulate(seed: number, devices: number): Promise<boolean> {
  const opened: SqliteDeviceStore[] = [];
  const makeStore = () => {
    opened.push(new SqliteDeviceStore());
    return opened.at(-1)!.plans;
  };
  const simulation = new PlanSimulation({ seed, devices, steps: 40, sha256, makeStore });
  const expectNone = (problems: string[]): void => {
    const story = problems.length === 0 ? '' : simulation.log.join('\n');
    expect({ seed, problems, story }).toEqual({ seed, problems: [], story: '' });
  };
  try {
    await simulation.run();
    expectNone(await simulation.problems());
    const asked = simulation.devices[0]!.question('program-1') !== undefined;
    await simulation.answerAll();
    expectNone(await simulation.finalProblems());
    return asked;
  } catch (error) {
    throw new Error(`seed ${seed}\n${simulation.log.join('\n')}`, { cause: error });
  } finally {
    for (const store of opened) await store.close();
  }
}

describe('plans changed on real stores in random order', { timeout: 60_000 + RUNS * 2000 }, () => {
  it.each([2, 3])(
    'end as one plan or as a question about all of them, with %i devices',
    async (devices) => {
      let asked = 0;
      for (const seed of seeds) if (await simulate(seed, devices)) asked += 1;
      if (ONE_SEED === undefined) expect(asked).toBeGreaterThan(RUNS / 10);
    },
  );
});
