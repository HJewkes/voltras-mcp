// Which writes a paired device may make (VW-854).

import { describe, expect, it } from 'vitest';

import { ACTION_ALLOWLIST, DEVICE_NAMESPACES, toolNamespace } from '../../../actions/allowlist.js';
import { TOOL_ACCESS } from '../../../tool-registry.js';
import { isDeviceWriteAllowed } from '../device-writes.js';

/** The audit names `server.ts` gives the seven plan routes. */
const PLAN_ROUTES = [
  'plan.program.create',
  'plan.workout.create',
  'plan.exercise.create',
  'plan.exercise.reorder',
  'plan.exercise.update',
  'plan.exercise.delete',
  'plan.exercise.answer_load_basis',
];

const EFFORT = ['set.report_effort', 'set.clear_effort'];

/** Bodyweight, the weekly check-in and the session check-in, sorted. */
const SELF_REPORTS = ['profile.log_bodyweight', 'profile.log_weekly_checkin', 'session.checkin'];

const deviceNamespaces: readonly string[] = DEVICE_NAMESPACES;
const deviceTools = Object.keys(TOOL_ACCESS).filter((name) =>
  deviceNamespaces.includes(toolNamespace(name)),
);

describe.each(['phone', 'ipad'] as const)('a paired %s', (kind) => {
  const allowed = (names: string[]) => names.filter((name) => isDeviceWriteAllowed(kind, name));

  it('may extend and skip a rest', () => {
    expect(allowed(['rest.extend', 'rest.skip'])).toEqual(['rest.extend', 'rest.skip']);
  });

  it('may release the load, by the name of its own route and no other', () => {
    const names = ['control.release_load', 'control.release-load', 'release_load', 'control'];
    expect(allowed(names)).toEqual(['control.release_load']);
  });

  it('may send the seven control commands, and no other', () => {
    const workout = [
      'connect',
      'start_workout',
      'continue_workout',
      'end_workout',
      'next_exercise',
      'skip_exercise',
    ];
    const taps = ['apply_offered_load', 'step_load', ...workout];
    const names = taps.map((name) => `control.${name}`);
    const others = ['control.set_weight', 'control.start_set', 'control.', ...taps];
    expect(allowed([...names, ...others])).toEqual(names);
  });

  it('may call no device tool', () => {
    expect(deviceTools.length).toBeGreaterThan(10);
    expect(allowed(deviceTools)).toEqual([]);
  });

  it('may call no registered tool but the three self-reports', () => {
    expect(allowed(Object.keys(TOOL_ACCESS)).sort()).toEqual(SELF_REPORTS);
  });

  it('may use none of the seven plan routes', () => {
    expect(allowed(PLAN_ROUTES)).toEqual([]);
  });

  it('may run only the self-report and effort dashboard actions', () => {
    expect(allowed(Object.keys(ACTION_ALLOWLIST)).sort()).toEqual(
      [...SELF_REPORTS, ...EFFORT].sort(),
    );
  });

  it('may not review a day or answer a goal', () => {
    const refused = ['session.mark_kind', 'goal.accept_target', 'goal.weekly_review'];
    expect(Object.keys(ACTION_ALLOWLIST)).toEqual(expect.arrayContaining(refused));
    expect(allowed(refused)).toEqual([]);
  });

  it('is refused a name that only resembles an allowed one', () => {
    const lookalikes = ['', 'rest', 'rest.', 'REST.SKIP', ' rest.skip', 'rest.skip/', 'null'];
    expect(allowed([...lookalikes, 'constructor', '__proto__', 'has'])).toEqual([]);
  });
});
