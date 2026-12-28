// Which writes a paired device may make (VW-854).

import { describe, expect, it } from 'vitest';

import { ACTION_ALLOWLIST, DEVICE_NAMESPACES, toolNamespace } from '../../../actions/allowlist.js';
import { TOOL_ACCESS } from '../../../tool-registry.js';
import { isDeviceWriteAllowed } from '../device-writes.js';

/** The audit names `server.ts` gives the six plan routes. */
const PLAN_ROUTES = [
  'plan.program.create',
  'plan.workout.create',
  'plan.exercise.create',
  'plan.exercise.reorder',
  'plan.exercise.update',
  'plan.exercise.delete',
];

const deviceNamespaces: readonly string[] = DEVICE_NAMESPACES;
const deviceTools = Object.keys(TOOL_ACCESS).filter((name) =>
  deviceNamespaces.includes(toolNamespace(name)),
);

describe.each(['phone', 'ipad'] as const)('a paired %s', (kind) => {
  const allowed = (names: string[]) => names.filter((name) => isDeviceWriteAllowed(kind, name));

  it('may extend and skip a rest', () => {
    expect(allowed(['rest.extend', 'rest.skip'])).toEqual(['rest.extend', 'rest.skip']);
  });

  it('may call no device tool', () => {
    expect(deviceTools.length).toBeGreaterThan(10);
    expect(allowed(deviceTools)).toEqual([]);
  });

  it('may call no other registered tool', () => {
    expect(allowed(Object.keys(TOOL_ACCESS))).toEqual([]);
  });

  it('may use none of the six plan routes', () => {
    expect(allowed(PLAN_ROUTES)).toEqual([]);
  });

  it('may answer the effort question and undo it, and run no other dashboard action', () => {
    expect(allowed(Object.keys(ACTION_ALLOWLIST))).toEqual([
      'set.report_effort',
      'set.clear_effort',
    ]);
  });

  it('is refused a name that only resembles an allowed one', () => {
    const lookalikes = ['', 'rest', 'rest.', 'REST.SKIP', ' rest.skip', 'rest.skip/', 'null'];
    expect(allowed([...lookalikes, 'constructor', '__proto__', 'has'])).toEqual([]);
  });
});
