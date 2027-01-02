// The next-load rule for one lift: `computeProgressionDelta`, its gates and its types.
//
// Store-free: the planned row and that lift's sets go in, a suggestion comes out. The return
// rules that can override it stay with their store reads in `src/tools/plan-tools.ts`.

import {
  dietPhaseTolerance,
  toleranceEffect,
  type DietPhaseContext,
  type DietPhaseState,
} from '../analytics/diet-phase-tolerance.js';
import { computePercentIncrement } from '../analytics/percent-increment.js';
import { classifyRepsAgainstBand } from '../analytics/rep-band.js';
import {
  judgedByStatedRir,
  loggedLoadStepLbs,
  statedRirEffort,
} from '../analytics/rir-effort-gate.js';
import { readRomIntegrity } from '../analytics/rom-integrity.js';
import { movementClassForExerciseId, velocityLossIsValidFor } from '../exercises/movement-class.js';
import type { Tier } from '../profile/tier.js';
import { peakConcentricBaseline } from '../state/channel-payloads.js';
import { normalisePositionsToMetres } from '../store/position-units.js';
import { rowOrLoggedReps } from '../store/rep-count.js';
import type { StoredPlannedExercise, StoredSet } from '../store/types.js';
import { normaliseVelocityToMps } from '../store/velocity-units.js';
import { selectWorkingSets } from '../store/working-sets.js';
import { UNKNOWN_DIET_PHASE_STATE } from '../tools/diet-phase-state.js';
import { stepText, type LoadStep } from '../tools/next-load-bar.js';
import type { LastTime, ReturnRampBrief, StaleBasisReEntry } from '../tools/re-entry-read.js';

/**
 * Per-set progression deltas in lbs. Fixed at +5 / 0 / -5 for v1 — the simple
 * heuristic is "did the set hit the prescribed rep band?" Future revs may swap
 * this for an RPE-aware load curve, but the contract is intentionally rigid
 * so the suggestion is reproducible from a stored session alone.
 */
const PLAIN_STEP: LoadStep = { upLbs: 5, downLbs: 5, onBar: false };
export const PROGRESSION_HOLD_LBS = 0;

/**
 * B23 (VMCP-06.09): percent-of-load load increment, meant to replace the fixed
 * +5 lb step above with a jump scaled to the lifter's own working load.
 * `sources/mined/rp-university-idea-backlog.md` "### 14. B23" is the only note
 * that proposes this rule, and it states no percent — it explicitly discards
 * RP's own (sex-keyed) default rather than quoting it, so there is nothing to
 * cite. Null until a cited note states a number; the fixed step stays the only
 * load-increment path.
 */
const PROGRESSION_INCREMENT_PERCENT: number | null = null;

/**
 * VMCP-02.25: velocity-loss ceiling above which a set that *hit its rep target*
 * is treated as taken to/near functional failure — so the heuristic holds the
 * load instead of adding weight. VBT autoregulation commonly reads ~20% loss as
 * moderate fatigue and ~30%+ as high/near-failure; 25% is the conservative
 * "this set was already hard — don't add load" line. (The 2026-05-18 bench set
 * hit its reps at ~49% loss yet the rep-band-only heuristic recommended +5 lb.)
 */
const PROGRESSION_VELOCITY_LOSS_HOLD_PCT = 25;

/**
 * B24 (VMCP-06.01): below ~15 prescribed reps load is the finer dial, above it
 * the rep is — one rep moves effective RIR by ~3 in a 5-10 rep set.
 */
const REP_RANGE_LOAD_CEILING = 15;

/**
 * B07 (VMCP-06.07) effort gate: at or below this intra-set velocity loss the
 * set is read as far from failure, i.e. 'easy'. The threshold is the only one
 * the outcome table in the internal VBT/RIR research review §1.3 (held
 * outside this repo) treats as a distinct regime, verbatim:
 *
 *   "Power / jump / sprint / velocity vs. submaximal loads | Lower VL (≤15 %)
 *    is clearly better; high VL is actively counterproductive."
 *
 * Hypertrophy in the same table is flat from 20-30 %, so 15 % is the
 * far-from-failure line and 15-25 % stays 'unknown' rather than guessing.
 */
