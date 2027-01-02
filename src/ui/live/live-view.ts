/**
 * Store → `DashboardModel` adapter for the ported north-star live page (VW-38).
 *
 * The live page (`ui/live/`) is a port of titan's `Lab/North Star` specimen and
 * reads ONE read-model, {@link DashboardModel}, whose shape deliberately mirrors this
 * store. This module is the seam: pure projection from the store slices
 * (snapshot + accumulator + SSE live + prescription) onto that model. No I/O, no
 * component imports — `main.tsx` owns the store reads and passes the result down.
 *
 * GAP fields (no store source yet) are left `null`/omitted rather than invented, so
 * the page hides them exactly as titan's `LiveNoTempo` story does.
 * `session.tempo` is wired: the prescription carries the resolved target tempo
 * (VW-41; coach override still pending, VW-46), hidden when the prescription has none.
 * `session.title` is wired too (VW-43): the prescription carries the composed
 * template · block title, null when no plan is attached or the block can't resolve.
 * Wiring each is additive here — no consumer change.
 */
import { getSetFatigueVerdict, type Rep } from '@voltras/workout-analytics';

import {
  exerciseFatigueStop,
  fatigueStopForSet,
  type FatigueStop,
} from '../../state/velocity-loss-intent.js';
import {
  bilateralPartnerSides,
  buildConnectionStatus,
  buildCurrentSet,
  pickRepresentativeDevice,
  repMeanVelocityMps,
  type AccumulatorState,
  type CompletedSet as StoreCompletedSet,
  type PrescriptionView,
  type Snapshot,
} from '../../dashboard/spa/adapter';
import { barTotalLbs, deriveBarLane, sharedBarUnits } from '../../dashboard/spa/bar-lane';
import { type LiveModel as StoreLiveModel } from '../../dashboard/spa/live-stream';
import { armSourceLabel } from './live-copy';
import {
  formatRepsRange,
  isRealCompletedSet,
  type CompletedSet,
  type ConnectionInfo,
  type DashboardModel,
  type LiveModel,
  type PlannedExerciseModel,
  type RepModel,
  type RestBasisModel,
  type RestTapModel,
  type SessionModel,
} from './model';
import { type MassUnit } from './mass';

/** The store slices the live page projects from. */
export interface LiveViewSources {
  snapshot: Snapshot | null;
  accumulator: AccumulatorState;
  /** SSE live overlay; null until the first frame arrives. */
  live: StoreLiveModel | null;
  prescription: PrescriptionView | null;
  /**
   * The store's monotonic clock (`nowMs`), for the rest count-up. Ticks once a second
   * plus on every snapshot; paired with `accumulator.restStartMs` it yields the elapsed
   * rest the rest stage renders. Defaults to 0 when a caller has no clock to pass (the
   * mapper then reports no rest elapsed rather than a bogus one).
   */
  nowMs?: number;
  /**
   * The HTTP poll status (`ok`/`stale`/`error`), folded with the device snapshot into the
   * idle stage's coarse connection hint (VW-68). Defaults to `ok` when a caller has none —
   * the hint then reflects only the device flag, which is the honest floor.
   */
  pollStatus?: 'ok' | 'stale' | 'error';
  /**
   * The wall's chosen weight/force DISPLAY unit (VW-63), off `dashboardStore.displayUnit`.
   * Defaults to `lbs` when a caller has none — the model's own source values never change,
   * only how this mapper labels/rounds them for {@link SessionModel.unit}.
   */
  displayUnit?: MassUnit;
}

/**
 * The idle stage's connection hint, reusing the shell's own {@link buildConnectionStatus}
 * classifier (never a second copy of the priority logic — VW-67 owns it). Only the coarse
 * `connected` flag + label reach the content model.
 */
function mapConnection(snapshot: Snapshot, pollStatus: 'ok' | 'stale' | 'error'): ConnectionInfo {
  const status = buildConnectionStatus(snapshot, pollStatus);
  return { connected: status.connected, label: status.label };
}

