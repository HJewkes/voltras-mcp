// The app's real-unit switch on the real engine (VW-1301): what it lets a tap do at each level, and
// that the buttons it names are the ones the engine accepts. Synthetic units.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../config.js';
import { setUpBench, type Bench } from '../../control/__tests__/fixtures/workout-bench.js';
import { readFreshness } from '../../control/freshness.js';
import { installDashboardControl } from '../../control/install.js';
import type { ControlCommand } from '../../control/run-command.js';

const INPUT: Record<string, object> = {
  'control.start_workout': { workoutId: 'day-b' },
  'control.next_exercise': { exerciseId: 'none' },
  'control.skip_exercise': { exerciseId: 'none' },
  'control.apply_offered_load': { offerId: 'none', shownLbs: 20 },
  'control.step_load': { deltaLbs: -5, shownLbs: 20 },
  'control.set_units_joined': { exerciseId: 'none', joined: 'one_bar' },
  'control.set_first_load': { firstId: 'none', perUnitLbs: 20 },
};
let bench: Bench;

afterEach(async () => {
  vi.doUnmock('../../../app/real-units.json');
  vi.resetModules();
  await bench.state.store.close();
});

async function builtWith(level: string) {
  vi.resetModules();
  vi.doMock('../../../app/real-units.json', () => ({ default: { level } }));
  const { UNIT_CONTROLS, UNIT_SETTINGS } = await import('../../../app/runtime/real-units.js');
  bench = await setUpBench();
  bench.connect('left', 'right');
  const { dashboardControl } = loadConfig({ ...UNIT_SETTINGS });
  Object.assign(bench.state, { config: { ...bench.state.config, dashboardControl } });
  return { control: installDashboardControl(bench.state), groups: UNIT_CONTROLS.groups };
}

describe.each(['off', 'workout', 'load', 'nonsense'])('a build at %s', (level) => {
  it('refuses each command that has no button, and no other', async () => {
    const { control, groups } = await builtWith(level);
    const all = Reflect.get(control.commands, 'commands') as ControlCommand[];
    expect(all.length).toBeGreaterThan(6);
    for (const command of all.filter(({ name }) => name !== 'control.connect')) {
      const freshness = readFreshness(bench.state.slots.values(), control.bootId, Date.now());
      const body = { actionId: command.path.slice(13), freshness, ...INPUT[command.name] };
      const answer = await control.commands.submit(command, body, { surface: 'phone' });
      const isOff =
        'report' in answer && 'error' in answer.report && answer.report.error === 'control_off';
      expect(isOff, command.name).toBe(!groups.includes(command.level));
    }
  });

  it('releases', async () => {
    const { control, groups } = await builtWith(level);
    const unloadDevice = vi.fn(() => Promise.resolve());
    Object.assign(bench.state.slots.get('left')!.client, { unloadDevice });
    await control.releaseLoad();
    expect(groups).toContain('release');
    expect(unloadDevice).toHaveBeenCalledTimes(1);
  });
});
