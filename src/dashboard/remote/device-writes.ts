// Which writes a paired device may make (VW-854).
//
// An allowlist of exact action names, covering dashboard actions, plan routes and rest
// routes alike. Anything not named here is refused, so a new write route is closed to
// paired devices until someone adds it on purpose.

import type { DeviceKind } from './paired-devices.js';

/** The slot for the effort action. `null` until that action has a name, so nothing matches. */
const EFFORT_ACTION: string | null = null;

const REST_AND_EFFORT: readonly (string | null)[] = ['rest.extend', 'rest.skip', EFFORT_ACTION];

const DEVICE_WRITES: Readonly<Record<DeviceKind, ReadonlySet<string | null>>> = {
  phone: new Set(REST_AND_EFFORT),
  ipad: new Set(REST_AND_EFFORT),
};

/** May a paired device of this kind make the write called `action`? */
export function isDeviceWriteAllowed(kind: DeviceKind, action: string): boolean {
  return DEVICE_WRITES[kind].has(action);
}
