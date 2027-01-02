// `metrics.compute` — Wave 3C dispatcher (Task 12).
//
// One MCP tool, one zod discriminated union, one pipeline per readout. The
// handler's only jobs are:
//
//   1. Fetch the targeted persistence rows (`getSet`, `getSetsForSession`).
//   2. Adapt the storage shape to the analytics function's input shape
//      (always pure plumbing — no rep math here).
//   3. Dispatch to the analytics function.
//
// Per AC-20: zero analytics computation logic lives here. Per EC-07: a missing
// target id short-circuits to a `NOT_FOUND` error result before any analytics
// function is invoked.
//
// ── `vbt.set` resolution (briefing Step 1) ────────────────────────────────
//
// `@voltras/workout-analytics@0.2.0` exposes `getSetVelocitySummary(set)`
// returning `{ first, last, best, mean, peak, lossPct, repCount }` — the
// canonical "single-set VBT result" the schema's `vbt.set` literal points
// at. The schema's `PENDING` comment is satisfied by binding `vbt.set` to
// `getSetVelocitySummary`. No schema change required.
//
// ── The RP-derived readouts (wave 2) ───────────────────────────────────────
//
// `session.perturbation` (VMCP-06.10 / B02) is a DISPLAYED metric, and the
// distinction is load-bearing: RP's perturbation concept is a coaching model,
// not a validated dose-response, so the pipeline reports first-vs-last
// working-set decay and refuses to label it. It is not an input to anything.
//
// `session.junk_volume` (VMCP-06.13) is the RETROSPECTIVE half of B03 and
// nothing else: it changes no watch, emits no push event, fires no cue and
// moves no progression hold. It exists to put the mean-based and peak-based
// within-set losses side by side over recorded work, which is the paired
// comparison that has to run before the live 25% guard can be rebased.
//
// `session.volume` (VMCP-06.05 / B47, VW-661) reads the VW-561 weight table
// two ways: `setsByMuscle` is the landmark read (target rows only) and
// `doseSetsByMuscle` is the labelled dose read. See `setsByAttribution`.
//
// ── Status of the original 9 pipelines ─────────────────────────────────────
//
// All 9 pipelines below are fully implemented and merged (`quality.rep`,
// `session.readiness` and `vbt.rir` included) — see the `compute()` switch
// below. An earlier revision of this file marked the first two
// `NOT_IMPLEMENTED`; that was stale by the time this comment was written and
// has been corrected. Do not trust a "not implemented" claim about this tool
// without reading the switch statement.
//
// `quality.rep` derives its `TechniqueBaseline` from a caller-supplied
// `baselineSetId` (a real prior set, not an invented target) — the handler
// is the policy layer that turns "a set" into a `TechniqueBaseline`; the
// analytics package owns the per-rep comparison logic.
//
// `session.readiness` resolves `actualVelocity`/`baselineVelocity` from the
// first-rep concentric velocity of a chosen PROBE set of each session's own
// exercise — see `setsForSessionExercise` and `selectReadinessProbeSet`.
// Baseline-confidence gating (B57/VW-90, PR #232) LANDED 2026-08-11: below
// CALIBRATED the readiness zone is withheld while the raw observed velocities
// still ship. `vbt.rir` (VW-134) is gated the same way, on the `rir-estimate`
// feature.
//
// GATES DEGRADE, THEY NEVER BLOCK. A `withheld` activation hedges a claim; it
// does not empty the response. See `store/baseline-gate.ts`'s header.
//
// VW-269: no published study validates fixed-load warm-up velocity as a
// same-day readiness marker, and the light end of a load-velocity profile
// (v0) is the one shown NOT to discriminate fatigue at all — the heavy end
// (L0) is (Senturk, Kumak & Janicijevic, 2026, doi:10.1186/s13102-026-01615-x).
// So `readiness` always carries `basis: 'heuristic'` and a `note` saying so,
// independently of the B57 gate above (which is about baseline confidence,
// not about whether the underlying signal is validated at all), and the probe
// set defaults to the heaviest pre-working-load set rather than the first
// rep of the session — see `selectReadinessProbeSet`.

import { UserFacingError } from '../errors.js';
import {
  analyzeTrend,
  assessRepQuality,
  buildProfile,
  buildTimeSeries,
  computeReadiness,
  detectPlateau,
  estimateLoad,
  type LoadVelocityProfile,
  computeSessionFatigue,
  computeVolume,
  computeStrengthEstimate,
  computeVBTSetFatigueIndex,
  createTechniqueBaseline,
  type BaselineKey,
  type DriftGuardVerdict,
  type DriftSummary,
  estimateE1RMFromProfile,
  estimateE1RMFromReps,
  estimateHybridE1RM,
  getPhaseDuration,
  getPhaseRangeOfMotion,
  getRepMeanVelocity,
  getRepPeakVelocity,
  getSetFatigueIndex,
  getSetFatigueVerdict,
  getSetFirstRepVelocity,
  getSetMeanVelocity,
  getSetVelocitySummary,
  getVolumeByMuscleGroup,
  getWeeklySummaries,
  type E1RMEstimate,
  type LoadVelocityDataPoint,
  type MetricTimeSeriesPoint,
  type PlateauDetection,
  type ProcessedSession,
  type ReadinessEstimate,
  type Rep as AnalyticsRep,
  type Set as AnalyticsSet,
  type TimeSeries,
  type TrendAnalysis,
  type VolumeByMuscleGroup,
  type WeeklySummary,
} from '@voltras/workout-analytics';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { localWallClockIso } from '../analytics/training-days.js';
import {
  detectBounce,
  detectHesitation,
  type RepBounceReading,
  type RepHesitationReading,
} from '../analytics/rep-faults.js';
import {
  computeFatigueAxes,
  type FatigueAxes,
  type FatigueSetReading,
} from '../analytics/fatigue-axes.js';
import { lastBreakEnd } from '../analytics/layoff-break.js';
import { flatlineOf, plateauReferenceStepLbs, type Flatline } from '../analytics/stall-step.js';
import { evaluateE1RMPr, type E1RMPrVerdict } from '../analytics/e1rm-pr.js';
import { chooseComparisonPartner, type ComparabilityReport } from '../analytics/comparability.js';
import { resolveMvt, type MvtBasis, type MvtChoice } from '../analytics/optimal-mvt.js';
import {
  buildComparabilitySubjectGroups,
  type ComparabilitySubjectFetchers,
} from '../analytics/comparability-subject.js';
import {
  medianEligibleRom,
  readRomIntegrity,
  type RomIntegrityReading,
} from '../analytics/rom-integrity.js';
import { movementClassForExerciseId, type MovementClass } from '../exercises/movement-class.js';
import {
  countSetsByAttribution,
  targetMuscles,
  UNATTRIBUTED_MUSCLE,
  type AttributedSetCounts,
  type SlugAttribution,
} from '../exercises/muscle-attribution.js';
import { MUSCLE_MAP_VERSION, type TitanMuscleGroup } from '../exercises/muscle-map.js';
import { attributionOfExercise } from '../exercises/seed-attribution.js';
import { MetricsComputeInput } from '../schemas/metrics.js';
import type { ServerState } from '../state/server-state.js';
import {
  BASELINE_STATE_RANK,
  checkFeatureGate,
  deriveFeatureGate,
  type FeatureGateVerdict,
} from '../store/baseline-gate.js';
import { type DietPhase } from '../store/diet-phase.js';
import { clampToChapter } from '../store/exercise-chapters.js';
import {
  dietPhaseTolerance,
  toleranceEffect,
  SMALL_DEVIATION_PCT,
  type DietPhaseContext,
  type DietPhaseState,
} from '../analytics/diet-phase-tolerance.js';
import { readDietPhaseState, type DietPhaseReadState } from './diet-phase-state.js';
import { checkDriftGuard, summarizeSessionForDrift } from '../store/drift-guard.js';
import { isWarmupSet, selectWorkingSets } from '../store/working-sets.js';
import {
  RIR_MODEL_CALIBRATION_CONFIDENCE,
  RIR_VELOCITY_MODEL_CALIBRATION_CONFIDENCE,
  RIR_VELOCITY_MODEL_REPORTED_CALIBRATION_CONFIDENCE,
  RIR_VELOCITY_MODEL_UNTRUSTED_CALIBRATION_CONFIDENCE,
  rirInputDomainConfidence,
  type ConfidenceIndicator,
} from '../store/confidence-indicator.js';
import {
  GENERAL_MODEL_CAVEAT,
  isTrustedRirModel,
  TRUSTED_RIR_ERROR_REPS,
  rirModelVelocity,
  type RirVelocityModel,
} from '../analytics/rir-velocity.js';
import { estimateRepRir, type RirEstimateBasis } from './rir-velocity-tools.js';
import { selectEligibleReps } from '../state/rep-eligibility.js';
import { getEffortSetsForExercise } from '../store/bar-efforts.js';
import {
  groupBySessionId,
  processedSetSources,
  toProcessedSessions,
  type ProcessedSessionSource,
} from '../store/processed-session-mapper.js';
import { countEfforts } from '../store/effort-count.js';
import { scopeSessionSetsToExerciseId } from '../store/set-scope.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredExerciseBaseline,
  type StoredSession,
  type StoredSet,
  type StoredSide,
} from '../store/types.js';
import { normalisePositionsToMetres } from '../store/position-units.js';
import { normaliseVelocityToMps } from '../store/velocity-units.js';
import { e1rmBand, type E1RMBand } from './e1rm-band.js';
import { errorResult, textResult, wrapHandler, type ToolResult } from './helpers.js';
import { countedReps, isLoggedSet, rowOrLoggedReps } from '../store/rep-count.js';
import { tonnageLoadLbs } from '../store/tonnage.js';
import { baselineSideOf, bodySideField } from '../store/body-side.js';

type MetricsComputeInputType = z.infer<typeof MetricsComputeInput>;

const TOOL_NAME = 'metrics.compute';

/**
 * Coerce a `StoredSet` row into the `Set` shape the analytics package
 * consumes. `StoredRep extends Rep` (compile-time guard in `store/types.ts`)
 * means the rep array passes through untouched; the `loadSettings` field is
 * intentionally omitted because session-level callers pass weights as a
 * parallel array argument.
 *
 * Velocities are normalised to m/s (VW-160) and positions to metres (VW-203)
 * first, so a row captured before either bridge conversion and one captured
 * after produce the same absolute numbers. EVERY pipeline below routes through
 * this function, which is why the normalisation lives here rather than at each
 * pipeline.
 */
function toAnalyticsSet(stored: StoredSet): AnalyticsSet {
  return { reps: normalisedReps(stored) };
}

/** The set's reps on the current scale for both absolute quantities. */
function normalisedReps(stored: StoredSet): AnalyticsRep[] {
  return normalisePositionsToMetres(normaliseVelocityToMps(stored)).reps;
}

/**
 * Build the parallel `weights` array the session-level analytics functions
 * accept, sourced from each `StoredSet.weightLbs`.
 */
/**
 * Device sets through workout-analytics' `computeVolume`, unchanged; a logged set has no rep rows,
 * so it adds its stated reps times its load, a dumbbell pair counting both hands (`store/tonnage.ts`).
 */
function sessionTonnageLbs(sets: readonly StoredSet[]): number {
  const device = sets.filter((set) => !isLoggedSet(set));
  const logged = sets.filter(isLoggedSet);
  const deviceTonnage = computeVolume(device.map(toAnalyticsSet), weightsOf(device));
  return logged.reduce(
    (sum, set) => sum + (tonnageLoadLbs(set) ?? 0) * rowOrLoggedReps(set),
    deviceTonnage,
  );
}

function weightsOf(sets: readonly StoredSet[]): number[] {
  // 0 for a set with no recorded weight. This is a COMPUTE boundary, not a
  // storage one: the analytics functions take a weights array positionally
  // aligned with `sets`, so dropping an entry would silently shift every later
  // set's load onto the wrong set. A 0 contributes no volume and no strength
  // estimate — the same result the pre-v6 sentinel produced — while the stored
  // row keeps the gap.
  return sets.map((s) => s.weightLbs ?? 0);
}

/**
 * A session's sets narrowed to ONE exercise — the session's own — by each set's
 * own `exerciseId`.
 *
 * The session-level pipelines below compare sets against each other: velocity
 * decay across the session, a single e1RM, a first-rep readiness velocity. Each
 * of those comparisons is only meaningful within one movement, and none of the
 * inputs carries an exercise to scope by, so the session's exercise is the one
 * available key. `session.volume` deliberately does NOT use this: tonnage
 * across a whole session is a defensible session-level number, and narrowing it
 * is a product decision nobody has made (VMCP-01.72).
 */
async function setsForSessionExercise(state: ServerState, sessionId: string): Promise<StoredSet[]> {
  const sets = await state.store.getSetsForSession(sessionId);
  const session = await state.store.getSession(sessionId);
  return scopeSessionSetsToExerciseId(sets, session?.exerciseId);
}

/**
 * Dispatch core. Returns either the analytics function's output (which
 * `wrapHandler` wraps in `textResult`) or a `ToolResult` error directly when
 * a pre-dispatch guard fails. Throwing a tagged error lets `wrapHandler`'s
 * existing `mapSdkError` path produce the structured `errorResult` for us
 * without a second control-flow channel.
 */
