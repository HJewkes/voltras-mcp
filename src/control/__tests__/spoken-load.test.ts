// A spoken weight change (VW-1263) from its words to the units, through the real parser, the real
// loan and the real cascade, on synthetic units. The plan is 90 lb on a shared bar: 45 on each.
//
// MUTATION CONTROL: `spoken-load.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../logger.js';
import type { ChannelEvent } from '../../state/channel-publisher.js';
import type { ServerState } from '../../state/server-state.js';
import { makeVoiceSafety } from '../../tools/voice-safety.js';
import { createWeightFastPath } from '../../tools/voice-weight.js';
import { makeVoiceWeight } from '../../tools/voice-weight-context.js';
import { parseWeightCommand } from '../../voice/weight-command.js';
import { stepLoadCommand } from '../apply-load.js';
import { takeLoads, type LoadUnit } from './fixtures/load-units.js';
import {
  BAR,
  confirmCard,
  HANDLES,
  openPress,
  planPress,
  seedTraining,
} from './fixtures/offered-lift.js';
import { setUpBench, type Bench } from './fixtures/workout-bench.js';

const SIDES = ['left', 'right'] as const;
const LOST = "Not confirmed. Do not lift. Check the unit's screen.";

let bench: Bench;
let units: Record<(typeof SIDES)[number], LoadUnit>;
let events: ChannelEvent[];
let spoken: string[];
let hear: (words: string) => Promise<void>;

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
  await planPress(bench, { targetWeightLbs: 90, targetWeightScale: 'bar_total' });
  await confirmCard(bench, BAR);
  for (const side of SIDES) await openPress(bench, side);
  units = { left: takeLoads(bench, 'left', 40), right: takeLoads(bench, 'right', 40) };
  listen(bench.state);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.state.store.close();
});

function listen(state: ServerState): void {
  events = [];
  spoken = [];
  const channels = { publish: (event: ChannelEvent) => void events.push(event) };
  const context = makeVoiceWeight(state, (text) => void spoken.push(text));
  const handle = createWeightFastPath(channels as never, context);
  hear = (transcript) => {
    const command = parseWeightCommand(transcript);
    if (command === null) throw new Error(`"${transcript}" is not a weight command`);
    return handle({ command, transcript, sttModel: 'test', latencyMs: 1, audioDurationMs: 1 });
  };
}

const hold = (left: number, right = left) => {
  units.left.settings.weight = left;
  units.right.settings.weight = right;
  for (const side of SIDES)
    bench.live(side).applySettings({ weightLbs: units[side].settings.weight });
};
const limit = (loadLimitLbs: number) => {
  bench.state.config = { ...bench.state.config, loadLimitLbs };
};
const useHandles = async (eachLbs = 45) => {
  await planPress(bench, { targetWeightLbs: eachLbs, targetWeightScale: 'each_unit' });
  await confirmCard(bench, HANDLES);
};
const openSet = () =>
  bench.live('left').startSet({ setId: 's', startedAt: '', reps: [], status: 'active' } as never);
const weights = () => bench.writes.filter((write) => write.startsWith('setWeight'));
const both = (lbs: number) => SIDES.map((side) => `setWeight:${side}:${String(lbs)}`);
const eventTypes = () => events.map(({ meta }) => meta.event_type);

/** The words were refused: nothing written, the coach told, and `reply` spoken. */
async function refuses(words: string, reason: string, reply: string | null): Promise<void> {
  await hear(words);
  expect(bench.writes).toEqual([]);
  expect(eventTypes()).toEqual(['voice_command_rejected', 'voice_input']);
  expect(events[0].meta).toMatchObject({ reason, applied: 'false' });
  expect(spoken).toEqual(reply === null ? [] : [reply]);
}

describe('on a shared bar', () => {
  it('sets a total, half on each unit, and says both numbers', async () => {
    await hear('set it to 70');
    expect(weights()).toEqual(both(35));
    expect(spoken).toEqual(['70 total, 35 each.']);
    expect(events).toHaveLength(1);
    expect(events[0].meta).toMatchObject({
      event_type: 'voice_command_applied',
      slots: 'left,right',
      weight_lbs: '35',
      total_lbs: '70',
    });
    expect(events[0].meta.slot).toBeUndefined();
  });

  it.each([
    ['add ten', 45, '90 total, 45 each.'],
    ['drop ten pounds', 35, '70 total, 35 each.'],
    ['heavier', 45, '90 total, 45 each.'],
    ['lighter', 35, '70 total, 35 each.'],
  ])('reads %j as a change to both units together', async (words, each, reply) => {
    await hear(words);
    expect(weights()).toEqual(both(each));
    expect(spoken).toEqual([reply]);
  });

  it.each([
    ['set it to 71', '71 does not split evenly. Say 70 or 72.'],
    ['add five', '5 does not split evenly. Say add 4 or add 6.'],
    ['drop five', '5 does not split evenly. Say drop 4 or drop 6.'],
    ['add one', '1 does not split evenly. Say add 2.'],
  ])('refuses %j, and says what would work', async (words, reply) => {
    await refuses(words, 'uneven', reply);
  });

  it.each(['left to 40', 'right up 10', 'make the left side lighter'])(
    'refuses a named side in %j',
    async (words) => {
      const reply = 'Both sides of the bar change together. Leave out left or right.';
      await refuses(words, 'side_on_a_bar', reply);
    },
  );

  it.each(['set it to 9', 'set it to 401', 'set it to 8'])(
    'refuses %j as something a unit cannot take',
    async (words) => {
      await planPress(bench, { targetWeightLbs: 400, targetWeightScale: 'bar_total' });
      await refuses(words, 'out_of_range', 'A unit cannot be set to that.');
    },
  );

  it('sets both units to one load when they held two, and steps from neither', async () => {
    hold(40, 45);
    await hear('add ten');
    expect(weights()).toEqual([]);
    expect(events[0].meta.reason).toBe('loads_differ');
    await hear('set it to 80');
    expect(weights()).toEqual(both(40));
  });
});

