/**
 * User-facing copy for the live stages, kept as pure functions.
 *
 * Separate from the `.tsx` for the same reason as `diverging-stage-model.ts`: those
 * files import `react-native`, which the node-side vitest run cannot parse, so
 * anything defined in them is untestable. Copy that formats real numbers belongs on
 * the testable side — both defects fixed here shipped to the wall precisely because
 * nothing could assert on an inline template literal. The wording and its source live in
 * `coach-copy/dashboard.ts`.
 */
import type { FatigueVerdict } from '@voltras/workout-analytics';

import { LIVE_FRAGMENTS as LINES, REST_LINES } from '../../../coach-copy/dashboard.js';
import type { ReportedRir } from '../../../schemas/set.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { localDate } from '../../../analytics/training-days.js';

/**
 * The exertion message shown beside the verdict.
 *
 * Two defects the old inline template carried, both visible on the wall:
 *   - it interpolated the RAW ratio, so the alert read `VL23.958333333333336`;
 *   - a null loss (fewer than 2 reps — no loss to measure yet) rendered the literal
 *     string `VLnull`.
 *
 * One definition, because the single and the diverging dual stage show the SAME
 * message — one athlete, one verdict — and two copies of a format string is how one
 * of them ends up stale.
 */
export function exertionMessage(velocityLossPct: number | null, stopPct: number): string {
  if (velocityLossPct === null) return LINES.exertionWarmingUp.text;
  // Loss only: a reps-left claim read off velocity loss is the conversion VW-302 forbids (VW-485).
  return fillSlots(LINES.exertionReading.text, {
    lossPct: String(Math.round(velocityLossPct)),
    stopPct: String(Math.round(stopPct)),
  });
}

/** What the phone's fatigue line reads: one set's verdict, its loss and its settled reps' range. */
export interface FatigueLineInput {
  verdict: FatigueVerdict | null;
  lossPct: number | null;
  /** Per-rep range, metres. Mid-set, settled reps only: a rep in progress is always short. */
  romM: readonly number[];
  /** Under this a rep is short; null before the set has a standard to judge by. */
  shortThresholdM: number | null;
}

/** `rom` comes from the last rep alone and warns earlier than the threshold a short rep misses. */
function rangePhrase(input: FatigueLineInput, isTempoOff: boolean): string | null {
  const { shortThresholdM, romM, verdict } = input;
  if (shortThresholdM === null || romM.length === 0) return null;
  const short = romM.filter((m) => m < shortThresholdM).length;
  if (short === 1) return LINES.fatigueShortRepOne.text;
  if (short > 1) return fillSlots(LINES.fatigueShortRepMany.text, { count: String(short) });
  if (verdict !== null && verdict.dimensions.rom !== 'ok') return LINES.fatigueLastRepShort.text;
  return isTempoOff ? LINES.fatigueFullRangeShort.text : LINES.fatigueFullRange.text;
}

/**
 * What stands behind the phone's verdict word (VW-1118): how much slower, whether range held,
 * and the tempo whenever it is off. Tempo leads when it is the only thing off, so the word
 * never changes without its reason. Empty before a second rep lands.
 */
export function fatigueLineDetail(input: FatigueLineInput): string {
  const { verdict, lossPct } = input;
  const isTempoOff = verdict !== null && verdict.dimensions.tempo !== 'ok';
  const isTempoAlone =
    isTempoOff && verdict.dimensions.velocityLoss === 'ok' && verdict.dimensions.rom === 'ok';
  const tempo = isTempoOff ? LINES.fatigueTempoOff.text : null;
  const slower =
    lossPct === null
      ? null
      : fillSlots(LINES.fatigueSlower.text, { lossPct: String(Math.round(lossPct)) });
  const range = rangePhrase(input, isTempoOff);
  const parts = isTempoAlone ? [tempo, slower, range] : [slower, range, tempo];
  return parts.filter((part) => part !== null).join(' · ');
}

/** `Set 3 done: 8 reps at 100 lbs`; the load is left out when it is not one plain number. */
export function lastSetDoneLine(set: number, repCount: number, load: string | null): string {
  const reps = `${repCount} ${repCount === 1 ? 'rep' : 'reps'}`;
  if (load === null) return fillSlots(LINES.lastSetDone.text, { set: String(set), reps });
  return fillSlots(LINES.lastSetDoneAtLoad.text, { set: String(set), reps, load });
}

export const RANGE_CHART_LABEL = LINES.lastSetRangeChart.text;
export const CURVE_CHART_LABEL = LINES.lastSetCurveChart.text;

/**
 * The caption that marks a derived rest (VW-441), so a goal default never reads as the
 * coach's number. Null for a coach-set rest, which needs no marking.
 */
export function restBasisCaption(basis: {
  source: 'explicit_plan' | 'intent_default' | 'intent_default_extended';
  intent: string | null;
  extensionSeconds: number;
}): string | null {
  if (basis.source === 'explicit_plan') return null;
  const base =
    basis.intent === null
      ? LINES.restDefault.text
      : fillSlots(LINES.restDefaultForIntent.text, { intent: basis.intent });
  if (basis.source === 'intent_default') return base;
  return fillSlots(LINES.restExtended.text, {
    base,
    extensionSeconds: String(basis.extensionSeconds),
  });
}

