/**
 * Store → fatigue-card / diverging-hero adapter.
 *
 * Projects the store slices onto the {@link LiveFatigueModel} / {@link
 * DivergingHeroModel} data contract (`ui/live/fatigue-model`). Pure
 * projection — no I/O, no component imports — the sibling of
 * `live-view.ts:mapStoreToDashboardModel`.
 *
 * NO LONGER PROVISIONAL (VMCP-05.02): the titan components this feeds shipped in
 * `@titan-design/react-ui@0.12.0`, and both stages now render it — the single stage
 * through `LiveFatiguePanel`, the diverging dual stage through the hero + `asymmetry`.
 *
 * The contract in `fatigue-model.ts` now IMPORTS titan's `LiveFatigueModel` rather than
 * mirroring it (VMCP-03.06), so a field titan adds reaches this mapper's return type
 * instead of drifting silently. That closes the type gap, not the coverage one: a NEW
 * optional field is still one this mapper can simply not set, exactly as it never set
 * `plannedReps` and cost the ROM chart its "N of M done" read. On a titan bump, work
 * through `__tests__/fatigue-model-contract.test.ts` — it spells titan's optionals out
 * one by one, and its literals fail `tsc` when that list stops matching titan.
 *
 * The data path is now REAL end to end: the full WA `Rep[]` (with per-sample
 * streams) crosses `/api/snapshot`, and every model field — the multi-dimension
 * `verdict` (WA `getSetFatigueVerdict`), the working-ROM standard (WA
 * `getSetWorkingROM`), per-rep ROM, the tempo tuple, velocity loss, and RPE — is
 * computed from `@voltras/workout-analytics` (bumped to 1.7.0 for the verdict).
 *
 * Units: velocities are already m/s — the server's bridge converts once when it
 * builds each `WorkoutSample` (VW-160) — and distances are already metres, WA having
 * returned metres from every position/ROM accessor since 2.0.0. Both are ROUNDED
 * here and never converted (VW-175). No force/impulse/power dimension — WA-side
 * per-sample `load` is 0 (the bridge never populates it).
 *
 * Dual-Voltra (VMCP-04.04): the fatigue card stays SINGLE and SHARED — it reads the
 * athlete, not a limb. Two live devices are folded to one rep stream before any
 * analytics run (see `foldLimitingReps`), and the only per-limb figure on the card
 * is the L/R imbalance (`buildAsymmetry`). Limbs are matched by their device entry's
 * resolved side via `../limb`, never by slot position.
 */
import {
  getRepConcentricTime,
  getRepRangeOfMotion,
  getSetFatigueVerdict,
  getSetVelocityLossPct,
  getSetWorkingROM,
  MovementPhase,
  type Rep,
} from '@voltras/workout-analytics';
import { getSetTempoSeconds } from '@voltras/workout-analytics/view';
import {
  compareSetupSignatures,
  medianRomMetres,
  type SetupComparabilityVerdict,
  type SetupSignature,
} from '../../analytics/setup-comparability.js';
import { selectEligibleReps } from '../../state/rep-eligibility.js';
import {
  repMeanVelocityMps,
  roundMps,
  settledReps,
  type Snapshot,
  type SnapshotDeviceEntry,
} from '../../dashboard/spa/adapter';
import { sharedBarUnits } from '../../dashboard/spa/bar-lane';
import { limbLabel, limbSide } from '../../dashboard/spa/limb';
import { type LiveViewSources } from './live-view';
import {
  type DivergingHeroModel,
  type DivergingHeroSide,
  type LimbAsymmetry,
  type LiveFatigueModel,
  type PhaseSegment,
  type RepRomPoint,
  type RepVelocityCurve,
  type SamplePhase,
  type VelocitySample,
} from './fatigue-model';

/** One WA per-sample record, typed via indexed access to avoid a runtime import. */
type Sample = Rep['concentric']['samples'][number];