describe('on units with a handle each', () => {
  beforeEach(() => useHandles());

  it('reads a number as the setting of each unit', async () => {
    await hear('set it to 45');
    expect(weights()).toEqual(both(45));
    expect(spoken).toEqual(['45 each.']);
    expect(events[0].meta.total_lbs).toBeUndefined();
  });

  it('takes an odd step', async () => {
    await hear('add five');
    expect(spoken).toEqual(['45 each.']);
  });

  it('changes one side when it is named', async () => {
    await hear('left to 35');
    expect(weights()).toEqual(['setWeight:left:35']);
    expect(spoken).toEqual(['35.']);
    expect(events[0].meta.slot).toBe('left');
  });
});

describe('the limits of a tap', () => {
  const FAR = 'That is too far over the planned load. Ask the coach.';

  it('stop a raise 10 lb over the plan on each unit', async () => {
    await refuses('set it to 112', 'over_tap_ceiling', FAR);
    await hear('set it to 110');
    expect(weights()).toEqual(both(55));
  });

  it('measure a raise from the return load after a break', async () => {
    await seedTraining(bench, 65, 60);
    await seedTraining(bench, 3, 20);
    hold(20);
    await refuses('set it to 62', 'over_tap_ceiling', FAR);
    await hear('set it to 60');
    expect(weights()).toEqual(both(30));
  });

  it("stop a raise over the lifter's own limit on one unit", async () => {
    await planPress(bench, { targetWeightLbs: 80, targetWeightScale: 'bar_total' });
    limit(45);
    await refuses('set it to 92', 'over_load_limit', 'That is over your load limit.');
    await hear('set it to 90');
    expect(weights()).toEqual(both(45));
  });

  it('count a change that raises one unit of two as a raise', async () => {
    hold(60, 100);
    await refuses('set it to 160', 'over_tap_ceiling', FAR);
  });

  it('let a load go down from any height', async () => {
    hold(120);
    limit(100);
    await hear('set it to 220');
    expect(weights()).toEqual(both(110));
  });

  it('refuse a raise with no planned weight, and let the load go down', async () => {
    await planPress(bench, {});
    await refuses(
      'add ten',
      'no_weight',
      'The plan has no weight for this exercise. Ask the coach.',
    );
    await hear('drop ten');
    expect(weights()).toEqual(both(35));
  });

  it('refuse both ways with no setup card', async () => {
    await confirmCard(bench, { anchor: 'low' });
    const reply = 'No setup card says how this exercise uses the units. Ask the coach.';
    await refuses('drop ten', 'units_not_stated', reply);
  });

  it('refuse both ways outside a workout', async () => {
    for (const side of SIDES) await bench.deps.handlers['session.end']({ slot: side });
    await refuses('drop ten', 'no_session', 'No session is open.');
  });
});

describe('a load that may not be changed now', () => {
  it('is left alone during a set, and nothing is said', async () => {
    openSet();
    await refuses('drop ten', 'set_open', null);
  });

  it('is left alone while a unit reads loaded, and nothing is said', async () => {
    units.right.client.motorState = 'engaged';
    await refuses('drop ten', 'engaged', null);
  });

  it('is left alone while a unit has not said if it is loaded', async () => {
    units.right.client.motorState = 'unknown';
    await refuses('drop ten', 'engaged', 'a cable may be loaded');
  });

  it('is left alone while the release of one unit is held, though its motor reads unloaded', async () => {
    const hold = { running: 1, held: true, exitOwed: false, answered: Promise.resolve() };
    bench.state.slots.get('right')!.unloadHold = hold;
    await refuses('drop ten', 'engaged', 'a cable may be loaded');
  });

  it('is left alone while a screen has the units', async () => {
    let end = (): void => undefined;
    const loan = bench.state.lease.borrow(() => new Promise<void>((resolve) => (end = resolve)));
    await refuses('drop ten', 'already_lent', 'another change is still running');
    end();
    await loan;
  });

  it('is left alone when a set opens after the first check', async () => {
    const { store } = bench.state;
    const real = store.listExerciseSetups.bind(store);
    vi.spyOn(store, 'listExerciseSetups').mockImplementationOnce((key) => {
      openSet();
      return real(key);
    });
    await refuses('drop ten', 'set_open', null);
  });

  it('is left alone when it moved while the plan was read', async () => {
    const { store } = bench.state;
    const real = store.getPlannedExercisesForTemplate.bind(store);
    vi.spyOn(store, 'getPlannedExercisesForTemplate').mockImplementationOnce((id) => {
      hold(42);
      return real(id);
    });
    await refuses('add ten', 'load_changed', 'The load just changed. Say it again.');
  });
});

