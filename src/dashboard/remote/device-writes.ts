// Which writes a paired device may make (VW-854).
//
// An allowlist of exact action names, covering dashboard actions, plan routes and rest
// routes alike. Anything not named here is refused, so a new write route is closed to
// paired devices until someone adds it on purpose.

import type { DeviceKind } from './paired-devices.js';

/** The slot for the effort action. `null` until that action has a name, so nothing matches. */
const EFFORT_ACTION: string | null = null;

/** What the lifter reports about themselves. The owner allowed these from a paired device. */
const SELF_REPORTS = ['profile.log_bodyweight', 'profile.log_weekly_checkin', 'session.checkin'];

const ALLOWED: readonly (string | null)[] = [
  'rest.extend',
  'rest.skip',
  EFFORT_ACTION,
  ...SELF_REPORTS,
];

const DEVICE_WRITES: Readonly<Record<DeviceKind, ReadonlySet<string | null>>> = {
  phone: new Set(ALLOWED),
  ipad: new Set(ALLOWED),
};

/** May a paired device of this kind make the write called `action`? */
export function isDeviceWriteAllowed(kind: DeviceKind, action: string): boolean {
  return DEVICE_WRITES[kind].has(action);
}
