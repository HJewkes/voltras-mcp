// The names a replay gives to what the store cannot answer (VW-1060).
//
// Each table below says, for every field of a live record, whether a stored row can answer
// it. They are exhaustive on purpose: a field added to `live-state.ts` does not compile until
// somebody decides here, and `false` is the safe answer.

import type { ActiveSession, ActiveSet, CompletedSetRecord, DeviceSnapshot } from './live-state.js';

export type UnknownField =
  | 'session'
  | 'set'
  | `device.${keyof DeviceSnapshot}`
  | `session.${keyof ActiveSession}`
  | `set.${keyof ActiveSet}`
  | `completedSets.${Exclude<keyof CompletedSetRecord, 'set' | 'device'>}`
  | `completedSets.set.${keyof ActiveSet}`
  | `completedSets.device.${keyof DeviceSnapshot}`
  | (typeof PARTLY_KNOWN)[number]
  | RowNote;

/** True where a row can answer. `true` still means "when the row holds it". */
type Answerable<T> = Record<keyof T, boolean>;

/** Shown, but never the whole truth. */
const PARTLY_KNOWN = [
  // `slotId` comes from a row stamped at its close, and `slot.swap` moves a running session.
  'slot',
  'idleRepCount',
  'idleReps',
  // The two raw counts remain. Which one was the headline depended on the training mode.
  'liveRepCount',
  // The close cuts samples, and sometimes a whole last rep, from both rep lists.
  'set.reps.trimmed',
  'completedSets.set.reps.trimmed',
] as const;

/** Named only for a row that has the gap: a rep with no samples, or per-rep figures in old units. */
type RowNote =
  | 'set.reps.undated'
  | 'set.firmwareReps.enriched'
  | 'completedSets.set.firmwareReps.enriched';

const SESSION: Answerable<ActiveSession> = {
  sessionId: true,
  startedAt: true,
  setIds: true,
  status: true,
  exerciseId: false,
  exerciseName: false,
  lifter: false,
  preSessionCarbs: false,
  autoCreatedBy: false,
  disconnectedAt: false,
  verboseIdleReps: false,
  skippedExerciseIds: false,
};

const CLOSED_SET: Answerable<ActiveSet> = {
  setId: true,
  sessionId: true,
  startedAt: true,
  endedAt: true,
  status: true,
  partialReason: true,
  reps: true,
  firmwareReps: true,
  firmwareTotalRepCount: true,
  exerciseId: true,
  movementClass: true,
  autoCreatedBy: true,
  setPurpose: true,
  isWarmup: true,
  purposeStated: true,
  effortContext: true,
  settingChangedAtRep: true,
  lifter: false,
  limb: false,
  adoptedRepCount: false,
  armDefaultsSource: false,
  cueRecord: false,
  effortCueFiredAtRep: false,
  firedTriggers: false,
  lastActivityAt: false,
  latestInProgress: false,
  latestSetSummary: false,
  latestSummary: false,
  upgradedAt: false,
  watch: false,
};

/** An open set loses what is only decided, or can still be rewritten, before its close. */
const OPEN_SET: Answerable<ActiveSet> = {
  ...CLOSED_SET,
  endedAt: false,
  partialReason: false,
  firmwareTotalRepCount: false,
  effortContext: false,
  settingChangedAtRep: false,
};

const CLOSED_DEVICE: Answerable<DeviceSnapshot> = {
  deviceId: true,
  weightLbs: true,
  trainingMode: true,
  batteryPercent: true,
  damperLevel: true,
  assistMode: true,
  eccentricPercentTenths: true,
  chainSettingLbs: true,
  inverseChainSettingLbs: true,
  connected: false,
  disconnectedAt: false,
  awaitingAcceptance: false,
  trainingModeRaw: false,
  chainTargetForceTenths: false,
  weightLbsTenths: false,
  staleSinceDisconnect: false,
  isStale: false,
};

function keysWhere<T>(table: Answerable<T>, answer: boolean): (keyof T & string)[] {
  return (Object.keys(table) as (keyof T & string)[]).filter((key) => table[key] === answer);
}

function under<P extends string, F extends string>(prefix: P, fields: readonly F[]): `${P}.${F}`[] {
  return fields.map((field) => `${prefix}.${field}` as const);
}

/** Named at every moment, whatever the rows hold. */
export const ALWAYS_UNKNOWN: readonly UnknownField[] = [
  ...PARTLY_KNOWN,
  ...under('device', Object.keys(CLOSED_DEVICE) as (keyof DeviceSnapshot)[]),
  ...under('session', keysWhere(SESSION, false)),
  ...under('set', keysWhere(OPEN_SET, false)),
  ...under('completedSets.set', keysWhere(CLOSED_SET, false)),
  ...under('completedSets.device', keysWhere(CLOSED_DEVICE, false)),
  // The row keeps the exercise's id, never a name shown with it. Side is read through the limb.
  'completedSets.exerciseName',
  'completedSets.side',
];

/** Named when a row lacks them: an empty column does not say why it is empty. */
export const OPEN_ROW_FIELDS = [
  'exerciseId',
  'movementClass',
  'autoCreatedBy',
  'purposeStated',
] as const satisfies readonly (keyof ActiveSet)[];

export const CLOSED_ROW_FIELDS = {
  set: [
    ...OPEN_ROW_FIELDS,
    'firmwareReps',
    'firmwareTotalRepCount',
    'effortContext',
    'settingChangedAtRep',
  ],
  device: keysWhere(CLOSED_DEVICE, true),
} as const satisfies {
  set: readonly (keyof ActiveSet)[];
  device: readonly (keyof DeviceSnapshot)[];
};

/** The names of `fields` that `value` does not carry. */
export function absentFields<P extends string, F extends string>(
  prefix: P,
  value: object,
  fields: readonly F[],
): `${P}.${F}`[] {
  return under(
    prefix,
    fields.filter((field) => !(field in value)),
  );
}
