// Plans changed and chosen on made-up devices in random order. To run one seed, or many more:
//   SYNC_SEED=123 npx vitest run src/sync/plan/__tests__/plan-simulation.test.ts
//   SYNC_RUNS=5000 npx vitest run src/sync/plan/__tests__/plan-simulation.test.ts

import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { PlanSimulation } from '../../testing/plan-simulator.js';

const ONE_SEED = process.env['SYNC_SEED'];
const RUNS = Number(process.env['SYNC_RUNS'] ?? 100);
const TIMEOUT_MS = Math.max(60_000, RUNS * 200);
/** Found two devices merging each other's equal plans forever while a third plan was open. */
const FAILED_ONCE = [163];
const seeds =
  ONE_SEED === undefined
    ? [...new Set([...Array.from({ length: RUNS }, (_, i) => i + 1), ...FAILED_ONCE])]
    : [Number(ONE_SEED)];

describe('plans changed on several devices in random order', () => {
  it.each([2, 3])(
    'end as one plan or as a question about all of them, with %i devices',
    async (devices) => {
      let asked = 0;
      for (const seed of seeds) {
        const simulation = new PlanSimulation({ seed, devices, steps: 40, sha256 });
        const told = async (work: Promise<unknown>): Promise<void> => {
          await work.catch((error: unknown) => {
            throw new Error(`seed ${seed}\n${simulation.log.join('\n')}`, { cause: error });
          });
        };
        const expectNone = (problems: string[]): void => {
          const story = problems.length === 0 ? '' : simulation.log.join('\n');
          expect({ seed, problems, story }).toEqual({ seed, problems: [], story: '' });
        };

        await told(simulation.run());
        expectNone(await simulation.problems());
        if (simulation.devices[0]!.question('program-1') !== undefined) asked += 1;

        await told(simulation.answerAll());
        expectNone(await simulation.finalProblems());
      }
      if (ONE_SEED === undefined) expect(asked).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );
});
