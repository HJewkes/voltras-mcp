// A lift with no planned weight (VW-1298): how its two units are joined, and the first weight, through
// the real runner and the real cascade, on synthetic units.
//
// MUTATION CONTROL: `first-load.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../logger.js';
import { readLiftUnits } from '../../plan/lift-units.js';
import { firstLoadCommand, unitsJoinedCommand } from '../first-load.js';
import type { NoOffer } from '../offered-load.js';
import { readOfferedLoad } from '../read-offer.js';
import { takeLoads, type LoadUnit } from './fixtures/load-units.js';
import { BAR, confirmCard, openPress, planPress, PRESS } from './fixtures/offered-lift.js';
import { failStore, setUpBench, type Bench } from './fixtures/workout-bench.js';

const SIDES = ['left', 'right'] as const;

let bench: Bench;
let units: LoadUnit[];

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
  await planPress(bench, {});
  for (const side of SIDES) await openPress(bench, side);
  units = SIDES.map((side) => takeLoads(bench, side, 20));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

const none = async () => (await readOfferedLoad(bench.state)) as NoOffer;
const say = (joined: string, exerciseId = PRESS) =>
  bench.tap(unitsJoinedCommand(), { exerciseId, joined });
const set = async (perUnitLbs: number, firstId?: string) =>
  bench.tap(firstLoadCommand(), {
    perUnitLbs,
    firstId: firstId ?? (await none()).first?.id ?? 'none',
  });
const weights = () => bench.writes.filter((write) => write.startsWith('setWeight'));
const openSet = () => bench.live('left').startSet({ setId: 'open', reps: [] } as never);

async function refuses(tap: Promise<unknown>, error: string): Promise<void> {
  expect(await tap).toMatchObject({ outcome: 'refused', error });
  expect(bench.writes).toEqual([]);
}

describe('how the two units are joined', () => {
  it.each([
    ['one_bar', 'shared_bar'],
    ['each_side', 'separate'],
  ])('is saved as the setup of the lift, and asked once: %s', async (joined, lift) => {
    expect((await none()).ask).toMatchObject({ exerciseId: PRESS });
    expect(await say(joined)).toMatchObject({ outcome: 'ok' });

    expect(await readLiftUnits(bench.state, PRESS)).toBe(lift);
    expect(await none()).toMatchObject({ reason: 'no_weight', first: { slots: SIDES } });
    expect(await none()).not.toHaveProperty('ask');
    expect(bench.writes).toEqual([]);
    await refuses(say('one_bar'), 'question_changed');
  });

  it('is not saved for a lift that the screen did not show', async () => {
    await refuses(say('one_bar', 'cable-chest-fly'), 'question_changed');
    expect(await readLiftUnits(bench.state, PRESS)).toBe('not_stated');
  });

  it('is not saved while a set is open', async () => {
    const { store } = bench.state;
    const real = store.listExerciseSetups.bind(store);
    vi.spyOn(store, 'listExerciseSetups').mockImplementationOnce((key) => {
      openSet();
      return real(key);
    });
    await refuses(say('one_bar'), 'set_open');
  });

  it('is asked again when it could not be stored', async () => {
    failStore(bench.state, 'putExerciseSetup', 1, 1);
    expect(await say('one_bar')).toMatchObject({ outcome: 'failed', error: 'answer_not_saved' });
    expect((await none()).ask).toBeDefined();
  });
});

describe('a first weight', () => {
  beforeEach(() => confirmCard(bench, BAR));

  it('is set on both units, and is ok once both report it', async () => {
    expect(await set(15)).toMatchObject({
      outcome: 'ok',
      result: { perUnitLbs: 15, slots: SIDES },
    });
    expect(weights()).toEqual(['setWeight:left:15', 'setWeight:right:15']);
    expect(units.map(({ settings }) => settings.weight)).toEqual([15, 15]);
  });

  it('counts as applied for this lift alone, once the units have it', async () => {
    const isApplied = async () => (await none()).first!.isApplied;
    expect(await isApplied()).toBe(false);
    const { id } = (await none()).first!;
    Object.assign(units[1]!.client, { motorState: 'engaged' });
    await set(15, id);
    expect(bench.state.firstLoadOn).toBeUndefined();
    Object.assign(units[1]!.client, { motorState: 'unloaded' });
    await set(15);
    expect(await isApplied()).toBe(true);
    bench.live('left').session!.sessionId = 'the-next-workout';
    expect(await isApplied()).toBe(false);
  });

  it.each([
    [4, 'out_of_range'],
    [201, 'out_of_range'],
    [15.5, 'out_of_range'],
  ])('of %d lb is refused: %s', async (lbs, error) => refuses(set(lbs), error));

  it('over the load limit is refused', async () => {
    bench.state.config = { ...bench.state.config, loadLimitLbs: 20 };
    await refuses(set(25), 'over_load_limit');
  });

  it('is refused once the plan has a weight, or for a screen that is out of date', async () => {
    const { id } = (await none()).first!;
    await refuses(set(15, 'older'), 'offer_changed');
    await planPress(bench, { targetWeightLbs: 90, targetWeightScale: 'bar_total' });
    await refuses(set(15, id), 'offer_changed');
  });

  it('is refused before anyone said how the units are joined', async () => {
    await confirmCard(bench, { anchor: 'low' });
    await refuses(set(15), 'offer_changed');
  });

  it('is refused while a cable may be loaded', async () => {
    const { id } = (await none()).first!;
    Object.assign(units[1]!.client, { motorState: 'engaged' });
    expect(await set(15, id)).toMatchObject({ outcome: 'refused' });
    expect(weights()).toEqual([]);
  });
});