async function compute(state: ServerState, input: MetricsComputeInputType): Promise<unknown> {
  switch (input.pipeline) {
    case 'vbt.set': {
      const set = await measuredSet(state, input.setId);
      return getSetVelocitySummary(toAnalyticsSet(set));
    }

    case 'vbt.profile': {
      const sets = await Promise.all(input.setIds.map((id: string) => state.store.getSet(id)));
      const missingIdx = sets.findIndex((s) => s === undefined);
      if (missingIdx >= 0) {
        throw notFound(`set '${input.setIds[missingIdx]}' not found`);
      }
      // A weightless set (e.g. Damper/Band mode, which has no weightLbs) has no real
      // load to regress on — including it as 0 would corrupt the load-velocity fit,
      // so it drops out of the profile input rather than being coerced.
      const points: LoadVelocityDataPoint[] = (sets as StoredSet[])
        .filter((s) => Number.isFinite(s.weightLbs) && !isLoggedSet(s))
        .map((s) => ({
          load: s.weightLbs as number,
          velocity: getSetMeanVelocity(toAnalyticsSet(s)),
        }));
      const profile = buildProfile(points);
      if (input.targetVelocity === undefined) return profile;
      return { ...profile, recommendation: recommendLoad(profile, input.targetVelocity) };
    }

    case 'fatigue.set': {
      const set = await measuredSet(state, input.setId);
      return getSetFatigueIndex(toAnalyticsSet(set));
    }

    case 'fatigue.verdict': {
      const set = await measuredSet(state, input.setId);
      return getSetFatigueVerdict(toAnalyticsSet(set));
    }

    case 'vbt.rir': {
      const set = await measuredSet(state, input.setId);
      if (set.reps.length === 0) throw notFound(`set '${input.setId}' has no reps`);
      return rirForSet(state, set, input.targetReps);
    }

    case 'session.volume': {
      // Whole-session tonnage, ON PURPOSE — NOT narrowed to one exercise the
      // way the pipelines below are. See `setsForSessionExercise`.
      const sets = await state.store.getSetsForSession(input.sessionId);
      if (sets.length === 0) throw notFound(`session '${input.sessionId}' has no sets`);
      const counts = setsByAttribution(state, sets);
      const result: SessionVolumeResult = {
        tonnageLbs: sessionTonnageLbs(sets),
        setsByMuscle: counts.landmark,
        doseSetsByMuscle: counts.dose,
        muscleMapVersion: MUSCLE_MAP_VERSION,
        model: 'target-only',
      };
      return result;
    }

    case 'session.fatigue': {
      const sets = await setsForSessionExercise(state, input.sessionId);
      if (sets.length === 0) throw notFound(`session '${input.sessionId}' has no sets`);
      const analyticsSets = sets.map(toAnalyticsSet);
      const crossSet = computeSessionFatigue(analyticsSets, weightsOf(sets));
      // VMCP-02.26: computeSessionFatigue measures CROSS-set decay only
      // (velocity recovery + rep drop between sets), so a single working set —
      // even one taken to functional failure — reports level 0. Fold in the
      // per-set WITHIN-set fatigue index (VBT spec §6.2: velocity loss + tempo
      // creep + ROM shrink) so a hard single set surfaces real fatigue. Report
      // `level` as the max of the two views: cross-set decay dominates
      // multi-set sessions; within-set fatigue rescues the low-set-count case.
      // `withinSetFatigue` is surfaced alongside for transparency.
      const withinSetPerSet = analyticsSets.map((s) => computeVBTSetFatigueIndex(s).fatigueIndex);
      const withinSetMax = withinSetPerSet.length === 0 ? 0 : Math.max(...withinSetPerSet);
      // VW-306: `level` blends entry state and accumulated work into one
      // number. The axes below say which of the two moved, additively — every
      // field above keeps its meaning.
      const exerciseId = sets[0]?.exerciseId ?? UNKNOWN_KEY;
      return {
        ...crossSet,
        level: Math.max(crossSet.level, withinSetMax),
        withinSetFatigue: { max: withinSetMax, perSet: withinSetPerSet },
        fatigueAxes: await fatigueAxesForExercise(state, exerciseId, input.sessionId, sets),
      };
    }

    case 'session.strength': {
      const sets = await setsForSessionExercise(state, input.sessionId);
      if (sets.length === 0) throw notFound(`session '${input.sessionId}' has no sets`);
      const estimate = computeStrengthEstimate(sets.map(toAnalyticsSet), weightsOf(sets));
      // VW-94: the estimate pools every set of the session's exercise, so it is
      // only a like-vs-like reading while those sets share a context. The
      // estimate is unchanged; `comparability` says whether it should be
      // trusted as one movement's number or read as a blend.
      return { ...estimate, comparability: await strengthComparability(state, sets) };
    }

    case 'quality.rep': {
      const target = await measuredSet(state, input.setId);
      const baseline = await measuredSet(state, input.baselineSetId, 'baseline set');
      if (baseline.reps.length === 0) {
        throw notFound(`baseline set '${input.baselineSetId}' has no reps`);
      }
      // Average ROM, eccentric/concentric duration, and concentric mean
      // velocity across the baseline set's reps. The handler is the policy
      // layer that turns "a set" into a TechniqueBaseline; the analytics
      // package owns the per-rep comparison logic.
      //
      // Both sides are normalised (VW-160, VW-203): this compares one set's
      // ABSOLUTE ROM and velocity against another's, so two capture eras would
      // otherwise grade every rep as a partial.
      const baselineReps = normalisedReps(baseline);
      const baselineRom = mean(baselineReps.map((r) => getPhaseRangeOfMotion(r.concentric)));
      const baselineEccTime = mean(baselineReps.map((r) => getPhaseDuration(r.eccentric)));
      const baselineConcTime = mean(baselineReps.map((r) => getPhaseDuration(r.concentric)));
      const baselineMeanVel = mean(baselineReps.map((r) => getRepMeanVelocity(r)));
      const technique = createTechniqueBaseline({
        rom: baselineRom,
        eccentricTime: baselineEccTime,
        concentricTime: baselineConcTime,
        meanVelocity: baselineMeanVel,
      });
      return normalisedReps(target).map((rep) => assessRepQuality(rep, technique));
    }

    case 'session.readiness': {
      const target = await setsForSessionExercise(state, input.sessionId);
      if (target.length === 0) throw notFound(`session '${input.sessionId}' has no sets`);
      const baseline = await setsForSessionExercise(state, input.baselineSessionId);
      if (baseline.length === 0) {
        throw notFound(`baseline session '${input.baselineSessionId}' has no sets`);
      }
      // Per the analytics signature: actualVelocity/baselineVelocity are each
      // a PROBE set's first-rep concentric velocity (see
      // `selectReadinessProbeSet` — VW-269, default the heaviest
      // pre-working-load set rather than the session's first rep).
      //
      // VW-94: WHICH baseline set is now the predicate's call — the set of
      // that session, in the order it was performed, that is like-vs-like
      // with the target probe, rather than its first set unconditionally.
      // With none comparable the first set is still used and the response
      // says so; a readiness pipeline that answered with silence would be a
      // worse product than one that answers with a caveat.
      //
      // VW-211: `target` and `baseline` are each one exercise's sets within
      // one session, so they enrich as two separate groups.
      const [enrichedTarget, enrichedBaseline] = await buildComparabilitySubjectGroups(
        [target, baseline],
        comparabilitySubjectFetchers(state),
      );
      const probeSet = selectReadinessProbeSet(enrichedTarget, input.probeLoad);
      const comparability = chooseComparisonPartner(probeSet, enrichedBaseline);
      const baselineSet = partnerOrFirst(comparability, enrichedBaseline);
      const actualVel = getSetFirstRepVelocity(toAnalyticsSet(probeSet));
      const baselineVel = getSetFirstRepVelocity(toAnalyticsSet(baselineSet));
      const observed = { actualVelocityMps: actualVel, baselineVelocityMps: baselineVel };

      // B57: a readiness ZONE is an assertion about where this lifter sits
      // against their own norm, and it is only supportable once the exercise
      // baseline is calibrated. The raw velocities are measurements and always
      // ship; the interpreted estimate is what the gate withholds.
      const gate = await readinessGate(state, input.baselineSessionId, [
        ...enrichedTarget,
        ...enrichedBaseline,
      ]);
      const readiness =
        gate.activation === 'withheld' ? null : computeReadiness(actualVel, baselineVel);
      // VW-277: the phase covering the session being judged, not today's —
      // a readiness read of a session from two phases ago must not be widened
      // by the phase the lifter happens to be in now.
      const probeAt = probeSet.startedAt;
      const dietState = await readDietPhaseState(state, probeAt);
      const result: GatedReadinessResult = {
        readiness,
        observed,
        gate,
        comparability,
        basis: 'heuristic',
        note: READINESS_HEURISTIC_NOTE,
        ...readinessZoneVerdict(readiness, dietState),
      };
      return result;
    }

    case 'session.perturbation': {
      const sets = await state.store.getSetsForSession(input.sessionId);
      if (sets.length === 0) throw notFound(`session '${input.sessionId}' has no sets`);
      const groups = ownSetsByExercise(sets, input.exerciseId);
      const exercises = await Promise.all(
        [...groups].map(([id, group]) =>
          perturbationForExercise(state, id, input.sessionId, group),
        ),
      );
      return { exercises };
    }

    case 'session.junk_volume': {
      const sets = await state.store.getSetsForSession(input.sessionId);
      if (sets.length === 0) throw notFound(`session '${input.sessionId}' has no sets`);
      const groups = workingSetsByExercise(sets, input.exerciseId);
      const exercises = await Promise.all(
        [...groups].map(([id, working]) => junkVolumeForExercise(state, id, working)),
      );
      return { exercises };
    }

    case 'quality.hesitation': {
      const set = await measuredSet(state, input.setId);
      // `reps` degrades to `any[]` through the package's .d.ts here (see
      // `rirForSet`'s note on the same pattern), so the element type is
      // annotated explicitly rather than inferred.
      const reps = toAnalyticsSet(set).reps.map((rep: AnalyticsRep) => detectHesitation(rep));
      return hesitationSetSummary(reps);
    }

    case 'quality.bounce': {
      const set = await measuredSet(state, input.setId);
      // See `quality.hesitation`'s note above: `reps` degrades to `any[]`
      // through the package's .d.ts here, so the element type is annotated
      // explicitly rather than inferred.
      const reps = toAnalyticsSet(set).reps.map((rep: AnalyticsRep) => detectBounce(rep));
      return bounceSetSummary(reps);
    }

    case 'quality.rom': {
      const set = await measuredSet(state, input.setId);
      return romIntegrityForSet(state, set);
    }

    case 'strength.e1rm':
      return computeE1RM(state, input);

    case 'history.trend':
      return computeHistoryTrendWithWeekly(state, input);

    case 'history.weekly_volume':
      return computeHistoryWeeklyVolume(state, input);
  }
}

/**
 * Default lookback window shared by both `history.*` pipelines, matching
 * WA's own `getWeeklySummaries` default (`n = 12`, time-series.ts:216).
 */
const HISTORY_DEFAULT_WEEKS = 12;

/** `2026-09-08` -> `2026-06-16`-style cutoff, `weeks` weeks before `asOf` (default now). */
function weeksAgoIso(weeks: number, asOf?: string): string {
  const endMs = asOf === undefined ? Date.now() : Date.parse(asOf);
  return new Date(endMs - weeks * 7 * 24 * 60 * 60 * 1000).toISOString();
}

type HistoryTrendInput = Extract<MetricsComputeInputType, { pipeline: 'history.trend' }>;

/**
 * `history.trend`'s `metric` literal to WA's own `MetricKey` string. The three
 * values this pipeline uses are spelled out inline; they type-check
 * structurally against `buildTimeSeries`'s parameter without the name.
 *
 * `MetricKey` became importable from the package root in
 * `@voltras/workout-analytics@2.3.0` (VW-201), alongside `getWeeklySummaries`
 * and `getVolumeByMuscleGroup`, which `computeHistoryWeeklyVolume` below
 * dispatches to.
 */
const HISTORY_TREND_METRIC: Record<
  NonNullable<HistoryTrendInput['metric']>,
  'top_weight' | 'estimated_1rm' | 'volume'
> = {
  topLoad: 'top_weight',
  e1rm: 'estimated_1rm',
  volume: 'volume',
};

/**
 * The unit each `metric` is measured in, so the reported slope carries one
 * (VW-230). All three are pounds: `top_weight` and `estimated_1rm` are a load,
 * and `volume` is a volume-load (load times reps) summed over the week bucket.
 */
const HISTORY_TREND_UNIT: Record<NonNullable<HistoryTrendInput['metric']>, string> = {
  topLoad: 'lb',
  e1rm: 'lb',
  volume: 'lb (volume-load)',
};

/**
 * `analyzeTrend`'s readout with its categorical verdict withheld (VW-230).
 *
 * WA's `direction` compares the fitted slope against a flat-threshold whose
 * only published value is a VELOCITY one. These three metrics are loads, so
 * that threshold answers a different question — against pound data it calls a
 * top weight creeping a fraction of a pound per YEAR "up". No source in this
 * repo states a flat band for a load trend, so `direction` is null and the raw
 * fit ships instead, the same posture `quality.bounce` takes on dwell.
 */
export interface HistoryTrendReadout extends Omit<TrendAnalysis, 'direction'> {
  direction: null;
  directionReason: string;
  /** `slope`'s unit; `slope` is the per-day change in that unit. */
  slopeUnit: string;
}

/** `history.trend`'s response (VW-144/VW-145/VW-150/VW-230/VW-267). */
export interface HistoryTrendResult {
  series: TimeSeries;
  /** `null` only in the VW-361 new-chapter state below, where there is nothing to fit. */
  trend: HistoryTrendReadout | null;
  plateau:
    | (PlateauDetection & {
        phase: DietPhase | 'unknown';
        /**
         * VW-277: this server's own answer, with the diet-phase tolerance applied.
         * `isPlateau` above stays WA's untouched verdict. `'tolerated'` means WA
         * found a plateau and the declared phase explains a run that short — a
         * deficit is expected to cost bar speed, so widen before flagging a stall.
         * The tolerance never runs the other way here: it cannot turn a
         * `'none'` into a `'plateau'` WA did not find.
         */
        verdict: 'plateau' | 'tolerated' | 'none';
        dietPhaseContext: DietPhaseContext;
        /**
         * VW-452: the trailing run that is a flatline rather than a slowdown, or
         * `null`. For a load metric `verdict` is only ever `'plateau'` or
         * `'tolerated'` when this is set. `volume` keeps WA's verdict and this
         * stays `null`: the programmed ramp is a load step with no volume-load analogue.
         */
        flatline: Flatline | null;
      })
    | null;
  /**
   * VW-267: the e1RM error band, non-null only for `metric: 'e1rm'` — the
   * other two metrics are recorded loads, not estimates, and need no band.
   * This is the path an e1RM is fit for: a multi-session slope, not a
   * session-to-session delta.
   */
  band: E1RMBand | null;
  /**
   * VW-361: where this exercise's comparable series restarts, or `null` when
   * no chapter is declared. The window above is clamped to it, so the top-load
   * PR a caller reads off `series` inherits the boundary for free. A chart
   * draws its rule here and suppresses the PR badges before it.
   */
  chapterStartedAt: string | null;
  /**
   * VW-361: set only when a declared chapter left the window with nothing in
   * it yet. This is a STATE, not an error: the lifter reformed the movement
   * and has not trained it since, which is exactly what
   * rp:rp-s3-old-prs-irrelevant-reframe describes. `trend` and `plateau` are
   * `null` in this state and non-null in every other.
   */
  newChapter: NewChapterState | null;
}

/**
 * The explicit "new chapter" readout (VW-361). Leads with the reframe rather
 * than with a number to beat, because a number to beat is the pressure the
 * reframe exists to remove.
 */
export interface NewChapterState {
  startedAt: string;
  /** Sessions recorded since the boundary. Zero is the state this object exists for. */
  sessionsSince: number;
  reason?: string;
  note: string;
  rpIds: readonly string[];
}

/**
 * The band for an `e1rm` series, sized off its most recent point (the band is
 * a percentage, so it scales with the estimate). `'reps'` is not a guess: the
 * `estimated_1rm` values `buildTimeSeries` reads are written by
 * `store/processed-session-mapper.ts`, which fills them from
 * `estimateE1RMFromReps` — the Epley formula, not a velocity fit.
 */
