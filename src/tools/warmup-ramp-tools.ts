// `plan.warmup_ramp` — the RP warm-up ramp, generated instead of invented
// (VMCP-06.08 / B25).
//
// The pt-session skill made up a warm-up every session, and the 2026-09-07
// dogfood found those improvised rungs polluting baselines (VW-168). The ramp
// itself is not a judgement call: 12 reps at roughly 30RM, 8 at roughly 20RM,
// 4 at roughly 10RM before the FIRST exercise for a muscle group, then a
// single brief feel set for later exercises on a muscle that is already warm.
// That shape is the one number the RP corpus verifies TIER-INVARIANT, and
// `coaching.explain live.warmup_protocol` carries the same prose.
//
// A READ, and only a read. It returns rows; the agent starts each one with
// `set.start { setPurpose: 'warmup' }` and may skip or shorten the ramp on the
// lifter's say-so (backlog Addendum 4 decision 2: advisory, never blocking).
//
// OUT OF SCOPE, deliberately: per-user/per-exercise deviation learning. Warm-up
// SET COUNT is individual (2 to 5 sets), but learning an individual's count
// waits on B56 baselines reaching PROVISIONAL for the exercise. v1 ships the
// population ramp, widened or narrowed only by the tier signal.

import { UserFacingError } from '../errors.js';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { estimateE1RMFromReps } from '@voltras/workout-analytics';

import type { PlannedLoad } from '../plan/planned-load-read.js';
import { PlanWarmupRampInput, type WarmupRampInput } from '../schemas/plan.js';
import type { ServerState } from '../state/server-state.js';
import { PRIMARY_SLOT } from '../state/server-state.js';
import { setPurposeOf } from '../store/set-purpose.js';
import type { StoredSet } from '../store/types.js';
import { todayLocal } from '../analytics/training-days.js';
import {
  FEELER_RUNG_REPS,
  feelerRamp,
  feelerStart,
  type Feeler,
  type LoadLadder,
} from '../analytics/feeler-ramp.js';
import { getTierSignal, type Tier } from './tier-signal.js';
import { wrapHandler } from './helpers.js';
import { readLoadUnknown, type LoadUnknown } from './warmup-load-unknown.js';
import { UNIT_LADDER } from '../analytics/bar-target.js';
import {
  barRungSettings,
  onBarLbs,
  warmupBarFor,
  warmupBarNote,
  weighedMassLbs,
  type WarmupBar,
} from './warmup-bar.js';
import { resolveWorkingLoad } from './warmup-working-load.js';

const CABLE_LADDER: LoadLadder = { stepLbs: UNIT_LADDER.stepLbs, minLbs: UNIT_LADDER.minLbs };

/**
 * What rep-max the working load is treated as, to anchor the ramp's e1RM.
 *
 * The caller gives a load, not the reps they will get on it, so an assumption
 * is unavoidable. Reading it as the HEAVIEST plausible reading — a 5RM at the
 * top of a 5-10 hypertrophy band — puts the ramp on the light side, which is
 * the safe direction to be wrong about a warm-up. Replaced by the real
 * per-exercise number once B56 baselines reach PROVISIONAL.
 */
const WORKING_LOAD_ASSUMED_RM = 5;

export interface WarmupRampRow {
  order: number;
  reps: number;
  weightLbs: number;
  setPurpose: 'warmup';
  focus: string;
  /** Rest before this row; set only on a ramp built from a feeler. */
  restSecBefore?: number;
  /** On a weighed shared bar (VW-1112): about what the lifter moves, both cables and the bar. */
  onBarLbs?: number;
}

/** The set the feeler ramp climbs to, and where its load comes from. */
export interface WarmupTopSet {
  reps: number;
  weightLbs: number;
  restSecBefore: number;
  source: string;
  onBarLbs?: number;
}

/**
 * `load_unknown`: no rows, because nobody has said what one unit is set to; `reason` is what to
 * ask. `template`: built from the working load. `needs_feeler`: the one row is the feeler to run
 * first. `feeler`: rungs scaled from the feeler, climbing to `topSet`.
 */
export type WarmupBasis = 'template' | 'feeler' | 'needs_feeler' | 'load_unknown';

export interface WarmupRamp {
  rows: WarmupRampRow[];
  feelSetOnly: boolean;
  basis: WarmupBasis;
  reason: string;
  topSet?: WarmupTopSet;
  /** On a shared bar (VW-1112): how the rungs relate to the load on the bar. */
  barNote?: string;
  /** With `plannedExerciseId`: the row's reading, to say both numbers before a set. */
  plannedLoad?: PlannedLoad;
}