const clock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * The line that says how long this rest is, whose number it is, and what the lifter's taps
 * added (VW-1128). `totalSeconds` already includes the taps.
 */
export function restCaption(
  totalSeconds: number,
  basis: Parameters<typeof restBasisCaption>[0] | null,
  rest: { addedSeconds: number; skipped: boolean } | null,
): string {
  if (rest?.skipped === true) return REST_LINES.skipped.text;
  const base = basis === null ? null : restBasisCaption(basis);
  const slots = { total: clock(totalSeconds), ...(base === null ? {} : { base }) };
  if (rest === null || rest.addedSeconds === 0) {
    return fillSlots((base === null ? REST_LINES.total : REST_LINES.derivedTotal).text, slots);
  }
  const line = base === null ? REST_LINES.adjusted : REST_LINES.derivedAdjusted;
  return fillSlots(line.text, { ...slots, added: String(rest.addedSeconds) });
}

/** What the number in an effort answer counts. */
export function effortAnswerLabel(rir: ReportedRir): string {
  return (rir === 1 ? REST_LINES.effortRep : REST_LINES.effortReps).text;
}

export function effortSavedLine(set: number): string {
  return fillSlots(REST_LINES.effortSaved.text, { set: String(set) });
}

export function effortUndoLine(seconds: number): string {
  return fillSlots(REST_LINES.effortUndoFor.text, { seconds: String(seconds) });
}

/** The exercise and set the rest leads into. */
export function nextSetLine(exercise: string, set: number, sets: number): string {
  return fillSlots(REST_LINES.nextSet.text, { exercise, set: String(set), sets: String(sets) });
}

/**
 * Which source set an auto-armed set's stop (VW-720): `Plan · strength · stop 20%` or
 * `Default · stop 30% (assumed)`. Null when the server applied nothing, or an agent's own
 * watch replaced it, or the watch carries no loss threshold to name.
 */
export function armSourceLabel(set: {
  armDefaultsSource?: 'plan_row' | 'default';
  watch?: { notifyOn?: Array<{ type: string; pct?: number; intent?: string }> };
}): string | null {
  const stop = set.watch?.notifyOn?.find((trigger) => trigger.type === 'velocity_loss_exceeded');
  if (set.armDefaultsSource === undefined || stop?.pct === undefined) return null;
  const stopPct = String(Math.round(stop.pct));
  if (set.armDefaultsSource === 'default')
    return fillSlots(LINES.armSourceDefault.text, { stopPct });
  if (stop.intent === undefined) return fillSlots(LINES.armSourcePlan.text, { stopPct });
  return fillSlots(LINES.armSourcePlanIntent.text, { intent: stop.intent, stopPct });
}

/** The basis `derivePrescription` gives a coach-written RPE. */
const PLAN_EFFORT_BASIS = 'plan';

/** The caption with its basis appended, for the accessible label (the tooltip needs hover). */
export function effortAccessibleLabel(caption: string, basis: string): string {
  return fillSlots(LINES.effortAccessibleLabel.text, { caption, basis });
}

/**
 * The effort target caption under the prescription lockup (VW-670), labelled as a target so
 * it never reads as a reading (VW-485). A tier nobody declared is marked assumed. Null hides it.
 */
export function effortCaption(
  effort: { text: string; basis: string; assumed: boolean } | null,
): string | null {
  if (effort === null) return null;
  if (effort.basis === PLAN_EFFORT_BASIS) {
    return fillSlots(LINES.effortPlanTarget.text, { text: effort.text });
  }
  if (effort.assumed) return fillSlots(LINES.effortAssumedTier.text, { text: effort.text });
  return effort.text;
}

/** Where the active exercise's targets came from, as the live page reads it (VW-643). */
export interface TargetProvenance {
  prescriptionSource?: 'prescribed' | 'derived' | null;
  derivedFromAt?: string | null;
  derivedStaleDays?: number | null;
}

/**
 * The caption beside the prescription lockup when its numbers are last time's (VW-643), dated
 * on the lifter's local calendar so a stale "last time" shows its age. Null for a plan's targets.
 */
export function derivedTargetsCaption(session: TargetProvenance): string | null {
  if (session.prescriptionSource !== 'derived' || session.derivedFromAt == null) return null;
  const date = localDate(session.derivedFromAt);
  const line = session.derivedStaleDays == null ? LINES.derivedTargets : LINES.derivedTargetsStale;
  return fillSlots(line.text, { date });
}

/** A "set n of m" line, marked when the set count is last time's rather than the plan's. */
export function setCountLine(line: string, session: TargetProvenance): string {
  if (session.prescriptionSource !== 'derived') return line;
  return fillSlots(LINES.derivedSetCount.text, { line });
}