/**
 * A phase's sample stream, or an empty one when the wire did not carry it.
 *
 * WA types `samples` as a required array, but this data arrives as JSON over
 * `/api/snapshot` and is typed by ASSERTION, not validation — so the type is a claim
 * about the producer, not a guarantee about the bytes. A rep summary without its
 * per-sample stream is legitimate (a summary-only rep, an older firmware, a driver
 * that reports counts but not curves), and it used to throw
 * `concentric.samples is not iterable` the moment anything read it.
 *
 * That went unnoticed because `mapStoreToFatigueModel` had no app caller until the
 * diverging dual stage (VMCP-04.05) wired it in — the tests all built reps WITH
 * samples. Degrading to an empty stream is the honest reading: no curve and no grind
 * signature, rather than a crash or a fabricated one.
 */
function samplesOf(phase: { samples?: readonly Sample[] } | undefined): readonly Sample[] {
  return phase?.samples ?? [];
}

/**
 * Round a WA distance to millimetre precision. WA has returned METRES from every
 * position/ROM accessor since 2.0.0 (`getPhaseRangeOfMotion` and everything built on
 * it), so there is no conversion here — this used to divide by 1000 and rendered a
 * 0.45 m working ROM as 0.00045 (VW-175).
 */
function roundMetres(metres: number): number {
  return Number(metres.toFixed(3));
}

/** WA `MovementPhase` enum → the contract's spelled-out sample phase. */
function mapSamplePhase(phase: Sample['phase']): SamplePhase {
  switch (phase) {
    case MovementPhase.CONCENTRIC:
      return 'concentric';
    case MovementPhase.ECCENTRIC:
      return 'eccentric';
    case MovementPhase.HOLD:
      // A DELIBERATE hold under load — the band names it. This boundary used to fold HOLD
      // into `idle`, which threw away the only evidence that a prescribed bottom/top hold
      // was actually performed: a held bottom and dead air rendered identically.
      return 'hold';
    default:
      return 'idle';
  }
}

/** Fold an ordered sample list into contiguous same-phase runs (the axis segments). */
function toPhaseSegments(samples: readonly VelocitySample[]): PhaseSegment[] {
  const segments: PhaseSegment[] = [];
  for (const s of samples) {
    const last = segments[segments.length - 1];
    if (last && last.phase === s.phase) {
      last.endMs = s.tMs;
    } else {
      segments.push({ phase: s.phase, startMs: s.tMs, endMs: s.tMs });
    }
  }
  return segments;
}

/** Clamp to the unit interval. */
function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/**
 * Normalized concentric-duration deviation from the prescribed tempo, 0..1.
 * `null` when there is no prescribed concentric target to compare against.
 */
function tempoDeviationFor(rep: Rep, targetConcSec: number | null): number | null {
  if (targetConcSec == null || targetConcSec <= 0) return null;
  const actual = getRepConcentricTime(rep); // seconds (raw duration, NOT formatTempo)
  if (!Number.isFinite(actual) || actual <= 0) return null;
  return Number(clamp01(Math.abs(actual - targetConcSec) / targetConcSec).toFixed(3));
}

/**
 * Normalized post-peak velocity collapse within the concentric, 0..1 — a sticking
 * point read, not the acceleration ramp (VMCP-04.14). Definition: locate the
 * concentric's PEAK velocity sample, then take the minimum velocity among the
 * samples AFTER that peak (excluding the trailing ~20% lockout taper); grind =
 * (peak − trough) / peak.
 *
 * A bell-shaped concentric STARTS near zero velocity — the samples before the peak
 * are the acceleration ramp, not a grind — so a trough search over the whole window
 * (including those pre-peak samples) reads that ramp as the trough and saturates
 * every normal rep at ~1.0. Restricting the search to AFTER the peak means a smooth
 * rep (velocity holds near its own peak through the middle and taper) reads ~0,
 * while a genuine mid/late-concentric stall reads high. Ratio → unit-invariant.
 */
