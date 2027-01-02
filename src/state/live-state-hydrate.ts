// Rebuild what the store had RECORDED by one moment as a `LiveState` (VW-1060).
//
// Not what the server remembered then: the store never kept most of that. A value is shown
// only when one of these holds.
//
//   1. Fixed at the start. It was written when the set or session began, and nothing
//      rewrites it.
//   2. Closed row. The set ended at or before the moment, and no code writes that column
//      after the close. It is shown as the stored row's value.
//   3. Dated event. It carries its own time, at or before the moment.
//
// Everything else is left out and NAMED in `unknown`. ABSENCE IS NEVER EVIDENCE: finding no
// record of a change does not show that nothing changed, because a write can fail and a crash
// can lose one. So the code that builds the state is never given the audit trail (its source
// is a `RowSource`), and what the trail does say is returned beside the state, with its time.
//
// Reads only, and owns no clock. Give it the WHOLE store: an open set exists only as a row
// that ends after the moment.

import type { Phase, Rep } from '@voltras/workout-analytics';
import { rebuildPhaseFromSamples } from '@voltras/workout-analytics';

import { movementClassForExerciseId } from '../exercises/movement-class.js';
import { bodySideOf } from '../store/body-side.js';
import { normalisePositionsToMetres } from '../store/position-units.js';
import { purposeStatedFields, setPurposeFields, setPurposeOf } from '../store/set-purpose.js';
import type { SessionStore, StoredSession, StoredSet } from '../store/types.js';
import { normaliseVelocityToMps } from '../store/velocity-units.js';
import { barCountOfStoredPair, isRigidPair } from './bar-count.js';
import {
  LiveState,
  type ActiveSession,
  type ActiveSet,
  type CompletedSetRecord,
  type DeviceSnapshot,
} from './live-state.js';
import {
  lastKnownAt,
  readNamingCalls,
  unitReps,
  type CallSource,
  type LastKnown,
} from './replay-last-known.js';
import {
  ALWAYS_UNKNOWN,
  absentFields,
  CLOSED_ROW_FIELDS,
  OPEN_ROW_FIELDS,
  type UnknownField,
} from './replay-unknown.js';
import { PRIMARY_SLOT } from './server-state.js';

/** The rows a `LiveState` is built from. Deliberately without `listActivity`. */
export type RowSource = Pick<SessionStore, 'getSetsForSession' | 'getSetsInBilateralGroup'>;

export type HydrationSource = RowSource & CallSource;

export interface HydratedSlot {
  /** Where the session's latest row puts it. A row is stamped at its close, so see `unknown`. */
  slotId: string;
  live: LiveState;
  lastKnown: LastKnown;
  /** What the store cannot answer. A `completedSets` name means at least one finished set. */
  unknown: readonly UnknownField[];
}

interface Moment {
  iso: string;
  ms: number;
}

interface Built<T> {
  value: T;
  unknown: UnknownField[];
}

/** Every slot as the store recorded it by `at`. The primary slot is always present. */
export async function hydrateLiveStates(
  source: HydrationSource,
  at: Date,
): Promise<HydratedSlot[]> {
  const moment = { iso: at.toISOString(), ms: at.getTime() };
  const placed = new Map<string, HydratedSlot[]>([[PRIMARY_SLOT, []]]);
  const unplaced: HydratedSlot[] = [];
  for (const session of await source.listSessionsSpanning(moment.iso)) {
    const rows = await source.getSetsForSession(session.id);
    // A logged set never ran on a slot, so no live state ever held it.
    const sets = rows.filter((set) => set.capture !== 'logged' && set.startedAt <= moment.iso);
    const slotId = sets.at(-1)?.slot;
    const calls = await readNamingCalls(source, session, sets, moment.iso);
    const slot: HydratedSlot = {
      slotId: slotId ?? PRIMARY_SLOT,
      ...(await liveAt(source, session, sets, moment)),
      lastKnown: lastKnownAt(calls, sets, moment.iso),
    };
    if (slotId === undefined) unplaced.push(slot);
    else placed.set(slotId, [...(placed.get(slotId) ?? []), slot]);
  }
  if (placed.get(PRIMARY_SLOT)!.length === 0) placed.set(PRIMARY_SLOT, unplaced);
  return [...placed].map(([slotId, claims]) => onlyClaim(slotId, claims));
}

