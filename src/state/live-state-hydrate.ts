// Rebuild the `LiveState` a server would have held at one moment, from the store (VW-1060).
//
// Reads only, takes the moment as an argument, and owns no clock. Two rules:
//
//   - Nothing after the moment may show. A stored row describes a set as it ended up, so
//     every field a later event could have written is checked against its date.
//   - A field the store cannot answer is left absent and NAMED in `unreconstructed`. The
//     type system forces two exceptions, `device.connected` (false) and `idleRepCount` (0);
//     both are always on the list.
//
// Give this the WHOLE store. An open set exists only as a row that ends after the moment,
// and a later correction is only visible in later audit rows, so a store already pruned to
// the moment would lose the first and hide the second.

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
import { readingAt, ROW_SETTINGS, unitReps, type SettingsReading } from './replay-settings.js';
import {
  exerciseTimeline,
  readAuditTrail,
  summaryField,
  type AuditTrail,
  type ExerciseAt,
  type ExerciseLookup,
} from './replay-trail.js';
import { PRIMARY_SLOT } from './server-state.js';

/** Snapshot fields no store holds, whatever the moment. */
export const NEVER_STORED = [
  'device.connected',
  'device.awaitingAcceptance',
  'device.disconnectedAt',
  'device.staleSinceDisconnect',
  'device.trainingModeRaw',
  'device.chainTargetForceTenths',
  'device.weightLbsTenths',
  'session.autoCreatedBy',
  'session.disconnectedAt',
  'session.verboseIdleReps',
  'set.adoptedRepCount',
  'set.armDefaultsSource',
  'set.effortCueFiredAtRep',
  'set.firedTriggers',
  'set.lastActivityAt',
  'set.latestInProgress',
  'set.latestSetSummary',
  'set.latestSummary',
  'set.reps: samples trimmed when the set closed',
  'set.upgradedAt',
  'set.watch',
  'idleRepCount',
  'idleReps',
  'liveRepCount: whether the unit counted reps in this mode before',
] as const;

export interface HydrationSource extends Pick<
  SessionStore,
  'getSetsForSession' | 'getSetsInBilateralGroup' | 'listActivity'
> {
  listSessionsActiveAt(at: string): Promise<StoredSession[]>;
}

export interface HydratedSlot {
  slotId: string;
  live: LiveState;
  /** {@link NEVER_STORED}, plus what this store could not answer for this moment. */
  unreconstructed: readonly string[];
}

interface Moment {
  iso: string;
  ms: number;
}

interface SessionContext {
  source: HydrationSource;
  at: Moment;
  session: StoredSession;
  slotId: string;
  trail: AuditTrail;
  exerciseAt: ExerciseAt;
  gaps: Set<string>;
}

/** Every slot as it stood at `at`. The primary slot is always present, empty if idle. */
export async function hydrateLiveStates(
  source: HydrationSource,
  at: Date,
  exercises: ExerciseLookup,
): Promise<HydratedSlot[]> {
  const moment = { iso: at.toISOString(), ms: at.getTime() };
  const slots = new Map<string, HydratedSlot>([
    [PRIMARY_SLOT, { slotId: PRIMARY_SLOT, live: new LiveState(), unreconstructed: NEVER_STORED }],
  ]);
  // Oldest first, so a session nobody ended gives way to the one started after it.
  for (const session of await source.listSessionsActiveAt(moment.iso)) {
    const hydrated = await hydrateSession(source, moment, session, exercises);
    slots.set(hydrated.slotId, hydrated);
  }
  return [...slots.values()];
}

async function hydrateSession(
  source: HydrationSource,
  at: Moment,
  session: StoredSession,
  exercises: ExerciseLookup,
): Promise<HydratedSlot> {
  const trail = await readAuditTrail(source, session);
  const rows = await source.getSetsForSession(session.id);
  // A logged set never ran on a slot, so no live state ever held it.
  const sets = rows.filter((set) => set.capture !== 'logged' && set.startedAt <= at.iso);
  const start = trail.startOf(session);
  const gaps = new Set<string>(NEVER_STORED);
  const startSlot = start && (summaryField(start, 'slot') ?? PRIMARY_SLOT);
  const slotId = sets.at(-1)?.slot ?? startSlot;
  if (slotId === undefined) gaps.add('slot');
  const slot = slotId ?? PRIMARY_SLOT;
  const switches = trail
    .calls('session.set_exercise')
    .filter((row) => (summaryField(row, 'slot') ?? PRIMARY_SLOT) === slot);
  const exerciseAt = exerciseTimeline(
    session,
    { start, switches },
    sets,
    trail.recorded,
    exercises,
  );
  const live = new LiveState();
  const context = { source, at, session, slotId: slot, trail, exerciseAt, gaps };
  live.restore(await restoredState(context, sets));
  return { slotId: slot, live, unreconstructed: [...gaps] };
}