function grindSignatureFor(rep: Rep): number {
  const vels = samplesOf(rep.concentric)
    .map((s) => Math.abs(s.velocity))
    .filter(Number.isFinite);
  if (vels.length < 3) return 0;
  const peakIndex = vels.indexOf(Math.max(...vels));
  const peak = vels[peakIndex];
  if (peak <= 0) return 0;
  const tail = Math.max(1, Math.floor(vels.length * 0.2));
  const postPeak = vels.slice(peakIndex + 1, vels.length - tail);
  if (postPeak.length === 0) return 0;
  const trough = Math.min(...postPeak);
  return Number(clamp01((peak - trough) / peak).toFixed(3));
}

/** One rep's velocity-time curve (concentric then eccentric, in stream order). */
function buildVelocityCurve(
  rep: Rep,
  repNumber: number,
  targetConcSec: number | null,
): RepVelocityCurve {
  const ordered: Sample[] = [...samplesOf(rep.concentric), ...samplesOf(rep.eccentric)];
  const base = ordered.length > 0 ? ordered[0].timestamp : 0;
  const samples: VelocitySample[] = ordered.map((s) => ({
    tMs: s.timestamp - base,
    velocityMps: Number(Math.abs(s.velocity).toFixed(3)),
    phase: mapSamplePhase(s.phase),
  }));
  return {
    repNumber,
    samples,
    phaseSegments: toPhaseSegments(samples),
    tempoDeviation: tempoDeviationFor(rep, targetConcSec),
    grindSignature: grindSignatureFor(rep),
  };
}

/**
 * The working ROM standard (metres) — WA `getSetWorkingROM` (trimmed peak: drop
 * rep 1 + the in-progress/last rep; `null` until ≥ 3 reps establish a middle).
 * WA-native metres, rounded only.
 */
function workingRomMetres(reps: readonly Rep[]): number | null {
  const standard = getSetWorkingROM({ reps: reps as Rep[] });
  return standard == null ? null : roundMetres(standard);
}

/** The per-rep ROM progression (metres), skipping reps with no finite ROM. */
function romProgression(reps: readonly Rep[]): RepRomPoint[] {
  const out: RepRomPoint[] = [];
  reps.forEach((rep, i) => {
    const rom = getRepRangeOfMotion(rep);
    if (Number.isFinite(rom))
      out.push({ repNumber: rep.repNumber ?? i + 1, romM: roundMetres(rom) });
  });
  return out;
}

// --- Dual-Voltra: ONE shared card, folded from both limbs ---------------------

/** A device that is mid-set right now, with the reps it has logged for that set. */
interface LiveLimb {
  entry: SnapshotDeviceEntry;
  reps: readonly Rep[];
}

/**
 * The devices with a set in progress (VW-71 per-slot sets). Order is snapshot
 * order; identity is the device entry itself — never a slot position.
 */
function liveLimbs(snapshot: Snapshot): LiveLimb[] {
  const limbs: LiveLimb[] = [];
  for (const entry of snapshot.devices) {
    const activeSet = entry.sets?.active;
    if (activeSet) limbs.push({ entry, reps: activeSet.reps ?? [] });
  }
  return limbs;
}

/** A rep's 1-based number, falling back to its position in its own limb's stream. */
function repNumberOf(rep: Rep, index: number): number {
  return rep.repNumber ?? index + 1;
}

/**
 * Fold two-or-more limbs' per-rep observations into the ONE rep stream the card
 * describes, by taking each rep number's LIMITING observation: of the reps the
 * limbs logged as rep N, the one with the lowest mean concentric velocity.
 *
 * Why limiting rather than averaging or picking a lead arm: on a bilateral effort
 * the athlete's set is governed by the side that is failing, and every quantity on
 * this card (verdict, RPE, ROM standard, velocity loss, tempo) is a fatigue
 * reading — averaging would let a fresh side mask a collapsing one, and picking one
 * arm would throw away the half of the evidence that matters. The fold happens
 * BEFORE any analytics call, so the card still runs the single-Voltra pipeline
 * exactly once per quantity.
 *
 * Reps a limb never logged contribute nothing (no fabricated counterpart), so an
 * unequal rep count simply means those rep numbers come from one limb. A rep with
 * no finite mean velocity loses to one that has a reading; if none does, the first
 * limb in snapshot order stands in.
 */