function historyTrendBand(
  metric: NonNullable<HistoryTrendInput['metric']>,
  series: TimeSeries,
): E1RMBand | null {
  if (metric !== 'e1rm' || series.length === 0) return null;
  // `TimeSeries` degrades to `any[]` through the package's .d.ts (the same
  // NodeNext-resolution note `plateauWindowPhase` carries), so the reduce
  // parameters are annotated rather than inferred.
  type Point = { ts: string; value: number };
  const latest = series.reduce((a: Point, b: Point) => (b.ts > a.ts ? b : a));
  return e1rmBand(latest.value, 'reps');
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The observed diet phase over the plateau window, or `'unknown'` (VW-150).
 *
 * The window is the run the verdict judges, ending at the most recent point:
 * the flatline for a load metric (VW-452), WA's own `plateauDays` for volume.
 * No run means `runDays: 0`, which collapses the window to that last point —
 * the phase the series ends in. Nothing here invents a length.
 *
 * A window straddling two declared phases has no single covering phase and
 * reports `'unknown'`: "half fat-loss" is not an answer a reader can use.
 *
 * `isPlateau` IS STILL UNTOUCHED. `detectPlateau` has already run and its own
 * boolean is reported verbatim. VW-277 adds a SECOND field, `verdict`, which is
 * this server's answer after the diet-phase tolerance; the two are deliberately
 * separate so a reader can always see what the detector itself said.
 */
async function plateauWindowDietState(
  state: HistoryTrendState,
  series: TimeSeries,
  runDays: number,
): Promise<DietPhaseState> {
  const last = latestPoint(series);
  const from = new Date(new Date(last.ts).getTime() - runDays * DAY_MS).toISOString();
  return readDietPhaseState(state, from, last.ts);
}

/**
 * `detectPlateau`'s `minDays` floor, restated here only because WA does not
 * report the value it used back on `PlateauDetection`. Kept in sync by
 * `computeHistoryTrend` passing `input.minDays` through when the caller set one.
 */
export const WA_DEFAULT_PLATEAU_MIN_DAYS = 14;

/**
 * VW-277 consumer 3 of 3: does the declared diet phase explain a plateau this
 * short?
 *
 * THE DEVIATION IS THE STALL'S RUN LENGTH, mapped onto the table's percent
 * axis so `minDays` — the detector's own point of concern — lands exactly on
 * the small/moderate edge. A run at the floor therefore sits where a widened
 * band can cover it and an unwidened one cannot; a run twice the floor is past
 * every widening this table grants. The sign is negative because a plateau is a
 * lifter behind plan, not ahead of it.
 *
 * THE SLOPE AXIS IS `'flat'` BY CONSTRUCTION: a stall run is a flatline
 * (VW-452) or, for volume, WA's own `isPlateau`, and either IS the flat finding. VW-230 withheld `analyzeTrend`'s own up/down/flat `direction` for
 * want of a citable load threshold, and nothing here reinstates it.
 */
function plateauVerdict(
  run: StallRun,
  dietState: DietPhaseState,
  minDays: number,
): { verdict: 'plateau' | 'tolerated' | 'none'; dietPhaseContext: DietPhaseContext } {
  const tolerance = dietPhaseTolerance(
    dietState,
    -SMALL_DEVIATION_PCT * (run.days / minDays),
    'flat',
  );
  if (!run.isStall) return { verdict: 'none', dietPhaseContext: tolerance.context };
  const softened = toleranceEffect(tolerance) === 'softened' && tolerance.magnitude === 'none';
  return {
    verdict: softened ? 'tolerated' : 'plateau',
    dietPhaseContext: tolerance.context,
  };
}

/** The run the verdict judges: WA's own for `volume`, the flatline's for a load (VW-452). */
interface StallRun {
  isStall: boolean;
  days: number;
  flatline: Flatline | null;
}

/**
 * VW-452: a load run is a stall only when it is a flatline, judged against the
 * plateau's reference weekly step at the newest load by WA's rate mode (VW-677).
 * `volume` keeps WA's window finding: it has no constant expected weekly rate.
 */
function stallRun(
  series: TimeSeries,
  metric: NonNullable<HistoryTrendInput['metric']>,
  plateau: PlateauDetection,
  input: HistoryTrendOptions,
): StallRun {
  if (metric === 'volume') {
    return { isStall: plateau.isPlateau, days: plateau.plateauDays, flatline: null };
  }
  const found = flatlineOf(
    detectPlateau(series, {
      expectedRatePerWeek: plateauReferenceStepLbs(latestPoint(series).value),
      ...(input.thresholdPct !== undefined && { thresholdPct: input.thresholdPct }),
      minDays: input.minDays ?? WA_DEFAULT_PLATEAU_MIN_DAYS,
    }),
  );
  return { isStall: found !== null, days: found?.days ?? 0, flatline: found };
}

function latestPoint(series: TimeSeries): { ts: string; value: number } {
  // `TimeSeries` degrades to `any[]` through the package's .d.ts, so the
  // accumulator is annotated rather than inferred.
  return series.reduce(
    (latest: { ts: string; value: number }, p: { ts: string; value: number }) =>
      p.ts > latest.ts ? p : latest,
    series[0]!,
  );
}

/**
 * This exercise's own working, owner-only sets over the lookback window, as
 * `ProcessedSession`s. Grouped by `sessionId` rather than read via
 * `getSession` per group: these sets are already scoped to `exerciseId` by
 * `getSetsForExercise`'s own set-level filter, and a session's own
 * `exercise_id` column can be stale once it holds more than one exercise
 * (VMCP-01.72b) — the earliest set's own `startedAt` is the trustworthy proxy
 * for "when this session-bucket happened" here, not the session row.
 */
async function historyTrendSessions(
  state: HistoryTrendState,
  exerciseId: string,
  range: { from: string; to?: string | undefined },
  read: { side?: StoredSide | undefined; perUnit?: boolean | undefined } = {},
): Promise<ProcessedSession[]> {
  const filter = {
    userId: LOCAL_USER_ID,
    exerciseId,
    from: range.from,
    ...(range.to !== undefined ? { to: range.to } : {}),
    ...(read.side !== undefined ? { side: read.side } : {}),
  };
  // VW-1106: a bar two units share is one effort at the total; `perUnit` is the reading
  // before that, kept only for a goal target that was set at one unit's load.
  const sets =
    read.perUnit === true
      ? await state.store.getSetsForExercise(filter)
      : (await getEffortSetsForExercise(state.store, filter)).sets;
  const bySession = groupBySessionId(sets);
  // Local wall clock, so workout-analytics' UTC ISO-week buckets are local weeks (VW-477).
  const sources: ProcessedSessionSource[] = [...bySession.entries()].map(([id, group]) => ({
    id,
    startedAt: localWallClockIso(earliestStartedAt(group)),
    exerciseId,
  }));
  return toProcessedSessions(sources, bySession);
}

function earliestStartedAt(sets: readonly StoredSet[]): string {
  return sets.reduce((min, s) => (s.startedAt < min ? s.startedAt : min), sets[0]!.startedAt);
}

/**
 * The linear fit, with `direction` withheld and the withholding explained
 * (VW-230). `analyzeTrend` runs with no options, so the numbers here are its
 * own; only its categorical label is dropped, which is what makes this readout
 * identical whether or not WA's own per-metric threshold work has shipped.
 */
function trendReadout(
  series: TimeSeries,
  metric: NonNullable<HistoryTrendInput['metric']>,
): HistoryTrendReadout {
  const { direction: _withheld, ...fit } = analyzeTrend(series);
  const unit = HISTORY_TREND_UNIT[metric];
  return {
    ...fit,
    direction: null,
    directionReason:
      `no citable up/down/flat threshold exists for a ${unit} trend — the published ` +
      `flat band is a velocity one and says nothing about load — so the raw fit is reported ` +
      `instead: slope ${fit.slope} ${unit}/day over ${fit.windowDays} days, rSquared ` +
      `${fit.rSquared}`,
    slopeUnit: `${unit}/day`,
  };
}

/**
 * The store slice `computeHistoryTrend` reads. Declared as a slice rather than
 * `ServerState` so the dashboard's muscle-strength route (VW-330) can run the
 * same fit without fabricating a whole server state; `ServerState` satisfies it
 * structurally, so the MCP tool path is unchanged.
 */
export interface HistoryTrendState extends DietPhaseReadState {
  store: Pick<SessionStore, 'getSetsForExercise' | 'getDietPhaseCovering' | 'chapterStartedAt'> &
    Partial<Pick<SessionStore, 'listExerciseSetups'>>;
}

/**
 * What `computeHistoryTrend` reads off a request. Declared rather than reused
 * from the zod input so a non-tool caller need not build a whole
 * `metrics.compute` payload; the tool path's own parsed input satisfies it.
 */
export interface HistoryTrendOptions {
  exerciseId: string;
  metric?: NonNullable<HistoryTrendInput['metric']> | undefined;
  weeks?: number | undefined;
  thresholdPct?: number | undefined;
  minDays?: number | undefined;
  /**
   * The instant the window ends at, for a read as of an earlier date (VW-1093). Absent means
   * now. Both window ends follow it, so a past week reads the sets it had, not today's.
   */
  asOf?: string | undefined;
  /**
   * Read each unit of a shared bar at its own load, as every read did before VW-1106. Only a
   * goal target set at that scale asks for it (`analytics/bar-goal-scale.ts`).
   */
  perUnit?: boolean | undefined;
}

/**
 * `history.trend` (VW-144/VW-145). `side` narrows the fit to one limb's own
 * sets and is what keeps a bilateral exercise off a pooled slope (VW-330): a
 * left-right average is a display number, never the assessment reference. The
 * MCP tool path passes none, which reads every side the way it always has.
 *
 * VW-361: the window is CLAMPED to a declared chapter start, which is also what
 * gives the top-load PR a caller reads off `series` its boundary for free. A
 * clamp can empty a window, and an empty POST-CHAPTER window is a state, not an
 * error — it returns `newChapter` where an undeclared exercise with no sets
 * still throws NOT_FOUND.
 */
export async function computeHistoryTrend(
  state: HistoryTrendState,
  input: HistoryTrendOptions,
  side?: StoredSide,
): Promise<HistoryTrendResult> {
  const weeks = input.weeks ?? HISTORY_DEFAULT_WEEKS;
  const chapterStartedAt = await state.store.chapterStartedAt(LOCAL_USER_ID, input.exerciseId);
  const fromIso = clampToChapter(weeksAgoIso(weeks, input.asOf), chapterStartedAt);
  const range = { from: fromIso, to: input.asOf };
  const sessions = await historyTrendSessions(state, input.exerciseId, range, {
    side,
    perUnit: input.perUnit,
  });
  if (sessions.length === 0) {
    if (chapterStartedAt !== null) return emptyChapterTrend(chapterStartedAt);
    throw notFound(`exercise '${input.exerciseId}' has no working sets in the last ${weeks} weeks`);
  }
  const series = weeklySeries(sessions, input, fromIso);
  const trend = trendReadout(series, input.metric ?? 'topLoad');
  const stallSeries = seriesAfterLayoff(sessions, series, input, fromIso);
  // Omitted thresholdPct/minDays pass through as `undefined`, which is WA's
  // own signal to use its defaults (5, 14) — never redeclared here.
  const plateau = detectPlateau(stallSeries, input.thresholdPct, input.minDays);
  const run = stallRun(stallSeries, input.metric ?? 'topLoad', plateau, input);
  // VW-150: the phase the window fell in, so a reader can tell a fat-loss
  // stretch from a true plateau (B34). VW-277: the same read now also carries
  // weeks-in-phase and drives `verdict`.
  const dietState = await plateauWindowDietState(state, stallSeries, run.days);
  return {
    series,
    trend,
    band: historyTrendBand(input.metric ?? 'topLoad', series),
    plateau: {
      ...plateau,
      phase: dietState.phase,
      ...plateauVerdict(run, dietState, input.minDays ?? WA_DEFAULT_PLATEAU_MIN_DAYS),
      flatline: run.flatline,
    },
    chapterStartedAt,
    newChapter: chapterStartedAt === null ? null : newChapterState(chapterStartedAt, series.length),
  };
}

/** The weekly-bucketed series `history.trend` fits, over sessions already in local wall clock. */
function weeklySeries(
  sessions: readonly ProcessedSession[],
  input: HistoryTrendOptions,
  fromIso: string,
): TimeSeries {
  const built = buildTimeSeries([...sessions], {
    metric: HISTORY_TREND_METRIC[input.metric ?? 'topLoad'],
    exerciseId: input.exerciseId,
    bucketBy: 'week',
    fromTs: localWallClockIso(fromIso),
  });
  // `points` degrades to `any[]` through the package's .d.ts here (same
  // NodeNext-resolution note as `rirForSet`'s), so the element type is
  // annotated explicitly rather than inferred.
  return built.points.map((p: MetricTimeSeriesPoint) => ({ ts: p.timestamp, value: p.value }));
}

/**
 * The series the stall rule reads: only this lift's sessions on or after its
 * most recent break of 15+ days (VW-975). A flat or falling run that reaches
 * back across a layoff compares detrained, planned-light weeks with the weeks
 * before the break. `series` and `trend` keep the whole window. Session
 * instants are already local wall clock, so the first ten characters are the
 * local date.
 */
function seriesAfterLayoff(
  sessions: readonly ProcessedSession[],
  series: TimeSeries,
  input: HistoryTrendOptions,
  fromIso: string,
): TimeSeries {
  const resumedOn = lastBreakEnd(sessions.map((session) => session.startedAt.slice(0, 10)));
  if (resumedOn === null) return series;
  const after = sessions.filter((session) => session.startedAt.slice(0, 10) >= resumedOn);
  return weeklySeries(after, input, fromIso);
}

/**
 * The reframe copy, as close to RP's own words as prose gets. It names no
 * number to beat: that pressure is precisely what the reframe removes
 * (rp:rp-s3-old-prs-irrelevant-reframe).
 */
function newChapterState(startedAt: string, sessionsSince: number): NewChapterState {
  return {
    startedAt,
    sessionsSince,
    note:
      sessionsSince === 0
        ? 'New chapter — no session recorded since the boundary yet. The loads before it were ' +
          'set with the old technique and are not the target; the first session after it sets ' +
          'the new baseline.'
        : `New chapter — ${sessionsSince} session${sessionsSince === 1 ? '' : 's'} since the ` +
          'boundary. The comparison runs from here, not from the pre-reform loads.',
    rpIds: NEW_CHAPTER_RP_IDS,
  };
}

const NEW_CHAPTER_RP_IDS: readonly string[] = ['rp-s3-old-prs-irrelevant-reframe'];

/** A declared chapter whose window holds nothing yet: a state, never NOT_FOUND. */
function emptyChapterTrend(chapterStartedAt: string): HistoryTrendResult {
  return {
    series: [],
    trend: null,
    plateau: null,
    band: null,
    chapterStartedAt,
    newChapter: newChapterState(chapterStartedAt, 0),
  };
}

type HistoryWeeklyVolumeInput = Extract<
  MetricsComputeInputType,
  { pipeline: 'history.weekly_volume' }
>;

/** `history.weekly_volume`'s response (VW-144/VW-145/VW-201). `verdict` is
 * always `null` — see the schema's THRESHOLDS LEAVE NULL note. */
interface HistoryWeeklyVolumeResult {
  weekly: WeeklySummary[];
  byMuscleGroup: VolumeByMuscleGroup;
  setsByMuscle: Record<string, number>;
  doseSetsByMuscle: Record<string, number>;
  muscleMapVersion: string;
  verdict: null;
}

/**
 * A generous explicit cap on `listSessions`, well above what any real
 * `weeks` window should produce, so the store's own 50-row default never
 * silently truncates an active lifter's history.
 */
const HISTORY_WEEKLY_VOLUME_SESSION_LIMIT = 500;

/** The device counts; a logged set's stated count, then the derived rep array, are the fallbacks. */
function weeklyVolumeRepCount(set: StoredSet): number {
  return countedReps(set);
}

/**
 * Raw session sets eligible for `history.weekly_volume`, before the mapper's
 * own guest/warmup/weightless filters run (`toProcessedSession`). A
 * mock-adapter row is synthetic unless the whole process is running on the
 * mock adapter — the same rule `report-tools.ts`'s `reportableSets` uses —
 * and a set that recorded no rep would otherwise still inflate
 * `WeeklySummary.topWeightLbs` even though nothing was lifted.
 */
function weeklyVolumeEligibleSets(sets: readonly StoredSet[], adapter: string): StoredSet[] {
  return sets.filter(
    (set) => weeklyVolumeRepCount(set) > 0 && (adapter === 'mock' || set.source !== 'mock'),
  );
}

/**
 * One real session's eligible sets, split by the exercise EACH SET names
 * (falling back to the session's own `exerciseId`, same as
 * `report-tools.ts`'s `groupByExercise`) — a set that resolves to no exercise
 * at all is dropped.
 *
 * This is the granularity `getVolumeByMuscleGroup` needs: it attributes a
 * whole `ProcessedSession`'s volume to the ONE exercise on that session, so a
 * real session that trained more than one exercise has to become more than
 * one `ProcessedSession` here, or the later exercises' volume would land
 * under the first exercise's muscle group.
 */
function groupByExerciseId(
  sets: readonly StoredSet[],
  sessionExerciseId: string | undefined,
): Map<string, StoredSet[]> {
  const groups = new Map<string, StoredSet[]>();
  for (const set of sets) {
    const exerciseId = set.exerciseId ?? sessionExerciseId;
    if (exerciseId === undefined) continue;
    const group = groups.get(exerciseId);
    if (group) group.push(set);
    else groups.set(exerciseId, [set]);
  }
  return groups;
}

/** One session's `ProcessedSessionSource`, dated by its own eligible sets. */
function sessionSource(
  session: StoredSession,
  eligibleSets: readonly StoredSet[],
): ProcessedSessionSource {
  return {
    id: session.id,
    startedAt: localWallClockIso(earliestStartedAt(eligibleSets)),
    ...(session.exerciseId !== undefined ? { exerciseId: session.exerciseId } : {}),
  };
}

/** The owner's eligible sets per session across the `weeks` window, every exercise. */
interface WeeklyWindow {
  fromIso: string;
  sessions: StoredSession[];
  eligibleBySession: Map<string, StoredSet[]>;
}

async function loadWeeklyWindow(state: ServerState, weeks: number): Promise<WeeklyWindow> {
  const fromIso = weeksAgoIso(weeks);
  // Owner-only by default (VW-169) — `listSessions` filters `lifter IS NULL`
  // the same way `getSetsForExercise` does. No `exerciseId` here: the weekly
  // rollup covers EVERY exercise, unlike the single-exercise trend series.
  const sessions = await state.store.listSessions({
    from: fromIso,
    limit: HISTORY_WEEKLY_VOLUME_SESSION_LIMIT,
  });
  const eligibleEntries = await Promise.all(
    sessions.map(async (session) => {
      const raw = await state.store.getSetsForSession(session.id);
      return [session.id, weeklyVolumeEligibleSets(raw, state.config.adapter)] as const;
    }),
  );
  return { fromIso, sessions, eligibleBySession: new Map(eligibleEntries) };
}

/**
 * The one weekly-summary build behind `history.weekly_volume` and
 * `history.trend`'s `weekly`. Whole-session granularity for
 * `getWeeklySummaries`: `sessionCount` and `topWeightLbs` are physical-session
 * facts, not per-exercise ones. Empty when the window holds no eligible set.
 */
function buildWeeklySummaries(window: WeeklyWindow, weeks: number): WeeklySummary[] {
  const wholeSessionSources: ProcessedSessionSource[] = window.sessions
    .filter((s) => (window.eligibleBySession.get(s.id)?.length ?? 0) > 0)
    .map((s) => sessionSource(s, window.eligibleBySession.get(s.id)!));
  const weeklySessions = toProcessedSessions(wholeSessionSources, window.eligibleBySession);
  return weeklySessions.length === 0 ? [] : getWeeklySummaries(weeklySessions, weeks);
}

/** `history.trend` plus the lifter's weekly summaries, the same ones `history.weekly_volume` reports. */
async function computeHistoryTrendWithWeekly(
  state: ServerState,
  input: HistoryTrendInput,
): Promise<HistoryTrendResult & { weekly: WeeklySummary[] }> {
  const trend = await computeHistoryTrend(state, input);
  const weeks = input.weeks ?? HISTORY_DEFAULT_WEEKS;
  const weekly = buildWeeklySummaries(await loadWeeklyWindow(state, weeks), weeks);
  return { ...trend, weekly };
}

async function computeHistoryWeeklyVolume(
  state: ServerState,
  input: HistoryWeeklyVolumeInput,
): Promise<HistoryWeeklyVolumeResult> {
  const weeks = input.weeks ?? HISTORY_DEFAULT_WEEKS;
  const window = await loadWeeklyWindow(state, weeks);
  const { sessions, eligibleBySession } = window;
  const period = { from: window.fromIso, to: new Date().toISOString() };
  const weekly = buildWeeklySummaries(window, weeks);
  if (weekly.length === 0) {
    throw notFound(`no working sets in the last ${weeks} weeks`);
  }

  // Per-(session, exercise) granularity for `getVolumeByMuscleGroup` — see
  // `groupByExerciseId`'s note on why one real session can become more than
  // one `ProcessedSession` here.
  const exerciseGroupSources: ProcessedSessionSource[] = [];
  const exerciseGroupSets = new Map<string, StoredSet[]>();
  for (const session of sessions) {
    const eligible = eligibleBySession.get(session.id) ?? [];
    for (const [exerciseId, group] of groupByExerciseId(eligible, session.exerciseId)) {
      const groupId = `${session.id}:${exerciseId}`;
      exerciseGroupSources.push({ id: groupId, startedAt: earliestStartedAt(group), exerciseId });
      exerciseGroupSets.set(groupId, group);
    }
  }
  const muscleSessions = toProcessedSessions(exerciseGroupSources, exerciseGroupSets);
  const byMuscleGroup = getVolumeByMuscleGroup(
    muscleSessions,
    (exerciseId: string) => {
      // VW-662: the landmark targets, so WA's even split gives a row half its
      // tonnage on lats and half on upper_back and the parts still sum to the total.
      const targets = targetMusclesOf(state, exerciseId);
      return { muscleGroups: targets.length > 0 ? targets : [UNATTRIBUTED_MUSCLE] };
    },
    period,
  );
  const counts = setsInPeriodByAttribution(state, muscleSessions, exerciseGroupSets, period);

  // THRESHOLDS LEAVE NULL — see the schema's `history.weekly_volume` comment.
  return {
    weekly,
    byMuscleGroup,
    setsByMuscle: counts.landmark,
    doseSetsByMuscle: counts.dose,
    muscleMapVersion: MUSCLE_MAP_VERSION,
    verdict: null,
  };
}

/**
 * Both set reads over the per-exercise sessions `getVolumeByMuscleGroup` sums,
 * inside the same inclusive bounds it applies to a session's start. The count
 * reads the stored rows behind each session, so a two-unit set counts once (VW-1091).
 */
function setsInPeriodByAttribution(
  state: ServerState,
  sessions: readonly ProcessedSession[],
  storedBySession: ReadonlyMap<string, readonly StoredSet[]>,
  period: { from: string; to: string },
): AttributedSetCounts {
  return countSetsByAttribution(
    sessions
      .filter((s) => s.startedAt >= period.from && s.startedAt <= period.to)
      .map((s) => ({
        rows: s.exerciseId === undefined ? [] : attributionOf(state, s.exerciseId),
        sets: countEfforts(processedSetSources(storedBySession.get(s.id) ?? [])),
      })),
  );
}

/**
 * `quality.hesitation`'s set-level summary (VMCP-06.02 / B12).
 *
 * `hesitatedCount` is always `null`: it would be a count of `true` verdicts,
 * and {@link RepHesitationReading.hesitated} is always `null` (no baseline
 * gate applies here either — the verdict withheld is a margin decision, not
 * a baseline-maturity one, so `checkFeatureGate` has nothing to contribute).
 */
function hesitationSetSummary(reps: RepHesitationReading[]): {
  reps: RepHesitationReading[];
  hesitatedCount: number | null;
} {
  return { reps, hesitatedCount: null };
}

/**
 * `quality.bounce`'s set-level summary (VMCP-06.11 / B10).
 *
 * `bounceCount`/`diveBombCount` are always `null`: each would be a count of
 * `true` verdicts, and {@link RepBounceReading.bounce}/`diveBomb` are always
 * `null` (no baseline gate applies here either — the verdict withheld is a
 * margin decision, not a baseline-maturity one).
 */
function bounceSetSummary(reps: RepBounceReading[]): {
  reps: RepBounceReading[];
  bounceCount: number | null;
  diveBombCount: number | null;
} {
  return { reps, bounceCount: null, diveBombCount: null };
}

/**
 * `quality.rom`'s cross-session half (VW-93 / B09) — this set's ROM against
 * the exercise's own history, and every reason it may refuse to answer.
 *
 * THREE GUARDS, ALL POINTING THE SAME WAY. A wrong "your technique is
 * degrading" costs more than silence, and cross-session ROM has three ways to
 * lie: a baseline too thin to mean anything (B57, handled by `gate`), a setup
 * that moved between then and now (B15, handled by `driftGuard`), and a
 * position scale that changed under the rows (handled by
 * `priorComparableSets`). Any one of them nulls the number and says why.
 */
interface RomBaselineReading {
  gate: FeatureGateVerdict;
  /**
   * This set's median eligible-rep ROM against the reference session's, as a
   * signed percentage. Negative means this set was shorter than history.
   */
  romVsBaselinePct: number | null;
  /**
   * B15's execution-drift verdict for this set's session against the
   * reference session `romVsBaselinePct` divides by. `null` when the
   * comparison never got far enough to run one.
   *
   * NAMED FOR ITS OWNER, not for the question. `driftGuard` rather than
   * `comparability` because VW-94's context predicate answers a different
   * question under that word (same exercise, lifter, settings, load) and ships
   * a different shape on other pipelines — one name for two verdicts is a trap
   * for anyone reading a response.
   */
  driftGuard: DriftGuardVerdict | null;
  /** Why the comparison was refused, or the caveat riding along with a number. */
  note?: string;
}

/**
 * `quality.rom`'s response (VW-93 / B09).
 *
 * `movementClass` is REPORTED, NEVER GATED ON. VMCP-02.63 invalidates the
 * VELOCITY-loss signal for ballistic pulls, and nothing established says the
 * same of ROM — a cable row's ROM is as measurable as a press's. It travels so
 * a consumer (VMCP-06.07's technique gate) can decide for itself, and so the
 * decision is visible rather than buried here.
 */
interface RomIntegrityResult extends RomIntegrityReading {
  setId: string;
  movementClass: MovementClass;
  baseline: RomBaselineReading;
}

/** Within-set integrity plus the gated cross-session comparison. */
async function romIntegrityForSet(state: ServerState, set: StoredSet): Promise<RomIntegrityResult> {
  return {
    ...readRomIntegrity(repsOf(set)),
    setId: set.id,
    movementClass: movementClassForExerciseId(set.exerciseId),
    baseline: await romBaseline(state, set),
  };
}

/**
 * The set's reps, velocity- and position-normalised. `reps` degrades to
 * `any[]` through the package's `.d.ts` here (see `rirForSet`'s note on the
 * same pattern), so the element type is annotated explicitly rather than
 * inferred.
 */
function repsOf(set: StoredSet): AnalyticsRep[] {
  return normalisedReps(set);
}

/**
 * Compare this set's ROM to the exercise's own history, or explain why not.
 *
 * PROVISIONAL, not the gate's own activation: `relative-signal` reaches `full`
 * at SHAPE_ONLY, and VW-93 is explicit that cross-session ROM needs more than
 * a known movement shape, because setup clustering (`exercise_setups`) is
 * still being built and a seat or attachment change is indistinguishable from
 * a ROM change without it. `session.junk_volume` makes the same call for the
 * same reason.
 */
async function romBaseline(state: ServerState, set: StoredSet): Promise<RomBaselineReading> {
  const exerciseId = set.exerciseId ?? UNKNOWN_KEY;
  const gate = await relativeSignalGate(state, exerciseId, [set]);
  const refuse = (note: string): RomBaselineReading => ({
    gate,
    romVsBaselinePct: null,
    driftGuard: null,
    note,
  });
  // VW-169: a guest's set is not evidence about the owner, and the owner's
  // history is not a baseline for the guest.
  if (set.lifter !== undefined) return refuse(`set recorded for '${set.lifter}', not the owner`);
  if (!atLeastProvisional(gate)) {
    return refuse(`${gate.userMessage} — not compared against the exercise baseline yet`);
  }
  const observed = medianEligibleRom(repsOf(set));
  if (observed === null) return refuse('this set carries no measurable ROM to compare');

  const key: BaselineKey = {
    userId: LOCAL_USER_ID,
    exerciseId,
    ...bodySideField(set),
  };
  const reference = await referenceSessionFor(state, set, key);
  if (reference === undefined) {
    return refuse('no prior working set of this exercise carries a comparable ROM read');
  }
  // ONE eligibility filter for the gate and the number it gates: both go
  // through `store/drift-guard.ts`, which owns the warm-up/side rule
  // (`isEligibleForComparison`). `summarizeSessionForDrift` supplies the
  // reference ROM only because a `DriftGuardVerdict` carries percentages, not
  // the denominator `romVsBaselinePct` divides by.
  const driftGuard = await checkDriftGuard(state.store, {
    key,
    baselineSessionId: reference.sessionId,
    currentSessionId: set.sessionId,
  });
  // B15's consumer contract: SKIP the comparison when it is not comparable,
  // PROPAGATE `reasoning` as a caveat when it is merely flagged.
  if (!driftGuard.comparable) {
    return { gate, romVsBaselinePct: null, driftGuard, note: driftGuard.reasoning };
  }
  return {
    gate,
    romVsBaselinePct:
      ((observed - reference.summary.medianRomM) / reference.summary.medianRomM) * 100,
    driftGuard,
    ...(driftGuard.flagged ? { note: driftGuard.reasoning } : {}),
  };
}

/**
 * The prior session `set` is judged against, with its execution shape: this
 * exercise's most recent earlier session that the drift guard can read, on the
 * same position scale.
 *
 * SELECTION, NOT ELIGIBILITY. Which sets inside a session count is
 * `store/drift-guard.ts`'s call, not this function's — all this does is name a
 * session, and it walks newest-first until that module reports a shape rather
 * than second-guessing which sessions have one. The most RECENT prior session
 * is the strictest reference for a setup change: whatever moved the seat or
 * the attachment happened after it.
 *
 * NO POSITION-SCALE FILTER (VW-203). A capture-era difference between the two
 * rows used to disqualify the reference outright, because comparing one row of
 * each kind reads as a ~100,000% ROM change. Both sides now come back in
 * metres — `medianEligibleRom` through `repsOf`, the denominator through
 * `summarizeSessionForDrift` — so the mismatch has nothing left to corrupt and
 * a lifter's history before the conversion is a usable reference again.
 */
async function referenceSessionFor(
  state: ServerState,
  set: StoredSet,
  key: BaselineKey,
): Promise<{ sessionId: string; summary: DriftSummary } | undefined> {
  if (key.exerciseId === UNKNOWN_KEY) return undefined;
  const rows = (
    await state.store.getSetsForExercise({
      userId: LOCAL_USER_ID,
      exerciseId: key.exerciseId,
      ...(key.side !== undefined ? { side: key.side } : {}),
    })
  ).filter((s) => s.sessionId !== set.sessionId);
  for (const sessionId of sessionIdsNewestFirst(rows)) {
    // Sequential on purpose: the newest readable session wins, and the common
    // case answers on the first iteration.
    const summary = await summarizeSessionForDrift(state.store, sessionId, key);
    if (summary !== undefined) return { sessionId, summary };
  }
  return undefined;
}

/** Session ids in `rows`, most recently started first. */
function sessionIdsNewestFirst(rows: readonly StoredSet[]): string[] {
  const startedAt = new Map<string, string>();
  for (const row of rows) {
    const seen = startedAt.get(row.sessionId);
    if (seen === undefined || row.startedAt > seen) startedAt.set(row.sessionId, row.startedAt);
  }
  return [...startedAt.entries()].sort(([, a], [, b]) => b.localeCompare(a)).map(([id]) => id);
}

/**
 * `strength.e1rm`'s response (VW-142). `estimate` is WA's own `E1RMEstimate`,
 * unchanged; `null` only when a `profile`/`hybrid` read is gated `withheld`
 * (`reps` never gates — the Epley formula needs no baseline evidence).
 *
 * VW-267: `band` travels with the estimate and is null only when the estimate
 * is. It carries `fitFor: 'trend'` on every method — an e1RM is evidence across
 * sessions, never within one — plus the pooled error figures where they were
 * actually measured. See `e1rm-band.ts`.
 *
 * VW-314: `isPR`/`priorBest` are the same PR verdict the SPA hero card's
 * `toExerciseIsPR` computes, through the shared `evaluateE1RMPr` (`analytics/
 * e1rm-pr.ts`). `priorBest` is the exercise's own best e1RM from
 * `history.trend`'s own lookback window, `null` when there is no prior
 * session to beat (including the `reps` shape with no `exerciseId` to look
 * one up against) — `isPR` is then always `false`, mirroring `isNewE1RM`'s
 * own no-baseline contract.
 */
interface E1RMResult {
  method: 'reps' | 'profile' | 'hybrid';
  estimate: E1RMEstimate | null;
  band: E1RMBand | null;
  gate: FeatureGateVerdict | null;
  /**
   * VW-299: which minimum velocity threshold the profile was solved at. Null
   * on the `reps` shape, which is the Epley formula and extrapolates to no
   * velocity at all.
   */
  mvtBasis: MvtBasis | null;
  isPR: boolean;
  priorBest: number | null;
}

type E1RMInput = Extract<MetricsComputeInputType, { pipeline: 'strength.e1rm' }>;

/** The one of three valid `strength.e1rm` input shapes a request names. */
type E1RMShape =
  | { kind: 'reps'; load: number; reps: number }
  | { kind: 'profile'; exerciseId: string }
  | { kind: 'hybrid'; load: number; reps: number; exerciseId: string };

/**
 * Which shape a request names, or a thrown `INVALID_INPUT` for the two ways
 * it can name none: a lone `load`/`reps` (the pair travels together — the
 * Epley formula needs both), or no fields at all.
 */
function e1rmShape(input: E1RMInput): E1RMShape {
  const { load, reps, exerciseId } = input;
  if ((load === undefined) !== (reps === undefined)) {
    throw new CodedError(
      'INVALID_INPUT',
      'strength.e1rm needs `load` and `reps` together, not one alone',
    );
  }
  if (load !== undefined && reps !== undefined) {
    return exerciseId === undefined
      ? { kind: 'reps', load, reps }
      : { kind: 'hybrid', load, reps, exerciseId };
  }
  if (exerciseId !== undefined) return { kind: 'profile', exerciseId };
  throw new CodedError(
    'INVALID_INPUT',
    'strength.e1rm needs `{ load, reps }`, `{ exerciseId }`, or both',
  );
}

/**
 * The profile-based half of `strength.e1rm`. Builds the load-velocity
 * profile the same way `vbt.profile` does — same weightless-set exclusion
 * (#273) — from this exercise's own working sets, then grades it on
 * `relative-signal`: the same gate `session.perturbation` and
 * `session.junk_volume` use for a within-exercise derived stat.
 */
async function profileE1RM(
  state: ServerState,
  exerciseId: string,
): Promise<{ profile: LoadVelocityProfile; gate: FeatureGateVerdict; mvt: MvtChoice }> {
  // VW-1106: at the same scale as `priorBestE1RM`, so a bar's estimate is compared with
  // bests at its total and never with one unit's load.
  const { sets } = await getEffortSetsForExercise(state.store, {
    userId: LOCAL_USER_ID,
    exerciseId,
    purpose: ['working'],
  });
  const points: LoadVelocityDataPoint[] = sets
    .filter((s) => Number.isFinite(s.weightLbs))
    .map((s) => ({
      load: s.weightLbs as number,
      velocity: getSetMeanVelocity(toAnalyticsSet(s)),
    }));
  if (points.length < 2) {
    throw notFound(
      `exercise '${exerciseId}' has fewer than 2 weighted working sets to build a profile`,
    );
  }
  const gate = await relativeSignalGate(state, exerciseId, sets);
  // VW-299: the stored per-exercise fit, where `baselines.recalc` found one.
  const mvt = resolveMvt(await storedBaseline(state, exerciseId, sets));
  return { profile: buildProfile(points, mvt.mvt), gate, mvt };
}

/** The baseline row the e1RM path solves against, on the same key the gate grades. */
async function storedBaseline(
  state: ServerState,
  exerciseId: string,
  sets: readonly StoredSet[],
): Promise<StoredExerciseBaseline | undefined> {
  const side = resolveKeySide(sets);
  return state.store.getBaseline({
    userId: LOCAL_USER_ID,
    exerciseId,
    ...(side !== undefined ? { side } : {}),
  });
}

/**
 * Dispatch core for `strength.e1rm` — see `e1rmShape` for the three input
 * shapes. Mirrors `session.readiness`'s gate discipline: the profile is
 * always built (it is what the gate itself grades), but `estimateE1RMFromProfile`
 * — the assertion — is skipped entirely when the gate withholds, not just
 * discarded after the fact.
 */
async function computeE1RM(state: ServerState, input: E1RMInput): Promise<E1RMResult> {
  const shape = e1rmShape(input);
  if (shape.kind === 'reps') {
    // No `exerciseId` on this shape, so no history to compare against —
    // `evaluateE1RMPr` reports `isPR: false` / `priorBest: null` the same way
    // it would for a first-ever session (VW-314).
    const estimate = estimateE1RMFromReps(shape.load, shape.reps);
    return bandedE1RM('reps', estimate, null, null, evaluateE1RMPr(estimate.e1RM, null));
  }
  const { profile, gate, mvt } = await profileE1RM(state, shape.exerciseId);
  const priorBest = await priorBestE1RM(state, shape.exerciseId);
  const profileEstimate =
    gate.activation === 'withheld' ? null : estimateE1RMFromProfile(profile, mvt.mvt);
  if (shape.kind === 'profile') {
    return bandedE1RM(
      'profile',
      profileEstimate,
      gate,
      mvt.basis,
      evaluateE1RMPr(profileEstimate?.e1RM ?? null, priorBest),
    );
  }
  const repsEstimate = estimateE1RMFromReps(shape.load, shape.reps);
  const estimate =
    profileEstimate === null ? null : estimateHybridE1RM(profileEstimate, repsEstimate);
  return bandedE1RM(
    'hybrid',
    estimate,
    gate,
    mvt.basis,
    evaluateE1RMPr(estimate?.e1RM ?? null, priorBest),
  );
}

/**
 * VW-314: this exercise's own best e1RM from its recorded history — the same
 * lookback window `history.trend`(metric: e1rm) reads, over the estimated_1rm
 * series `store/processed-session-mapper.ts` builds from `estimateE1RMFromReps`.
 * `null` when there is no prior session to beat, so the fresh estimate cannot
 * be a PR.
 *
 * VW-361: the window is CLAMPED to a declared chapter start, so a pre-reform
 * number can never be the one to beat. `evaluateE1RMPr` stays a pure two-number
 * comparison and learns nothing about dates — the boundary is applied here, to
 * the history it is handed, which is also why the first post-chapter session
 * reports `priorBest: null` rather than a number it is expected to lose to
 * (rp:rp-s3-old-prs-irrelevant-reframe).
 */
async function priorBestE1RM(state: ServerState, exerciseId: string): Promise<number | null> {
  const fromIso = clampToChapter(
    weeksAgoIso(HISTORY_DEFAULT_WEEKS),
    await state.store.chapterStartedAt(LOCAL_USER_ID, exerciseId),
  );
  const sessions = await historyTrendSessions(state, exerciseId, { from: fromIso });
  if (sessions.length === 0) return null;
  const built = buildTimeSeries(sessions, {
    metric: 'estimated_1rm',
    exerciseId,
    bucketBy: 'week',
    fromTs: localWallClockIso(fromIso),
  });
  if (built.points.length === 0) return null;
  // `points` degrades to `any[]` through the package's .d.ts here (same
  // NodeNext-resolution note as `computeHistoryTrend`'s), so the element type
  // is annotated explicitly rather than inferred.
  return Math.max(...built.points.map((p: MetricTimeSeriesPoint) => p.value));
}

/** VW-267: no e1RM leaves this pipeline without its band. */
function bandedE1RM(
  method: E1RMResult['method'],
  estimate: E1RMEstimate | null,
  gate: FeatureGateVerdict | null,
  mvtBasis: MvtBasis | null,
  pr: E1RMPrVerdict,
): E1RMResult {
  return {
    method,
    estimate,
    band: estimate === null ? null : e1rmBand(estimate.e1RM, method),
    gate,
    mvtBasis,
    isPR: pr.isPR,
    priorBest: pr.priorBest,
  };
}

/** Grouping key for sets whose exercise is unrecorded, and for an unknown muscle. */
const UNKNOWN_KEY = 'unknown';

/**
 * `session.volume`'s response. `tonnageLbs` is the number this pipeline
 * returned bare before B47; the object wraps it rather than replacing it.
 */
interface SessionVolumeResult {
  tonnageLbs: number;
  setsByMuscle: Record<string, number>;
  doseSetsByMuscle: Record<string, number>;
  muscleMapVersion: string;
  model: 'target-only';
}

/**
 * VOLUME MODEL (B47 / VMCP-06.05, on the VW-561 table since VW-661).
 *
 * `landmark` counts a working set 1 toward each TARGET muscle of its exercise
 * and nothing else; it is the only count a landmark band may read. `dose` adds
 * each row's weight and is shown labelled, never compared with a landmark.
 * Keys are titan slugs; an exercise the catalog does not know counts under
 * `unknown` in `landmark` and nowhere in `dose`.
 *
 * SCOPE DIFFERS FROM `tonnageLbs` ON PURPOSE. Tonnage stays every set in the
 * session, guest sets included, because that contract predates this and
 * callers read it as "what got moved in this room". A set COUNT is a training
 * dose for one lifter, so it takes the owner's working sets only: a guest's
 * set (VW-169) is not the owner's volume and a warm-up is not a working set.
 * A set done on two units at once counts once (VW-1091); tonnage keeps both rows.
 */
function setsByAttribution(state: ServerState, sets: readonly StoredSet[]): AttributedSetCounts {
  return countSetsByAttribution(
    [...workingSetsByExercise(sets, undefined)].map(([exerciseId, working]) => ({
      rows: attributionOf(state, exerciseId),
      sets: countEfforts(working),
    })),
  );
}

/** An exercise's weight-table rows; an id the catalog does not know has none. */
function attributionOf(
  state: Pick<ServerState, 'exercises'>,
  exerciseId: string,
): SlugAttribution[] {
  const exercise = state.exercises.getById(exerciseId);
  return exercise === undefined ? [] : attributionOfExercise(exercise);
}

/** An exercise's landmark target slugs; an id the catalog does not know has none. */
export function targetMusclesOf(
  state: Pick<ServerState, 'exercises'>,
  exerciseId: string,
): TitanMuscleGroup[] {
  return targetMuscles(attributionOf(state, exerciseId));
}

/**
 * A session's OWNER working sets, grouped by the exercise each set names.
 *
 * Guest sets (VW-169) are dropped before grouping: a set someone else
 * performed is not evidence about this lifter, so it must not reach a decay
 * comparison or a set count. Warm-ups are dropped by `selectWorkingSets`,
 * which is applied per group because its top-load rank is only meaningful
 * within one movement.
 *
 * `only` narrows to a single exercise; `undefined` keeps every group.
 */
function workingSetsByExercise(
  sets: readonly StoredSet[],
  only: string | undefined,
): Map<string, StoredSet[]> {
  return new Map(
    [...ownSetsByExercise(sets, only)].map(([key, group]) => [key, selectWorkingSets(group)]),
  );
}

/**
 * The same grouping WITHOUT the warm-up filter, for the one caller that needs
 * to know whether a warm-up happened at all (VW-306's `warmupState`
 * confounder). Guest sets are still dropped: that filter is about whose
 * evidence this is, not about which sets are work.
 */
function ownSetsByExercise(
  sets: readonly StoredSet[],
  only: string | undefined,
): Map<string, StoredSet[]> {
  const grouped = new Map<string, StoredSet[]>();
  for (const set of sets) {
    if (set.lifter !== undefined) continue;
    const key = set.exerciseId ?? UNKNOWN_KEY;
    if (only !== undefined && key !== only) continue;
    const group = grouped.get(key);
    if (group) group.push(set);
    else grouped.set(key, [set]);
  }
  return grouped;
}

/** The band a perturbation readout would carry once a threshold is citable. */
type PerturbationBand = 'low' | 'moderate' | 'high';

/**
 * Why `interpretation` is ALWAYS null today (VMCP-06.10 / B02).
 *
 * B02's own risk note records that the RP source material "says nothing about
 * what threshold separates 'well perturbed' from 'under-stimulated' on our
 * hardware, and RP gives no numbers". The nearest published figures — the
 * 10/20/30% velocity-loss cuts in `vbt-rir-research-and-protocol.md` §1.3 —
 * are WITHIN-set study-design conventions measured on a different quantity,
 * not first-vs-last-set drops, and that doc says in as many words they are
 * "not derived optima". Inventing a cut here would dress a guess as a
 * citation, so the drops ship as displayed numbers and are never labelled.
 * B02's rule: ship it as a displayed metric before it drives a prescription.
 */
const PERTURBATION_INTERPRETATION_NOTE =
  'no citable threshold separates a well-perturbed exercise from an under-stimulated one on ' +
  'cable hardware, so these drops are displayed and never labelled';

/**
 * One exercise's first-vs-last working-set decay across a session.
 *
 * Every field is a RATIO or a COUNT — never an absolute velocity — so a row
 * captured in device-native units and its normalised twin read identically
 * (VW-160). `null` means "not measurable from what was recorded", never a
 * derived stand-in: `peakForceDropPct` in particular comes from firmware's own
 * per-set peak and is null unless BOTH ends carry one.
 */
interface ExercisePerturbation {
  exerciseId: string;
  workingSets: number;
  /** Mean concentric velocity of the last working set below the first, as a %. */
  meanVelocityDropPct: number | null;
  /** Firmware peak force of the last working set below the first, as a %. */
  peakForceDropPct: number | null;
  /** Reps on the first working set minus reps on the last. */
  repDrop: number | null;
  gate: FeatureGateVerdict;
  interpretation: PerturbationBand | null;
  interpretationNote: string;
  /**
   * VW-306's split of the same fatigue into its two physiologically distinct
   * halves. ADDITIVE: every field above means exactly what it meant before,
   * including the blended `meanVelocityDropPct` this sits beside.
   */
  fatigueAxes: FatigueAxes;
}

/**
 * Decay for one exercise's working sets. Fewer than two working sets leaves
 * every drop null — first and last would be the same set, and reporting 0
 * there would read as "no fatigue" rather than "nothing to compare".
 *
 * `group` is the exercise's sets INCLUDING warm-ups, because the fatigue axes
 * read warm-up state; the drops below still compare working sets only.
 */
async function perturbationForExercise(
  state: ServerState,
  exerciseId: string,
  sessionId: string,
  group: readonly StoredSet[],
): Promise<ExercisePerturbation> {
  const working = selectWorkingSets([...group]);
  const base: ExercisePerturbation = {
    exerciseId,
    workingSets: working.length,
    meanVelocityDropPct: null,
    peakForceDropPct: null,
    repDrop: null,
    gate: await relativeSignalGate(state, exerciseId, working),
    interpretation: null,
    interpretationNote: PERTURBATION_INTERPRETATION_NOTE,
    fatigueAxes: await fatigueAxesForExercise(state, exerciseId, sessionId, group),
  };
  const first = working[0];
  const last = working[working.length - 1];
  if (working.length < 2 || first === undefined || last === undefined) return base;
  return {
    ...base,
    meanVelocityDropPct: dropPct(
      getSetMeanVelocity(toAnalyticsSet(first)),
      getSetMeanVelocity(toAnalyticsSet(last)),
    ),
    peakForceDropPct: dropPct(first.firmwarePeakForceLbs, last.firmwarePeakForceLbs),
    repDrop: first.reps.length - last.reps.length,
  };
}

/**
 * How far `to` fell below `from`, as a percentage. Signed on purpose: a last
 * set FASTER than the first is a real observation, and clamping it to 0 would
 * hide the sessions where nothing was perturbed at all.
 */
function dropPct(from: number | undefined, to: number | undefined): number | null {
  if (from === undefined || to === undefined || from <= 0) return null;
  return ((from - to) / from) * 100;
}

/**
 * VW-306's two fatigue axes for one exercise's work in one session.
 *
 * PLUMBING ONLY (AC-20): this resolves the reference sets and normalises
 * velocities; `computeFatigueAxes` owns every comparison. The reference is the
 * lifter's most recent PRIOR session on the same exercise, chosen here rather
 * than taken as an input so the axes ship on the existing pipeline shapes with
 * no schema change — a caller that never asked for them still gets them.
 */
async function fatigueAxesForExercise(
  state: ServerState,
  exerciseId: string,
  sessionId: string,
  sessionSets: readonly StoredSet[],
): Promise<FatigueAxes> {
  // Guest sets (VW-169) are someone else's evidence at both ends.
  return computeFatigueAxes({
    sessionSets: sessionSets.filter((set) => set.lifter === undefined).map(toFatigueReading),
    referenceSets: (await referenceSetsForFatigueAxes(state, exerciseId, sessionId)).map(
      toFatigueReading,
    ),
  });
}

/**
 * The lifter's own sets from the most recent prior session on this exercise.
 *
 * ONE session, not the whole history: pooling every session a lifter ever
 * trained turns "down against my norm" into "down against a year of drift",
 * and the entry axis is meant to read today's recovery state.
 */
async function referenceSetsForFatigueAxes(
  state: ServerState,
  exerciseId: string,
  sessionId: string,
): Promise<StoredSet[]> {
  if (exerciseId === UNKNOWN_KEY) return [];
  const rows = (await state.store.getSetsForExercise({ userId: LOCAL_USER_ID, exerciseId })).filter(
    (set) => set.sessionId !== sessionId && set.lifter === undefined,
  );
  const newest = sessionIdsNewestFirst(rows)[0];
  return newest === undefined ? [] : rows.filter((set) => set.sessionId === newest);
}

/**
 * One stored set as an axis reading. Velocity is the mean concentric over the
 * set's ELIGIBLE reps (VW-168) on the normalised m/s scale (VW-160), so a
 * positioning pull cannot become the session opener's velocity and a
 * device-native row compares cleanly against a converted one.
 */
function toFatigueReading(set: StoredSet): FatigueSetReading {
  const eligible = selectEligibleReps(toAnalyticsSet(set).reps);
  const velocities = eligible.map((rep: AnalyticsRep) => getRepMeanVelocity(rep));
  return {
    setId: set.id,
    isWarmup: isWarmupSet(set),
    ...(velocities.length > 0 ? { meanVelocity: mean(velocities) } : {}),
    ...(set.weightLbs !== undefined ? { loadLbs: set.weightLbs } : {}),
    ...(set.restBeforeSec !== undefined ? { restBeforeSec: set.restBeforeSec } : {}),
    ...(set.eccentricPct !== undefined ? { eccentricPct: set.eccentricPct } : {}),
  };
}

/**
 * B57's verdict for a within-exercise decay readout. `relative-signal` is the
 * right feature: these numbers compare an exercise's sets to each other, never
 * to a failure anchor. A group with no recorded exercise has no baseline key,
 * which is `evaluable: false` ("we never looked"), not a failed gate.
 */
async function relativeSignalGate(
  state: ServerState,
  exerciseId: string,
  sets: readonly StoredSet[],
): Promise<FeatureGateVerdict> {
  if (exerciseId === UNKNOWN_KEY) return deriveFeatureGate(undefined, 'relative-signal');
  const side = resolveKeySide(sets);
  return checkFeatureGate(
    state.store,
    { userId: LOCAL_USER_ID, exerciseId, ...(side !== undefined ? { side } : {}) },
    'relative-signal',
  );
}

/**
 * Within-set MEAN-concentric loss at which a working set is called
 * probably-junk (VMCP-06.13 / B03).
 *
 * 25 is the figure the shipped progression hold already uses, and Addendum 2
 * of `sources/mined/rp-university-idea-backlog.md` records the reason it is
 * applied HERE rather than on the peak-based number: every study the 25%
 * figure is reasoned from measures MEAN concentric velocity, so a threshold
 * imported from that literature and applied to a peak measurement is not the
 * same threshold. That mismatch is the leading explanation for the live
 * peak-based watch firing on 58% of sets.
 */
const JUNK_MEAN_LOSS_PCT = 25;

/**
 * One working set's two velocity-loss readings, side by side ON PURPOSE.
 *
 * `meanLossPct` is the basis the 25% literature uses; `peakLossPct` is the
 * basis the live `velocity_loss_exceeded` watch uses today. Reporting both
 * unmerged is the whole point of the retrospective: it is the paired
 * comparison that decides whether the watch should move.
 */
interface JunkSetReading {
  setId: string;
  /** Position within this exercise's working sets, 0-based. */
  index: number;
  meanLossPct: number;
  peakLossPct: number;
}

/**
 * The retrospective verdict. `firstJunkIndex` is `null` when the exercise was
 * judged and NO set crossed the threshold — distinct from a `retrospective` of
 * `null`, which means the baseline was too thin to judge at all.
 */
interface JunkRetrospective {
  firstJunkIndex: number | null;
  probablyJunkSets: JunkSetReading[];
}

interface ExerciseJunkVolume {
  exerciseId: string;
  /**
   * Always false: VMCP-02.63 (movement-class-aware criteria) is not built, so
   * a consumer must assume the ballistic-pull caveat applies — the within-set
   * velocity-loss signal is not valid for pulls, and nothing here can tell a
   * pull from a press.
   */
  movementClassKnown: false;
  sets: JunkSetReading[];
  retrospective: JunkRetrospective | null;
  gate: FeatureGateVerdict;
  note?: string;
}

/**
 * Per-set losses for one exercise, plus the retrospective when the baseline
 * supports one. Below PROVISIONAL the NUMBERS still ship — they are
 * measurements — and only the verdict is withheld, per the gate module's
 * degrade-never-block rule.
 */
async function junkVolumeForExercise(
  state: ServerState,
  exerciseId: string,
  working: readonly StoredSet[],
): Promise<ExerciseJunkVolume> {
  const gate = await relativeSignalGate(state, exerciseId, working);
  const sets: JunkSetReading[] = working.map((set, index) => ({
    setId: set.id,
    index,
    meanLossPct: meanLossPctOf(set),
    peakLossPct: peakLossPctOf(set),
  }));
  const base: ExerciseJunkVolume = {
    exerciseId,
    movementClassKnown: false,
    sets,
    retrospective: null,
    gate,
  };
  if (!atLeastProvisional(gate)) {
    return { ...base, note: `${gate.userMessage} — not judged against the junk threshold yet` };
  }
  return { ...base, retrospective: retrospectiveOver(sets) };
}

/**
 * The first set at or past the threshold, and that set together with every set
 * after it. The crossing set is INCLUDED: it is the set on which the reps went
 * past the overload band, not the last clean one.
 */
function retrospectiveOver(sets: readonly JunkSetReading[]): JunkRetrospective {
  const index = sets.findIndex((set) => set.meanLossPct >= JUNK_MEAN_LOSS_PCT);
  if (index < 0) return { firstJunkIndex: null, probablyJunkSets: [] };
  return { firstJunkIndex: index, probablyJunkSets: sets.slice(index) };
}

/**
 * Within-set loss on MEAN concentric velocity, as a percentage. Reuses the
 * `computeVBTSetFatigueIndex` path (fastest MEAN rep → last rep), which
 * reports it as a 0..1 ratio.
 */
function meanLossPctOf(set: StoredSet): number {
  return computeVBTSetFatigueIndex(toAnalyticsSet(set)).velLossPct * 100;
}

/**
 * Within-set loss on PEAK concentric velocity — the same basis the live
 * `velocity_loss_exceeded` watch computes, so the two columns are directly
 * comparable. The baseline is the fastest ELIGIBLE rep (VW-168), which is what
 * keeps a positioning pull from anchoring it, exactly as the watch does.
 */
function peakLossPctOf(set: StoredSet): number {
  const reps = normaliseVelocityToMps(set).reps;
  const last = reps[reps.length - 1];
  if (reps.length < 2 || last === undefined) return 0;
  const baseline = Math.max(
    0,
    ...selectEligibleReps(reps).map((rep: AnalyticsRep) => getRepPeakVelocity(rep)),
  );
  if (baseline <= 0) return 0;
  return Math.max(0, ((baseline - getRepPeakVelocity(last)) / baseline) * 100);
}

/**
 * Is the baseline mature enough to call a set junk? The threshold is stated in
 * PROVISIONAL terms rather than in the gate's own activation because B03 is
 * explicit about which tier the verdict needs, and `relative-signal` reaches
 * `full` a tier earlier than that.
 */
function atLeastProvisional(gate: FeatureGateVerdict): boolean {
  if (gate.observedState === null) return false;
  return BASELINE_STATE_RANK[gate.observedState] >= BASELINE_STATE_RANK.PROVISIONAL;
}

function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * `session.readiness`'s response (B57).
 *
 * `readiness` is `null` when the gate withholds — the pipeline still answers,
 * it just declines to interpret. `observed` carries the two velocities either
 * way: those are measurements, not claims, and a caller that wants to show a
 * bare ratio is entitled to them at any baseline tier.
 *
 * `basis`/`note` (VW-269) are unconditional, unlike `gate`: they say the
 * READING ITSELF has no direct primary-literature validation, which is true
 * whether or not this lifter's baseline happens to be calibrated. `gate`
 * answers "is this baseline mature enough to trust a zone"; `basis`/`note`
 * answer "is warm-up-velocity readiness a validated measure at all" — no.
 */
interface GatedReadinessResult {
  readiness: ReadinessEstimate | null;
  observed: { actualVelocityMps: number; baselineVelocityMps: number };
  gate: FeatureGateVerdict;
  /** VW-94: which baseline set was compared, or why none was like-vs-like. */
  comparability: ComparabilityReport;
  basis: 'heuristic';
  note: string;
  /**
   * VW-277: `'tolerated'` when the velocity dip behind a yellow/red zone is
   * inside what the lifter's declared diet phase earns — a deficit is expected
   * to cost bar speed, so the zone is qualified rather than relayed as a stall.
   * `readiness.zone` above is left as WA computed it; this is the sibling
   * verdict, never a rewrite.
   */
  zoneVerdict: 'as-read' | 'tolerated';
  dietPhaseContext: DietPhaseContext;
}

/**
 * VW-277 consumer 2 of 3. The deviation maps 1:1: `velocityRatio` is
 * actual-over-baseline, so a ratio of 0.93 is a 7% dip behind plan.
 *
 * SLOPE IS `'flat'` — `session.readiness` compares TWO sessions, which is a
 * difference and not a trend. rp-s12-trend-slope-overrides-raw-deviation is
 * explicit that an unmeasured slope must not be assumed favourable.
 *
 * A WITHHELD ZONE IS NEVER TOLERATED INTO ANYTHING. When the B57 gate already
 * declined to interpret, there is no verdict for a diet phase to soften, and
 * the phase is reported for context alone.
 */
function readinessZoneVerdict(
  readiness: ReadinessEstimate | null,
  dietState: DietPhaseState,
): { zoneVerdict: 'as-read' | 'tolerated'; dietPhaseContext: DietPhaseContext } {
  const tolerance = dietPhaseTolerance(
    dietState,
    readiness === null ? 0 : 100 * (readiness.velocityRatio - 1),
    'flat',
  );
  const softened =
    readiness !== null &&
    readiness.zone !== 'green' &&
    toleranceEffect(tolerance) === 'softened' &&
    tolerance.magnitude === 'none';
  return {
    zoneVerdict: softened ? 'tolerated' : 'as-read',
    dietPhaseContext: tolerance.context,
  };
}

/**
 * VW-269: no published study validates fixed-load warm-up velocity as a
 * same-day readiness marker. The strongest directly relevant finding cuts
 * against the light-load probe this pipeline used to read: v0, the light-load
 * end of the load-velocity profile, failed to discriminate control/moderate/
 * high fatigue states at all, while L0 (the heavy end) fell 8.3 kg (moderate)
 * to 32.6 kg (high fatigue) (Senturk, Kumak & Janicijevic, 2026,
 * doi:10.1186/s13102-026-01615-x). Hence `selectReadinessProbeSet` defaulting
 * to the heaviest pre-working-load set rather than the session's first rep.
 */
const READINESS_HEURISTIC_NOTE =
  'This reading is an engineering heuristic, not a validated daily marker: no published study has ' +
  'tested fixed-load warm-up velocity as a same-day readiness signal. The probe favours the ' +
  'heaviest available pre-working-load set (moving toward the L0/heavy end of the load-velocity ' +
  'profile) because Senturk, Kumak & Janicijevic (2026, doi:10.1186/s13102-026-01615-x) found the ' +
  'light-load end (v0) failed to discriminate fatigue states at all, while the heavy end (L0) fell ' +
  '8.3-32.6 kg under fatigue. Pass `probeLoad: "legacyFirstRep"` to read the original first-rep-of-' +
  'session probe instead.';

/**
 * Which of a session's own-exercise sets `session.readiness` reads its probe
 * velocity from (VW-269).
 *
 * DEFAULT (`'heavy'`): the heaviest set at or above
 * `HEAVY_PROBE_MIN_LOAD_FRACTION` of the session's own working load — the
 * last warm-up rung before the working sets, not the first rep of the
 * session. Warm-up-purpose sets are preferred over the working sets
 * themselves when both qualify, so the read stays a PRE-working-set probe
 * rather than folding in a set the working-set comparison already covers
 * (`session.strength`, `session.perturbation`). `'legacyFirstRep'` restores
 * the original first-set-of-session probe.
 *
 * `sets` MUST be non-empty (callers already guard this) and scoped to one
 * exercise, matching `setsForSessionExercise`'s contract.
 */
/**
 * No source pins an exact percentage — this is engineering judgement, not a
 * cited number. The RP warm-up ramp's own rungs (`rampRows` in
 * `warmup-ramp-tools.ts`) are ~58%, ~70% and ~88% of working load, so 0.7 sits
 * AT the middle rung — which a `>=` test clears by equality — and below the
 * heaviest. It therefore excludes exactly the rung the digest calls out as the
 * insensitive end (Senturk et al. 2026's v0) while admitting the two closer to
 * L0. Because the selection below always takes the HEAVIEST set that clears
 * this floor, the floor only decides which rungs are eligible — it never
 * overrides picking the heaviest one available.
 */
const HEAVY_PROBE_MIN_LOAD_FRACTION = 0.7;

function selectReadinessProbeSet(
  sets: readonly StoredSet[],
  probeLoad: 'heavy' | 'legacyFirstRep' | undefined,
): StoredSet {
  const first = sets[0]!;
  if (probeLoad === 'legacyFirstRep') return first;

  const loads = sets.map((s) => s.weightLbs).filter((w): w is number => w !== undefined);
  if (loads.length === 0) return first;
  const workingLoad = Math.max(...loads);
  const threshold = workingLoad * HEAVY_PROBE_MIN_LOAD_FRACTION;
  const qualifies = (s: StoredSet): boolean =>
    s.weightLbs !== undefined && s.weightLbs >= threshold;

  const heavyWarmups = sets.filter((s) => isWarmupSet(s) && qualifies(s));
  const pool = heavyWarmups.length > 0 ? heavyWarmups : sets.filter(qualifies);
  if (pool.length === 0) return first;

  return pool.reduce((heaviest, s) =>
    (s.weightLbs ?? 0) > (heaviest.weightLbs ?? 0) ? s : heaviest,
  );
}

/**
 * The candidate the predicate chose, or the first one when none was comparable.
 *
 * The fallback is deliberate (VW-94): strict like-vs-like matching leaves an
 * irregular lifter with few valid pairs, and a pipeline that returns nothing
 * teaches the user it is broken. The comparison still happens; the response
 * carries the failing reasons so nothing is asserted silently.
 */
function partnerOrFirst(report: ComparabilityReport, candidates: StoredSet[]): StoredSet {
  const chosen = candidates.find((set) => set.id === report.comparedTo?.setId);
  return chosen ?? candidates[0]!;
}

/**
 * `session.strength`'s comparability block: is the rest of the session
 * like-vs-like with its heaviest set, which is the set the 1RM estimate leans
 * on hardest?
 */
async function strengthComparability(
  state: ServerState,
  sets: readonly StoredSet[],
): Promise<ComparabilityReport & { anchorSetId: string }> {
  const [subjects] = await buildComparabilitySubjectGroups(
    [sets],
    comparabilitySubjectFetchers(state),
  );
  const anchor = subjects.reduce((top, set) =>
    (set.weightLbs ?? 0) > (top.weightLbs ?? 0) ? set : top,
  );
  return { anchorSetId: anchor.id, ...chooseComparisonPartner(anchor, subjects) };
}

/**
 * VW-211: wires the comparability v2 subject fields' store reads to this
 * server's store and exercise catalog. `getSetsForExercise`/
 * `getSessionDateSpan`/`listSessions` are called unbounded (no `from`/`to`)
 * because `exerciseIntroducedAt` and `trackedTrainingMonths` name the
 * lifter's absolute first set/session, not a windowed one — see
 * `comparability-subject.ts`'s header for why the corroboration count is
 * likewise unbounded.
 */
function comparabilitySubjectFetchers(state: ServerState): ComparabilitySubjectFetchers {
  return {
    getSetsForExercise: (exerciseId, lifter) =>
      state.store.getSetsForExercise({
        userId: LOCAL_USER_ID,
        exerciseId,
        ...(lifter !== undefined ? { lifter } : {}),
      }),
    getFirstSessionStartedAt: async (lifter) =>
      (await state.store.getSessionDateSpan(lifter !== undefined ? { lifter } : {})).first,
    getLifterSessionExerciseIds: async (lifter) =>
      (await state.store.listSessions(lifter !== undefined ? { lifter } : {})).map(
        (s) => s.exerciseId,
      ),
    targetMusclesOf: (exerciseId) => targetMusclesOf(state, exerciseId),
    getSessionDietPhase: (sessionId) => state.store.getSessionDietPhase(sessionId),
    getChapterStartedAt: (exerciseId) => state.store.chapterStartedAt(LOCAL_USER_ID, exerciseId),
  };
}

/**
 * The side to key the baseline on, or `undefined` for the side-agnostic pooled
 * key. Only names a side when every scoped set agrees on one: a per-side
 * baseline and a pooled one are different measurement streams, and reading a
 * left-side baseline to grade a mixed comparison mixes them (see
 * `recalcBaselineForSet` in set-tools.ts, which makes the same call at write
 * time). Sets that recorded no side at all leave the key pooled.
 */
function resolveKeySide(sets: readonly StoredSet[]): StoredSide | undefined {
  let seen: StoredSide | undefined;
  for (const set of sets) {
    const side = baselineSideOf(set);
    if (side === undefined) return undefined;
    if (seen === undefined) {
      seen = side;
      continue;
    }
    if (side !== seen) return undefined;
  }
  return seen;
}

/**
 * Grade the readiness feature against the baseline session's exercise.
 *
 * A baseline session with no `exerciseId` is INCONCLUSIVE, not an error: there
 * is no key to look a baseline up under, so the verdict is the same
 * never-computed `withheld` a missing row produces. Throwing here would turn a
 * hedge into a failure, which is exactly what an advisory gate must not do.
 */
async function readinessGate(
  state: ServerState,
  baselineSessionId: string,
  comparedSets: readonly StoredSet[],
): Promise<FeatureGateVerdict> {
  const baselineSession = await state.store.getSession(baselineSessionId);
  const exerciseId = baselineSession?.exerciseId;
  if (exerciseId === undefined) return deriveFeatureGate(undefined, 'readiness-score');

  const side = resolveKeySide(comparedSets);
  return checkFeatureGate(
    state.store,
    { userId: LOCAL_USER_ID, exerciseId, ...(side !== undefined ? { side } : {}) },
    'readiness-score',
  );
}

/**
 * One rep's RIR estimate, with the inputs the regression actually saw.
 *
 * Restates `ExerciseRIREstimate`'s fields rather than extending it: under
 * NodeNext resolution the package's `.d.ts` types degrade to `any` here, so
 * `extends ExerciseRIREstimate` silently contributes NO members and every
 * inherited field reads as a type error at the use site. Spelling them out
 * keeps this shape checked.
 */
interface RepRIREstimate {
  /** Point estimate, clamped to >= 0. */
  rir: number;
  /** 95% CI band from the profile's stderr, half-rep resolution. */
  range: { low: number; high: number };
  /** How far to trust this reading, capped by the model's own calibration (VW-485). */
  confidence: 'low' | 'medium' | 'high';
  /** How far this rep's inputs sit from the range the model was fitted over, graded alone. */
  inputDomain: 'low' | 'medium' | 'high';
  /** 1-indexed rep number within the set. */
  repIndex: number;
  /** This rep's peak concentric velocity, m/s. */
  peakVelocity: number;
  /** This rep's mean concentric velocity, m/s: what a fitted curve reads (VW-483). */
  meanVelocity: number;
  /** Loss from the set's fastest rep to this one (%), PEAK-based. See `rirForSet`. */
  velocityLossPct: number;
}

/**
 * `vbt.rir`'s response (VW-134).
 *
 * THREE CONFIDENCE AXES, NAMED AND SEPARATE (VW-151). They answer different
 * questions and are never merged into a single score:
 *   - `modelCalibration` — is the MODEL trustworthy? `low` on the `basis:
 *     'profile-estimate'` fallback (the shipped coefficients are
 *     placeholders); on `basis: 'fitted'` (VW-298's own fit), `high` only when
 *     the curve's own error passes `isTrustedRirModel`, else `medium`
 *     (VW-485). Identical for every rep
 *     within one set, since both bases are set-level, not per-rep.
 *   - `inputDomain` — is THIS REP inside the model's fitted range? Varies per
 *     rep; taken from whichever basis produced the estimate.
 *   - `baselineMaturity` — do we know THIS USER on THIS EXERCISE well enough
 *     to interpret the number? B57's verdict, unchanged.
 *
 * Per B57's advisory-only rule the estimate SHIPS at every gate activation —
 * `baselineMaturity.activation === 'withheld'` hedges the reading, it does not
 * blank it. Silence reads as breakage; a hedge reads as honesty.
 *
 * `basis` (VW-310) names which curve answered: `'fitted'` reads off the
 * lifter's own RIR-velocity curve (VW-298) when one exists for this
 * exercise; `'profile-estimate'` is the `estimateRIRWithProfile` fallback,
 * which carries `caveat` — {@link GENERAL_MODEL_CAVEAT} — because no group
 * model is a defensible proximity-to-failure claim (Jukic et al. 2023 found
 * velocity-loss-to-RIR agreement unacceptable at every load). `caveat` is
 * `null` exactly when `basis` is `'fitted'`.
 */
interface SetRIRResult {
  /** The set's final rep — the "how much did you leave in the tank" headline. */
  final: RepRIREstimate;
  /** Every rep's estimate, so a caller can see the trajectory, not just the end. */
  perRep: RepRIREstimate[];
  /** The fastest rep's peak velocity, m/s — the ratio's denominator. */
  baselineMaxVelocity: number;
  /** What the model was told the set's length was, and whether that was supplied. */
  repsInSet: { value: number; source: 'targetReps' | 'actualRepCount' };
  /** Which curve produced every rep's estimate — set-level, not per-rep. */
  basis: RirEstimateBasis;
  /** The fitted curve's sets by what anchored them; `null` without a fitted curve (VW-499). */
  curveSets: { failure: number; selfReport: number } | null;
  /** The general-model caveat, present exactly when `basis` is `'profile-estimate'`. */
  caveat: string | null;
  confidence: {
    modelCalibration: ConfidenceIndicator;
    inputDomain: ConfidenceIndicator;
    baselineMaturity: FeatureGateVerdict;
  };
}

/**
 * Per-rep RIR across one recorded set.
 *
 * BASELINE VELOCITY IS THE SET'S FASTEST REP, NOT REP 1. The model asks for
 * "baseline max velocity from the first reps of the set", but rep 1 on this
 * hardware is routinely a cable-engagement artifact with a tiny ROM and a
 * meaninglessly low velocity — anchoring on it inflates every subsequent
 * v_ratio. Substituting the set's peak rep is the same workaround
 * `peakConcentricBaseline` already applies elsewhere in this server.
 *
 * VELOCITIES ARE m/s, normalised by `toAnalyticsSet`. Sets recorded before
 * VW-160 hold device-native mm/s on disk and are rescaled on read, so a
 * pre-fix and a post-fix set produce comparable absolute figures. The estimate
 * itself never depended on this: the model consumes `peakVelocity /
 * baselineMaxVelocity` and a percentage loss, both scale-invariant, so the old
 * unit error cancelled out. Only the reported figures were wrong.
 *
 * VELOCITY LOSS HERE IS PEAK-BASED, AND WILL NOT MATCH `vbt.set`. That
 * pipeline reports the canonical MEAN-concentric loss (VW-62). This one feeds
 * a regression whose `peakVelocity` / `baselineMaxVelocity` terms are both
 * peaks, so its loss term has to be on the same basis or the model is fed
 * mixed units. Two different numbers, both correct for their own question.
 *
 * A FITTED CURVE READS MEAN VELOCITY, NOT PEAK (VW-483). It was fitted on
 * mean concentric velocity, and peak sits above mean, so feeding it a peak
 * over-stated reps in reserve.
 */
async function rirForSet(
  state: ServerState,
  set: StoredSet,
  targetReps: number | undefined,
): Promise<SetRIRResult> {
  const analyticsSet = toAnalyticsSet(set);
  // `reps` degrades to `any[]` through the package's .d.ts here, so the
  // element type is annotated explicitly rather than inferred.
  const peaks: number[] = analyticsSet.reps.map((rep: AnalyticsRep) => getRepPeakVelocity(rep));
  // VW-168: the denominator comes from the ELIGIBLE reps only, the same rule
  // the `velocity_loss_exceeded` trigger and the `set_ended` VBT summary use.
  // Every rep still GETS an estimate — a positioning pull is excluded from
  // setting the baseline, not from being scored against it.
  const baselineMax = Math.max(
    ...selectEligibleReps(analyticsSet.reps).map((rep: AnalyticsRep) => getRepPeakVelocity(rep)),
  );
  const repsInSet = targetReps ?? peaks.length;

  // One lookup per set, not per rep (VW-310): the fitted-vs-fallback choice
  // is the same for every rep here, since it depends only on this lifter and
  // this exercise.
  const model = await fittedRirModel(state, set.exerciseId);
  const basis: RirEstimateBasis = model === undefined ? 'profile-estimate' : 'fitted';

  const perRep: RepRIREstimate[] = analyticsSet.reps.map((rep: AnalyticsRep, i: number) => {
    const peak = peaks[i]!;
    const meanVelocity = rirModelVelocity(rep);
    // Clamped at 0: a rep faster than the set's fastest is impossible by
    // construction here, but a 0 baseline (a set that never moved) would
    // otherwise produce a negative or non-finite loss.
    const velocityLossPct =
      baselineMax > 0 ? Math.max(0, ((baselineMax - peak) / baselineMax) * 100) : 0;
    const estimateInput = {
      meanVelocity,
      peakVelocity: peak,
      baselineMaxVelocity: baselineMax,
      velLossPct: velocityLossPct,
      repIndex: i + 1,
      repsInSet,
    };
    const { rir, range, confidence, inputDomain } = estimateRepRir(model, estimateInput);
    return {
      rir,
      range,
      confidence,
      inputDomain,
      repIndex: i + 1,
      peakVelocity: peak,
      meanVelocity,
      velocityLossPct,
    };
  });

  const final = perRep[perRep.length - 1]!;
  return {
    final,
    perRep,
    baselineMaxVelocity: baselineMax,
    repsInSet: {
      value: repsInSet,
      source: targetReps === undefined ? 'actualRepCount' : 'targetReps',
    },
    basis,
    curveSets: model?.anchorSources ?? null,
    caveat: basis === 'profile-estimate' ? GENERAL_MODEL_CAVEAT : null,
    confidence: {
      modelCalibration: modelCalibrationFor(model),
      // The headline number is the final rep's, so the input-domain axis grades
      // that same rep — a per-rep axis on a per-rep value.
      inputDomain: rirInputDomainConfidence(final.inputDomain),
      baselineMaturity: await rirGate(state, set),
    },
  };
}

/** The lifter's own fitted RIR-velocity curve for `exerciseId`, if one exists (VW-298/VW-310). */
/** The model-calibration axis: the placeholder profile, or a fitted curve graded by its own error. */
function modelCalibrationFor(model: RirVelocityModel | undefined): ConfidenceIndicator {
  if (model === undefined) return RIR_MODEL_CALIBRATION_CONFIDENCE;
  const withinBoundOnReports =
    model.anchorSources.selfReport > 0 && model.rirErrorReps <= TRUSTED_RIR_ERROR_REPS;
  if (isTrustedRirModel(model)) return RIR_VELOCITY_MODEL_CALIBRATION_CONFIDENCE;
  return withinBoundOnReports
    ? RIR_VELOCITY_MODEL_REPORTED_CALIBRATION_CONFIDENCE
    : RIR_VELOCITY_MODEL_UNTRUSTED_CALIBRATION_CONFIDENCE;
}

async function fittedRirModel(
  state: ServerState,
  exerciseId: string | undefined,
): Promise<RirVelocityModel | undefined> {
  if (exerciseId === undefined) return undefined;
  const stored = await state.store.getRirVelocityModel(LOCAL_USER_ID, exerciseId);
  return stored === undefined ? undefined : (stored.model as unknown as RirVelocityModel);
}

/**
 * Grade the RIR feature for the set's own exercise. A set with no `exerciseId`
 * has no baseline key to look up, which is `evaluable: false` ("we never
 * looked") rather than a failed gate ("we looked and it's thin").
 */
async function rirGate(state: ServerState, set: StoredSet): Promise<FeatureGateVerdict> {
  if (set.exerciseId === undefined) return deriveFeatureGate(undefined, 'rir-estimate');
  return checkFeatureGate(
    state.store,
    {
      userId: LOCAL_USER_ID,
      exerciseId: set.exerciseId,
      ...bodySideField(set),
    },
    'rir-estimate',
  );
}

/** Load recommendation derived by inverting a load-velocity profile. */
interface LoadRecommendation {
  /** The target mean concentric velocity the load was solved for (m/s). */
  targetVelocity: number;
  /** Recommended load in lb for that velocity (clamped ≥ 0 upstream). */
  recommendedLoad: number;
  /** The parent profile's fit confidence, surfaced so callers can weigh it. */
  confidence: LoadVelocityProfile['confidence'];
}

/**
 * Invert a fitted profile to the load for `targetVelocity`. A flat profile
 * (slope 0 — e.g. every observed set moved at the same velocity) is
 * non-invertible: `estimateLoad` returns a meaningless 0, so we report an
 * honest `null` instead of a fabricated load. Confidence rides along so a
 * low-R² fit is never mistaken for a trustworthy prescription.
 */
function recommendLoad(
  profile: LoadVelocityProfile,
  targetVelocity: number,
): LoadRecommendation | null {
  if (profile.slope === 0 || !Number.isFinite(profile.slope)) return null;
  const recommendedLoad = estimateLoad(profile, targetVelocity);
  if (!Number.isFinite(recommendedLoad)) return null;
  return { targetVelocity, recommendedLoad, confidence: profile.confidence };
}

class CodedError extends UserFacingError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CodedError';
    this.code = code;
  }
}
const notFound = (msg: string): CodedError => new CodedError('NOT_FOUND', msg);

