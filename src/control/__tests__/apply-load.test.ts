// "Apply planned load" and the -5 / +5 steps (VW-1143) through the real runner and the real
// cascade, on synthetic units. The plan is 90 lb on a shared bar: 45 on each unit.
//
// MUTATION CONTROL: `apply-load.test.mutations.json`.

import { TrainingMode } from '@voltras/node-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../logger.js';
import type { ChannelEvent } from '../../state/channel-publisher.js';
import { markGuidedLoadExitFailed } from '../../state/load-state.js';
import { applyLoadCommand, stepLoadCommand } from '../apply-load.js';
import { readFreshness } from '../freshness.js';
import type { LoadOffer } from '../offered-load.js';
import { readOfferedLoad } from '../read-offer.js';
import { releaseLoad } from '../release-load.js';
import type { ControlCommand } from '../run-command.js';
import { takeLoads, type LoadUnit } from './fixtures/load-units.js';
import {
  BAR,
  confirmCard,
  HANDLES,
  openPress,
  planPress,
  PRESS,
  seedTraining,
} from './fixtures/offered-lift.js';
import { planLift, setUpBench, type Bench } from './fixtures/workout-bench.js';

const SIDES = ['left', 'right'] as const;
type Side = (typeof SIDES)[number];
const FLY = 'cable-chest-fly';
const LOST = "Not confirmed. Do not lift. Check the unit's screen.";

let bench: Bench;
let units: Record<Side, LoadUnit>;
let apply: ControlCommand;
let step: ControlCommand;

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
  apply = applyLoadCommand(bench.deps);
  step = stepLoadCommand(bench.deps);
  await planTotal(90);
  await confirmCard(bench, BAR);
  for (const side of SIDES) await openPress(bench, side);
  units = { left: takeLoads(bench, 'left', 20), right: takeLoads(bench, 'right', 20) };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

const planTotal = (targetWeightLbs: number) =>
  planPress(bench, { targetWeightLbs, targetWeightScale: 'bar_total' });
const planEach = async (targetWeightLbs: number) => {
  await planPress(bench, { targetWeightLbs, targetWeightScale: 'each_unit' });
  await confirmCard(bench, HANDLES);
};
const hold = (left: number, right = left) => {
  units.left.settings.weight = left;
  units.right.settings.weight = right;
  for (const side of SIDES)
    bench.live(side).applySettings({ weightLbs: units[side].settings.weight });
};
const limit = (loadLimitLbs: number) => {
  bench.state.config = { ...bench.state.config, loadLimitLbs };
};
const screen = () => readFreshness(bench.state.slots.values(), 'boot-1', Date.now());

/** What the snapshot shows, as a tap sends it. */
async function shown() {
  const { id, perUnitLbs } = (await readOfferedLoad(bench.state)) as LoadOffer;
  return { offerId: id, shownLbs: perUnitLbs };
}
const tapApply = async (extra: object = {}) => bench.tap(apply, { ...(await shown()), ...extra });
const tapStep = (deltaLbs: number, shownLbs: number, extra: object = {}) =>
  bench.tap(step, { deltaLbs, shownLbs, ...extra });

const weights = () => bench.writes.filter((write) => write.startsWith('setWeight'));
const refused = (error: string) => ({ outcome: 'refused', error });

async function refuses(tap: Promise<unknown>, error: string): Promise<void> {
  expect(await tap).toMatchObject(refused(error));
  expect(bench.writes).toEqual([]);
}

/** Run `change` once, inside the command: after the runner looked, and before the last check. */
function duringTheTap(change: () => void): void {
  const { store } = bench.state;
  const real = store.listExerciseSetups.bind(store);
  vi.spyOn(store, 'listExerciseSetups').mockImplementationOnce((key) => {
    change();
    return real(key);
  });
}