/** Two sessions recorded on one slot cannot both be right, so neither is shown. */
function onlyClaim(slotId: string, claims: readonly HydratedSlot[]): HydratedSlot {
  if (claims.length === 1) return claims[0]!;
  const unknown: UnknownField[] = [...ALWAYS_UNKNOWN, 'session', 'set'];
  return { slotId, live: new LiveState(), lastKnown: {}, unknown };
}

async function liveAt(
  source: RowSource,
  session: StoredSession,
  sets: readonly StoredSet[],
  at: Moment,
): Promise<Pick<HydratedSlot, 'live' | 'unknown'>> {
  const closed = closedBy(sets, at);
  const completed: Built<CompletedSetRecord>[] = [];
  for (const row of closed) completed.push(await withPairing(source, row, at));
  const covering = sets.filter((set) => set.endedAt > at.iso);
  const open = covering.length === 1 ? openSet(covering[0]!, at) : undefined;
  const live = new LiveState();
  live.restore({
    // Nothing dates a setting, and the device id on a row is stamped at the close.
    device: { connected: false },
    session: sessionAt(session, closed),
    set: open?.value,
    completedSets: completed.map((built) => built.value),
  });
  const named = [...completed, ...(open === undefined ? [] : [open])].flatMap((b) => b.unknown);
  const noSet: UnknownField[] = open === undefined ? ['set'] : [];
  return { live, unknown: [...new Set([...ALWAYS_UNKNOWN, ...noSet, ...named])] };
}

const closedBy = (sets: readonly StoredSet[], at: Moment): StoredSet[] =>
  sets.filter((set) => set.endedAt <= at.iso).sort((a, b) => a.endedAt.localeCompare(b.endedAt));

/**
 * The finished sets among `sets` as a unit's own record of them, for a session that goes on after
 * a restart (VW-1282). Unlike a replay it takes who lifted and with which side from the row as it
 * is now.
 */
export async function finishedSets(
  source: RowSource,
  sets: readonly StoredSet[],
  at: Date,
): Promise<CompletedSetRecord[]> {
  const moment = { iso: at.toISOString(), ms: at.getTime() };
  const records: CompletedSetRecord[] = [];
  for (const row of closedBy(sets, moment)) {
    const { value } = await withPairing(source, row, moment);
    const side = bodySideOf(row);
    const { lifter, limb } = row;
    const who = {
      ...(lifter === undefined ? {} : { lifter }),
      ...(limb === undefined ? {} : { limb }),
    };
    const set = { ...value.set, ...who };
    records.push({ ...value, set, ...(side === undefined ? {} : { side }) });
  }
  return records;
}

/** The row keeps only its LAST exercise, lifter and carb note, so none of them has a date. */
function sessionAt(session: StoredSession, closed: readonly StoredSet[]): ActiveSession {
  return {
    sessionId: session.id,
    startedAt: session.startedAt,
    setIds: closed.map((row) => row.id),
    status: 'active',
  };
}

// --- sets ---