function foldLimitingReps(limbs: readonly LiveLimb[]): Rep[] {
  const byRepNumber = new Map<number, Rep>();
  for (const limb of limbs) {
    limb.reps.forEach((rep, index) => {
      const n = repNumberOf(rep, index);
      const incumbent = byRepNumber.get(n);
      if (incumbent === undefined || isMoreLimiting(rep, incumbent)) byRepNumber.set(n, rep);
    });
  }
  return [...byRepNumber.entries()].sort(([a], [b]) => a - b).map(([, rep]) => rep);
}

/** True when `candidate` is the more fatigued (slower) of the two observations. */
function isMoreLimiting(candidate: Rep, incumbent: Rep): boolean {
  const a = repMeanVelocityMps(candidate);
  const b = repMeanVelocityMps(incumbent);
  if (a === null) return false;
  if (b === null) return true;
  return a < b;
}

/** Mean of a limb's per-rep mean concentric velocities, m/s. `null` when none is finite. */
function meanRepVelocityMps(reps: readonly Rep[]): number | null {
  const means: number[] = [];
  for (const rep of reps) {
    const mms = repMeanVelocityMps(rep);
    if (mms !== null) means.push(mms);
  }
  if (means.length === 0) return null;
  return roundMps(means.reduce((sum, v) => sum + v, 0) / means.length);
}

/**
 * The pair of sided limbs the L/R surfaces read, or `null` when there is no pair
 * to speak of: fewer than two live limbs, or limbs that do not resolve to exactly
 * one left and one right (an unbound slot has no side, and we do NOT guess which
 * arm is which).
 */
function sidedPair(limbs: readonly LiveLimb[]): { left: LiveLimb; right: LiveLimb } | null {
  if (limbs.length < 2) return null;
  const left = limbs.filter((limb) => limbSide(limb.entry) === 'left');
  const right = limbs.filter((limb) => limbSide(limb.entry) === 'right');
  if (left.length !== 1 || right.length !== 1) return null;
  return { left: left[0], right: right[0] };
}

/**
 * This limb's live setup signature (VW-272) — the same observable the stored
 * setup clustering reads, taken off the reps already on the wire.
 *
 * `selectEligibleReps` first, for the reason `setMedianRomM` gives: the positioning
 * pull that opens a cable set runs roughly double a working rep, and letting it into
 * the median moves a side's signature far enough to fabricate a rig difference. No
 * position normalisation is needed here — WA's ROM accessors return metres and the
 * live wire never carries device-native positions (see `roundMetres`).
 *
 * Only the ROM half of a `SetupSignature` is available live: `setup_id` is stamped
 * at `set.end`, so a mid-set limb has no cluster and no confirmed label yet.
 */
function liveSetupSignature(limb: LiveLimb, side: 'left' | 'right'): SetupSignature {
  const roms = selectEligibleReps(limb.reps).map((rep: Rep) => getRepRangeOfMotion(rep));
  const medianRomM = medianRomMetres(roms);
  return { side, ...(medianRomM !== undefined ? { medianRomM } : {}) };
}

/**
 * Whether the two live slots were set up the same way (VW-272), or `null` when
 * there is no left/right pair to ask about.
 *
 * Runs BEFORE {@link buildAsymmetry} and governs it: two units anchored differently
 * make the same commanded load a different joint torque, so a velocity difference
 * between them is the rig before it is the athlete.
 */
function buildAsymmetrySetup(limbs: readonly LiveLimb[]): SetupComparabilityVerdict | null {
  const pair = sidedPair(limbs);
  if (pair === null) return null;
  return compareSetupSignatures(
    liveSetupSignature(pair.left, 'left'),
    liveSetupSignature(pair.right, 'right'),
  );
}

