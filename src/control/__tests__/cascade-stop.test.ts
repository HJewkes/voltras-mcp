// A release or a change of unit between two writes of a cascade (VW-1143, VW-1198), through both
// callers: a tap on the dashboard, one write at a time, and the coach's own tool.
//
// MUTATION CONTROL: `cascade-stop.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureTools } from '../../actions/capture-handlers.js';
import { runHandler } from '../../actions/execute.js';
import { log } from '../../logger.js';
import { swapSlots } from '../../state/slot-manager.js';
import type { UnloadHold } from '../../state/unload-hold.js';
import type { UnitWrites } from '../../tools/cascade-stop.js';
import { registerDeviceTools } from '../../tools/device-tools.js';
import { applyLoadCommand } from '../apply-load.js';
import type { LoadOffer } from '../offered-load.js';
import { readOfferedLoad } from '../read-offer.js';
import { takeLoads, type LoadUnit } from './fixtures/load-units.js';
import { BAR, confirmCard, HANDLES, openPress, planPress } from './fixtures/offered-lift.js';
import { setUpBench, type Bench } from './fixtures/workout-bench.js';

const SIDES = ['left', 'right'] as const;
type Side = (typeof SIDES)[number];
const ONLY_MODE = {
  written: ['mode'],
  failed: [],
  notWritten: ['weightLbs', 'eccentricOverloadLbs', 'chainsLbs'],
};
type Answer = { ok?: boolean; stopped?: { code: string; units: UnitWrites[] } };

let bench: Bench;
let units: Record<Side, LoadUnit>;

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
  await planPress(bench, { targetWeightLbs: 90, targetWeightScale: 'bar_total' });
  await confirmCard(bench, BAR);
  for (const side of SIDES) await openPress(bench, side);
  units = { left: takeLoads(bench, 'left', 20), right: takeLoads(bench, 'right', 20) };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

const slotOf = (side: Side) => bench.state.slots.get(side)!;
const release = (side: Side, held = false) => {
  const hold: UnloadHold = { running: 1, held, exitOwed: false, answered: Promise.resolve() };
  slotOf(side).unloadHold = hold;
};
const wrote = (side: Side) =>
  bench.writes.filter((write) => write.includes(`:${side}:`)).map((write) => write.split(':')[0]);

/** Run `change` once both units have been sent their mode. */
const afterModes = (change: () => void) => {
  units.left.answers.setMode = async (report) => {
    await Promise.resolve();
    report();
    change();
  };
};

/** The real swap, which listens to each unit again, so the made-up units need the listeners. */
function swap(): void {
  const names = ['StateDump', 'SetSummary', 'InProgress', 'PerRep', 'Summary', 'Frame', 'RawFrame'];
  for (const event of [...names, 'ConnectionStateChange', 'GuidedLoadState']) {
    for (const side of SIDES) {
      Object.assign(slotOf(side).client, { [`on${event}`]: () => () => undefined });
    }
  }
  swapSlots(bench.state);
  for (const side of SIDES) slotOf(side).unwireBridge?.();
}

async function tap() {
  const { id, perUnitLbs } = (await readOfferedLoad(bench.state)) as LoadOffer;
  return bench.tap(applyLoadCommand(bench.deps), { offerId: id, shownLbs: perUnitLbs });
}

async function coach(slots?: Side[]): Promise<Answer> {
  const tool = captureTools(bench.state, [registerDeviceTools]).get('bilateral.cascade')!;
  const settings = { weightLbs: 45, eccentricOverloadLbs: 0, chainsLbs: 0 };
  const args = { mode: 'WeightTraining', ...settings, ...(slots === undefined ? {} : { slots }) };
  return (await runHandler(tool.handler, args)).result as Answer;
}

describe.each([
  ['running', false],
  ['held', true],
])('a release that is %s between two writes', (_what, held) => {
  it.each(SIDES)('stops a tap on both units, when it is on the %s one', async (released) => {
    // The right unit is one write behind, so the two sides end up unlike.
    units.right.answers.setMode = async (report) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      report();
    };
    units.left.answers.setWeight = (report) => {
      report();
      release(released, held);
    };
    expect(await tap()).toMatchObject({
      outcome: 'failed',
      error: 'RELEASE_PENDING',
      message: "Not confirmed. Do not lift. Check the unit's screen.",
      result: {
        units: [
          { slot: 'left', written: ['mode', 'weightLbs'], notWritten: expect.any(Array) },
          { slot: 'right', written: ['mode'], notWritten: expect.arrayContaining(['weightLbs']) },
        ],
      },
    });
    expect(wrote('left')).toEqual(['setMode', 'setWeight']);
    expect(wrote('right')).toEqual(['setMode']);
  });

  it.each(SIDES)('stops the coach on both units, when it is on the %s one', async (released) => {
    afterModes(() => release(released, held));
    const { ok, stopped } = await coach();
    expect(ok).toBe(false);
    expect(stopped).toMatchObject({ code: 'RELEASE_PENDING' });
    expect(stopped?.units).toEqual(SIDES.map((slot) => ({ slot, ...ONLY_MODE })));
    expect(bench.writes).toHaveLength(2);
  });
});