/**
 * Store `LivePhase` (`'con'`/`'ecc'`) → the page's spelled-out phase.
 *
 * Two vocabularies for one concept: the live-signal keeps the terse wire-side labels,
 * the specimen spells them out. Remap at the boundary rather than churn either side.
 */
function mapPhase(phase: StoreLiveModel['phase']): LiveModel['phase'] {
  switch (phase) {
    case 'con':
      return 'concentric';
    case 'ecc':
      return 'eccentric';
    case 'hold':
      return 'hold';
    default:
      return 'idle';
  }
}

/**
 * Device `TrainingMode` name → the page's resistance-mode label (VW-59).
 *
 * TOTAL over the SDK enum: every mode gets its own label, and anything else — Idle,
 * a null store field, a mode name a newer SDK adds — reads `'unknown'`. It used to
 * collapse ResistanceBand onto `'chains'` and everything non-isokinetic onto
 * `'weight'`, so a rowing or damper set was recapped as a weight set and a band set
 * claimed chains it never had. `'unknown'` is the honest floor: the page hides the
 * label rather than naming a mode the device never reported.
 *
 * Chains and eccentric overload are MODIFIERS on WeightTraining
 * (`chainsLbs` / `eccentricOverloadLbs`), not device modes, so neither can be
 * produced from `trainingMode` alone. Sourcing them from the settings cascade is
 * additive and stays its own ticket.
 *
 * `trainingMode` is the REQUESTED mode echoed from the settings cascade — the
 * correct source. Never read the lazy state-dump fields.
 */
function mapMode(trainingMode: string | null): CompletedSet['mode'] {
  switch (trainingMode) {
    case 'WeightTraining':
      return 'weight';
    case 'ResistanceBand':
      return 'band';
    case 'Rowing':
      return 'rowing';
    case 'Damper':
      return 'damper';
    case 'CustomCurves':
      return 'custom';
    case 'Isokinetic':
      return 'isokinetic';
    case 'Isometric':
      return 'isometric';
    default:
      return 'unknown';
  }
}

/**
 * Per-rep MEAN concentric velocities (m/s), ordered by rep.
 *
 * MEAN-concentric — the VBT decision metric, and the same quantity the live
 * VelocityStrip bars now show (VW-58 routed those through `repMeanVelocityMps`).
 * A set must not flip its bars from mean → peak the instant it closes, so the completed-set
 * strip reads mean too (VW-62). This is the PER-REP swap, which is unblocked: the
 * installed WA 1.5.0 exports `getRepMeanVelocity` (wrapped by
 * `repMeanVelocityMps`). The set-level `getSetRepMeanVelocities` sibling is not
 * published in 1.5.0, so the
 * hero's `getSetRepPeakVelocities` path stays peak until then (see
 * `exercise-hero-view.ts`).
 */
function repVelocitiesMps(reps: readonly Rep[]): number[] {
  const out: number[] = [];
  for (const rep of reps) {
    // Unrounded, like the live bars: titan formats the numbers and bands on the exact loss.
    const mps = repMeanVelocityMps(rep);
    if (mps !== null) out.push(mps);
  }
  return out;
}

/**
 * The most-recently finalized rep.
 *
 * `rom` is a straight passthrough: both sides are metres (`LiveRepSignal.rom` is the
 * concentric range of motion, `RepModel.rom` the same).
 */
function mapLastRep(live: StoreLiveModel): RepModel | null {
  if (!live.lastRep) return null;
  return {
    vCon: live.lastRep.vCon,
    peakVelocity: live.lastRep.peakVelocity,
    rom: live.lastRep.rom,
  };
}

/**
 * The live-set telemetry read-model.
 *
 * Units: the store's `force` is already POUNDS (the live-signal converts at the
 * boundary); the specimen's fixture labelled it Newtons. The ported view is
 * relabelled to lbs rather than converting — lbs is what the rest of the dashboard
 * shows, and a unit flip mid-page would be the real bug.
 */
