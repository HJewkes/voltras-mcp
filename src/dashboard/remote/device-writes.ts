// Which writes a paired device may make (VW-854).
//
// An allowlist of exact action names, covering dashboard actions, plan routes and rest
// routes alike. Anything not named here is refused, so a new write route is closed to
// paired devices until someone adds it on purpose.

import type { DeviceKind } from './paired-devices.js';

/** Answering the effort question on the rest screen, and undoing the answer (VW-499). */
const EFFORT_ACTIONS = ['set.report_effort', 'set.clear_effort'];

const REST_AND_EFFORT: readonly string[] = ['rest.extend', 'rest.skip', ...EFFORT_ACTIONS];

const DEVICE_WRITES: Readonly<Record<DeviceKind, ReadonlySet<string>>> = {
  phone: new Set(REST_AND_EFFORT),
  ipad: new Set(REST_AND_EFFORT),
};

/** May a paired device of this kind make the write called `action`? */
export function isDeviceWriteAllowed(kind: DeviceKind, action: string): boolean {
  return DEVICE_WRITES[kind].has(action);
}