const PROGRESSION_EASY_LOSS_PCT = 15;

export type TechniqueGate = 'stable' | 'unstable' | 'unknown';
export type EffortGate = 'hard' | 'easy' | 'unknown';

/** B07's ordered gate: technique before load/reps, load/reps before sets. */
export interface ProgressionGates {
  technique: TechniqueGate;
  effort: EffortGate;
  setsUnlocked: boolean;
}

export interface ProgressionSuggestion {
  /** Lb to add. On a bar two units share, both units together (VW-1176). */
  delta: number;
  /** VW-1176: what each unit adds. Present only on a bar two units share, as is `nextLoad`. */
  perUnitDelta?: number;
  /** Absent when the two units give no total to step from. */
  nextLoad?: { totalLbs: number; perUnitLbs: number };
  repDelta: number;
  reasoning: string;
  basedOnSessionId: string | null;
  gates: ProgressionGates;
  /** Which load-increment rule produced `delta`; 'percent' only when B23's cited percent is set. */
  basis: 'percent' | 'fixed';
  /**
   * VW-277: the declared diet phase this suggestion was judged under, and
   * whether it moved the line. Always present, `phase: 'unknown'` when nothing
   * is declared — a caller relaying a back-off needs to know the phase was
   * CHECKED, not guess from a missing field.
   */
  dietPhaseContext: DietPhaseContext;
  /** VW-907: the basis session's age. Set by `plan.suggest_progression` only. */
  lastTime?: LastTime;
  /**
   * VW-907: present when `lastTime` is stale and the break band scales a load. VW-988: also
   * present on a fresh basis inside a return window, at the window load.
   */
  reEntry?: StaleBasisReEntry;
  /** VW-988: the climb-back ramp's week, on a fresh basis after the return window. */
  returnRamp?: ReturnRampBrief;
}

/**
 * What the caller knows that the stored sets don't. `tier` is read once by
 * `suggestProgression` and passed in — this function never touches the store.
 * `technique` is the VW-93 (B09 ROM-integrity) input; a caller that states one
 * wins, and one that omits it gets the value read off the working sets'
 * own ROM integrity (see `techniqueFromRomIntegrity`). Either way 'unknown'
 * never blocks.
 */
export interface ProgressionContext {
  tier: Tier;
  technique?: TechniqueGate;
  /**
   * B23 (VMCP-06.09) override for the percent-of-load increment. Omitted
   * (not just `undefined`-valued) falls back to the production
   * `PROGRESSION_INCREMENT_PERCENT` constant, which is `null` until a source
   * cites a real number — see that constant's doc comment. Not on any tool
   * input schema; test-only injection point.
   */
  incrementPercent?: number | null;
  /** VW-1176: one unit's step. Omitted, the fixed 5 lb step for a lift that is not on a bar. */
  step?: LoadStep;
  /**
   * VW-277: the lifter's declared diet phase and weeks in it, read once by
   * `suggestProgression` and passed in — this function stays store-free, the
   * same way `tier` is. Omitted means "not looked up", which resolves to the
   * unknown state and leaves every threshold where it was.
   */
  dietPhase?: DietPhaseState;
}

export const DEFAULT_PROGRESSION_CONTEXT: ProgressionContext = {
  tier: 'intermediate',
  incrementPercent: PROGRESSION_INCREMENT_PERCENT,
};

/**
 * Peak-to-last concentric velocity loss (%) for one set, using the same
 * peak-baseline definition as the `velocity_loss_exceeded` channel event
 * (baseline = highest peak concentric velocity in the set, which sidesteps the
 * rep-1 setup-pause artifact). Returns 0 when the set is too short or carries no
 * velocity telemetry to judge — i.e. "no fatigue signal", never a false override.
 *
 * Deliberately NOT routed through `normaliseVelocityToMps` (VW-160): both terms
 * come from the same set, so the ratio is scale-invariant and a device-native
 * row already yields the right percentage.
 */