/** A finished set, as its row stands. Its lifter, limb and side can be rewritten later. */
function closedSet(row: StoredSet): Built<CompletedSetRecord> {
  const { settingChangedAtRep, ...effortContext } = row.effortContext ?? {};
  const set: ActiveSet = {
    ...startFields(row),
    ...purposeFields(row),
    reps: normalised(row).reps.map(wholeRep),
    ...unitRepsUpTo(row, Infinity),
    // Without the unit's close frame the row's count is only the highest rep it reported.
    ...(row.firmwareSummaryDurationMs !== undefined && row.firmwareRepCount !== undefined
      ? { firmwareTotalRepCount: row.firmwareRepCount }
      : {}),
    ...(row.effortContext !== undefined ? { effortContext } : {}),
    ...(typeof settingChangedAtRep === 'number' ? { settingChangedAtRep } : {}),
    status: row.partial ? 'partial' : 'ended',
    ...(row.partialReason !== undefined
      ? { partialReason: row.partialReason as NonNullable<ActiveSet['partialReason']> }
      : {}),
    endedAt: row.endedAt,
  };
  const device = recordedSettings(row);
  const exercise = row.exerciseId === undefined ? {} : { exerciseId: row.exerciseId };
  const unknown: UnknownField[] = [
    ...absentFields('completedSets.set', set, CLOSED_ROW_FIELDS.set),
    ...absentFields('completedSets.device', device, CLOSED_ROW_FIELDS.device),
    ...absentFields('completedSets', exercise, ['exerciseId']),
    ...(hasDeviceNativeUnits(row) ? ['completedSets.set.firmwareReps.enriched' as const] : []),
  ];
  return { value: { set, device, ...exercise }, unknown };
}

/** A pair is stamped on both sides when the second one closes, so it shows only from then. */
async function withPairing(
  source: RowSource,
  row: StoredSet,
  at: Moment,
): Promise<Built<CompletedSetRecord>> {
  const { value, unknown } = closedSet(row);
  const pairing = await pairingAt(source, row, at);
  const absent = absentFields('completedSets', pairing, ['bilateralGroupId', 'barCount']);
  return { value: { ...value, ...pairing }, unknown: [...unknown, ...absent] };
}

async function pairingAt(
  source: RowSource,
  row: StoredSet,
  at: Moment,
): Promise<Pick<CompletedSetRecord, 'bilateralGroupId' | 'barCount'>> {
  if (row.bilateralGroupId === undefined || row.groupSource !== 'live') return {};
  const group = await source.getSetsInBilateralGroup(row.bilateralGroupId);
  const partner = group.find((set) => set.id !== row.id);
  if (partner === undefined || partner.endedAt > at.iso) return {};
  return {
    bilateralGroupId: row.bilateralGroupId,
    ...(isRigidPair(row, partner) ? { barCount: barCountOfStoredPair(row, partner) } : {}),
  };
}

/** A set still running at `at`. Its row describes how it ended, so most of it cannot show. */
function openSet(row: StoredSet, at: Moment): Built<ActiveSet> {
  const reps = normalised(row).reps;
  const autoArmed = row.autoCreatedBy === 'idle_rep';
  const { exerciseId, movementClass, ...start } = startFields(row);
  const set: ActiveSet = {
    ...start,
    // A `set.start` can still upgrade an auto-armed set, and the row marks that it happened,
    // not when. The upgrade writes the purpose, and an exercise when the set had none.
    ...(autoArmed && row.upgraded === true
      ? {}
      : {
          ...(exerciseId !== undefined ? { exerciseId } : {}),
          ...(movementClass !== undefined ? { movementClass } : {}),
        }),
    ...(autoArmed ? {} : purposeFields(row)),
    reps: reps.flatMap((rep) => repUpTo(rep, at.ms)),
    ...unitRepsUpTo(row, at.ms),
    status: 'active',
  };
  const unknown: UnknownField[] = [
    ...absentFields('set', set, OPEN_ROW_FIELDS),
    ...(autoArmed ? (['set.setPurpose', 'set.isWarmup'] as const) : []),
    ...(unitReps(row) === undefined ? (['set.firmwareReps'] as const) : []),
    ...(reps.some((rep) => !hasSamples(rep)) ? (['set.reps.undated'] as const) : []),
    ...(hasDeviceNativeUnits(row) ? (['set.firmwareReps.enriched'] as const) : []),
  ];
  return { value: set, unknown };
}

/** What a row holds from the instant its set began. */
function startFields(
  row: StoredSet,
): Pick<
  ActiveSet,
  'setId' | 'sessionId' | 'startedAt' | 'exerciseId' | 'movementClass' | 'autoCreatedBy'
