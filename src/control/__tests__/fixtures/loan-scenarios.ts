// The commands of the lost-loan recording (VW-1301), each on two synthetic units. The plan is made
// up: 90 lb on a shared bar, 45 on each unit.

import { fence, LeaseLostError, waitFenced } from '../../../state/lease-fence.js';
import { setAsideUnit, takeBackUnit } from '../../../state/set-aside.js';
import { makeVoiceWeight } from '../../../tools/voice-weight-context.js';
import { installDashboardControl } from '../../install.js';
import { readOfferedLoad } from '../../read-offer.js';
import type { LoadOffer, NoOffer } from '../../offered-load.js';
import { controlCommand, type CommandResult } from '../../run-command.js';
import type { WorkoutDeps } from '../../workout-sessions.js';
import { takeLoads, type LoadUnit } from './load-units.js';
import { reportLater, type LoanWorld } from './loan-world.js';
import { BAR, confirmCard, openPress, planPress, PRESS } from './offered-lift.js';
import { failStore, planLift, type Bench } from './workout-bench.js';

const SIDES = ['left', 'right'] as const;
const FLY = 'cable-chest-fly';
const IDLE_MS = 7 * 3_600_000;
const START = '/api/control/start-workout';
const END = '/api/control/end-workout';

export interface Scenario {
  name: string;
  /** The route of the command, for the check that none is left out. */
  path?: string;
  /** Runs before anything is watched. */
  prepare(bench: Bench, world: () => LoanWorld): Promise<object | void>;
  /** Runs once the world is watched, before the command. */
  arrange?(bench: Bench, world: LoanWorld): void;
  /** Before the next set, when that set needs both units again. */
  afterwards?(bench: Bench): void;
  /** In place of a tap on `path`. */
  run?(bench: Bench, world: LoanWorld): Promise<unknown>;
}

export const tapPath = (bench: Bench, path: string, input: object = {}): Promise<unknown> =>
  bench.tap(installDashboardControl(bench.state).commands.commandAt(path)!, input);

async function openBoth(bench: Bench): Promise<void> {
  for (const side of SIDES) await openPress(bench, side);
}

function goOnWithoutLeft(bench: Bench): void {
  bench.live('left').applySettings({ deviceId: 'unit-left' });
  Object.assign(bench.state.slots.get('left')!.client, { isConnected: false });
  setAsideUnit(bench.state, 'unit-left');
}

function connectLeftAgain(bench: Bench): void {
  Object.assign(bench.state.slots.get('left')!.client, { isConnected: true });
  takeBackUnit(bench.state, 'unit-left');
}

async function openIdle(bench: Bench): Promise<void> {
  await openBoth(bench);
  const startedAt = new Date(Date.now() - IDLE_MS).toISOString();
  for (const side of SIDES) bench.live(side).session!.startedAt = startedAt;
}

async function openLoaded(bench: Bench, world: () => LoanWorld): Promise<void> {
  await planPress(bench, { targetWeightLbs: 90, targetWeightScale: 'bar_total' });
  await confirmCard(bench, BAR);
  await openBoth(bench);
  const later = reportLater(world);
  for (const side of SIDES) {
    const { answers } = takeLoads(bench, side, 40);
    Object.assign(answers, {
      setMode: later,
      setWeight: later,
      setEccentric: later,
      setChains: later,
    });
  }
}

/** A rep opens a set on the left unit after the command's last look, as it marks the workout done. */
function openSetOnce(bench: Bench, world: LoanWorld): void {
  let isDone = false;
  const unit = bench.state.slots.get('left')!.client as unknown as { motorState: string };
  world.beforeStore('putProgramAssignmentIfAbsent', () => {
    if (isDone) return;
    isDone = true;
    const { sessionId } = bench.live('left').session!;
    const set = { setId: 'set-1', sessionId, startedAt: new Date().toISOString(), reps: [] };
    bench.live('left').startSet({ ...set, status: 'active' } as never);
    unit.motorState = 'engaged';
  });
}

/** No command of today waits on its fence, so this one stands in for the next that does. */
function waitOnFence(bench: Bench, world: LoanWorld): Promise<unknown> {
  const run = async ({ state }: WorkoutDeps): Promise<CommandResult> => {
    await state.store.listOpenSessions();
    const held = fence(state, 'test');
    void world.wait(3000, () => undefined);
    try {
      await waitFenced(3000, held, 'left');
      world.effect('the wait ran to its end');
    } catch (err) {
      if (err instanceof LeaseLostError) world.effect('the wait was cut short');
      throw err;
    } finally {
      held.dispose();
    }
    return { outcome: 'ok', result: null };
  };
  const spec = { name: 'control.test_wait', path: '/api/control/t', level: 'load' } as const;
  return bench.tap(controlCommand({ ...spec, input: {}, run: (_input, units) => run(units) }));
}