/** The input once the load is one unit's setting. */
type RampInput = Pick<WarmupRampInput, 'exerciseId' | 'slot' | 'feeler'> & {
  workingWeightLbs: number;
};

class ToolError extends UserFacingError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ToolError';
  }
}

interface PlaceholderTools {
  get(name: string): RegisteredTool | undefined;
}

export const PLAN_WARMUP_RAMP_DESCRIPTION =
  'Propose a warm-up ramp for one exercise at one working load. READ-ONLY: it returns rows, ' +
  'writes nothing, and never starts a set — you start each row yourself with ' +
  '`set.start { setPurpose: "warmup" }`, and you may skip or shorten the ramp if the lifter ' +
  "says they are already warm. The ramp is RP's: 12 reps at roughly 30RM, 8 at roughly 20RM, " +
  '4 at roughly 10RM before the FIRST exercise for a muscle group, then a single 3-6 rep feel ' +
  'set at the working load for later exercises on a muscle that is already warm (call ' +
  '`coaching.explain { topic: "live.warmup_protocol" }` for the sourced prose). Each row ' +
  'carries its OWN coaching focus — cadence, then position, then bracing and eccentric ' +
  'control — rather than generic "warming up" copy. Loads are derived from ' +
  '`workingWeightLbs` via the e1RM helpers, rounded DOWN to the device load step and never ' +
  'above the working load. THE LOADS ARE A POPULATION ESTIMATE, NOT PERSONALISED: you give a ' +
  'load but not the reps the lifter gets on it, so the ramp assumes the working load is about ' +
  "a 5RM and derives the 30/20/10RM rungs from that — roughly 58/70/88% of the day's working " +
  'load. That reads deliberately light, which is the safe direction for a warm-up; if the ' +
  'lifter says a rung felt too easy or too heavy, believe them over these numbers. ' +
  '`feelSetOnly: true` means the muscle was already warmed by an ' +
  'earlier exercise in the active session, and `reason` says which. The experience tier ' +
  'changes only the set COUNT (a beginner gets one extra practice rung, an advanced lifter ' +
  'drops the 12-rep rung); the percentages are tier-invariant. NOTE the tier signal cannot ' +
  "report `advanced` yet — its derived ceiling stops at `intermediate` — so today you'll see " +
  'the 3-rung or 4-rung shape only. Per-lifter, per-exercise ' +
  'deviations are NOT modelled yet — that needs the exercise baseline at PROVISIONAL — so ' +
  'treat the count as a population starting point and adjust on what the lifter tells you. ' +
  'RUN THE LAST RUNG (VW-269): the heaviest rung — ~88% of the working load — is what ' +
  '`metrics.compute` `session.readiness` reads its probe velocity from by default, because a ' +
  "lighter rung's velocity does not discriminate fatigue as well. Skipping straight to the " +
  'working load after a lighter rung leaves that pipeline falling back to whatever set it can ' +
  'find, which degrades the reading rather than improving it. ' +
  'RETURNING OR NEW TO THE LIFT (VW-1056): in a return window, or with no logged working ' +
  'load for the lift, `workingWeightLbs` is only a cap. Without `feeler` you get ' +
  '`basis: "needs_feeler"` and one light 5-rep feeler row whose load source `reason` names ' +
  '(never the template load); run it, ask reps left, and call again with `feeler` ' +
  '{weightLbs, reps, rir}. With it, `basis: "feeler"`: 5-rep rungs with `restSecBefore`, then ' +
  "`topSet` at what the feeler supports at the window's reps-in-reserve floor, 180 s rest " +
  'before it. Stop climbing at 3-4 in reserve or when rep 1 slows. Otherwise the loads are ' +
  'unchanged and `feeler` is ignored. ' +
  'LOAD (VW-1176): pass `plannedExerciseId` and the server works out one unit setting from the ' +
  'plan row; `plannedLoad` gives both numbers. Or pass `workingWeightLbs`, one unit setting; on a ' +
  'shared bar add `workingWeightIs` (`each_unit` or `bar_total`) or it is refused. ' +
  '`basis: "load_unknown"` has no rows: ask what `reason` says and set nothing. ' +
  'SHARED BAR (VW-1112): row loads are unit settings. On a weighed bar each rung of ' +
  'the full ramp is a share of the load on the bar and each unit is set to (rung - bar) / 2, ' +
  'rounded down, never under 5 or over 200 lb and never above the cable-only rung; rows carry ' +
  '`onBarLbs`. With the bar weight not measured the rungs are the cable ones. `barNote` says ' +
  'which. Say the unit setting first, the total only with "on the bar".';