> {
  return {
    setId: row.id,
    sessionId: row.sessionId,
    startedAt: row.startedAt,
    ...(row.exerciseId !== undefined
      ? {
          exerciseId: row.exerciseId,
          movementClass: movementClassForExerciseId(row.exerciseId),
        }
      : {}),
    ...(row.autoCreatedBy !== undefined ? { autoCreatedBy: row.autoCreatedBy } : {}),
  };
}

/** No purpose field means the row says `'working'`: the column is never empty. */
function purposeFields(
  row: StoredSet,
): Pick<ActiveSet, 'setPurpose' | 'isWarmup' | 'purposeStated'> {
  const purpose = setPurposeOf(row);
  return {
    ...setPurposeFields(purpose),
    ...(row.purposeStated === true ? purposeStatedFields(purpose) : {}),
  };
}

/** The set's recorded load, as the history pages show it, under the live field names. */
function recordedSettings(row: StoredSet): DeviceSnapshot {
  const assistMode = row.assistMode === undefined ? NaN : Number(row.assistMode);
  return {
    connected: false,
    ...(row.deviceId !== undefined ? { deviceId: row.deviceId } : {}),
    ...(row.weightLbs !== undefined ? { weightLbs: row.weightLbs } : {}),
    ...(row.trainingMode !== undefined ? { trainingMode: row.trainingMode } : {}),
    ...(row.batteryPct !== undefined ? { batteryPercent: row.batteryPct } : {}),
    ...(row.damperLevel !== undefined ? { damperLevel: row.damperLevel } : {}),
    ...(row.chainsLbs !== undefined ? { chainSettingLbs: row.chainsLbs } : {}),
    ...(row.inverseChainsLbs !== undefined ? { inverseChainSettingLbs: row.inverseChainsLbs } : {}),
    ...(row.eccentricPct !== undefined
      ? { eccentricPercentTenths: Math.round(row.eccentricPct * 10) }
      : {}),
    ...(Number.isFinite(assistMode) ? { assistMode } : {}),
  };
}

// --- reps ---

function normalised(row: StoredSet): StoredSet {
  return normalisePositionsToMetres(normaliseVelocityToMps(row));
}

function hasDeviceNativeUnits(row: StoredSet): boolean {
  return row.velocityUnits === 'device_native' || row.positionUnits === 'device_native';
}

function hasSamples(rep: Rep): boolean {
  return rep.concentric.samples.length + rep.eccentric.samples.length > 0;
}

/** The analytics rep without its row fields; phase totals are recomputed as they ran live. */
function wholeRep(rep: Rep): Rep {
  const phase = (stored: Phase): Phase =>
    stored.samples.length === 0 ? stored : rebuildPhaseFromSamples(stored.samples);
  return {
    repNumber: rep.repNumber,
    concentric: phase(rep.concentric),
    eccentric: phase(rep.eccentric),
  };
}

/** The part of `rep` recorded by `ms`, or nothing when it had not begun. */
function repUpTo(rep: Rep, ms: number): Rep[] {
  const phase = (stored: Phase): Phase =>
    rebuildPhaseFromSamples(stored.samples.filter((sample) => sample.timestamp <= ms));
  const cut = {
    repNumber: rep.repNumber,
    concentric: phase(rep.concentric),
    eccentric: phase(rep.eccentric),
  };
  return hasSamples(cut) ? [cut] : [];
}

/** The unit's own rep events up to `ms`. The per-rep figures in an old row are in old units. */
function unitRepsUpTo(row: StoredSet, ms: number): Pick<ActiveSet, 'firmwareReps'> {
  const reps = (unitReps(row) ?? []).filter((rep) => rep.ts <= ms);
  if (reps.length === 0) return {};
  if (!hasDeviceNativeUnits(row)) return { firmwareReps: reps };
  return { firmwareReps: reps.map(({ enriched: _oldUnits, ...rep }) => rep) };
}