function mapLive(
  live: StoreLiveModel,
  velocityLossPct: number | null,
  repVelocities: number[],
  autoCreatedBy: 'guided_load' | 'idle_rep' | null,
  fatigueStop: FatigueStop,
  armSource: string | null,
  repCount: number,
): LiveModel {
  return {
    repCount,
    velocity: live.velocity,
    force: live.force,
    phase: mapPhase(live.phase),
    phaseElapsedMs: live.phaseElapsedMs,
    lastRep: mapLastRep(live),
    repVelocities,
    velocityLossPct,
    peakForce: live.peakForce,
    autoCreatedBy,
    fatigueStop,
    armSource,
  };
}

/** The active exercise's stop for sets with no watch threshold; the server's named default on an older snapshot. */
export function exerciseStopOf(snapshot: Snapshot): FatigueStop {
  return snapshot.fatigueStop ?? exerciseFatigueStop(undefined);
}

/** A closed set on the session read-model. */
function mapCompletedSet(set: StoreCompletedSet, exerciseStop: FatigueStop): CompletedSet {
  return {
    exerciseName: set.exerciseName,
    weightLbs: set.weightLbs,
    mode: mapMode(set.mode),
    repCount: set.repCount,
    reps: repVelocitiesMps(set.reps),
    peakForceLbs: set.peakForceLbs,
    setPurpose: set.setPurpose,
    autoCreatedBy: set.autoCreatedBy,
    fatigueStop: fatigueStopForSet(set.watch, exerciseStop),
    fatigueVerdict: set.reps.length < 2 ? null : getSetFatigueVerdict({ reps: set.reps }),
    bilateralGroupId: set.bilateralGroupId ?? null,
    side: set.side ?? null,
    barNote: set.barNote ?? null,
    coupling: set.coupling ?? null,
  };
}

/**
 * The prescription's ordered planned-exercise list (VW-49) → the session model's list.
 * Empty when the session carries no plan — the rail then shows only the active exercise.
 */
export function mapPlannedExercises(
  prescription: Pick<PrescriptionView, 'exercises'> | null,
): PlannedExerciseModel[] {
  const list = prescription?.exercises;
  if (list === undefined) return [];
  return list.map((e) => ({
    ...(e.exerciseId !== undefined && { exerciseId: e.exerciseId }),
    name: e.name,
    plannedSets: e.sets,
    targetReps: e.repsLow ?? null,
    repsHigh: e.repsHigh ?? null,
    repsLabel: formatRepsRange(e.repsLow, e.repsHigh),
    weightLbs: e.weightLbs ?? null,
    ...(e.weightReading !== undefined && { weightReading: e.weightReading }),
    active: e.active,
  }));
}

/**
 * The active exercise's display name (VW-68). A resolved session name when there is one;
 * otherwise the neutral ordinal `Exercise N` — never a fabricated specific name, and never a
 * bare em-dash. `N` is the active exercise's 1-based position in the plan (1 with no plan).
 */
function resolveExerciseName(snapshot: Snapshot, plannedExercises: PlannedExerciseModel[]): string {
  const raw = snapshot.session?.exerciseName;
  if (raw) return raw;
  const activeIdx = plannedExercises.findIndex((e) => e.active);
  return `Exercise ${activeIdx >= 0 ? activeIdx + 1 : 1}`;
}

/** The resolved rest's provenance, without the reps-to-threshold working the server kept. */
function mapRestBasis(rest: Snapshot['rest']): RestBasisModel | null {
  if (rest == null) return null;
  return { source: rest.source, intent: rest.intent, extensionSeconds: rest.extensionSeconds };
}