/**
 * The L/R imbalance callout, or `null` when it cannot be stated honestly.
 *
 * Null cases, all deliberate: no left/right pair to compare ({@link sidedPair});
 * a side with no finite mean velocity yet; or a `setup_confounded` geometry gate
 * (VW-272), where the two slots' cable travel says they are different setups and
 * the difference on screen would be the rig. The last one is a REFUSAL WITH A
 * REASON, not a gap — the verdict's own `reason` is what the stage renders in the
 * callout's place. A gap beats a guess, and a stated reason beats a gap.
 *
 * At an exact tie `pct` is 0 and `strongerSide` carries no meaning — the card should
 * read 0% as "balanced", not as a verdict about that side.
 */
function buildAsymmetry(
  limbs: readonly LiveLimb[],
  setup: SetupComparabilityVerdict | null,
): LimbAsymmetry | null {
  const pair = sidedPair(limbs);
  if (pair === null) return null;
  if (setup?.comparability === 'setup_confounded') return null;

  const leftMps = meanRepVelocityMps(pair.left.reps);
  const rightMps = meanRepVelocityMps(pair.right.reps);
  if (leftMps === null || rightMps === null) return null;
  const reference = Math.max(leftMps, rightMps);
  if (reference <= 0) return null;

  const leftIsStronger = leftMps >= rightMps;
  const stronger = leftIsStronger ? pair.left : pair.right;
  return {
    pct: Number(((Math.abs(leftMps - rightMps) / reference) * 100).toFixed(1)),
    strongerSide: leftIsStronger ? 'left' : 'right',
    strongerLabel: limbLabel(stronger.entry),
  };
}

/**
 * Project the store onto the live fatigue-card model. Returns `null` when there is
 * no active set to show. A present model with `verdict: null` is the warming-up /
 * pre-WA-bump state — the card shows a neutral "warming up".
 *
 * DUAL-VOLTRA: still ONE model. When two devices are mid-set, the rep stream every
 * quantity is computed from is {@link foldLimitingReps}' per-rep limiting fold, so
 * the verdict/RPE/lights describe the athlete as a whole; the single per-limb figure
 * is {@link buildAsymmetry}'s L/R imbalance. With one device (or none reporting
 * per-slot sets) the top-level active set is used and the output is byte-for-byte
 * what it was before dual support.
 *
 * The "is anything open" gate is {@link liveLimbs}, NOT the top-level
 * `snapshot.sets.active` alone — that field is the PRIMARY (first) slot's set only
 * (see `read-models/snapshot.ts`), so on a bilateral rig it goes null the moment the
 * first arm finishes while the second is still mid-set. Gating on it alone made this
 * whole model — and the diverging stage it feeds — flip to null (and the page to
 * REST) while a real set was still open, which is exactly backwards.
 */
export function mapStoreToFatigueModel(sources: LiveViewSources): LiveFatigueModel | null {
  const { snapshot, prescription } = sources;
  if (!snapshot) return null;

  const limbs = liveLimbs(snapshot);
  const active = snapshot.sets.active;
  if (limbs.length === 0 && !active) return null;

  const isDual = limbs.length >= 2;
  // Non-dual: prefer the matching per-slot limb's reps (covers the bilateral case
  // where the PRIMARY slot's set already closed but a secondary slot is still
  // open); fall back to the top-level active set for pre-VW-71 callers/fakes that
  // carry no per-slot `sets` at all.
  const reps: readonly Rep[] = isDual
    ? foldLimitingReps(limbs)
    : (limbs[0]?.reps ?? active?.reps ?? []);
  // The verdict judges settled reps only: a rep mid-concentric has a mean that climbs
  // from zero, so it read as a collapse on every poll until its eccentric began. Each
  // limb drops its own partial before the fold, or a partial would win as limiting.
  const verdictReps = isDual
    ? foldLimitingReps(limbs.map((limb) => ({ ...limb, reps: settledReps(limb.reps) })))
    : settledReps(reps);
  // VW-272: the geometry gate runs before the imbalance it governs, so the card
  // carries both the verdict and the reason it was allowed or withheld. On a bar two
  // units share (VW-1105) there is no left/right to compare: the cables move together, so
  // a gap is the instrument and the agreement chip says so. Neither figure is drawn.
  const onBar = sharedBarUnits(snapshot) !== null;
  const asymmetrySetup = onBar ? null : buildAsymmetrySetup(limbs);

  return {
    ...fatigueOfReps(reps, verdictReps, prescription),
    contributingLimbCount: limbs.length,
    asymmetrySetup,
    asymmetry: onBar ? null : buildAsymmetry(limbs, asymmetrySetup),
  };
}