describe('apply planned load', () => {
  it('sets half a bar total on each unit, and is ok once both report it', async () => {
    const report = await tapApply();
    expect(report).toMatchObject({ outcome: 'ok', result: { perUnitLbs: 45, slots: SIDES } });
    expect(weights()).toEqual(['setWeight:left:45', 'setWeight:right:45']);
  });

  it('rounds an odd total down', async () => {
    await planTotal(91);
    expect(await tapApply()).toMatchObject({ outcome: 'ok' });
    expect(weights()).toEqual(['setWeight:left:45', 'setWeight:right:45']);
  });

  it('writes the four settings and nothing else, so no motor is switched on', async () => {
    await tapApply();
    const names = new Set(bench.writes.map((write) => write.split(':')[0]));
    expect([...names].sort()).toEqual(['setChains', 'setEccentric', 'setMode', 'setWeight']);
    expect(bench.writes).toHaveLength(8);
  });

  it('sets the return load when that is the lower one', async () => {
    await seedTraining(bench, 65, 60);
    await seedTraining(bench, 3, 20);
    expect(await tapApply()).toMatchObject({ outcome: 'ok', result: { perUnitLbs: 20 } });
    expect(weights()).toEqual(['setWeight:left:20', 'setWeight:right:20']);
  });

  it('writes to the named unit only, on a lift that uses one', async () => {
    await planPress(bench, { targetWeightLbs: 40, targetWeightScale: 'each_unit' });
    await confirmCard(bench, { anchor: 'low', units: 1, unitSlot: 'right' });
    expect(await tapApply()).toMatchObject({ outcome: 'ok', result: { slots: ['right'] } });
    expect(bench.writes.every((write) => write.includes(':right:'))).toBe(true);
  });

  it('compares the number shown, and never uses it', async () => {
    await refuses(tapApply({ shownLbs: 50 }), 'offer_changed');
    await refuses(tapApply({ shownLbs: 90 }), 'offer_changed');
  });

  it('is refused when the plan or the card changed after the screen was drawn', async () => {
    const first = await shown();
    await planPress(bench, { targetWeightLbs: 90.5, targetWeightScale: 'bar_total' });
    await refuses(bench.tap(apply, first), 'offer_changed');
    const second = await shown();
    await confirmCard(bench, BAR, '2026-01-02T00:00:00.000Z');
    await refuses(bench.tap(apply, second), 'offer_changed');
  });

  it('is refused when there is no offer, with the reason', async () => {
    const before = await shown();
    await planPress(bench, { targetWeightLbs: 140 });
    await refuses(bench.tap(apply, before), 'scale_unknown');
    await confirmCard(bench, HANDLES);
    await refuses(bench.tap(apply, before), 'scale_not_stored');
  });

  it('is refused on one unit too, for an old number that may have been a bar total', async () => {
    const before = await shown();
    await planPress(bench, { targetWeightLbs: 140 });
    await confirmCard(bench, { anchor: 'low', units: 1, unitSlot: 'right' });
    await refuses(bench.tap(apply, before), 'scale_not_stored');
  });

  it('is refused over the load limit, for one unit', async () => {
    const before = await shown();
    limit(44);
    await refuses(bench.tap(apply, before), 'over_load_limit');
  });

  it('takes no other field', async () => {
    for (const extra of [{ weightLbs: 5 }, { mode: 'Damper' }, { slots: ['left'] }]) {
      expect(await tapApply(extra)).toMatchObject({ kind: 'invalid' });
    }
    expect(bench.writes).toEqual([]);
  });
});