async function restoredState(
  context: SessionContext,
  sets: readonly StoredSet[],
): Promise<Parameters<LiveState['restore']>[0]> {
  const closed = sets
    .filter((set) => set.endedAt <= context.at.iso)
    .sort((a, b) => a.endedAt.localeCompare(b.endedAt));
  const open = sets.filter((set) => set.endedAt > context.at.iso).at(-1);
  const completedSets: CompletedSetRecord[] = [];
  for (const set of closed) completedSets.push(await completedRecord(context, set));
  const reading = open === undefined ? undefined : readingAt(open, context.at.ms);
  const set = open && reading && openSet(context, open, reading);
  return {
    device: openDevice(context, open, reading),
    session: activeSession(
      context,
      closed.map((row) => row.id),
    ),
    set,
    completedSets,
  };
}

function activeSession(context: SessionContext, setIds: string[]): ActiveSession {
  const { session, at, trail, gaps } = context;
  const exercise = context.exerciseAt(at.iso);
  if (exercise === undefined) gaps.add('session.exerciseId');
  if (exercise?.nameKnown !== true) gaps.add('session.exerciseName');
  const lifterMoved = trail.mayHaveRunAfter('session.set_lifter', at.iso);
  if (lifterMoved) gaps.add('session.lifter');
  const carbsMoved = trail.mayHaveRunAfter('session.checkin', at.iso);
  if (carbsMoved) gaps.add('session.preSessionCarbs');
  return {
    sessionId: session.id,
    startedAt: session.startedAt,
    setIds,
    status: 'active',
    ...exercise?.pointer,
    ...(session.lifter !== undefined && !lifterMoved ? { lifter: session.lifter } : {}),
    ...(session.preSessionCarbs !== undefined && !carbsMoved
      ? { preSessionCarbs: session.preSessionCarbs }
      : {}),
  };
}

// --- sets ---

async function completedRecord(
  context: SessionContext,
  stored: StoredSet,
): Promise<CompletedSetRecord> {
  const relabelled = context.trail.mayHaveRunAfter('set.update', stored.endedAt);
  if (relabelled) {
    for (const field of ['set.lifter', 'set.limb', 'side']) {
      context.gaps.add(`completedSets.${field}`);
    }
  }
  const reading = readingAt(stored, 'close');
  nameGaps(context, 'completedSets.set', reading.effortGaps);
  const set: ActiveSet = {
    ...baseSet(stored),
    reps: normalised(stored).reps.map(wholeRep),
    ...deviceReps(stored, Infinity),
    ...(stored.firmwareSummaryDurationMs !== undefined && stored.firmwareRepCount !== undefined
      ? { firmwareTotalRepCount: stored.firmwareRepCount }
      : {}),
    ...statedFields(stored),
    ...(relabelled ? {} : labelFields(stored)),
    ...reading.effort,
    // The ring keeps every close as 'ended': a partial reason is stamped on the row only.
    status: 'ended',
    endedAt: stored.endedAt,
  };
  const side = relabelled ? undefined : bodySideOf(stored);
  return {
    set,
    device: closingDevice(context, stored, reading),
    ...(stored.exerciseId !== undefined ? { exerciseId: stored.exerciseId } : {}),
    ...exerciseNameAtClose(context, stored),
    ...(side !== undefined ? { side } : {}),
    ...(await pairingAt(context, stored)),
  };
}

function exerciseNameAtClose(
  context: SessionContext,
  stored: StoredSet,
): Pick<CompletedSetRecord, 'exerciseName'> {
  const exercise = context.exerciseAt(stored.endedAt);
  if (exercise?.nameKnown !== true) context.gaps.add('completedSets.exerciseName');
  const pointer = exercise?.pointer;
  if (pointer?.exerciseName === undefined) return {};
  return pointer.exerciseId === stored.exerciseId ? { exerciseName: pointer.exerciseName } : {};
}

/** A pair is stamped on both sides when the second one closes, so it shows only from then. */
async function pairingAt(
  context: SessionContext,
  stored: StoredSet,
): Promise<Pick<CompletedSetRecord, 'bilateralGroupId' | 'barCount'>> {
  if (stored.bilateralGroupId === undefined || stored.groupSource !== 'live') return {};
  const group = await context.source.getSetsInBilateralGroup(stored.bilateralGroupId);
  const partner = group.find((set) => set.id !== stored.id);
  if (partner === undefined || partner.endedAt > context.at.iso) return {};
  return {
    bilateralGroupId: stored.bilateralGroupId,
    ...(isRigidPair(stored, partner) ? { barCount: barCountOfStoredPair(stored, partner) } : {}),
  };
}