export const SCENARIOS: readonly Scenario[] = [
  {
    name: 'start workout',
    path: START,
    prepare: async (bench) => {
      bench.connect(...SIDES);
      return { workoutId: 'day-a' };
    },
  },
  {
    name: 'start workout, when the plan cannot be linked',
    path: START,
    prepare: async (bench) => {
      bench.connect(...SIDES);
      failStore(bench.state, 'putProgramAssignmentIfAbsent', 1, 99);
      return { workoutId: 'day-a' };
    },
  },
  {
    name: 'next exercise',
    path: '/api/control/next-exercise',
    prepare: async (bench) => {
      await planLift(bench.state, 'day-a', FLY, 2);
      await openBoth(bench);
      return { exerciseId: FLY };
    },
  },
  {
    name: 'start workout, past a lift to skip',
    path: START,
    prepare: async (bench) => {
      await planLift(bench.state, 'day-a', FLY, 2);
      bench.connect(...SIDES);
      await confirmCard(bench, BAR);
      return { workoutId: 'day-a', skipExerciseIds: [PRESS] };
    },
    arrange: goOnWithoutLeft,
    afterwards: connectLeftAgain,
  },
  {
    name: 'skip exercise',
    path: '/api/control/skip-exercise',
    prepare: async (bench) => {
      await planLift(bench.state, 'day-a', FLY, 2);
      await openBoth(bench);
      await confirmCard(bench, BAR, undefined, FLY);
      return { exerciseId: FLY };
    },
    arrange: goOnWithoutLeft,
    afterwards: connectLeftAgain,
  },
  { name: 'end workout', path: END, prepare: openBoth },
  {
    name: 'end workout, with nothing recorded since the tap that started it',
    path: END,
    prepare: async (bench) => {
      bench.connect(...SIDES);
      await tapPath(bench, START, { workoutId: 'day-a' });
    },
  },
  {
    name: 'end workout, as a rep opens a set',
    path: END,
    prepare: async (bench) => {
      await openBoth(bench);
      const client = bench.state.slots.get('left')!.client as unknown as LoadUnit['client'];
      const endSet = () => Promise.resolve(void (client.motorState = 'unloaded'));
      Object.assign(client, { endSet });
    },
    arrange: openSetOnce,
  },
  { name: 'end workout, with both sessions idle for hours', path: END, prepare: openIdle },
  {
    name: 'end workout, both idle, when the store takes no end',
    path: END,
    prepare: async (bench) => {
      await openIdle(bench);
      failStore(bench.state, 'putSession', 1, 99);
    },
  },
  {
    name: 'apply the planned load',
    path: '/api/control/apply-offered-load',
    prepare: async (bench, world) => {
      await openLoaded(bench, world);
      const { id, perUnitLbs } = (await readOfferedLoad(bench.state)) as LoadOffer;
      return { offerId: id, shownLbs: perUnitLbs };
    },
  },
  {
    name: 'step the load down',
    path: '/api/control/step-load',
    prepare: async (bench, world) => {
      await openLoaded(bench, world);
      return { deltaLbs: -5, shownLbs: 40 };
    },
  },
  {
    name: 'set a first load',
    path: '/api/control/set-first-load',
    prepare: async (bench, world) => {
      await openLoaded(bench, world);
      await planPress(bench, {});
      const { first } = (await readOfferedLoad(bench.state)) as NoOffer;
      return { firstId: first!.id, perUnitLbs: 45 };
    },
  },
  {
    name: 'say how the units are joined',
    path: '/api/control/set-units-joined',
    prepare: async (bench) => {
      await planPress(bench, {});
      await openBoth(bench);
      return { exerciseId: PRESS, joined: 'one_bar' };
    },
  },
  {
    name: 'a spoken load',
    prepare: openLoaded,
    run: ({ state }) => makeVoiceWeight(state, () => undefined).change({ kind: 'to', lbs: 70 }),
  },
  { name: 'a wait on a fence', prepare: openBoth, run: waitOnFence },
];