/** What a tap on the running rest names (VW-1128). Null with no rest to change. */
function mapRestTap(rest: Snapshot['rest']): RestTapModel | null {
  if (rest?.restId == null) return null;
  return {
    restId: rest.restId,
    addedSeconds: rest.addedSeconds ?? 0,
    skipped: rest.skipped ?? false,
    effort: rest.effort ?? null,
  };
}

/** Where the prescription came from (VW-643). A view from before `source` existed is the plan's. */
function mapPrescriptionSource(
  prescription: PrescriptionView | null,
): Pick<SessionModel, 'prescriptionSource' | 'derivedFromAt' | 'derivedStaleDays'> {
  if (prescription === null) {
    return { prescriptionSource: null, derivedFromAt: null, derivedStaleDays: null };
  }
  if (prescription.source !== 'derived') {
    return { prescriptionSource: 'prescribed', derivedFromAt: null, derivedStaleDays: null };
  }
  return {
    prescriptionSource: 'derived',
    derivedFromAt: prescription.derivedFrom?.startedAt ?? null,
    derivedStaleDays:
      prescription.derivedFrom?.stale === true ? (prescription.derivedFrom.daysAgo ?? null) : null,
  };
}

/**
 * Whether the cables behind the session's weight are loaded, for the worst unit. A bar whose total
 * is not known may be loaded, whatever its units said last.
 */
export function loadStateOf(snapshot: Snapshot): SessionModel['loadState'] {
  const bar = sharedBarUnits(snapshot);
  const device = pickRepresentativeDevice(snapshot);
  const units = bar
    ? [bar.left, bar.right]
    : snapshot.devices.filter((entry) => entry.device === device);
  if (units.some(({ loadState }) => loadState === 'loaded')) return 'loaded';
  const isKnown = units.length > 0 && barTotalLbs(snapshot) !== null;
  return isKnown && units.every(({ loadState }) => loadState === 'unloaded')
    ? 'unloaded'
    : 'unknown';
}

/** The session read-model. */
function mapSession(
  snapshot: Snapshot,
  setLog: readonly StoreCompletedSet[],
  weightLbs: number | null,
  targetReps: number | null,
  prescription: PrescriptionView | null,
  displayUnit: MassUnit,
  loadState: SessionModel['loadState'],
): SessionModel {
  const plannedExercises = mapPlannedExercises(prescription);
  // VW-169: the open set's own label wins over the session default — it is
  // who is lifting RIGHT NOW, and the default only says who the next set
  // will be attributed to. Null (the owner) renders nothing.
  const lifter = snapshot.sets.active?.lifter ?? snapshot.session?.lifter ?? null;
  return {
    // A real training session is open when the snapshot carries one, regardless of whether its
    // exercise is named yet — lets the idle stage tell "no session" from "session, no set".
    hasSession: snapshot.session != null,
    exerciseName: resolveExerciseName(snapshot, plannedExercises),
    lifter,
    // Composed template · block title (VW-43); null when no plan is attached or the
    // block can't resolve — never a fabricated title.
    title: prescription?.title ?? null,
    weightLbs,
    // The wall's chosen DISPLAY unit (VW-63) — `weightLbs` above stays lbs; this only
    // names what a consumer (e.g. EmptyLiveView's "Loaded" metric) should convert it to.
    unit: displayUnit,
    loadState,
    // Target tempo tuple [ecc, pauseBottom, con, pauseTop], resolved server-side
    // from the exercise default (VW-41). Hidden when the prescription carries none.
    tempo: prescription?.tempo,
    // Drop 0-rep sets (an armed-then-abandoned set force-closes empty via the inactivity
    // watchdog) so they never reach the recap, the rail tally, or the rollup — the store
    // keeps them, the wall does not show them. See `isRealCompletedSet`.
    completedSets: setLog
      .map((set) => mapCompletedSet(set, exerciseStopOf(snapshot)))
      .filter(isRealCompletedSet),
    partnerSides: bilateralPartnerSides(snapshot).map((set) =>
      mapCompletedSet(set, exerciseStopOf(snapshot)),
    ),
    barRig: snapshot.barRig ?? null,
    // The full ordered planned-exercise list (VW-49) — empty without a plan.
    plannedExercises,
    // Resolved rest (VW-441): the plan's, else the goal default; null with no session.
    restSec: snapshot.rest?.seconds ?? null,
    restBasis: mapRestBasis(snapshot.rest),
    // Null when the session carries no plan attachment at all — the view then hides the
    // set count rather than implying a one-set prescription.
    plannedSets: prescription?.sets ?? null,
    ...mapPrescriptionSource(prescription),
    targetReps,
    // VW-275: null with no active exercise, or if neither a confirmed nor a
    // digest-seeded card resolved for it server-side.
    expectedSetupCard: snapshot.expectedSetupCard ?? null,
    // VW-290: null with no plan attached — the rail footer then stays hidden.
    sessionPace: snapshot.sessionPace ?? null,
    targetRpe: prescription?.rpe ?? null,
    // VW-669: the plan channel reads the owner's tier; a named lifter on the cable gets none.
    tier: lifter === null ? (prescription?.tier ?? null) : null,
  };
}