describe('-5 and +5', () => {
  it('move each unit by 5 from the number they report', async () => {
    expect(await tapStep(5, 20)).toMatchObject({ outcome: 'ok', result: { perUnitLbs: 25 } });
    expect(await tapStep(-5, 25)).toMatchObject({ outcome: 'ok', result: { perUnitLbs: 20 } });
    const moves = [
      'setWeight:left:25',
      'setWeight:right:25',
      'setWeight:left:20',
      'setWeight:right:20',
    ];
    expect(weights()).toEqual(moves);
  });

  it('move the load once for two +5 taps from one screen', async () => {
    const freshness = screen();
    expect(await tapStep(5, 20, { freshness })).toMatchObject({ outcome: 'ok' });
    expect(await tapStep(5, 20, { freshness })).toMatchObject(refused('load_changed'));
    expect(weights()).toEqual(['setWeight:left:25', 'setWeight:right:25']);
  });

  it('go 10 lb over the offered load and no further, however many taps', async () => {
    hold(45);
    expect(await tapStep(5, 45)).toMatchObject({ outcome: 'ok' });
    expect(await tapStep(5, 50)).toMatchObject({ outcome: 'ok', result: { perUnitLbs: 55 } });
    bench.writes.length = 0;
    await refuses(tapStep(5, 55), 'over_tap_ceiling');
  });

  it('stop at 11 lb over', async () => {
    hold(51);
    await refuses(tapStep(5, 51), 'over_tap_ceiling');
  });

  it('measure the ceiling from the plan as it is now', async () => {
    hold(45);
    await planTotal(60);
    await refuses(tapStep(5, 45), 'over_tap_ceiling');
  });

  it('go down from any load, over the ceiling and over the limit', async () => {
    hold(120);
    limit(100);
    expect(await tapStep(-5, 120)).toMatchObject({ outcome: 'ok', result: { perUnitLbs: 115 } });
  });

  it('stay within 5 and 200', async () => {
    await planEach(195);
    hold(196);
    await refuses(tapStep(5, 196), 'out_of_range');
    hold(9);
    await refuses(tapStep(-5, 9), 'out_of_range');
    hold(195);
    expect(await tapStep(5, 195)).toMatchObject({ outcome: 'ok', result: { perUnitLbs: 200 } });
    hold(10);
    expect(await tapStep(-5, 10)).toMatchObject({ outcome: 'ok', result: { perUnitLbs: 5 } });
  });

  it('hold a step up to the limit on one unit', async () => {
    limit(50);
    hold(46);
    await refuses(tapStep(5, 46), 'over_load_limit');
    hold(45);
    expect(await tapStep(5, 45)).toMatchObject({ outcome: 'ok' });
  });

  it('go down but not up when the plan has no number to read', async () => {
    await planPress(bench, { targetWeightLbs: 140 });
    await refuses(tapStep(5, 20), 'scale_unknown');
    expect(await tapStep(-5, 20)).toMatchObject({ outcome: 'ok', result: { perUnitLbs: 15 } });
  });

  it('go nowhere when no card says how the units are used', async () => {
    await confirmCard(bench, { anchor: 'low' });
    await refuses(tapStep(-5, 20), 'units_not_stated');
    await refuses(tapStep(5, 20), 'units_not_stated');
  });

  it('are refused when a pair reports two loads, and apply may still set both', async () => {
    hold(20, 25);
    await refuses(tapStep(5, 20), 'loads_differ');
    await refuses(tapStep(-5, 25), 'loads_differ');
    expect(await tapApply()).toMatchObject({ outcome: 'ok' });
  });

  it('are refused when a unit has not reported its load', async () => {
    delete units.left.settings.weight;
    delete units.right.settings.weight;
    await refuses(tapStep(-5, 20), 'settings_unknown');
  });

  it('take 5 or -5 and nothing else', async () => {
    for (const delta of [10, 0, 2.5]) {
      expect(await tapStep(delta, 20)).toMatchObject({ kind: 'invalid' });
    }
    expect(await tapStep(5, 20, { offerId: 'x' })).toMatchObject({ kind: 'invalid' });
    expect(bench.writes).toEqual([]);
  });
});

