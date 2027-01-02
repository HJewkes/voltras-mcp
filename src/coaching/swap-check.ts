// What a lift's own top-load trend argues for when a plan edit swaps it out (VW-622). Store-free:
// `src/tools/plan-swap-check.ts` reads the trend and says when the check runs, and why it never
// claims more than the trend.

import { FLATLINE_FRACTION_OF_RATE } from '@voltras/workout-analytics';

import {
  EXERCISE_SWAP_REFRAME,
  EXERCISE_SWAP_SETTLING_SESSIONS,
} from '../analytics/comparability.js';
import { plateauReferenceStepLbs, WA_DEFAULT_PLATEAU_MIN_DAYS } from '../analytics/stall-step.js';
import type { HistoryTrendResult } from '../tools/metrics-tools.js';

/**
 * The shortest window the trend is read over before it says anything: the flatline rule's own
 * minimum run, so this gate never calls a trend the stall rule would refuse to judge.
 */
export const SWAP_TREND_MIN_DAYS = WA_DEFAULT_PLATEAU_MIN_DAYS;

export type SwapTrend = 'progressing' | 'flat' | 'declining' | 'too_little_history';

export interface SwapCheck {
  outgoingExerciseId: string;
  incomingExerciseId: string;
  trend: SwapTrend;
  /** `swap_supported` on a flat or declining lift, `finish_block` on a progressing one. */
  advice: 'finish_block' | 'swap_supported' | 'no_trend_to_judge';
  /** The fitted top-load slope; `null` with too little history. */
  slopeLbsPerWeek: number | null;
  windowDays: number | null;
  text: string;
  rpIds: string[];
}

export interface SwapEdit {
  outgoingExerciseId: string;
  incomingExerciseId: string;
}

const RP_STALENESS = 'rp:rp-s7-sfr-staleness-exercise-swap-trigger';
const RP_BOREDOM = 'rp:rp-s2-physiological-vs-psychological-staleness';
const RP_NOVELTY = 'rp:rp-s7-novelty-effect-inflates-sfr-temporarily';

/** The check a trend read argues for; pure so each verdict is pinned without a store. */
export function swapCheckOf(edit: SwapEdit, found: HistoryTrendResult | null): SwapCheck {
  const fit = found?.trend ?? null;
  if (found === null || fit === null || fit.windowDays < SWAP_TREND_MIN_DAYS) {
    return tooLittleHistory(edit);
  }
  const slopeLbsPerWeek = round1(fit.slope * 7);
  const trend = classify(found, slopeLbsPerWeek);
  const base = { ...edit, trend, slopeLbsPerWeek, windowDays: fit.windowDays };
  if (trend === 'progressing') {
    return { ...base, advice: 'finish_block', text: progressingText(base), rpIds: [RP_BOREDOM] };
  }
  return {
    ...base,
    advice: 'swap_supported',
    text: supportedText(base, found),
    rpIds: [RP_STALENESS, RP_NOVELTY],
  };
}

/**
 * A flatline is the stall rule's own verdict. Without one, the slope is judged against the same
 * line that rule draws (a share of the expected weekly step), so the two never disagree on flat.
 */
function classify(found: HistoryTrendResult, slopeLbsPerWeek: number): SwapTrend {
  const flatline = found.plateau?.flatline ?? null;
  if (flatline !== null) return flatline.slopeLbsPerWeek < 0 ? 'declining' : 'flat';
  const latest = found.series.at(-1)?.value ?? 0;
  const flatBelow = plateauReferenceStepLbs(latest) * FLATLINE_FRACTION_OF_RATE;
  if (slopeLbsPerWeek <= -flatBelow) return 'declining';
  return slopeLbsPerWeek < flatBelow ? 'flat' : 'progressing';
}

type CheckBase = Pick<
  SwapCheck,
  'outgoingExerciseId' | 'incomingExerciseId' | 'trend' | 'slopeLbsPerWeek' | 'windowDays'
>;

function progressingText(base: CheckBase): string {
  return (
    `${base.outgoingExerciseId} is still progressing: its top load is rising about ` +
    `${base.slopeLbsPerWeek} lb a week over the last ${base.windowDays} days. Finish the block on ` +
    'it and make the swap at the next block. Boredom is not grounds for a swap mid-block; only ' +
    `a lift that has stopped responding is (${RP_BOREDOM}). This reads only the trend: a swap ` +
    'for joint pain is a different call, so ask the lifter which it is.'
  );
}

function supportedText(base: CheckBase, found: HistoryTrendResult): string {
  const flatline = found.plateau?.flatline ?? null;
  const evidence =
    flatline === null
      ? `its top load is moving about ${base.slopeLbsPerWeek} lb a week over the last ${base.windowDays} days`
      : flatline.reasoning;
  return (
    `${base.outgoingExerciseId} is ${base.trend === 'declining' ? 'declining' : 'flat'}: ` +
    `${evidence}. The swap to ${base.incomingExerciseId} is supported (${RP_STALENESS}). ` +
    noveltyWindowText(base.incomingExerciseId)
  );
}

function tooLittleHistory(edit: SwapEdit): SwapCheck {
  return {
    ...edit,
    trend: 'too_little_history',
    advice: 'no_trend_to_judge',
    slopeLbsPerWeek: null,
    windowDays: null,
    text:
      `${edit.outgoingExerciseId} has too little recent history to read a trend from (under ` +
      `${SWAP_TREND_MIN_DAYS} days of working sets), so the trend neither supports nor argues ` +
      'against the swap. If the reason is boredom rather than pain, finishing the block on it ' +
      `is the default (${RP_BOREDOM}).`,
    rpIds: [RP_BOREDOM],
  };
}

/**
 * The novelty window, named without a length: {@link EXERCISE_SWAP_SETTLING_SESSIONS} is
 * `null` because no source gives one, and the sentence follows it.
 */
function noveltyWindowText(incomingExerciseId: string): string {
  const length =
    EXERCISE_SWAP_SETTLING_SESSIONS === null
      ? 'for an unsourced number of sessions'
      : `for about ${EXERCISE_SWAP_SETTLING_SESSIONS} sessions`;
  return (
    `Expect ${incomingExerciseId}'s first sessions to read better than they are, ${length}, ` +
    `because a new movement responds to novelty (${RP_NOVELTY}); and ${EXERCISE_SWAP_REFRAME}.`
  );
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