/** A unit at rest streams too. Until a set or a rep, that is no readout and no sign of a workout. */
const hasReadout = (live: StoreLiveModel | null): live is StoreLiveModel =>
  live !== null && (live.repInProgress !== null || live.lastRep !== null);

/**
 * Project the store slices onto the live page's {@link DashboardModel}.
 *
 * Returns null when there is no snapshot yet (nothing to render). A null `live`
 * slice is NOT null-modelled: the session/recap half still renders between sets,
 * which is exactly the rest-view case.
 */
export function mapStoreToDashboardModel(sources: LiveViewSources): DashboardModel | null {
  const {
    snapshot,
    accumulator,
    live,
    prescription,
    nowMs = 0,
    pollStatus = 'ok',
    displayUnit = 'lbs',
  } = sources;
  if (!snapshot) return null;

  const currentSet = buildCurrentSet(snapshot, displayUnit);
  const device = pickRepresentativeDevice(snapshot);
  // On a bar two units share the session's load is the cables' total (VW-1105), or null
  // while either unit's setting is unknown; never one cable's lighter number.
  const barTotal = barTotalLbs(snapshot);
  const weightLbs = barTotal === undefined ? (device?.weightLbs ?? null) : barTotal;
  // A bar two units share draws ONE lane (VW-1105): both units' reps merged, one count.
  const bar = deriveBarLane(snapshot);
  // The active set's per-rep velocities — the same array the existing hero's VelocityStrip
  // reads, so the two views cannot disagree about what landed.
  const repVelocities = bar?.velocitiesMps ?? (currentSet.active ? currentSet.velocitiesMps : []);

  // Elapsed rest: the server's figure, advanced by this client's clock between snapshots
  // (VW-1128). Null until a set has closed and while one is open; never negative.
  const restElapsedMs =
    accumulator.restStartMs == null ? null : Math.max(0, nowMs - accumulator.restStartMs);

  return {
    live: hasReadout(live)
      ? mapLive(
          live,
          bar === null ? currentSet.velocityLossPct : bar.velocityLossPct,
          repVelocities,
          currentSet.autoCreatedBy,
          fatigueStopForSet(snapshot.sets.active?.watch, exerciseStopOf(snapshot)),
          snapshot.sets.active ? armSourceLabel(snapshot.sets.active) : null,
          bar?.repCount ?? currentSet.reps,
        )
      : null,
    restElapsedMs,
    rest: mapRestTap(snapshot.rest),
    connection: mapConnection(snapshot, pollStatus),
    session: mapSession(
      snapshot,
      accumulator.setLog,
      weightLbs,
      currentSet.repTarget,
      prescription,
      displayUnit,
      // An old answer cannot say that a cable is still free.
      pollStatus === 'ok' ? loadStateOf(snapshot) : 'unknown',
    ),
  };
}