export function registerWarmupRampTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  const tool = placeholders.get('plan.warmup_ramp');
  if (tool === undefined) {
    throw new Error('tool placeholder not registered: plan.warmup_ramp');
  }
  tool.update({
    paramsSchema: PlanWarmupRampInput.shape,
    callback: wrapHandler(PlanWarmupRampInput, (input: WarmupRampInput) =>
      buildWarmupRamp(state, input),
    ) as never,
    description: PLAN_WARMUP_RAMP_DESCRIPTION,
  } as never);
}

/**
 * Invert the Epley estimate the analytics package applies forward.
 *
 * `estimateE1RMFromReps` is `e1RM = load * (1 + reps / 30)` and the package
 * publishes no inverse, so this is that one line solved for `load`. The
 * round-trip is covered by a table test against the forward helper — the two
 * must never drift into two different formulas.
 */
export function loadForReps(e1rm: number, reps: number): number {
  return e1rm / (1 + reps / 30);
}

/** The RM anchor and coaching focus of each rung, heaviest last. */
const RAMP_RUNGS: ReadonlyArray<{ reps: number; anchorRm: number; focus: string }> = [
  {
    reps: 12,
    anchorRm: 30,
    focus: 'Establish cadence: deliberate pauses, the tempo you intend to hold all session.',
  },
  {
    reps: 8,
    anchorRm: 20,
    focus: 'Find your position over the target muscle and micro-adjust it.',
  },
  {
    reps: 4,
    anchorRm: 10,
    focus: 'Brace, and control the eccentric — the last rung before the working load.',
  },
];

/** The beginner's extra rung: the same load again, practising the pattern. */
const BEGINNER_PRACTICE_RUNG = {
  reps: 8,
  anchorRm: 20,
  focus: 'Repeat the same load — practise the groove. No new information, just reps.',
} as const;

const FEEL_SET_REPS = 5;

const FEEL_SET_FOCUS =
  'One brief feel set at the working load — the muscle is already warm; confirm the groove.';

/**
 * Which rungs this tier performs. The RAMP is tier-invariant; only how many
 * times the lifter climbs it is not (audit §2a). A beginner gets one extra
 * practice rung at an existing load, an advanced lifter skips the lightest.
 */
function rungsForTier(
  tier: Tier,
): ReadonlyArray<{ reps: number; anchorRm: number; focus: string }> {
  if (tier === 'advanced') return RAMP_RUNGS.slice(1);
  if (tier === 'beginner') {
    return [RAMP_RUNGS[0]!, BEGINNER_PRACTICE_RUNG, RAMP_RUNGS[1]!, RAMP_RUNGS[2]!];
  }
  return RAMP_RUNGS;
}

/**
 * Round a computed rung load onto the device's ladder.
 *
 * DOWN, never up: a warm-up rung that lands above its target is a warm-up
 * doing working-set damage. Clamped below the working load for the same
 * reason, and up to the device's minimum settable weight.
 */
function toDeviceLoad(raw: number, workingWeightLbs: number): number {
  const ceiling = workingWeightLbs - UNIT_LADDER.stepLbs;
  const stepped = Math.floor(raw / UNIT_LADDER.stepLbs) * UNIT_LADDER.stepLbs;
  return Math.max(UNIT_LADDER.minLbs, Math.min(stepped, ceiling));
}

/**
 * The rungs themselves, for one load and one tier.
 *
 * Exported because `getTierSignal` currently clamps its ceiling at
 * `'intermediate'` (tier-signal.ts — the MVP has no advanced derivation), so
 * the advanced shape is only reachable directly until that lands.
 */
export function rampRows(workingWeightLbs: number, tier: Tier): WarmupRampRow[] {
  const e1rm = estimateE1RMFromReps(workingWeightLbs, WORKING_LOAD_ASSUMED_RM).e1RM;
  return rungsForTier(tier).map((rung, index) => ({
    order: index + 1,
    reps: rung.reps,
    weightLbs: toDeviceLoad(loadForReps(e1rm, rung.anchorRm), workingWeightLbs),
    setPurpose: 'warmup' as const,
    focus: rung.focus,
  }));
}

