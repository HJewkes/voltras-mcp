// The level switches commands off in the engine too, and not only on the web route: an app sends its
// commands straight to the runner (VW-1301). Synthetic units.
//
// MUTATION CONTROL: `command-levels.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DashboardControlLevel } from '../../config.js';
import { readFreshness } from '../freshness.js';
import { installDashboardControl } from '../install.js';
import { setUpBench, type Bench } from './fixtures/workout-bench.js';

const WORKOUT = [
  'connect',
  'start-workout',
  'continue-workout',
  'end-workout',
  'next-exercise',
  'skip-exercise',
];
const LOAD = ['apply-offered-load', 'step-load', 'set-units-joined', 'set-first-load'];
/** What each command takes. Any answer but `control_off` means it was let through. */
const INPUT: Record<string, object> = {
  'start-workout': { workoutId: 'day-b' },
  'continue-workout': { id: 'none' },
  'next-exercise': { exerciseId: 'none' },
  'skip-exercise': { exerciseId: 'none' },
  'apply-offered-load': { offerId: 'none', shownLbs: 20 },
  'step-load': { deltaLbs: -5, shownLbs: 20 },
  'set-units-joined': { exerciseId: 'none', joined: 'one_bar' },
  'set-first-load': { firstId: 'none', perUnitLbs: 20 },
};
let bench: Bench;

beforeEach(async () => {
  bench = await setUpBench();
  bench.connect('left', 'right');
});
afterEach(() => bench.state.store.close());

function controlAt(dashboardControl: DashboardControlLevel) {
  const { state } = bench;
  Object.assign(state, { config: { ...state.config, dashboardControl } });
  return installDashboardControl(state);
}

async function send(level: DashboardControlLevel, name: string) {
  const { commands, bootId } = controlAt(level);
  const freshness = readFreshness(bench.state.slots.values(), bootId, Date.now());
  const body = { actionId: `${level}-${name}`, freshness, ...INPUT[name] };
  const command = commands.commandAt(`/api/control/${name}`)!;
  return commands.submit(command, body, { surface: 'phone' });
}

const off = { kind: 'report', report: { outcome: 'refused', error: 'control_off' } };

describe('a command sent straight to the engine', () => {
  it.each(LOAD)('is refused at level workout: %s', async (name) => {
    const claim = vi.spyOn(bench.state.store, 'claimUiAction');
    expect(await send('workout', name)).toMatchObject(off);
    expect(claim).not.toHaveBeenCalled();
    expect(bench.writes).toEqual([]);
  });

  it.each([...WORKOUT, ...LOAD])(
    'is refused at level off and at level release: %s',
    async (name) => {
      expect(await send('off', name)).toMatchObject(off);
      expect(await send('release', name)).toMatchObject(off);
    },
  );

  it.each(WORKOUT.filter((name) => name !== 'connect'))(
    'is let through at level workout: %s',
    async (name) => expect(await send('workout', name)).not.toMatchObject(off),
  );

  it.each(LOAD)('is let through at level load: %s', async (name) => {
    expect(await send('load', name)).not.toMatchObject(off);
  });

  it('covers every command there is', () => {
    const all = Reflect.get(controlAt('load').commands, 'commands') as { path: string }[];
    const names = all.map(({ path }) => path.replace('/api/control/', ''));
    expect(names.sort()).toEqual([...WORKOUT, ...LOAD].sort());
  });
});

it.each(['off', 'workout', 'load'] as const)('a release works at level %s', async (level) => {
  const unloadDevice = vi.fn(() => Promise.resolve());
  Object.assign(bench.state.slots.get('right')!.client, { unloadDevice });
  const { sides } = await controlAt(level).releaseLoad();
  expect(unloadDevice).toHaveBeenCalledTimes(1);
  expect(sides.map(({ slot }) => slot).sort()).toEqual(['left', 'right']);
});