function openSet(
  context: SessionContext,
  stored: StoredSet,
  { effort, effortGaps }: SettingsReading,
): ActiveSet {
  const { at, gaps } = context;
  const reps = normalised(stored).reps;
  const dated = reps.flatMap((rep) => repUpTo(rep, at.ms));
  if (reps.some((rep) => !hasSamples(rep))) gaps.add('set.reps');
  const settled = upgradeSettled(context, stored);
  if (!settled) nameGaps(context, 'set', UPGRADE_FIELDS);
  nameGaps(context, 'set', effortGaps);
  // An upgrade pins the context again. It never touches the settings or their change mark.
  const { effortContext: _upgraded, ...unpinned } = effort;
  const relabelled = context.trail.mayHaveRunAfter('set.update', stored.endedAt);
  if (relabelled) gaps.add('set.lifter').add('set.limb');
  return {
    ...baseSet(settled ? stored : beforeUpgrade(context, stored)),
    reps: dated,
    ...deviceReps(stored, at.ms),
    ...(settled ? statedFields(stored) : {}),
    ...(settled && !relabelled ? labelFields(stored) : {}),
    ...(settled ? effort : unpinned),
    status: 'active',
  };
}

/** What a `set.start` on an auto-armed set can write (`upgradeActiveSet`). */
const UPGRADE_FIELDS = ['setPurpose', 'purposeStated', 'lifter', 'limb', 'effortContext'];

/** False when the row carries a `set.start` upgrade that had not landed, or cannot be dated. */
function upgradeSettled({ at, trail, slotId }: SessionContext, stored: StoredSet): boolean {
  if (stored.upgraded !== true) return true;
  return trail
    .calls('set.start')
    .some(
      (row) =>
        (summaryField(row, 'slot') ?? PRIMARY_SLOT) === slotId &&
        row.createdAt >= stored.startedAt &&
        row.completedAt! <= at.iso,
    );
}

/** The set auto-arm opened: it took the session's exercise at that instant. */
function beforeUpgrade(context: SessionContext, stored: StoredSet): StoredSet {
  const { exerciseId: _upgraded, ...armed } = stored;
  const exerciseId = context.exerciseAt(stored.startedAt)?.pointer.exerciseId;
  if (exerciseId === undefined) context.gaps.add('set.exerciseId');
  return exerciseId === undefined ? armed : { ...armed, exerciseId };
}

function baseSet(
  stored: StoredSet,
): Pick<
  ActiveSet,
  'setId' | 'sessionId' | 'startedAt' | 'exerciseId' | 'movementClass' | 'autoCreatedBy'
> {
  return {
    setId: stored.id,
    sessionId: stored.sessionId,
    startedAt: stored.startedAt,
    movementClass: movementClassForExerciseId(stored.exerciseId),
    ...(stored.exerciseId !== undefined ? { exerciseId: stored.exerciseId } : {}),
    ...(stored.autoCreatedBy !== undefined ? { autoCreatedBy: stored.autoCreatedBy } : {}),
  };
}

function statedFields(stored: StoredSet): Partial<ActiveSet> {
  const purpose = setPurposeOf(stored);
  return {
    ...setPurposeFields(purpose),
    ...(stored.purposeStated === true ? purposeStatedFields(purpose) : {}),
  };
}

/** The two labels `set.update` can rewrite after the fact. */
function labelFields(stored: StoredSet): Pick<ActiveSet, 'lifter' | 'limb'> {
  return {
    ...(stored.lifter !== undefined ? { lifter: stored.lifter } : {}),
    ...(stored.limb !== undefined ? { limb: stored.limb } : {}),
  };
}

// --- reps ---

function normalised(stored: StoredSet): StoredSet {
  return normalisePositionsToMetres(normaliseVelocityToMps(stored));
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

/** The unit's own rep events up to `ms`. */
function deviceReps(stored: StoredSet, ms: number): Pick<ActiveSet, 'firmwareReps'> {
  const firmwareReps = unitReps(stored).filter((rep) => rep.ts <= ms);
  return firmwareReps.length === 0 ? {} : { firmwareReps };
}

// --- device ---

/** The device at a set's close. A row with a device id was written with the unit connected. */
function closingDevice(
  context: SessionContext,
  stored: StoredSet,
  reading: SettingsReading,
): DeviceSnapshot {
  nameGaps(context, 'completedSets.device', reading.settingGaps);
  return {
    connected: stored.deviceId !== undefined,
    ...(stored.deviceId !== undefined ? { deviceId: stored.deviceId } : {}),
    ...reading.settings,
  };
}

/** The device now. Between sets nothing records its settings, so all of them are gaps. */
function openDevice(
  context: SessionContext,
  stored: StoredSet | undefined,
  reading: SettingsReading | undefined,
): DeviceSnapshot {
  nameGaps(context, 'device', reading?.settingGaps ?? ROW_SETTINGS);
  if (stored === undefined) context.gaps.add('device.deviceId');
  return {
    connected: false,
    ...(stored?.deviceId !== undefined ? { deviceId: stored.deviceId } : {}),
    ...reading?.settings,
  };
}

function nameGaps(context: SessionContext, owner: string, fields: readonly string[]): void {
  for (const field of fields) context.gaps.add(`${owner}.${field}`);
}