/**
 * The rungs on a bar two units share (VW-1112). With a weighed bar each rung is a share of the
 * load on the bar, converted to a unit setting and never above the cable-only rung; with the
 * bar weight unknown, the cable rungs unchanged.
 */
export function barRampRows(workingWeightLbs: number, tier: Tier, bar: WarmupBar): WarmupRampRow[] {
  const cable = rampRows(workingWeightLbs, tier);
  if (bar.rig === undefined || weighedMassLbs(bar) === undefined) return cable;
  const e1rm = estimateE1RMFromReps(workingWeightLbs, WORKING_LOAD_ASSUMED_RM).e1RM;
  const settings = barRungSettings({
    workingWeightLbs,
    shares: rungsForTier(tier).map((rung) => loadForReps(e1rm, rung.anchorRm) / workingWeightLbs),
    cableRungsLbs: cable.map((row) => row.weightLbs),
    rig: bar.rig,
    ladder: UNIT_LADDER,
  });
  return cable.map((row, index) => ({ ...row, weightLbs: settings[index]! }));
}

/** A ramp with what a shared bar adds: the note, and the load on a weighed bar per row. */
function withBar(ramp: WarmupRamp, bar: WarmupBar | undefined): WarmupRamp {
  if (bar === undefined) return ramp;
  const mass = weighedMassLbs(bar);
  const onBar = <T extends { weightLbs: number }>(row: T): T =>
    mass === undefined ? row : { ...row, onBarLbs: onBarLbs(row.weightLbs, mass) };
  const rebuilt = ramp.basis === 'template' && !ramp.feelSetOnly;
  return {
    ...ramp,
    rows: ramp.rows.map(onBar),
    ...(ramp.topSet !== undefined ? { topSet: onBar(ramp.topSet) } : {}),
    barNote: warmupBarNote(bar, rebuilt ? 'shares' : 'settings'),
  };
}

function feelSetRows(workingWeightLbs: number): WarmupRampRow[] {
  return [
    {
      order: 1,
      reps: FEEL_SET_REPS,
      weightLbs: workingWeightLbs,
      setPurpose: 'warmup' as const,
      focus: FEEL_SET_FOCUS,
    },
  ];
}

/** The whole tool, minus the MCP envelope. */
export async function buildWarmupRamp(
  state: ServerState,
  input: WarmupRampInput,
): Promise<WarmupRamp> {
  const exercise = state.exercises.getById(input.exerciseId);
  if (exercise === undefined) {
    throw new ToolError('NOT_FOUND', `No exercise with id "${input.exerciseId}" exists.`);
  }
  const load = await resolveWorkingLoad(state, input);
  const read = load.plannedLoad === undefined ? {} : { plannedLoad: load.plannedLoad };
  if (load.kind === 'ask') {
    return { rows: [], feelSetOnly: false, basis: 'load_unknown', reason: load.ask, ...read };
  }
  const bar = await warmupBarFor(state, input.exerciseId);
  const perUnit = { ...input, workingWeightLbs: load.perUnitLbs };
  return { ...withBar(await buildRamp(state, perUnit, exercise, bar), bar), ...read };
}

/** The ramp for a known exercise; on a shared bar the full ramp's rungs follow the bar load. */
async function buildRamp(
  state: ServerState,
  input: RampInput,
  exercise: { muscleGroups: string[] },
  bar: WarmupBar | undefined,
): Promise<WarmupRamp> {
  const nowIso = new Date().toISOString();
  const unknown = await readLoadUnknown(state.store, input.exerciseId, todayLocal(), nowIso);
  if (unknown !== null) {
    return input.feeler === undefined
      ? askForFeeler(unknown)
      : rampFromFeeler(unknown, input.feeler, input.workingWeightLbs);
  }
  const warmedBy = await findWarmingExercise(state, input.slot, exercise.muscleGroups);
  if (warmedBy !== null) {
    return {
      rows: feelSetRows(input.workingWeightLbs),
      feelSetOnly: true,
      basis: 'template',
      reason: `${warmedBy} already warmed ${exercise.muscleGroups.join('/')} this session, so one 3-6 rep feel set at the working load is enough.`,
    };
  }
  const { tier } = await getTierSignal(state);
  const rows =
    bar === undefined
      ? rampRows(input.workingWeightLbs, tier)
      : barRampRows(input.workingWeightLbs, tier, bar);
  return {
    rows,
    feelSetOnly: false,
    basis: 'template',
    reason: `First exercise for ${exercise.muscleGroups.join('/')} this session — full ramp, ${rows.length} rungs at the ${tier} set count.`,
  };
}