function setVelocityLossPct(set: StoredSet): number {
  if (!setCarriesVelocity(set)) return 0;
  const baseline = peakConcentricBaseline(set.reps);
  const last = set.reps[set.reps.length - 1].concentric.peakVelocity;
  if (last >= baseline) return 0;
  return (100 * (baseline - last)) / baseline;
}

/**
 * Whether a set can be judged for fatigue at all. `setVelocityLossPct` reports
 * 0 both for "no loss" and "nothing to measure"; the B07 effort gate has to
 * tell those apart, since only the first means the set was easy.
 *
 * VMCP-02.63: a ballistic pull answers no. Its telemetry is present and its
 * loss figure computes fine — it just isn't a fatigue signal, so treating a
 * row's 2% loss as "easy, add load" is the same mistake as treating it as
 * "hard, hold". The 25% hold therefore never triggers on a pull, and the
 * effort gate reports `unknown` rather than a verdict it cannot support.
 */
function setCarriesVelocity(set: StoredSet): boolean {
  if (!velocityLossIsValidFor(movementClassForExerciseId(set.exerciseId))) return false;
  return set.reps.length >= 2 && peakConcentricBaseline(set.reps) > 0;
}

export const SETS_UNLOCKED_CLAUSE = ', sets unlocked: consider +1 set next session';

/**
 * Aggregate per-set rep counts against the planned rep band, then map to a
 * single-step delta. Bands without `targetRepsLow` (i.e. plain "do X sets"
 * prescriptions) collapse to a hold — there's no objective basis to bump.
 * Only working sets (session top load) are scored; warmups are excluded.
 *
 * Exported (VW-120) so the dashboard's session-completion screen computes its
 * per-exercise recommendation from THIS function rather than a second copy of
 * the heuristic. The signature is deliberately store-free — planned row + that
 * exercise's sets + the basis session id — so any caller can supply them.
 */
export function computeProgressionDelta(
  planned: StoredPlannedExercise,
  sets: StoredSet[],
  basisSessionId: string,
  context: ProgressionContext = DEFAULT_PROGRESSION_CONTEXT,
): ProgressionSuggestion {
  if (planned.targetRepsLow === undefined) {
    return ungatedSuggestion(
      PROGRESSION_HOLD_LBS,
      'Planned exercise has no rep target; cannot suggest a load delta.',
      basisSessionId,
      context,
    );
  }
  if (sets.length === 0) {
    const { delta, clause } = backOff(context);
    return ungatedSuggestion(
      delta,
      `Prior session has 0 completed sets (target ${planned.targetSets}); ${clause}.`,
      basisSessionId,
      context,
    );
  }

  const workingSets = selectWorkingSets(sets);
  const tally = tallyRepBand(workingSets, planned.targetRepsLow, planned.targetRepsHigh);
  // B07's order is technique, then load/reps, then sets — so technique is read
  // first and every later gate sees its verdict.
  const technique = resolveTechnique(workingSets, context);
  const gates = computeGates(workingSets, tally, context, technique.gate, planned.targetRir);
  const routed = routeSuggestion(tally, gates, context);
  const tolerated = applyDietPhaseTolerance(routed, tally, context);
  return {
    ...enforceTechniqueGate(tolerated.routed, technique),
    basedOnSessionId: basisSessionId,
    gates,
    dietPhaseContext: tolerated.dietPhaseContext,
  };
}

/**
 * VW-277: let the declared diet phase decide whether this session's rep
 * deviation is big enough to act on.
 *
 * SLOPE IS ALWAYS `'flat'` HERE. `suggestProgression` reads ONE basis session,
 * so there is no trend to fit — and rp-s12-trend-slope-overrides-raw-deviation
 * is explicit that a slope you have not measured must not be assumed
 * favourable. `metrics.compute history.trend` is the consumer that passes a
 * real slope.
 *
 * ONLY A DIFFERENCE ACTS. The table runs twice inside `dietPhaseTolerance` —
 * once under the declared phase, once under none — and this function moves the
 * delta only when the two disagree. An undeclared phase, and a maintenance
 * phase (multiplier 1), therefore return the pre-VW-277 suggestion unchanged,
 * reasoning string included.
 */