/** One stored set a telemetry pipeline can measure; a set logged with no device has none. */
async function measuredSet(state: ServerState, setId: string, label = 'set'): Promise<StoredSet> {
  const set = await state.store.getSet(setId);
  if (!set) throw notFound(`${label} '${setId}' not found`);
  if (isLoggedSet(set)) {
    throw notFound(`${label} '${setId}' was logged with no device, so it has no telemetry`);
  }
  return set;
}

/**
 * Hot-swap the placeholder `metrics.compute` callback installed at server
 * startup with the live dispatcher. Mirrors the pattern Wave 1 documented
 * in `server.ts` and `state/server-state.ts`.
 */
const METRICS_COMPUTE_DESCRIPTION =
  'Compute a VBT/analytics result for a set or session. Dispatches on the required `pipeline` ' +
  'field (one of 18 literals) to a single analytics function; each pipeline takes different ' +
  'input fields, all optional at the schema level but required per-pipeline: ' +
  '`vbt.set` (setId) — single-set velocity summary (first/last/best/mean/peak/lossPct/repCount). ' +
  '`vbt.profile` (setIds[], optional targetVelocity) — fits a load-velocity profile across sets ' +
  'and, if targetVelocity is given, inverts it to a recommended load + confidence (null if the ' +
  'fit is flat/non-invertible — never a fabricated number). ' +
  '`fatigue.set` (setId) — within-set fatigue index for one set. ' +
  "`fatigue.verdict` (VW-313) (setId) — the same multi-dimension fatigue verdict the SPA's " +
  'live fatigue card renders, verbatim: an aggregate `state` (good/slowing/grinding/' +
  'form-breakdown), an aggregate `tone`, and three per-dimension tones under `dimensions` ' +
  '(`velocityLoss`/`rom`/`tempo`). A ROM or tempo alarm OVERRIDES a clean-looking velocity ' +
  'reading into form-breakdown by strict precedence — a cheat rep props velocity up by ' +
  'cutting ROM and dropping the eccentric, and this is the one signal that catches it. ' +
  '`null` below 2 reps (no baseline yet to judge a rep against). Prefer this over ' +
  '`fatigue.set`, whose FatigueIndex is DEPRECATED upstream. ' +
  '`vbt.rir` (setId, optional targetReps) — per-rep reps-in-reserve, plus the final rep as the ' +
  "headline. `basis` (VW-310) names which curve answered: `'fitted'` reads the lifter's own " +
  "RIR-velocity curve (VW-298) when one exists for this exercise; `'profile-estimate'` is the " +
  'VBT §5.3 regression fallback with NO fitted curve, and carries a non-null `caveat` — relay ' +
  'it verbatim, because a general model is NOT a proximity-to-failure claim: Jukic et al. 2023 ' +
  '(Eur J Appl Physiol) found velocity-loss-to-RIR agreement unacceptable at every load tested. ' +
  'Carries THREE ' +
  'separately named confidence axes and never a bare number: model-calibration (low on ' +
  '`profile-estimate` — the coefficients are placeholders pending real-device calibration; high ' +
  "on `fitted` — the lifter's own individually-validated curve), input-domain (is this rep " +
  'inside the answering model’s fitted range), and baseline-maturity (B57). Relay the estimate ' +
  'WITH its caveats; do not present it as a precise rep count, and never present the ' +
  '`profile-estimate` basis as measuring proximity to failure. Its velocity loss is peak-based ' +
  "by model contract and will not equal `vbt.set`'s mean-based lossPct. " +
  '`session.volume` (sessionId) — `{ tonnageLbs, setsByMuscle, doseSetsByMuscle, ' +
  'muscleMapVersion, model }`. Tonnage is whole-session, deliberately NOT narrowed to one ' +
  "exercise (a session may span several). Both counts take the owner's working sets and key " +
  'them by muscle slug (`front_delts`, `side_delts`, `rear_delts`, `lats`, `upper_back` and so on). ' +
  '`setsByMuscle` is the landmark read: a set counts 1 toward each TARGET muscle of its exercise ' +
  'and nothing else, so `model` is always `target-only` (B47). An overhead press is one ' +
  '`front_delts` set; a chest press is one `chest` set and no delt set. `doseSetsByMuscle` is ' +
  'the dose read: a set adds each muscle its weight (1 or 0.5), so the chest press also adds ' +
  '0.5 to `front_delts` and `triceps`. Compare only `setsByMuscle` with a volume landmark; ' +
  'show the dose read labelled as dose. `muscleMapVersion` stamps the weight table used. An ' +
  'exercise the catalog does not know counts under `unknown` in `setsByMuscle` only. A set ' +
  'done on two units at once is stored as two rows and counts once in both reads. ' +
  "`session.fatigue` (sessionId) — cross-set fatigue decay for the session's own exercise, " +
  'folded with within-set fatigue so a single hard set still reads as fatigued, plus ' +
  '`fatigueAxes` (see `session.perturbation`). ' +
  "`session.strength` (sessionId) — session-level strength estimate for the session's own " +
  'exercise, plus a `comparability` block (VW-94) naming the heaviest set the estimate leans on ' +
  'and whether the rest of the session is like-vs-like with it. ' +
  '`quality.rep` (setId, baselineSetId) — per-rep technique quality against a caller-supplied ' +
  'baseline set (a real prior set, not an invented target). ' +
  '`session.readiness` (sessionId, baselineSessionId, optional probeLoad) — compares first-rep ' +
  'velocity between a probe set of each session of the same exercise; treat the result as ' +
  'provisional unless the exercise baseline is CALIBRATED (see `baselines.get`). ALWAYS carries ' +
  '`basis: "heuristic"` and a `note`: no published study validates fixed-load warm-up velocity as ' +
  'a same-day readiness marker, and this is true regardless of baseline maturity — relay the note, ' +
  'do not present the zone as measured. `probeLoad` (default `"heavy"`) picks which set the probe ' +
  'velocity comes from: the heaviest pre-working-load set is read by default, because the light ' +
  'end of a load-velocity profile is the one shown NOT to discriminate fatigue (Senturk et al. ' +
  '2026); pass `"legacyFirstRep"` for the original first-set-of-session probe. The baseline set is ' +
  'picked by the like-vs-like predicate (VW-94) and reported in `comparability`: `comparedTo` ' +
  'names the set used, while `noValidComparison` with a `nearest` candidate means the comparison ' +
  'still ran against a set that is NOT like-for-like — relay those reasons rather than the zone alone. ' +
  "`zoneVerdict` (VW-277) is `'tolerated'` when the velocity dip behind a yellow or red zone is " +
  "inside what the lifter's declared diet phase earns — a deficit is EXPECTED to cost bar speed, " +
  "so say that rather than relaying a stall — and `'as-read'` otherwise. `readiness.zone` itself " +
  'is never rewritten, and a gain phase never turns a green zone into a problem. ' +
  '`dietPhaseContext` carries the phase covering the probe set, weeks elapsed in it, and whether ' +
  'the tolerance actually moved a threshold. ' +
  '`session.perturbation` (sessionId, optional exerciseId) — per exercise, how much the last ' +
  'WORKING set decayed against the first: mean-concentric velocity drop %, firmware peak-force ' +
  'drop % (null unless both sets recorded one), and rep drop, with the B57 gate attached. Also ' +
  '`fatigueAxes` (VW-306), which splits that blended decay into `entryDepression` (the opening ' +
  "working set against the lifter's own prior sets at the same load — recovery state) and " +
  "`lateSessionDecay` (the slope across this session's matched-load sets — accumulated work), " +
  'each with its own confidence and the confounders it held fixed. Ask `coaching.explain` for ' +
  '`live.fatigue_axes` before interpreting either. ' +
  "`session.junk_volume` (sessionId, optional exerciseId) — per exercise, each working set's " +
  'within-set MEAN-concentric loss % beside its PEAK-based loss % (the two are different numbers ' +
  'on purpose: the 25% literature is mean-based, the live watch is peak-based), plus a ' +
  'retrospective naming the first set past the mean-based threshold and the sets from there on. ' +
  '`retrospective` is null below a PROVISIONAL baseline — the losses still ship, only the verdict ' +
  'is withheld. `movementClassKnown` is always false: the signal is not valid for ballistic ' +
  'pulls and nothing here can tell a pull from a press, so relay that caveat. ' +
  '`quality.hesitation` (setId) — per rep, every velocity trough strictly inside the CONCENTRIC ' +
  "phase's own ROM window (15-85%, per the ticket): `{ atRomFraction, velocityFractionOfPeak }`. " +
  '`hesitated` is always null — calling a trough a real hesitation vs. measurement noise needs a ' +
  'depth cutoff this feature does not invent one for; relay the raw crossings, not a verdict. Set ' +
  'summary `hesitatedCount` is null for the same reason. Concentric only, post-set only, never a ' +
  'live cue (gated on B14/VW-140-141). ' +
  '`quality.bounce` (setId) — per rep, the two turnaround dwell times (`dwellLengthenedMs` at ' +
  "the bottom, `dwellShortenedMs` at the top) plus `eccentricPeakOverConcentricPeak`, this rep's " +
  'own eccentric peak velocity over its own concentric peak. `bounce` and `diveBomb` are always ' +
  'null — no citable absolute ms or ratio threshold exists for "near-zero dwell" or "fast ' +
  'eccentric" in this codebase, so the raw dwell times and ratio are relayed instead of a ' +
  'verdict. Set summary `bounceCount`/`diveBombCount` are null for the same reason. Post-set ' +
  'only, never a live cue (gated on B14/VW-140-141). ' +
  '`quality.rom` (VW-93/B09) (setId) — range-of-motion integrity for one set. Within-set and ' +
  'baseline-free: `perRep[].romFractionOfSetMedian` (each rep over the median of the set’s own ' +
  'ELIGIBLE reps, with `eligible: false` on a positioning pull rather than dropping it), ' +
  '`decay.lastOverFirstEligible` (last eligible rep over the first) and `variance.cv` (a ' +
  'coefficient of variation over the same reps). Both verdicts use WA’s OWN published cuts, ' +
  'named in the response’s `citation` fields: `DEFAULT_PARTIAL_REP_SCHEME` (ratio < 0.80 = ' +
  '`shrinking`) and `DEFAULT_CONSISTENCY_SCHEME` (CV 0.10/0.20 = `stable`/`variable`/`erratic`). ' +
  'No population or absolute ROM figure is involved anywhere — anthropometry means there is no ' +
  'population-correct ROM. `baseline.romVsBaselinePct` is the ONLY cross-session number and is ' +
  'null unless three things hold: the B57 baseline is at least PROVISIONAL, B15’s drift guard ' +
  '(`store/drift-guard.ts`, the same path `driftguard.check` reads) calls this set’s session ' +
  'comparable to the reference session — the most recent earlier one for this exercise, since ' +
  'a seat or attachment change reads exactly like a ROM change and setup clustering is not ' +
  'built yet — and the two share a position scale. `baseline.note` always says which one ' +
  'refused, and `baseline.driftGuard` carries the guard’s own verdict. `movementClass` is ' +
  'reported, never gated on. A readout only: no cue, no watch, no push event. ' +
  '`strength.e1rm` (VW-142) — estimated 1RM, one of THREE input shapes on this one literal: ' +
  '`{ load, reps }` (Epley formula — `e1RM = load * (1 + reps / 30)`, no baseline gate), ' +
  "`{ exerciseId }` (fits a load-velocity profile over that exercise's own working sets the " +
  'same way `vbt.profile` does, then solves for the load at MVT — gated on `relative-signal`, ' +
  'the same gate `session.perturbation`/`session.junk_volume` use), or both (hybrid — a ' +
  'confidence-weighted combination of the two). On two units sharing one bar, history and ' +
  'bests are the total of both settings, so pass `load` as that total. A lone `load` or a ' +
  'lone `reps`, or neither ' +
  "field, is refused with INVALID_INPUT. The response echoes WA's own `E1RMEstimate` verbatim " +
  'as `estimate` (`e1RM`, `confidence`, `method`) alongside the top-level `method` and `gate`; ' +
  '`estimate` is null only when a `profile`/`hybrid` read is gated `withheld` — `gate` still ' +
  "carries the reason. This answers VW-135's MCP-agent-parity question for e1RM: yes, via this " +
  'pipeline. AN e1RM IS A TREND INSTRUMENT, NEVER A MEASUREMENT (VW-267), and `band` says so on ' +
  'every response that carries an estimate: `fitFor` is always `trend`. For the two ' +
  'velocity-derived methods `band` also carries the pooled error — `seePct` 9.8 (95% CI 7.4 to ' +
  '12.2) with `seeLbs`/`lowLbs`/`highLbs` sized to this estimate, and `biasPct` 3.7, a ' +
  'systematic 4.5 kg OVERESTIMATE that is reported and never subtracted (a pooled correction ' +
  'does not describe one lifter on one exercise). `citation` names the source. The `reps` ' +
  "method's band is all nulls on purpose: the Epley formula touches no velocity, so the pooled " +
  'load-velocity figures do not describe its error and no source here states one that does — ' +
  '`note` says exactly that. Either way: a session-to-session e1RM change smaller than the band ' +
  'is indistinguishable from estimation error. Read the multi-session slope from ' +
  '`history.trend` below, and never move load on one session. `mvtBasis` (VW-299) names the ' +
  'minimum velocity threshold the two velocity-derived methods solved at: `optimal` is the ' +
  "threshold `baselines.recalc` fitted to minimise this exercise's own 1RM prediction error, " +
  '`observed` means that fit landed on the velocity the lifter was recorded at on their heaviest ' +
  "set to failure, and `default` means no fit is stored and the package's general 0.17 m/s stood " +
  'in. It is null on the `reps` shape, which extrapolates to no velocity at all. Prefer an ' +
  '`optimal` basis: the velocity at 1RM is not stable between sessions (Banyard, Nosaka & Haff ' +
  '2017: ICC 0.42, CV 22.5%, against ICC 0.99 for the 1RM itself), and fitting to minimise error ' +
  'cut absolute error to 2.8% against 4.9-5.5% for a general or individually observed threshold ' +
  '(Fitas et al. 2024). A `default` basis is not an error — say that the estimate rests on a ' +
  'population threshold rather than this lifter, and that `baselines.recalc` fits one once the ' +
  'exercise has sets to failure across three sessions. `isPR` (VW-314) is true when this ' +
  "estimate beats the exercise's own best e1RM over `history.trend`'s lookback window, echoed " +
  'as `priorBest` — the same PR verdict the dashboard hero card computes through the shared ' +
  '`evaluateE1RMPr` helper. `priorBest` is `null` and `isPR` is always false when there is no ' +
  'prior session to beat, including the `reps` shape with no `exerciseId` to look one up ' +
  'against — the first-ever session of an exercise is never a PR. VW-361: that window is ' +
  'clamped to a declared new chapter, so the first session after a technique reform also ' +
  'reports `priorBest: null` and the pre-reform load is never the one to beat ' +
  '(rp:rp-s3-old-prs-irrelevant-reframe). ' +
  '`history.trend` (VW-144/VW-145) (exerciseId, optional weeks [default 12], metric ' +
  "[`topLoad`|`e1rm`|`volume`, default `topLoad`], thresholdPct, minDays) — this exercise's " +
  'own working, owner-only sets over the lookback window, bucketed by ISO week: `{ series, ' +
  'trend, plateau, band }`. Two units on one bar read as one set at the total of both ' +
  'settings, older bar sets included; a bar row with no partner row is left out. ' +
  "`trend`/`plateau` are WA's own `analyzeTrend`/`detectPlateau`; " +
  'omitted ' +
  "`thresholdPct`/`minDays` use WA's OWN defaults (5%, 14 days — never redeclared here), not " +
  "this server's. The trend's `direction` is ALWAYS null (VW-230) — every metric here is a " +
  'load (`topLoad`/`e1rm` in lb, `volume` in lb of volume-load) and no citable up/down/flat ' +
  'band exists for a load trend, so no verdict is invented; `directionReason` says so in ' +
  'words. Read the raw fit instead: `slope` is the per-day change in `slopeUnit`, beside ' +
  '`rSquared`, `percentChange`, `windowDays` and `confidence`. `band` (VW-267) is non-null only ' +
  'for `metric: e1rm` — the other two metrics are recorded loads, not estimates. THIS IS THE ' +
  'PATH AN e1RM IS FIT FOR: a slope over several sessions, never a session-to-session delta. ' +
  'The series is built from the Epley rep estimate, so the pooled load-velocity error figures ' +
  'do not describe it and its numeric fields are null; `band.fitFor` is still `trend` and ' +
  '`band.note` says why. ' +
  '`plateau.phase` (VW-150) is the OBSERVED diet phase covering the plateau ' +
  "window, from `profile.set_diet_phase`, or `'unknown'` when no single declared phase covers " +
  "it. `plateau.verdict` (VW-277) is this server's own answer with that phase applied: " +
  "`'plateau'`, `'none'`, or `'tolerated'` — the detector found a plateau and the declared " +
  'phase explains a run that short, because a fat-loss phase can look identical to a true ' +
  'plateau. `plateau.isPlateau` is left exactly as the detector reported it, so the two are ' +
  'always comparable, and the tolerance only ever SOFTENS: a gain phase never manufactures a ' +
  'plateau the detector did not find. `plateau.dietPhaseContext` carries the phase, the ' +
  'weeks elapsed in it and whether the tolerance actually moved a threshold. ' +
  'VW-452: for `topLoad`/`e1rm` the verdict is `plateau` only for a FLATLINE, not a slowdown ' +
  '— a trailing run the detector calls a plateau whose own fitted slope is also under a ' +
  'quarter of the programmed weekly load step at the newest load ' +
  '(rp:rp-s7-plateau-flatline-vs-slowdown-distinction), so a lifter climbing on the ramp is ' +
  'never a plateau. VW-458: that slope reads each weekly point as the top load of the ' +
  'trailing 14 days, and a run that is still wobbling must span 21 days before it can read ' +
  'flat; a settled run (its whole range within one week of flatline-rate movement, such as ' +
  'one load repeated) is still read at the 14-day floor. So a wobbling lift that genuinely ' +
  'stops reads `plateau` about a week later than one that stops dead. `isPlateau` is still ' +
  "the detector's raw answer. `plateau.flatline` carries that run (days, points, slopeLbsPerWeek, " +
  "flatBelowLbsPerWeek, reasoning) or null. `volume` keeps the detector's own verdict and a " +
  'null flatline. A window with no working sets is NOT_FOUND. ' +
  "VW-201: `weekly` is the owner's weekly summaries across EVERY exercise over the same lookback " +
  'window — the very list `history.weekly_volume` returns as `weekly`, so a caller reads one ' +
  "week's tonnage beside this exercise's series. It is an empty list when the window holds no " +
  'eligible set, including the new-chapter state, never an error. ' +
  "VW-361: `chapterStartedAt` is where this exercise's comparable series restarts, or null " +
  'when no chapter is declared, and the window is CLAMPED to it — the lookback asked for is a ' +
  'floor, never a way back past the boundary, so the top-load PR a caller reads off `series` ' +
  'inherits it too. `newChapter` is non-null whenever a chapter is declared and carries its ' +
  '`startedAt`, `sessionsSince` and the reframe copy. A declared chapter with nothing recorded ' +
  'since it returns `newChapter` with `sessionsSince: 0` and null `trend`/`plateau` — a state, ' +
  'NOT a NOT_FOUND error, because the lifter reformed the movement and has not trained it yet. ' +
  'Lead with that reframe, never with the pre-chapter number to beat ' +
  '(rp:rp-s3-old-prs-irrelevant-reframe). ' +
  '`history.weekly_volume` (VW-144/VW-145/VW-201) (optional weeks [default 12]) — weekly ' +
  "totals plus a per-muscle-group breakdown across EVERY exercise, over the owner's own " +
  'working, non-mock, real-rep sets: `{ weekly, byMuscleGroup, setsByMuscle, ' +
  "doseSetsByMuscle, muscleMapVersion, verdict }`. `weekly` is WA's own " +
  "`getWeeklySummaries`. `byMuscleGroup` is WA's `getVolumeByMuscleGroup` keyed by muscle " +
  "slug: each exercise's tonnage splits evenly across its TARGET muscles (B47), so a row puts " +
  'half on `lats` and half on `upper_back`, and the parts sum to its `totalVolumeLbs`. ' +
  '`setsByMuscle` and `doseSetsByMuscle` read the same sets and window the way `session.volume` ' +
  'does: the landmark read counts a set 1 toward each target muscle (a deadlift is one ' +
  '`hamstrings` set), and the dose read adds each muscle its weight (the deadlift adds 0.5 to ' +
  '`lats`). Compare only `setsByMuscle` with a volume landmark. `muscleMapVersion` stamps the ' +
  'weight table used. An exercise the catalog does not know files its tonnage under ' +
  '`unknown` in `byMuscleGroup` and its sets under `unknown` in `setsByMuscle`, so the ' +
  'per-muscle tonnage still sums to `totalVolumeLbs`. `verdict` is always `null` — `classifyWeeklyVolume` needs ' +
  'caller-supplied `VolumeLandmarks` that no source in this repo states for this athlete, so no ' +
  'landmark is invented here. A window with no working sets is NOT_FOUND. ' +
  'ADVISORY POSTURE, SHARED BY EVERY PIPELINE HERE: these are readouts, never a recommendation ' +
  'and never applied. Every number is a ratio or a count — never an absolute m/s. ' +
  'A missing/nonexistent target id returns a NOT_FOUND error before any analytics runs.';