describe.each(SIDES)('nothing is written to either unit when the %s one', (side) => {
  const taps = { apply: () => tapApply(), step: () => tapStep(-5, 20) };
  const set = (changes: object) => () => void Object.assign(units[side].settings, changes);
  const forget = (field: keyof LoadUnit['settings']) => () =>
    void delete units[side].settings[field];

  it.each<[string, string, () => void]>([
    ['is in another mode', 'other_mode', set({ mode: TrainingMode.Damper })],
    ['has not reported its mode', 'settings_unknown', forget('mode')],
    ['has chains', 'extra_load', set({ chains: 5 })],
    ['has not reported its chains', 'settings_unknown', forget('chains')],
    ['has inverse chains', 'extra_load', set({ inverseChains: 5 })],
    ['has not reported its inverse chains', 'settings_unknown', forget('inverseChains')],
    ['has an eccentric load', 'extra_load', set({ eccentric: 5 })],
    ['has a lighter eccentric', 'extra_load', set({ eccentric: -5 })],
    ['has not reported its eccentric', 'settings_unknown', forget('eccentric')],
  ])('%s', async (_what, error, change) => {
    change();
    await refuses(taps.apply(), error);
    await refuses(taps.step(), error);
  });

  it('reconnected and has reported its load alone, whatever was known before', async () => {
    const { live } = bench.state.slots.get(side)!;
    live.applySettings({
      chainSettingLbs: 0,
      inverseChainSettingLbs: 0,
      trainingMode: 'WeightTraining',
    });
    units[side].settings = { weight: 20 };
    await refuses(taps.apply(), 'settings_unknown');
    await refuses(taps.step(), 'settings_unknown');
  });

  it('left the mode it was asked for', async () => {
    const { modeRevertGuard } = bench.state.slots.get(side)!;
    const abort = { requested: TrainingMode.Damper, actual: TrainingMode.WeightTraining };
    vi.spyOn(modeRevertGuard, 'peekAbort').mockReturnValue({ ...abort, timestampMs: 0 });
    await refuses(taps.apply(), 'other_mode');
  });

  // Each happens after the runner's own check, so only the command's check can catch it.
  const motor = (motorState: string) => () => void (units[side].client.motorState = motorState);
  const openSet = () =>
    bench.live(side).startSet({ setId: 's', startedAt: '', reps: [], status: 'active' } as never);
  it.each<[string, string, () => void]>([
    ['engages', 'may_be_loaded', motor('engaged')],
    ['stops saying if it is loaded', 'may_be_loaded', motor('unknown')],
    [
      'may still run a guided load',
      'may_be_loaded',
      () => markGuidedLoadExitFailed(bench.state.slots.get(side)!),
    ],
    ['opens a set', 'set_open', openSet],
    ['drops', 'unit_missing', () => void (units[side].client.isConnected = false)],
  ])('%s during the tap', async (_what, error, change) => {
    duringTheTap(change);
    await refuses(taps.step(), error);
  });

  it('reads unknown before the tap', async () => {
    motor('unknown')();
    await refuses(taps.step(), 'engaged');
  });
});

describe('a repeat of a tap made for another lift or session', () => {
  const both = async (
    tool: 'session.set_exercise' | 'session.end' | 'session.start',
    args = {},
  ) => {
    for (const slot of SIDES) await bench.deps.handlers[tool]({ slot, ...args });
  };
  const changeLift = async () => {
    await planLift(bench.state, 'day-a', FLY, 2);
    await both('session.set_exercise', { exerciseId: FLY });
  };
  const newSession = async () => {
    await both('session.end');
    await both('session.start', { exerciseId: PRESS });
    for (const slot of SIDES) {
      const { sessionId } = bench.live(slot).session!;
      const link = { sessionId, workoutTemplateId: 'day-a' };
      await bench.deps.handlers['plan.attach_to_session'](link);
    }
  };

  it.each([
    ['another lift', changeLift, 'exercise_changed'],
    ['a new session', newSession, 'session_changed'],
  ])('is refused on %s, for the planned load and for a step', async (_name, change, error) => {
    const first = { ...(await shown()), freshness: screen() };
    await change();
    await refuses(bench.tap(apply, first), error);
    await refuses(tapStep(5, 20, { freshness: first.freshness }), error);
  });

  it.each([
    // The fly has no setup card, so it has no offer at all.
    ['another lift', changeLift, 'units_not_stated'],
    ['a new session', newSession, 'offer_changed'],
  ])(
    'never sets the old planned load on %s, even from a new screen',
    async (_name, change, error) => {
      const first = await shown();
      await change();
      await refuses(bench.tap(apply, first), error);
    },
  );
});