/** The half of the model that reads one rep stream, open or finished. */
function fatigueOfReps(
  reps: readonly Rep[],
  verdictReps: readonly Rep[],
  prescription: LiveViewSources['prescription'],
): Omit<LiveFatigueModel, 'contributingLimbCount' | 'asymmetrySetup' | 'asymmetry'> {
  const workingStandard = workingRomMetres(reps);
  // Prescribed concentric duration (seconds) — the [ecc, pauseBottom, con, pauseTop]
  // tuple's index 2 — is the reference the per-rep tempo-deviation tint compares to.
  const targetConcSec = prescription?.tempo?.[2] ?? null;
  return {
    // Withheld until a trusted fitted profile reaches the wall: a stated effort read off
    // velocity loss is the conversion VW-302 forbids (VW-485).
    rpe: null,
    repsInReserve: null,
    // The multi-dimension verdict from WA (velocity/ROM/tempo with strict precedence).
    // `null` for a cold-start set (< 2 reps) — mirrors `getSetFatigueVerdict`'s own gate
    // — which the card renders as a neutral "warming up".
    verdict: verdictReps.length < 2 ? null : getSetFatigueVerdict({ reps: verdictReps as Rep[] }),
    romProgression: romProgression(reps),
    // Bottom of the prescribed rep band — the same source the rail/header call
    // `targetReps` (`live-view.ts`). Left `undefined` (not 0, not the rep count) when
    // the session carries no plan, so the ROM chart draws no phantom to-do slots.
    plannedReps: prescription?.repsLow,
    romWorkingStandardM: workingStandard,
    romShortThresholdM:
      workingStandard == null ? null : Number((workingStandard * 0.75).toFixed(3)),
    velocityCurves: reps.map((rep, i) =>
      buildVelocityCurve(rep, rep.repNumber ?? i + 1, targetConcSec),
    ),
    tempoSeconds: getSetTempoSeconds({ reps: reps as Rep[] }),
    targetTempoSeconds: prescription?.tempo ?? null,
  };
}

/**
 * The set just finished, read the way the open one was (VW-1118), for the phone's rest screen.
 * Null when there is none, or its reps never arrived. The plan is the current exercise's, so a set from the
 * exercise just left is read without its targets.
 */
export function mapLastSetToFatigueModel(sources: LiveViewSources): LiveFatigueModel | null {
  const { snapshot, accumulator, prescription } = sources;
  // The set the recap shows: one that counted no reps never reaches the wall.
  const last = accumulator.setLog.filter((set) => set.repCount > 0).at(-1);
  if (!last || last.reps.length === 0) return null;
  const isCurrentExercise = last.exerciseName === (snapshot?.session?.exerciseName ?? null);
  return {
    ...fatigueOfReps(last.reps, last.reps, isCurrentExercise ? prescription : null),
    contributingLimbCount: 1,
    asymmetrySetup: null,
    asymmetry: null,
  };
}

// --- Diverging dual-Voltra velocity hero -------------------------------------

/**
 * One limb's diverging-hero side from its slot device entry. `null` when unbound.
 *
 * `targetConcSec` is the prescribed concentric duration (seconds) the per-rep tempo
 * deviation is measured against — the same reference the shared card uses, so a rep
 * does not read as on-tempo on one surface and off-tempo on the other.
 */
