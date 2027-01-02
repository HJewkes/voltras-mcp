// A command leaves nothing behind that changes the next set (VW-1301), on a fake clock.
//
// A command's state knows that its loan is over, for good. If anything it started kept that state,
// the next set could be refused what it needs, a release above all. So each command runs, with its
// loan kept and then lost in every way, and a whole set after it must do just what it does with no
// command before it.
//
// MUTATION CONTROL: `set-after-command.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClientConnection } from '../../client-connection.js';
import { log } from '../../logger.js';
import { hearUnits, runFullSet } from './fixtures/full-set.js';
import { SCENARIOS, tapPath, type Scenario } from './fixtures/loan-scenarios.js';
import {
  ENDINGS,
  PHONE_ENDINGS,
  LoanWorld,
  type Ending,
  type Moment,
} from './fixtures/loan-world.js';
import { setUpBench } from './fixtures/workout-bench.js';

const NOON = Date.parse('2026-03-20T12:00:00.000Z');
/** Longer than the time limit and every wait after it. */
const RUN_MS = 30_000;

beforeEach(() => void vi.spyOn(log, 'warn').mockImplementation(() => undefined));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const NO_COMMAND: Scenario = {
  name: 'no command',
  prepare: async (bench) => bench.connect('left', 'right'),
  run: () => Promise.resolve(),
};

async function setAfter(scenario: Scenario, at?: Moment, ending?: Ending) {
  vi.useFakeTimers({ now: NOON });
  const bench = await setUpBench();
  const { state } = bench;
  const { store } = state;
  const coach = createClientConnection('coach');
  coach.activate(state);
  state.lease.tryAcquire('coach');
  const watched = {} as { world: LoanWorld };
  const input = (await scenario.prepare(bench, () => watched.world)) ?? {};
  const units = hearUnits(state);
  const world = (watched.world = new LoanWorld(state, at && ending && { at, ending }));
  scenario.arrange?.(bench, world);
  const ran = scenario.run?.(bench, world) ?? tapPath(bench, scenario.path!, input);
  await vi.advanceTimersByTimeAsync(RUN_MS);
  await ran;
  scenario.afterwards?.(bench);
  // The made-up failures of a scenario end with its command.
  vi.restoreAllMocks();
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  // Only when it is needed, so that a loan which never ends is seen.
  const { lease } = state;
  lease.appReturned();
  if (lease.isTransferring() || !lease.isHeldBy('coach')) lease.steal('coach');
  for (const { slotId, live } of state.slots.values()) {
    if (live.set !== undefined) units.get(slotId)!('SetSummary', { raw: new Uint8Array() });
  }
  await vi.advanceTimersByTimeAsync(1000);
  const did = await runFullSet(state, coach, units);
  await store.close();
  return { did, moments: world.moments, wasLost: world.afterLoss() !== undefined };
}

describe('a whole set', () => {
  it('opens by itself, is released when a rep stalls, and is closed by the units', async () => {
    const { did } = await setAfter(NO_COMMAND);
    const closed = [
      'event rep_finalized',
      'event set_ended',
      'has no set open, and its motor is unloaded',
    ];
    const unit = (announcement: string[]) => [
      'event idle_rep_summary',
      'event set_started',
      'event idle_rep_reclaimed',
      'event set_updated',
      'event rep_finalized',
      'unloadDevice',
      ...announcement,
      ...closed,
    ];
    expect(did.left).toEqual(unit(['event stall_released']));
    expect(did.right).toEqual(unit([]));
    expect(did.store.filter((write) => write === 'putSet, 4 reps')).toHaveLength(2);
  });

  it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
    'does the same after: %s',
    async (_name, scenario) => {
      const { did: expected } = await setAfter(NO_COMMAND);
      const { did, moments } = await setAfter(scenario);
      expect(did).toEqual(expected);
      const middle = moments[Math.floor(moments.length / 2)];
      for (const ending of [...ENDINGS, ...PHONE_ENDINGS]) {
        const lost = await setAfter(scenario, middle, ending);
        expect(lost.wasLost).toBe(true);
        expect(lost.did, ending).toEqual(expected);
      }
    },
    60_000,
  );
});