export function registerMetricsTools(
  server: McpServer,
  state: ServerState,
  placeholders: Map<string, RegisteredTool>,
): void {
  void server; // `tool()` is only called via the placeholder's `update`.
  const placeholder = placeholders.get(TOOL_NAME);
  if (!placeholder) {
    throw new Error(`registerMetricsTools: missing '${TOOL_NAME}' placeholder`);
  }
  const handler: (args: unknown, extra?: unknown) => Promise<ToolResult> = wrapHandler(
    MetricsComputeInput,
    (input) => compute(state, input),
  );
  // `paramsSchema` paired with `callback`: bootstrap placeholders carry an
  // empty-object schema that strips required input fields. The MCP SDK's
  // `update.paramsSchema` only accepts a `ZodRawShape` (key-to-type map), not
  // a discriminated union, so we declare the loose superset of every variant's
  // fields here. `wrapHandler(MetricsComputeInput, ...)` does the strict
  // discriminated-union validation inside the callback — this shape exists
  // only to keep the SDK from stripping legitimate args.
  const looseShape = {
    pipeline: z.string(),
    setId: z.string().optional(),
    setIds: z.array(z.string()).optional(),
    targetVelocity: z.number().optional(),
    sessionId: z.string().optional(),
    baselineSetId: z.string().optional(),
    baselineSessionId: z.string().optional(),
    probeLoad: z.string().optional(),
    exerciseId: z.string().optional(),
    load: z.number().optional(),
    reps: z.number().optional(),
    weeks: z.number().optional(),
    metric: z.string().optional(),
    thresholdPct: z.number().optional(),
    minDays: z.number().optional(),
  };
  placeholder.update({
    paramsSchema: looseShape,
    callback: handler as never,
    description: METRICS_COMPUTE_DESCRIPTION,
  } as never);
}

// `errorResult` and `textResult` are referenced indirectly via `wrapHandler`
// and the `CodedError` → `mapSdkError` path; explicit re-export keeps the
// dependency graph obvious to downstream readers.
export const _internal = { errorResult, textResult };
