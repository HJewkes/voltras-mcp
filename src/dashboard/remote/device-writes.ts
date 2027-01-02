// Which writes a paired device may make (VW-854).
//
// An allowlist of exact action names, covering dashboard actions, plan routes, rest
// routes and control routes alike. Anything not named here is refused, so a new write route is closed to
// paired devices until someone adds it on purpose.

import type { DeviceKind } from './paired-devices.js';

/** Answering the effort question on the rest screen, and undoing the answer (VW-499). */
const EFFORT_ACTIONS = ['set.report_effort', 'set.clear_effort'];

/** What the lifter reports about themselves. The owner allowed these from a paired device. */
const SELF_REPORTS = ['profile.log_bodyweight', 'profile.log_weekly_checkin', 'session.checkin'];

/**
 * "Release load" (VW-848), "Connect" (VW-1280), "Continue" (VW-1282) and the taps on a workout and
 * its load (VW-1143, VW-1162, VW-1301). The routes also refuse while `VMCP_DASHBOARD_CONTROL` is
 * below their level, and a name alone opens no route.
 */
const CONTROL = [
  'control.release_load',
  'control.connect',
  'control.apply_offered_load',
  'control.step_load',
  'control.set_units_joined',
  'control.set_first_load',
  'control.start_workout',
  'control.continue_workout',
  'control.end_workout',
  'control.next_exercise',
  'control.skip_exercise',
];

const ALLOWED: readonly string[] = [
  'rest.extend',
  'rest.skip',
  ...EFFORT_ACTIONS,
  ...SELF_REPORTS,
  ...CONTROL,
];

const DEVICE_WRITES: Readonly<Record<DeviceKind, ReadonlySet<string>>> = {
  phone: new Set(ALLOWED),
  ipad: new Set(ALLOWED),
};

/** May a paired device of this kind make the write called `action`? */
export function isDeviceWriteAllowed(kind: DeviceKind, action: string): boolean {
  return DEVICE_WRITES[kind].has(action);
}
