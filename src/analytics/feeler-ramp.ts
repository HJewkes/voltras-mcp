// The warm-up ramp for a lifter whose load is unknown today (VW-1056): one rule for the cable
// ramp and the free-weight ladder.
//
// A returning lifter, or one with no history for the lift, has no load to build a ramp from: a
// template load is a plan, not a measurement, and a ramp built from one can make the first rung
// the hardest set of the day. So the ramp starts from a light test set the lifter has just done
// (the "feeler") and the reps in reserve they report for it. The feeler's estimated max sets the
// heaviest load today's reps-in-reserve floor allows, and the rungs climb from the feeler to it.
// Every rung is short (5 reps) and carries the rest before it; the top set gets the longest.
//
// Pure: the caller passes the feeler, the reps-in-reserve floor, any cap, and its own load
// ladder (the cable's 1 lb step, or a bar's smallest plate pair and empty-bar weight).

import type { SourcedValue } from '../coach-copy/fragments.js';

/** The loads a unit or a bar can actually be set to. */
export interface LoadLadder {
  readonly stepLbs: number;
  readonly minLbs: number;
}

/** A light test set just done, and how many more reps the lifter says were left. */
export interface Feeler {
  readonly weightLbs: number;
  readonly reps: number;
  readonly rir: number;
}

export interface FeelerRampInput {
  readonly feeler: Feeler;
  /** The fewest reps in reserve the top set may leave. */
  readonly topSetRir: number;
  /** A load no rung or top set may pass, such as the planned working load. */
  readonly capLbs?: number;
  readonly ladder: LoadLadder;
}

export interface FeelerRung {
  readonly reps: number;
  readonly weightLbs: number;
  readonly restSecBefore: number;
}

export interface FeelerRamp {
  /** Warm-up rungs strictly between the feeler and the top set, lightest first. */
  readonly rungs: readonly FeelerRung[];
  readonly topSet: FeelerRung;
}

const PROTOCOL_SOURCE =
  'Engineering default from the first-session load-finding protocol (VW-1056): short rungs so ' +
  'no warm-up is the hardest set, and a rest long enough that the top set starts fresh.';

/** Reps on every rung and on the top set; a ramp rung never asks for more than 6. */
export const FEELER_RUNG_REPS: SourcedValue<number> = {
  value: 5,
  sourceKind: 'engineering-default',
  sourceRef: PROTOCOL_SOURCE,
};

/** Rest before each warm-up rung, and before the top set. */
export const FEELER_RESTS_SEC: SourcedValue<{ readonly rung: number; readonly topSet: number }> = {
  value: { rung: 120, topSet: 180 },
  sourceKind: 'engineering-default',
  sourceRef: PROTOCOL_SOURCE,
};

/** Reps in reserve the top set leaves when no return window sets a floor (stop at 3 to 4). */
export const FEELER_DEFAULT_TOP_SET_RIR: SourcedValue<number> = {
  value: 3,
  sourceKind: 'engineering-default',
  sourceRef: PROTOCOL_SOURCE,
};

/** The most warm-up rungs between the feeler and the top set. */
const MAX_RUNGS = 2;

/** Epley, with the reps in reserve counted as reps the lifter could have done. */
function estimatedMax({ weightLbs, reps, rir }: Feeler): number {
  return weightLbs * (1 + (reps + rir) / 30);
}

/** Down onto the ladder, never under its lightest setting. */
export function toLadder(rawLbs: number, ladder: LoadLadder): number {
  const stepped = Math.floor(rawLbs / ladder.stepLbs) * ladder.stepLbs;
  return Math.max(ladder.minLbs, stepped);
}

/**
 * The heaviest load the feeler supports for `FEELER_RUNG_REPS` reps leaving `topSetRir` in
 * reserve, capped and put on the ladder. It can sit at or under the feeler: a hard feeler is
 * an honest answer, and the ramp then has no rungs.
 */
export function feelerScaledTopLoad(input: FeelerRampInput): number {
  const reps = FEELER_RUNG_REPS.value;
  const raw = estimatedMax(input.feeler) / (1 + (reps + input.topSetRir) / 30);
  return toLadder(Math.min(raw, input.capLbs ?? raw), input.ladder);
}

function rungLoads(feelerLbs: number, topLbs: number, ladder: LoadLadder): number[] {
  const loads = new Set<number>();
  for (let index = 1; index <= MAX_RUNGS; index += 1) {
    const load = toLadder(feelerLbs + ((topLbs - feelerLbs) * index) / (MAX_RUNGS + 1), ladder);
    if (load > feelerLbs && load < topLbs) loads.add(load);
  }
  return [...loads];
}

/** The rungs from the feeler up to the feeler-scaled top set, each with its rest. */
export function feelerRamp(input: FeelerRampInput): FeelerRamp {
  const reps = FEELER_RUNG_REPS.value;
  const rests = FEELER_RESTS_SEC.value;
  const topLbs = feelerScaledTopLoad(input);
  const rungs = rungLoads(input.feeler.weightLbs, topLbs, input.ladder).map((weightLbs) => ({
    reps,
    weightLbs,
    restSecBefore: rests.rung,
  }));
  return { rungs, topSet: { reps, weightLbs: topLbs, restSecBefore: rests.topSet } };
}

/** Where a feeler starts, and the plain-words source of the number. */
export interface FeelerStart {
  readonly weightLbs: number;
  readonly source: string;
}

/** Half the window load: a feeler is a test, lighter than the first working set back. */
const FEELER_SHARE_OF_WINDOW_LOAD = 0.5;

/**
 * A conservative feeler load. Only a return window's own scaled load may seed it (halved, so
 * the test sits under the first working set back); with none, the ladder's lightest setting.
 * Never a template load.
 */
export function feelerStart(
  windowLoad: { readonly loadLbs: number; readonly source: string } | null,
  ladder: LoadLadder,
): FeelerStart {
  if (windowLoad === null) {
    return { weightLbs: ladder.minLbs, source: 'the lightest load that can be set' };
  }
  return {
    weightLbs: toLadder(windowLoad.loadLbs * FEELER_SHARE_OF_WINDOW_LOAD, ladder),
    source: `half the return-window load of ${windowLoad.loadLbs} lb (${windowLoad.source})`,
  };
}