describe('the reply', () => {
  it('says the load only after both units have reported it', async () => {
    let report = (): void => undefined;
    units.right.answers.setWeight = (send) => void (report = send);
    const done = hear('set it to 70');
    await vi.waitFor(() => expect(weights()).toEqual(both(35)));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(spoken).toEqual([]);
    expect(events).toEqual([]);
    report();
    await done;
    expect(spoken).toEqual(['70 total, 35 each.']);
  });

  it('says not to lift when one unit failed, and never says the load', async () => {
    units.right.answers.setWeight = () => Promise.reject(new Error('synthetic failure'));
    await hear('set it to 70');
    expect(spoken).toEqual([LOST]);
    expect(eventTypes()).toEqual(['voice_command_rejected', 'voice_input']);
    expect(events[0].meta.applied).toBe('unknown');
    expect(events[0].content).toContain('NOT CONFIRMED');
  });
});

describe('while a spoken change is being written', () => {
  let report: () => void;
  let done: Promise<void>;
  beforeEach(async () => {
    units.left.answers.setWeight = (send) => void (report = send);
    done = hear('set it to 70');
    await vi.waitFor(() => expect(weights()).toContain('setWeight:left:35'));
  });

  it('no tap and no second spoken change gets the units', async () => {
    const loan = await bench.state.lease.borrow(() => Promise.resolve('ran'));
    expect(loan).toEqual({ ok: false, reason: 'already_lent' });
    await hear('add ten');
    expect(events[0].meta).toMatchObject({ reason: 'already_lent', applied: 'false' });
    report();
    await done;
  });

  it('a spoken stop does not wait for it', async () => {
    bench.writes.length = 0;
    void makeVoiceSafety(bench.state).unload('right');
    await vi.waitFor(() => expect(bench.writes).toContain('write:right'));
    expect(spoken).toEqual([]);
    report();
    await done;
  });
});

describe('"cancel"', () => {
  it('puts both units back to the load before the last spoken change', async () => {
    await hear('set it to 70');
    await hear('cancel');
    expect(weights()).toEqual([...both(35), ...both(40)]);
    expect(spoken.at(-1)).toBe('80 total, 40 each.');
  });

  it('goes back once only', async () => {
    await hear('set it to 70');
    await hear('cancel');
    await hear('cancel');
    expect(spoken.at(-1)).toBe('There is no earlier load to go back to.');
    expect(weights()).toHaveLength(4);
  });

  it('passes the ceiling of a raise', async () => {
    hold(80);
    await hear('set it to 70');
    bench.writes.length = 0;
    events.length = 0;
    spoken.length = 0;
    const reply = 'That is too far over the planned load. Ask the coach.';
    await refuses('cancel', 'over_tap_ceiling', reply);
  });

  it('is refused during a set', async () => {
    await hear('set it to 70');
    bench.writes.length = 0;
    events.length = 0;
    spoken.length = 0;
    openSet();
    await refuses('cancel', 'set_open', null);
  });

  it('is refused on another exercise', async () => {
    await hear('set it to 70');
    await planPress(bench, { exerciseId: 'cable-chest-fly', targetWeightLbs: 90 }, 'day-a-2');
    const { store } = bench.state;
    const real = store.listExerciseSetups.bind(store);
    vi.spyOn(store, 'listExerciseSetups').mockImplementation(async ({ userId }) =>
      (await real({ userId, exerciseId: 'cable-chest-press' })).map((row) => ({
        ...row,
        exerciseId: 'cable-chest-fly',
      })),
    );
    for (const side of SIDES) {
      await bench.deps.handlers['session.set_exercise']({
        slot: side,
        exerciseId: 'cable-chest-fly',
      });
    }
    bench.writes.length = 0;
    await hear('cancel');
    expect(weights()).toEqual([]);
    expect(events.at(-2)!.meta.reason).toBe('nothing_to_undo');
  });

  it('has nothing to go back to after a change that was not confirmed', async () => {
    await hear('set it to 70');
    units.right.answers.setWeight = () => Promise.reject(new Error('synthetic failure'));
    await hear('set it to 60');
    delete units.right.answers.setWeight;
    await hear('cancel');
    expect(events.at(-2)!.meta.reason).toBe('nothing_to_undo');
  });
});

it('a tap on the step button passes the same ceiling', async () => {
  hold(55);
  const step = stepLoadCommand(bench.deps);
  expect(await bench.tap(step, { deltaLbs: 5, shownLbs: 55 })).toMatchObject({
    outcome: 'refused',
    error: 'over_tap_ceiling',
  });
});
