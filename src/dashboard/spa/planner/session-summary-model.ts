/**
 * The session-completion page's derivation layer (VW-937).
 *
 * Pure and store-free, like `planner-model.ts`: every number and choice the
 * page shows is made here over the `SessionSummaryView` wire type, so the
 * `.tsx` stays markup and the rules stay unit-testable. Visible text comes
 * from `SUMMARY_FRAGMENTS`; this module returns kinds and numbers, plus the
 * two filled labels that carry numbers of their own.
 */

import { classifyRepsAgainstBand, type RepBandClass } from '../../../analytics/rep-band.js';
import type { RepsToThresholdRange } from '../../../analytics/reps-to-threshold-range.js';
import { SUMMARY_FRAGMENTS as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { selectWorkingSets } from '../../../store/working-sets.js';
import { formatMass, type MassUnit } from '../live-page/mass';
import {
  formatWeightLbs,
  e1rmChangePct,
  e1rmSeries,
  formatWeightLbs,
  nextTargetWeightLbs,
  plannedWeightText,
  setE1rm,
  sessionRollup,
  setLoad,
  type SessionRollup,
} from './planner-model';
import type {
  SessionSummaryExercise,
  SessionSummaryPreviousSet,
  SessionSummarySet,
  SessionSummaryView,
} from '../../read-models/session-summary-view';

/**
 * Next session's load: the top working load plus the recommended delta.
 * Never `progression.targetWeightLbs`, which is the PLANNED load this session
 * was scored against, not the load the recommendation moves to.
 */
export function nextLoad(exercise: SessionSummaryExercise): number | null {
  return nextTargetWeightLbs(exercise);
}

/** The next load as the page prints it. On a bar two units share, `each` goes under the total. */
export function nextLoadText(
  exercise: SessionSummaryExercise,
  unit: MassUnit,
): { load: string; each: string | null } | null {
  const lbs = nextLoad(exercise);
  if (lbs === null) return null;
  const eachLbs = exercise.progression?.nextPerUnitLbs ?? null;
  if (eachLbs === null) return { load: formatWeightLbs(lbs, unit), each: null };
  return {
    load: plannedWeightText(lbs, { counts: 'total' }, unit),
    each: `${formatWeightLbs(eachLbs, unit)} each`,
  };
}

/** A set's load. On a bar two units share, what both held: `80 lb total`, or `40 + 45 lb`. */
export function setLoadText(set: SessionSummarySet, unit: MassUnit): string {
  const own = setLoad(set, unit);
  if (set.barLoad === undefined || set.weightLbs === null) return own;
  const { otherUnitLbs } = set.barLoad;
  if (otherUnitLbs === null) return `${own}, one unit`;
  if (otherUnitLbs === set.weightLbs) return `${formatWeightLbs(set.weightLbs * 2, unit)} total`;
  return `${formatMass(set.weightLbs, unit).value} + ${formatWeightLbs(otherUnitLbs, unit)}`;
}

/**
 * The delta as the difference of the two loads the page displays, so a chip
 * always adds up with the numbers beside it: 140 to 135 lb reads 64 to 61 kg,
 * which is -3 kg, where converting the raw -5 lb would say -2 kg.
 */
export function displayDelta(exercise: SessionSummaryExercise, unit: MassUnit): number | null {
  const next = nextLoad(exercise);
  if (next === null || exercise.progression === null) return null;
  const from = next - exercise.progression.delta;
  return formatMass(next, unit).value - formatMass(from, unit).value;
}

/** One scored set's rep count against the planned band. */
export interface RepMark {
  /** 1-based session ordinal, as `SessionSummarySet.index`. */
  index: number;
  repCount: number;
  mark: RepBandClass;
}

/**
 * The sets the recommendation scored, marked by the same rule its tally uses:
 * `selectWorkingSets`, then rep count alone against the band. An unloaded set
 * is scored when no set of the exercise recorded a load, and dropped beside a
 * loaded one, exactly as the server does. Empty with no rep band to score.
 */
export function repMarks(exercise: SessionSummaryExercise): RepMark[] {
  const low = exercise.progression?.targetRepsLow ?? null;
  if (low === null) return [];
  const high = exercise.progression?.targetRepsHigh ?? undefined;
  return selectWorkingSets(exercise.sets).map((set) => ({
    index: set.index,
    repCount: set.repCount,
    mark: classifyRepsAgainstBand(set.repCount, low, high),
  }));
}

export type Disagreement =
  | 'moved-well-missed-reps'
  | 'moved-well-plan-backs-off'
  | 'struggled-plan-adds';

/**
 * Whether the verdict and the recommendation point opposite ways. A back-off
 * beside a good verdict blames the reps only when most scored sets really fell
 * short: the technique gate, a session with no sets and the diet-phase table
 * can all back off too, and the page must not invent a miss.
 *
 * Keyed on the verdict state, not its tone: slowing is a typical stopping
 * point and shares the warn tone with grinding, so only grinding or a form
 * breakdown counts as a struggle (VW-955).
 */
export function disagreement(exercise: SessionSummaryExercise): Disagreement | null {
  const { verdict, progression } = exercise;
  if (verdict === null || progression === null) return null;
  if (verdict.state === 'good' && progression.delta < 0) {
    return mostSetsMissed(repMarks(exercise))
      ? 'moved-well-missed-reps'
      : 'moved-well-plan-backs-off';
  }
  if (STRUGGLE_STATES.has(verdict.state) && progression.delta > 0) return 'struggled-plan-adds';
  return null;
}

const STRUGGLE_STATES: ReadonlySet<string> = new Set(['grinding', 'form-breakdown']);

/** The server's strict majority: a tie is not a majority. */
function mostSetsMissed(marks: readonly RepMark[]): boolean {
  const missed = marks.filter((m) => m.mark === 'under').length;
  return missed >= Math.floor(marks.length / 2) + 1;
}

/** One set's estimated 1RM; null for a set that is not evidence of strength. */
export interface SetE1rm {
  index: number;
  e1rm: number | null;
}

/**
 * e1RM per set, in set order, by the same estimator and rules as `e1rmSeries`:
 * only a working set with a load and reps has one, so a warm-up or an
 * unloaded set gets null rather than a fabricated number.
 */
export function e1rmBySet(exercise: SessionSummaryExercise): SetE1rm[] {
  const working = new Set(selectWorkingSets(exercise.sets));
  return exercise.sets.map((set) => ({
    index: set.index,
    e1rm: working.has(set) ? setE1rm(set) : null,
  }));
}

/**
 * The set with this session's best e1RM, first on a tie. Null with fewer than
 * two estimates: one set has nothing to be best against. It never claims an
 * all-time best, since the page sees one session.
 */
export function bestE1rmIndex(exercise: SessionSummaryExercise): number | null {
  const scored = e1rmBySet(exercise).filter(
    (s): s is { index: number; e1rm: number } => s.e1rm !== null,
  );
  if (scored.length < 2) return null;
  return scored.reduce((best, s) => (s.e1rm > best.e1rm ? s : best)).index;
}

export interface HeaderTotals extends SessionRollup {
  /** What the volume leaves out, such as "excl. 2 unloaded sets", or null when nothing. */
  leftOutLabel: string | null;
}

export function headerTotals(summary: SessionSummaryView): HeaderTotals {
  const count = (of: (exercise: SessionSummaryExercise) => number): number =>
    summary.exercises.reduce((sum, exercise) => sum + of(exercise), 0);
  const labels = [
    countLabel(
      count((e) => e.unloadedSetCount),
      LINES.unloadedSetsOneLabel.text,
      LINES.unloadedSetsManyLabel.text,
    ),
    countLabel(
      count((e) => e.oneUnitMissingCount),
      LINES.oneUnitMissingOneLabel.text,
      LINES.oneUnitMissingManyLabel.text,
    ),
  ].filter((label) => label !== null);
  return {
    ...sessionRollup(summary),
    leftOutLabel: labels.length === 0 ? null : labels.join(', '),
  };
}

/** One header figure over its word: "213" over "reps". */
export interface HeaderCell {
  value: string;
  label: string;
}

/** The header's figures in reading order. An open session has no time: it is still running. */
export function headerCells(totals: HeaderTotals, unit: MassUnit): HeaderCell[] {
  const counted = (count: number, one: string): HeaderCell => ({
    value: `${count}`,
    label: count === 1 ? one : `${one}s`,
  });
  return [
    counted(totals.exerciseCount, 'lift'),
    counted(totals.setCount, 'set'),
    counted(totals.totalReps, 'rep'),
    { value: formatWeightLbs(totals.volumeLbs, unit), label: 'lifted' },
    ...(totals.durationMin === null ? [] : [{ value: `${totals.durationMin} min`, label: 'time' }]),
  ];
}

/**
 * "Tue, Dec 29 · 9:47 AM – 10:39 AM", in the viewer's own clock. Any year but this one is named:
 * "Tue, Dec 29, 2026 · …". The times hold together, so a line too long for a phone breaks after
 * the date; the word joiner is there because a dash allows a break after it.
 */
export function sessionTimeLine(session: SessionSummaryView['session'], now = new Date()): string {
  const clock = (at: string): string =>
    new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const startedAt = new Date(session.startedAt);
  const day = startedAt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(startedAt.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
  const start = clock(session.startedAt);
  const times = session.endedAt === null ? start : `${start} –\u2060 ${clock(session.endedAt)}`;
  return `${day} · ${times.replaceAll(' ', '\u00a0')}`;
}

function countLabel(count: number, one: string, many: string): string | null {
  return count === 0 ? null : fillSlots(count === 1 ? one : many, { count: `${count}` });
}

/**
 * The lifter's usual rep range at this exercise's load, read off the heaviest
 * working set that has one. Null below the history the range needs.
 */
export function usualRange(exercise: SessionSummaryExercise): RepsToThresholdRange | null {
  let heaviest: SessionSummarySet | null = null;
  for (const set of selectWorkingSets(exercise.sets)) {
    if (set.expectedRepRange === null) continue;
    if (heaviest === null || (set.weightLbs ?? 0) > (heaviest.weightLbs ?? 0)) heaviest = set;
  }
  return heaviest?.expectedRepRange ?? null;
}

/** "WORST SET #5 · VL23%": the set the verdict read. Null without a verdict. */
export function verdictKicker(exercise: SessionSummaryExercise): string | null {
  const { verdict, verdictSetIndex, maxVelocityLossPct } = exercise;
  if (verdict === null || verdictSetIndex === null || maxVelocityLossPct === null) return null;
  return fillSlots(LINES.verdictSetKickerLabel.text, {
    set: `${verdictSetIndex}`,
    lossPct: `${Math.round(maxVelocityLossPct)}`,
  });
}

export type AbsentReason = 'not-scored' | 'no-bar-speed' | 'no-verdict';

/** Why the verdict column is empty, or null when there is a verdict to show. */
export function absentReason(exercise: SessionSummaryExercise): AbsentReason | null {
  if (exercise.verdict !== null) return null;
  const working = selectWorkingSets(exercise.sets);
  if (working.length === 0) return 'not-scored';
  if (working.every((set) => set.velocityLossPct === null)) return 'no-bar-speed';
  return 'no-verdict';
}

const MINUS = '−';

/** "3×10–12", unspaced per the design floor; null without a planned rep band. */
export function repScheme(exercise: SessionSummaryExercise): string | null {
  const progression = exercise.progression;
  if (progression === null || progression.targetRepsLow === null) return null;
  const { targetSets, targetRepsLow: low, targetRepsHigh: high } = progression;
  const reps = high === null || high === low ? `${low}` : `${low}–${high}`;
  return `${targetSets}×${reps}`;
}

/** Most differing rep counts listed one by one; past this the line gives their range. */
const LISTED_REPS_MAX = 5;

/**
 * "Last: 3×15 @ 100 lb": the session before, on one line. Differing reps are listed
 * ("15, 15, 12 @ 100 lb"), or given as a range past five sets. Each change of load
 * starts a new part ("15 @ 100 lb · 12 @ 90 lb"). Two sides that match read "per
 * side"; two that differ are named. Null when there is no session before.
 */
export function lastSessionLine(exercise: SessionSummaryExercise, unit: MassUnit): string | null {
  const previous = exercise.previous;
  if (previous === null) return null;
  return fillSlots(LINES.lastSessionLabel.text, { sets: setsText(previous.sets, unit) });
}

function setsText(sets: readonly SessionSummaryPreviousSet[], unit: MassUnit): string {
  const left = loadRuns(
    sets.filter((set) => set.side === 'left'),
    unit,
  );
  const right = loadRuns(
    sets.filter((set) => set.side === 'right'),
    unit,
  );
  if (left === '' || right === '') return loadRuns(sets, unit);
  return left === right ? `${left} per side` : `L ${left} · R ${right}`;
}

function loadRuns(sets: readonly SessionSummaryPreviousSet[], unit: MassUnit): string {
  const runs: { load: string; reps: number[] }[] = [];
  for (const set of sets) {
    const load = previousLoad(set, unit);
    const run = runs.at(-1);
    if (run?.load === load) run.reps.push(set.repCount);
    else runs.push({ load, reps: [set.repCount] });
  }
  return runs.map(({ load, reps }) => `${repsText(reps)}${load}`).join(' · ');
}

/** " @ 100 lb"; a shared bar says "total", since the rest of the band is per unit. */
function previousLoad(set: SessionSummaryPreviousSet, unit: MassUnit): string {
  const load = setLoad(set, unit);
  if (load === '—') return ' reps';
  return ` @ ${load}${set.isBarTotal ? ' total' : ''}`;
}

function repsText(reps: readonly number[]): string {
  const low = Math.min(...reps);
  const high = Math.max(...reps);
  if (low === high) return `${reps.length}×${low}`;
  return reps.length > LISTED_REPS_MAX ? `${reps.length}×${low}–${high}` : reps.join(', ');
}

/** "Add 5 lb", "Hold" or "Back off 3 kg", worded from the displayed loads. */
export function nextTimeChip(exercise: SessionSummaryExercise, unit: MassUnit): string | null {
  const progression = exercise.progression;
  if (progression === null) return null;
  if (progression.delta === 0) return 'Hold';
  const shown = displayDelta(exercise, unit);
  const amount = Math.abs(shown ?? formatMass(progression.delta, unit).value);
  const label = `${amount} ${unitLabel(unit)}`;
  return progression.delta > 0 ? `Add ${label}` : `Back off ${label}`;
}

function unitLabel(unit: MassUnit): string {
  return unit === 'kg' ? 'kg' : 'lb';
}

/**
 * Server prose quotes its loads in lb. Until it carries structured fields the
 * page shows it verbatim, tagged in kg mode so its numbers never read as kg.
 */
export function serverProse(text: string, unit: MassUnit): string {
  return unit === 'kg' ? `${text} (in lb)` : text;
}

/** "VL 14%→23%", first working set to last; null without two readings. */
export function fatigueFact(exercise: SessionSummaryExercise): string | null {
  const losses = trendSets(exercise)
    .map((set) => set.velocityLossPct)
    .filter((loss): loss is number => loss !== null);
  const first = losses[0];
  const last = losses[losses.length - 1];
  if (first === undefined || last === undefined || losses.length < 2) return null;
  return `VL ${Math.round(first)}%→${Math.round(last)}%`;
}

/**
 * The working sets a first-to-last fact reads: one side only when the sets are
 * sided, the side that finished, so a left/right asymmetry never reads as a
 * change within the session (VW-951).
 */
function trendSets(exercise: SessionSummaryExercise): SessionSummarySet[] {
  const working = selectWorkingSets(exercise.sets);
  const side = working.at(-1)?.side ?? null;
  return side === null ? working : working.filter((set) => set.side === side);
}

/** "e1RM 168→156 · −7%" in the display unit; null without two estimates. */
export function strengthFact(exercise: SessionSummaryExercise, unit: MassUnit): string | null {
  const series = e1rmSeries({ ...exercise, sets: trendSets(exercise) });
  const changePct = e1rmChangePct(series);
  const first = series[0];
  const last = series[series.length - 1];
  if (changePct === null || first === undefined || last === undefined) return null;
  const from = formatMass(first.e1rm, unit).value;
  const to = formatMass(last.e1rm, unit).value;
  const rounded = Math.round(changePct);
  const sign = rounded > 0 ? '+' : rounded < 0 ? MINUS : '';
  return ['e1RM', `${from}→${to}`, '·', `${sign}${Math.abs(rounded)}%`].join(' ');
}

/** `#3`, or `#3 L` / `#4 R` for one side of a bilateral pair. */
export function setLabel(set: SessionSummarySet): string {
  if (set.side === 'left') return `#${set.index} L`;
  if (set.side === 'right') return `#${set.index} R`;
  return `#${set.index}`;
}

/**
 * What a set counted as. A working-purpose set the scoring dropped (lighter
 * than the top load, or unloaded beside a loaded one) is named for what
 * happened to it, not for the purpose it was started with.
 */
export function setKind(set: SessionSummarySet, scored: boolean): string {
  if (scored) return 'working';
  if (set.setPurpose === 'warmup') return 'warm-up';
  return set.setPurpose === 'working' ? 'not scored' : set.setPurpose;
}