describe('a cascade that one unit alone is named in', () => {
  const releaseOther = () => {
    units.left.answers.setMode = (report) => {
      report();
      release('right');
    };
  };

  it('is stopped by a release on the other side of its bar', async () => {
    releaseOther();
    expect(await coach(['left'])).toMatchObject({
      ok: false,
      stopped: { code: 'RELEASE_PENDING' },
    });
    expect(wrote('left')).toEqual(['setMode']);
  });

  it('is not stopped by a release on a separate handle', async () => {
    await confirmCard(bench, HANDLES);
    releaseOther();
    const answer = await coach(['left']);
    expect(answer.ok).toBe(true);
    expect(answer).not.toHaveProperty('stopped');
    expect(wrote('left')).toHaveLength(4);
  });
});

describe('a slot that changes hands between two writes', () => {
  it.each<[string, () => void]>([
    [
      'takes another client',
      () => void (slotOf('left').client = { ...slotOf('left').client } as never),
    ],
    ['is removed', () => void bench.state.slots.delete('left')],
  ])('gets no more writes, and neither does the other, when it %s', async (_what, change) => {
    const arm = vi.spyOn(slotOf('left').modeRevertGuard, 'arm');
    afterModes(change);
    expect(await coach()).toMatchObject({ ok: false, stopped: { code: 'UNIT_CHANGED' } });
    expect(bench.writes).toHaveLength(2);
    expect(arm).not.toHaveBeenCalled();
  });

  it.each<[string, Side[], () => void]>([
    ['both slots are swapped', ['left', 'right'], swap],
    [
      'the one slot named takes another client',
      ['right'],
      () => void (slotOf('right').client = { ...slotOf('right').client } as never),
    ],
    ['the one slot named is removed', ['right'], () => void bench.state.slots.delete('right')],
  ])('says so when %s during the mode write', async (_what, slots, change) => {
    // The right unit is sent its mode last, so every mode write is still pending here.
    units.right.answers.setMode = (report) => {
      report();
      change();
    };
    const { ok, stopped } = await coach(slots);
    expect(ok).toBe(false);
    expect(stopped).toMatchObject({ code: 'UNIT_CHANGED' });
    expect(stopped?.units).toEqual(slots.map((slot) => ({ slot, ...ONLY_MODE })));
    expect(bench.writes).toHaveLength(slots.length);
  });

  it('says so too when it has its own unit back before the other one goes on', async () => {
    const { client } = slotOf('right');
    units.right.answers.setMode = (report) => {
      report();
      slotOf('right').client = { ...client } as never;
      setTimeout(() => void (slotOf('right').client = client), 1);
    };
    units.left.answers.setMode = async (report) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      report();
    };
    expect(await coach()).toMatchObject({ ok: false, stopped: { code: 'UNIT_CHANGED' } });
    expect(slotOf('right').client).toBe(client);
    expect(bench.writes).toHaveLength(2);
  });

  it('gets none at all when it changed before the first one', async () => {
    const { store } = bench.state;
    const real = store.listExerciseSetups.bind(store);
    const { client } = slotOf('left');
    vi.spyOn(store, 'listExerciseSetups').mockImplementation((key) => {
      slotOf('left').client = { ...client } as never;
      return real(key);
    });
    vi.spyOn(store, 'listTrainingDayInstants').mockImplementation(() => {
      slotOf('left').client = { ...client } as never;
      return Promise.resolve([]);
    });
    const answer = await coach(['left']);
    expect(answer).toMatchObject({ ok: false, stopped: { code: 'UNIT_CHANGED' } });
    expect(bench.writes).toEqual([]);
  });
});

it.each(SIDES)('refuses a tap while the %s unit is still releasing', async (side) => {
  release(side);
  expect(await tap()).toMatchObject({ outcome: 'refused', error: 'release_pending' });
  expect(bench.writes).toEqual([]);
});