function buildHeroSide(
  entry: SnapshotDeviceEntry | undefined,
  targetConcSec: number | null,
): DivergingHeroSide | null {
  if (entry === undefined) return null;
  const reps: readonly Rep[] = entry.sets?.active?.reps ?? [];
  const settled = settledReps(reps);
  const velocities: number[] = [];
  // Settled reps only, like the single hero: a bar lands once, at its final value.
  for (const rep of settled) {
    // Unrounded, like the single hero: titan bands each wing's bars on the exact loss.
    const mps = repMeanVelocityMps(rep);
    if (mps !== null) velocities.push(mps);
  }
  const best = velocities.length > 0 ? Math.max(...velocities) : null;
  const velocityLossPct =
    settled.length < 2 ? null : getSetVelocityLossPct({ reps: settled as Rep[] });
  return {
    repVelocitiesMps: velocities,
    // This slot's OWN curves — never the shared card's folded stream (see the field note).
    velocityCurves: reps.map((rep, i) =>
      buildVelocityCurve(rep, rep.repNumber ?? i + 1, targetConcSec),
    ),
    // PROVISIONAL: the bound device serial (e.g. "V-097082") — the only per-slot
    // identity the snapshot carries client-side. `null` when the slot has no device
    // identity yet.
    // DATA GAP: the intended label is a friendly user-assigned SLOT/LIMB name (e.g.
    // "Left Arm"). No such name is on the /api/snapshot wire today — it would need to
    // be surfaced from the slot binding (slot_bind / slot_identify). Do NOT fall back
    // to the raw 'left'/'right' slotId (that's the hardcoded L/R we moved away from).
    label: entry.device.deviceId ?? null,
    bestVelocityMps: best,
    velocityLossPct,
  };
}

function slotEntry(snapshot: Snapshot, slotId: string): SnapshotDeviceEntry | undefined {
  return snapshot.devices.find((d) => d.slotId === slotId);
}

/** The settled rep count of a slot's active set (0 when unbound / no active set). */
function activeRepCount(entry: SnapshotDeviceEntry | undefined): number {
  return settledReps(entry?.sets?.active?.reps ?? []).length;
}

/**
 * Project the store onto the diverging dual-Voltra velocity hero model. Left/right
 * map to the `'left'`/`'right'` slot ids; an unbound slot yields a `null` side (an
 * honest awaiting limb). `scaleMaxMps` is the shared axis max across both sides;
 * `targetReps` (planned dashed stubs) comes from the prescription; `liveRepIndex`
 * (live-rep pop) is the latest rep across the bound limbs.
 */
export function mapStoreToDivergingHeroModel(sources: LiveViewSources): DivergingHeroModel {
  const { snapshot, prescription } = sources;
  // PROVISIONAL: planned reps from the prescription's low bound. The single-view
  // (`live-view.ts` / adapter `resolveRepTarget`) sources its `targetReps` from the
  // active set's `rep_count_reached` watch trigger instead — converge the dual onto
  // that same path when the live dual is actually built out.
  const targetReps = prescription?.repsLow ?? null;
  if (!snapshot) {
    return { left: null, right: null, scaleMaxMps: null, targetReps, liveRepIndex: null };
  }

  // Index 2 of the canonical [ecc, pauseBottom, con, pauseTop] tuple — the ordering is a
  // known footgun, so it is read positionally here exactly as the shared card reads it.
  const targetConcSec = prescription?.tempo?.[2] ?? null;
  const leftEntry = slotEntry(snapshot, 'left');
  const rightEntry = slotEntry(snapshot, 'right');
  const left = buildHeroSide(leftEntry, targetConcSec);
  const right = buildHeroSide(rightEntry, targetConcSec);
  const peaks = [left?.bestVelocityMps, right?.bestVelocityMps].filter(
    (v): v is number => typeof v === 'number',
  );
  // 0-based index of the latest settled rep across the bound limbs; null before any lands.
  const maxReps = Math.max(activeRepCount(leftEntry), activeRepCount(rightEntry));
  return {
    left,
    right,
    scaleMaxMps: peaks.length > 0 ? Math.max(...peaks) : null,
    targetReps,
    liveRepIndex: maxReps > 0 ? maxReps - 1 : null,
  };
}