describe('a load that is not confirmed', () => {
  /** Failed, with no claim about either side, and no unit was written twice. */
  async function fails(error: string): Promise<void> {
    const report = await tapApply();
    expect(report).toMatchObject({ outcome: 'failed', error, message: LOST });
    const endedAt = expect.any(Number) as number;
    // A handover can leave a write behind, so nothing says when that one was over.
    const end = error === 'LEASE_LOST' ? {} : { endedAt };
    const result = { perUnitLbs: 45, slots: SIDES, ...end };
    expect((report as { result: unknown }).result).toEqual(result);
    expect(new Set(weights()).size).toBe(weights().length);
  }

  it.each(SIDES)('is a write that fails on the %s unit', async (side) => {
    units[side].answers.setWeight = () => Promise.reject(new Error('synthetic failure'));
    await fails('CASCADE_FAILED');
  });

  it.each(SIDES)('is another load reported by the %s unit', async (side) => {
    units[side].answers.setChains = (report) => {
      units[side].settings.chains = 10;
      report();
      units[side].settings.chains = 10;
    };
    await fails('extra_load');
  });

  it.each(SIDES)('is a %s unit that reports nothing', async (side) => {
    units[side].answers.setWeight = () => undefined;
    await fails('READ_BACK_MISMATCH');
  });

  it.each(SIDES)('is a %s unit that engages, or stops saying, while it is set', async (side) => {
    units[side].answers.setChains = (report) => {
      units[side].client.motorState = 'unknown';
      report();
    };
    await fails('may_be_loaded');
  });

  it.each(SIDES)('is a %s unit that drops after it reported', async (side) => {
    units[side].answers.setChains = (report) => {
      report();
      units[side].client.isConnected = false;
    };
    await fails('unit_missing');
  });

  it.each(SIDES)('is a %s unit whose load moved again after it reported', async (side) => {
    units[side].answers.setChains = (report) => {
      report();
      units[side].settings.weight = 60;
    };
    await fails('load_changed');
  });

  it('is a handover to another client half way', async () => {
    units.right.answers.setMode = (report) => {
      report();
      bench.state.lease.steal('other');
    };
    await fails('LEASE_LOST');
  });

  it('is told to the coach as not confirmed, with no number', async () => {
    const heard: ChannelEvent[] = [];
    const channels = { publish: (event: ChannelEvent) => void heard.push(event) };
    bench.state.channels = { ...channels, forSlot: () => bench.state.channels } as never;
    units.left.answers.setWeight = () => Promise.reject(new Error('synthetic failure'));
    await tapApply();
    const [tap, ...more] = heard.filter(({ meta }) => meta.event_type === 'ui_action');
    expect(tap.meta).toMatchObject({ action: 'control.apply_offered_load', confirmed: 'false' });
    expect([more, tap.content.includes('45')]).toEqual([[], false]);
  });
});

describe('release load', () => {
  it('goes out while a unit is still being set', async () => {
    let settle: () => void = () => undefined;
    units.left.answers.setWeight = (report) =>
      new Promise((resolve) => {
        settle = () => resolve(report());
      });
    const tap = tapApply();
    await vi.waitFor(() => expect(weights()).toContain('setWeight:left:45'));
    expect(await releaseLoad(bench.state)).toMatchObject({ ok: true });
    settle();
    await tap;
  });
});