function applyDietPhaseTolerance(
  routed: RoutedSuggestion,
  tally: RepBandTally,
  context: ProgressionContext,
): { routed: RoutedSuggestion; dietPhaseContext: DietPhaseContext } {
  const state = context.dietPhase ?? UNKNOWN_DIET_PHASE_STATE;
  const verdict = dietPhaseTolerance(state, tally.deviationPct, 'flat');
  if (verdict.context.phase === 'unknown') return { routed, dietPhaseContext: verdict.context };
  const effect = toleranceEffect(verdict);
  if (effect === 'softened' && routed.delta < 0 && verdict.magnitude === 'none') {
    return {
      routed: {
        delta: PROGRESSION_HOLD_LBS,
        repDelta: 0,
        reasoning:
          `${routed.reasoning} That dip is inside the tolerance a ${verdict.context.phase} ` +
          `phase earns (${verdict.rationale}) — hold the load rather than backing off.`,
        basis: 'fixed',
      },
      dietPhaseContext: verdict.context,
    };
  }
  if (verdict.aheadOptions.length > 0) {
    return {
      routed: {
        ...routed,
        reasoning:
          `${routed.reasoning} You are running ahead of plan (${verdict.rationale}); ` +
          `that is a decision, not silence: ${verdict.aheadOptions.join('; ')}.`,
      },
      dietPhaseContext: verdict.context,
    };
  }
  if (effect === 'none') return { routed, dietPhaseContext: verdict.context };
  return {
    routed: { ...routed, reasoning: `${routed.reasoning} ${capitalise(verdict.rationale)}.` },
    dietPhaseContext: verdict.context,
  };
}