const FEELER_FOCUS =
  'Feeler: a light test set. Afterwards ask how many more reps were left, and pass that back.';

const FEELER_RUNG_FOCUS =
  'Ask for reps in reserve after the set. Stop climbing at 3 to 4 in reserve, or if rep 1 slows.';

const RESCALE_SENTENCE =
  'To climb further, call again with the heaviest set done as `feeler`; never go past `topSet`.';

/** No feeler yet: the one row is the feeler, at a load the plan allows, with its source named. */
function askForFeeler(unknown: LoadUnknown): WarmupRamp {
  const start = feelerStart(unknown.windowLoad, CABLE_LADDER);
  const row: WarmupRampRow = {
    order: 1,
    reps: FEELER_RUNG_REPS.value,
    weightLbs: start.weightLbs,
    setPurpose: 'warmup',
    focus: FEELER_FOCUS,
  };
  return {
    rows: [row],
    feelSetOnly: false,
    basis: 'needs_feeler',
    reason:
      `${unknown.sentence} Run this feeler first: ${start.weightLbs} lb, from ${start.source}. ` +
      'Then call again with `feeler` {weightLbs, reps, rir}.',
  };
}

/** Rungs from the feeler the lifter just did, up to the load it supports today. */
function rampFromFeeler(
  unknown: LoadUnknown,
  feeler: Feeler,
  workingWeightLbs: number,
): WarmupRamp {
  const ramp = feelerRamp({
    feeler,
    topSetRir: unknown.topSetRir,
    capLbs: workingWeightLbs,
    ladder: CABLE_LADDER,
  });
  const rows = ramp.rungs.map((rung, index) => ({
    order: index + 1,
    ...rung,
    setPurpose: 'warmup' as const,
    focus: FEELER_RUNG_FOCUS,
  }));
  const source =
    `scaled from the feeler of ${feeler.weightLbs} lb x ${feeler.reps} with ${feeler.rir} in ` +
    `reserve, to leave ${unknown.topSetRir} in reserve, and no higher than the planned load`;
  return {
    rows,
    feelSetOnly: false,
    basis: 'feeler',
    topSet: { ...ramp.topSet, source },
    reason: `${unknown.sentence} ${rows.length} rungs, then the top set at ${ramp.topSet.weightLbs} lb. ${RESCALE_SENTENCE}`,
  };
}

/**
 * The display name of an exercise that already warmed one of `muscleGroups`
 * in the active session, or `null` when the muscle is cold.
 *
 * "Warmed" means a COMPLETED WORKING set: a warm-up rung does not warm the
 * next exercise (it is the ramp we are deciding about), a probe is one heavy
 * effort rather than a warm-up, and a set still in progress has not happened
 * yet.
 */
async function findWarmingExercise(
  state: ServerState,
  slotId: string | undefined,
  muscleGroups: string[],
): Promise<string | null> {
  const sessionId = activeSessionId(state, slotId);
  if (sessionId === null) return null;
  const wanted = new Set(muscleGroups);
  for (const set of await state.store.getSetsForSession(sessionId)) {
    if (!isCompletedWorkingSet(set) || set.exerciseId === undefined) continue;
    const prior = state.exercises.getById(set.exerciseId);
    if (prior?.muscleGroups.some((group) => wanted.has(group)) === true) return prior.name;
  }
  return null;
}

function isCompletedWorkingSet(set: StoredSet): boolean {
  return set.endedAt !== undefined && set.reps.length > 0 && setPurposeOf(set) === 'working';
}

/**
 * The session the "already warm" check reads. A named `slot` is answered by
 * that slot alone; without one, any slot holding a session counts — a lifter
 * working one exercise bilaterally has two slots and one warm muscle.
 */
function activeSessionId(state: ServerState, slotId: string | undefined): string | null {
  if (slotId !== undefined) {
    return state.slots.get(slotId)?.live.session?.sessionId ?? null;
  }
  const primary = state.slots.get(PRIMARY_SLOT)?.live.session?.sessionId;
  if (primary !== undefined) return primary;
  for (const slot of state.slots.values()) {
    const sessionId = slot.live.session?.sessionId;
    if (sessionId !== undefined) return sessionId;
  }
  return null;
}