function capitalise(clause: string): string {
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

/** A verdict reached before any set could be scored: no gate has an input. */
function ungatedSuggestion(
  delta: number,
  reasoning: string,
  basisSessionId: string,
  context: ProgressionContext,
): ProgressionSuggestion {
  return {
    delta,
    repDelta: 0,
    reasoning,
    basedOnSessionId: basisSessionId,
    gates: { technique: context.technique ?? 'unknown', effort: 'unknown', setsUnlocked: false },
    basis: 'fixed',
    // No set was scored, so there is no deviation for the VW-277 table to
    // judge. The phase is still reported: "checked, nothing to apply it to".
    dietPhaseContext: {
      ...(context.dietPhase ?? UNKNOWN_DIET_PHASE_STATE),
      toleranceApplied: false,
    },
  };
}

interface RepBandTally {
  setsCompleted: number;
  hitHigh: number;
  inBand: number;
  missed: number;
  /** Strict majority of completed sets; ties collapse to a hold. */
  majority: number;
  repsLow: number;
  repsHigh: number;
  bandLabel: string;
  maxLossPct: number;
  /** The load `workingSets` were taken at; undefined for an unweighted exercise. */
  topLoadLbs: number | undefined;
  /**
   * VW-277's deviation axis: the mean per-set distance from the prescribed
   * band, as a percentage of the band edge it missed or beat. Negative is
   * behind the band, positive is past its top, and a set inside the band
   * contributes zero — the band is the plan, so landing in it is no deviation.
   */
  deviationPct: number;
  /** The equipment's smallest jump when every working set was logged (VW-1042). */
  loggedStepLbs: number | undefined;
}

function tallyRepBand(
  workingSets: StoredSet[],
  targetRepsLow: number,
  targetRepsHigh: number | undefined,
): RepBandTally {
  const repsHigh = targetRepsHigh ?? targetRepsLow;
  let hitHigh = 0;
  let inBand = 0;
  let missed = 0;
  for (const set of workingSets) {
    const band = classifyRepsAgainstBand(rowOrLoggedReps(set), targetRepsLow, repsHigh);
    if (band === 'over') hitHigh += 1;
    else if (band === 'in') inBand += 1;
    else missed += 1;
  }
  return {
    setsCompleted: workingSets.length,
    hitHigh,
    inBand,
    missed,
    majority: Math.floor(workingSets.length / 2) + 1,
    repsLow: targetRepsLow,
    repsHigh,
    bandLabel:
      targetRepsLow === repsHigh ? `${targetRepsLow} reps` : `${targetRepsLow}-${repsHigh} reps`,
    maxLossPct: Math.max(0, ...workingSets.map(setVelocityLossPct)),
    topLoadLbs: topLoadOf(workingSets),
    deviationPct: bandDeviationPct(workingSets, targetRepsLow, repsHigh),
    loggedStepLbs: loggedLoadStepLbs(workingSets),
  };
}

/** See {@link RepBandTally.deviationPct}. Empty input is zero deviation, not NaN. */
function bandDeviationPct(workingSets: StoredSet[], repsLow: number, repsHigh: number): number {
  if (workingSets.length === 0) return 0;
  const total = workingSets.reduce((sum, set) => {
    const count = rowOrLoggedReps(set);
    if (count > repsHigh) return sum + (count - repsHigh) / repsHigh;
    if (count < repsLow) return sum + (count - repsLow) / repsLow;
    return sum;
  }, 0);
  return (100 * total) / workingSets.length;
}

/**
 * `selectWorkingSets` already narrowed `workingSets` to the session's top
 * load (or left every weight undefined when none was recorded) — this just
 * reads that load back out for the B23 percent calculation.
 */
export function topLoadOf(workingSets: StoredSet[]): number | undefined {
  const loads = workingSets.map((set) => set.weightLbs).filter((w): w is number => w !== undefined);
  return loads.length > 0 ? Math.max(...loads) : undefined;
}

/**
 * B07's three gates. Sets are the last thing to move: they unlock only once
 * load/reps are already producing genuinely hard sets, and never for a
 * beginner, who progresses load and technique instead.
 */
function computeGates(
  workingSets: StoredSet[],
  tally: RepBandTally,
  context: ProgressionContext,
  technique: TechniqueGate,
  targetRir: number | undefined,
): ProgressionGates {
  const effort = judgedByStatedRir(workingSets)
    ? statedRirEffort(workingSets, targetRir)
    : effortGate(workingSets, tally.maxLossPct);
  return {
    technique,
    effort,
    // Technique comes first in B07's order, so an unstable read keeps sets
    // locked whatever the effort gate found. Reporting both "hold the load,
    // technique is unstable" and "consider +1 set" is advice that contradicts
    // itself.
    setsUnlocked:
      technique !== 'unstable' &&
      context.tier !== 'beginner' &&
      effort === 'hard' &&
      tally.hitHigh >= tally.majority,
  };
}

function effortGate(workingSets: StoredSet[], maxLossPct: number): EffortGate {
  if (!workingSets.some(setCarriesVelocity)) return 'unknown';
  if (maxLossPct >= PROGRESSION_VELOCITY_LOSS_HOLD_PCT) return 'hard';
  if (maxLossPct <= PROGRESSION_EASY_LOSS_PCT) return 'easy';
  return 'unknown';
}

type RoutedSuggestion = Pick<ProgressionSuggestion, 'delta' | 'repDelta' | 'reasoning' | 'basis'>;

/** The step down, or a hold when one unit is at its lightest setting already. */
function backOff({ step = PLAIN_STEP }: ProgressionContext): { delta: number; clause: string } {
  if (step.downLbs === 0) {
    return { delta: PROGRESSION_HOLD_LBS, clause: 'already at the lightest setting, so hold' };
  }
  return { delta: -step.downLbs, clause: `back off ${stepText(step.downLbs, step)}` };
}

function routeSuggestion(
  tally: RepBandTally,
  gates: ProgressionGates,
  context: ProgressionContext,
): RoutedSuggestion {
  const { hitHigh, missed, setsCompleted, majority, repsLow, bandLabel } = tally;
  if (hitHigh >= majority) return routeHitHigh(tally, gates, context);
  if (missed >= majority) {
    const { delta, clause } = backOff(context);
    return {
      delta,
      repDelta: 0,
      reasoning: `${missed}/${setsCompleted} sets missed ${repsLow} reps (target ${bandLabel}); ${clause}.`,
      basis: 'fixed',
    };
  }
  return {
    delta: PROGRESSION_HOLD_LBS,
    repDelta: 0,
    reasoning: `${tally.inBand}/${setsCompleted} sets landed in band (target ${bandLabel}); maintain load.`,
    basis: 'fixed',
  };
}

/**
 * The band was topped out. VMCP-02.25 holds first when the sets were already
 * near failure; otherwise B24 routes by range — load below the ceiling, reps
 * at or above it.
 */
function routeHitHigh(
  tally: RepBandTally,
  gates: ProgressionGates,
  context: ProgressionContext,
): RoutedSuggestion {
  const { hitHigh, setsCompleted, repsHigh, bandLabel, maxLossPct } = tally;
  const hit = `${hitHigh}/${setsCompleted} sets hit ${repsHigh}+ reps (target ${bandLabel})`;
  if (maxLossPct >= PROGRESSION_VELOCITY_LOSS_HOLD_PCT) {
    const unlock = gates.setsUnlocked ? SETS_UNLOCKED_CLAUSE : '';
    return {
      delta: PROGRESSION_HOLD_LBS,
      repDelta: 0,
      reasoning:
        `${hit}, but velocity dropped ${Math.round(maxLossPct)}% within a set ` +
        `(>= ${PROGRESSION_VELOCITY_LOSS_HOLD_PCT}% near-failure) — hold the load, don't add${unlock}.`,
      basis: 'fixed',
    };
  }
  if (gates.effort === 'hard') return statedRirHold(hit, gates);
  if (repsHigh < REP_RANGE_LOAD_CEILING) {
    if (tally.loggedStepLbs !== undefined) return loggedStepIncrement(hit, tally.loggedStepLbs);
    return loadIncrement(hit, tally.topLoadLbs, context);
  }
  return {
    delta: PROGRESSION_HOLD_LBS,
    repDelta: 1,
    reasoning: `${hit}; at ${REP_RANGE_LOAD_CEILING}+ reps the rep is the finer dial — hold the load and add 1 rep.`,
    basis: 'fixed',
  };
}

/**
 * Reached only on stated reps in reserve: the velocity gate's hard verdict holds above, so a
 * hard verdict here means a logged set stopped below its reps-in-reserve target (VW-1042).
 */
function statedRirHold(hit: string, gates: ProgressionGates): RoutedSuggestion {
  const unlock = gates.setsUnlocked ? SETS_UNLOCKED_CLAUSE : '';
  return {
    delta: PROGRESSION_HOLD_LBS,
    repDelta: 0,
    reasoning: `${hit}, but a set stopped below its reps-in-reserve target; hold the load${unlock}.`,
    basis: 'fixed',
  };
}

/** Logged sets go up by the smallest jump the equipment allows, never the cable step. */
function loggedStepIncrement(hit: string, stepLbs: number): RoutedSuggestion {
  return {
    delta: stepLbs,
    repDelta: 0,
    reasoning: `${hit}; add ${stepLbs} lb, the smallest jump the equipment allows.`,
    basis: 'fixed',
  };
}

/**
 * B23: percent-of-load when a percent is cited, else the fixed step. Reads
 * the percent from `context.incrementPercent`, falling back to the
 * production constant when the caller's context didn't set the field at all
 * (same `?? `-on-omission pattern as `context.technique` below). Falls back
 * to fixed when the exercise carries no recorded load (a Damper/Band/
 * Isokinetic set) — there is no `topLoadLbs` to take a percent of.
 */
function loadIncrement(
  hit: string,
  topLoadLbs: number | undefined,
  context: ProgressionContext,
): RoutedSuggestion {
  const percent = context.incrementPercent ?? PROGRESSION_INCREMENT_PERCENT;
  if (percent === null || topLoadLbs === undefined) {
    const step = context.step ?? PLAIN_STEP;
    return {
      delta: step.upLbs,
      repDelta: 0,
      reasoning: `${hit}; add ${stepText(step.upLbs, step)}.`,
      basis: 'fixed',
    };
  }
  const delta = computePercentIncrement(topLoadLbs, percent);
  return {
    delta,
    repDelta: 0,
    reasoning: `${hit}; add ${percent}% of ${topLoadLbs} lb = ${delta} lb.`,
    basis: 'percent',
  };
}

/**
 * The technique gate plus the words behind it. A hold the caller cannot
 * explain is the failure mode that makes a coach stop trusting the tool, so an
 * 'unstable' verdict always carries the reading that produced it.
 */
interface TechniqueReading {
  gate: TechniqueGate;
  /** The cited ROM finding behind an 'unstable' gate; null for every other verdict. */
  finding: string | null;
}

/**
 * A caller that states a technique verdict wins — it knows things the reps
 * don't. Otherwise read it off the sets themselves (VMCP-06.07 / B09).
 */
function resolveTechnique(workingSets: StoredSet[], context: ProgressionContext): TechniqueReading {
  if (context.technique !== undefined) return { gate: context.technique, finding: null };
  return techniqueFromRomIntegrity(workingSets);
}

/**
 * B09's technique input, read from the same `readRomIntegrity` entry point
 * `metrics.compute quality.rom` reads, over the working sets the progression
 * basis already selected. One implementation, so the gate and the readout
 * cannot disagree.
 *
 * ONLY WHAT THAT READOUT ALREADY CITES COUNTS. A set is unstable when its ROM
 * decay is `shrinking` or its rep-to-rep variance is `erratic` — the two
 * verdicts workout-analytics' own published schemes name as a problem. No
 * decay percentage or variance ceiling is restated here, and the middle
 * `variable` band is not promoted into a problem it was never cut to mean.
 *
 * WORST SET WINS, the same way the effort gate takes the worst velocity loss:
 * one set of shrinking reps is the signal, not the average of the session.
 *
 * A set whose verdicts are both null could not be judged — too few eligible
 * reps, or no measurable ROM. When no working set could be judged the gate is
 * 'unknown', which never blocks: this change lets the gate say "technique
 * degraded", never "technique unproven, therefore hold".
 */
function techniqueFromRomIntegrity(workingSets: StoredSet[]): TechniqueReading {
  const readings = workingSets.map(romFindingForSet);
  const unstable = readings.find((reading) => reading.finding !== null);
  if (unstable !== undefined) return { gate: 'unstable', finding: unstable.finding };
  if (readings.some((reading) => reading.judged)) return { gate: 'stable', finding: null };
  return { gate: 'unknown', finding: null };
}

/** One set's ROM integrity, reduced to "was it judged" and "what was wrong". */
function romFindingForSet(set: StoredSet): { judged: boolean; finding: string | null } {
  const rom = readRomIntegrity(normalisePositionsToMetres(normaliseVelocityToMps(set)).reps);
  const judged = rom.decay.verdict !== null || rom.variance.verdict !== null;
  if (rom.decay.verdict === 'shrinking') {
    return {
      judged,
      finding: `range of motion shrank across the set's own reps (${rom.decay.citation})`,
    };
  }
  if (rom.variance.verdict === 'erratic') {
    return {
      judged,
      finding: `rep-to-rep range of motion was erratic (${rom.variance.citation})`,
    };
  }
  return { judged, finding: null };
}

/** B07 gate 1: nothing moves while technique is unstable. */
function enforceTechniqueGate(
  routed: RoutedSuggestion,
  technique: TechniqueReading,
): RoutedSuggestion {
  if (technique.gate !== 'unstable') return routed;
  if (routed.delta <= 0 && routed.repDelta <= 0) return routed;
  const because = technique.finding === null ? '' : `: ${technique.finding}`;
  return {
    delta: Math.min(routed.delta, PROGRESSION_HOLD_LBS),
    repDelta: 0,
    reasoning:
      `${routed.reasoning} Technique is unstable${because} — ` +
      'hold load and reps until it stabilises.',
    basis: 'fixed',
  };
}
