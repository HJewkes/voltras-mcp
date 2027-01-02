// The load a lift goes to next week (VW-1300).
//
// It always starts from what was lifted, never from the plan's own estimate. A return from a break
// is the ceiling; then a lift that was left out on its own; then the ordinary step from
// `computeProgressionDelta`. That step is asked for only when the lift was trained in the week just
// finished and the week was not light on purpose: a missed day is not a failed one.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import { climbWeeksPassed, openLiftGap, type LiftGap } from '../analytics/lift-gap.js';
import {
  RE_ENTRY_RULES,
  classifyBreak,
  daysBetween,
  scaleReEntryLoad,
  selectReturnRamp,
  type ReturnStepGate,
} from '../analytics/re-entry.js';
import { loggedLoadStepLbs } from '../analytics/rir-effort-gate.js';
import type { LiftUnits } from '../plan/lift-units.js';
import { rowOrLoggedReps } from '../store/rep-count.js';
import type { StoredPlannedExercise } from '../store/types.js';
import { selectWorkingSets } from '../store/working-sets.js';
import { barStep } from '../tools/next-load-bar.js';
import { repRangeOf } from './dose.js';
import { COACH_NUMBERS } from './numbers.js';
import { COACH_CATALOG } from './pick-lifts.js';
import {
  computeProgressionDelta,
  type ProgressionGates,
  type ProgressionSuggestion,
} from './progression.js';
import { decideGapLoad, decideRampLoad } from './return-cap.js';
import type {
  KnownLoad,
  LiftSession,
  LoadScale,
  LoadSource,
  PlannedLift,
  Reason,
  ScaledLbs,
  WeekInput,
  Weekday,
} from './types.js';
import {
  isReturning,
  reasonOf,
  saidThisWeek,
  wasEased,
  type ReturnNow,
  type WeekContext,
  type WeekLift,
} from './week-context.js';

/** A day with finished sets at a known load. */
export type LoadedSession = LiftSession & { readonly top: ScaledLbs };

export interface NextLoad {
  /** `null` when nothing says how heavy the lift may be. The plan's row then stands. */
  readonly load: KnownLoad | null;
  readonly reason: Reason;
  readonly evidence: readonly string[];
  /** Above what was last lifted. */
  readonly isRise: boolean;
  /** The top of the rep range to aim for next, when a rep is the better step. */
  readonly repGoal: number | null;
  /** Where the rep range starts again, after a load step that waited for it. */
  readonly repFloor: number | null;
  /** The weekday the lift was judged on. */
  readonly judgedDay: Weekday | null;
  readonly setsUnlocked: boolean;
  /** Every set reached the top of its reps with plenty left. Never said of a return. */
  readonly isTooLight: boolean;
}

/** What the units show on this lift. `null` when the setup card cannot be read. */
export function scaleOf(units: LiftUnits): LoadScale | null {
  if (units === 'unreadable') return null;
  if (units === 'shared_bar') return 'bar_total';
  return units === 'no_unit' ? 'free_weight' : 'each_unit';
}

/** How many units share the number. */
export const unitsIn = (scale: LoadScale): number => (scale === 'bar_total' ? 2 : 1);

/** Down onto what can be set, and inside a unit's range. Even on a shared bar. */
function settable(lbs: number, scale: LoadScale): number {
  if (scale === 'free_weight') return lbs;
  const { stepLbs, minLbs, maxLbs } = UNIT_LADDER;
  const perUnit = Math.floor(lbs / unitsIn(scale) / stepLbs) * stepLbs;
  return Math.min(maxLbs, Math.max(minLbs, perUnit)) * unitsIn(scale);
}

export const loadText = ({ lbs, scale }: ScaledLbs): string => {
  if (scale === 'free_weight') return `${lbs} lb`;
  return scale === 'bar_total'
    ? `${lbs} lb in total (${lbs / 2} on each unit)`
    : `${lbs} lb on each unit`;
};

/** Finished work at a load in the scale the lift uses today: an older scale gives no number. */
export function loadedSessions({ history }: Pick<WeekLift, 'history'>): LoadedSession[] {
  const scale = history === undefined ? null : scaleOf(history.units);
  return (history?.sessions ?? []).filter(
    (session): session is LoadedSession =>
      session.top !== null && session.sets.length > 0 && session.top.scale === scale,
  );
}

const unchanged = (reason: Reason): NextLoad => ({
  load: null,
  reason,
  evidence: [],
  isRise: false,
  repGoal: null,
  repFloor: null,
  judgedDay: null,
  setsUnlocked: false,
  isTooLight: false,
});

function loadFrom(
  from: LoadedSession,
  rule: LoadSource['rule'],
  lbs: number,
  reason: Reason,
): NextLoad {
  const { scale, lbs: liftedLbs } = from.top;
  const load: KnownLoad = {
    kind: 'known',
    lbs: settable(lbs, scale),
    scale,
    from: { rule, on: from.on, liftedLbs },
  };
  return {
    ...unchanged(reason),
    load,
    evidence: [from.sessionId],
    isRise: load.lbs > liftedLbs,
  };
}

// --- the last session, judged ---

/** The row the sets were done against, which next week's row may no longer match. */
function rowTrained({ finished, input }: WeekContext, lift: WeekLift, at: LiftSession) {
  const dayId = input.done.find(({ sessionId }) => sessionId === at.sessionId)?.dayId;
  const days = [...finished.days].sort(
    (a, b) => Number(b.dayId === dayId) - Number(a.dayId === dayId),
  );
  const trained = days
    .flatMap(({ weekday, lifts }) => lifts.map((row) => ({ weekday, row })))
    .find(({ row }) => row.exerciseId === lift.exerciseId);
  const [planned] = lift.rows;
  return trained ?? (planned === undefined ? undefined : { weekday: null, row: planned.row });
}

const storedRow = (row: PlannedLift): StoredPlannedExercise => ({
  id: row.rowId,
  workoutTemplateId: '',
  exerciseId: row.exerciseId,
  orderIndex: 0,
  targetSets: row.sets,
  ...(row.repsLow === null ? {} : { targetRepsLow: row.repsLow }),
  ...(row.repsHigh === null ? {} : { targetRepsHigh: row.repsHigh }),
  ...(row.rir === null ? {} : { targetRir: row.rir }),
});

interface Judged {
  readonly suggestion: ProgressionSuggestion;
  readonly row: PlannedLift;
  readonly weekday: Weekday | null;
}

/** What the ordinary rule says about one session, or `null` with no row to judge it against. */
function judge(
  context: WeekContext,
  lift: WeekLift,
  session: LiftSession,
  from: LoadedSession,
): Judged | null {
  const trained = rowTrained(context, lift, session);
  if (trained === undefined) return null;
  const { row, weekday } = trained;
  const { tier, dietPhase } = context.input;
  const suggestion = computeProgressionDelta(storedRow(row), [...session.sets], session.sessionId, {
    tier,
    ...(from.top.scale === 'bar_total' ? { step: barStep(from.top.lbs / 2) } : {}),
    // The week of the phase is not in the input, and without it the rule widens nothing.
    ...(dietPhase === undefined ? {} : { dietPhase: { phase: dietPhase, weeksInPhase: null } }),
  });
  return { suggestion, row, weekday };
}

const NO_GATES: ProgressionGates = { technique: 'unknown', effort: 'unknown', setsUnlocked: false };

// --- the ordinary step ---

const blockStart = ({ plan }: WeekInput): string =>
  plan.map(({ startsOn }) => startsOn).reduce((first, next) => (next < first ? next : first));

/** The most a lift may reach after this week: one week's rise over where the week began. */
function weeklyCap({ input, finished }: WeekContext, sessions: readonly LoadedSession[]): number {
  const inBlock = sessions.filter(
    ({ on }) => on >= blockStart(input) && on < finished.startsOn && !wasEased(input, on),
  );
  // The plan says which of its own weeks were easy, and nothing about the block before it.
  const before = inBlock.at(-1) ?? standingBefore(sessions, blockStart(input));
  if (before === undefined) return Infinity;
  const rise = COACH_NUMBERS.mostLoadRisePerWeekLbsPerUnit.value;
  return before.top.lbs + rise * unitsIn(before.top.scale);
}

function stepReason(from: LoadedSession, { suggestion, row }: Judged, isCapped: boolean): Reason {
  const at = loadText(from.top);
  if (suggestion.delta < 0) {
    return reasonOf('load_down', `Most sets at ${at} fell short of ${row.repsLow} reps.`);
  }
  if (suggestion.delta === 0) {
    return reasonOf('load_holds', `You lifted ${at} last time, and it is still the right load.`);
  }
  const reached = `Most sets at ${at} reached ${highOf(row)} reps.`;
  return isCapped
    ? reasonOf('load_up_to_weekly_cap', `${reached} This is as much as one week may add.`, [
        'mostLoadRisePerWeekLbsPerUnit',
      ])
    : reasonOf('load_up', reached);
}

const highOf = (row: PlannedLift): number => row.repsHigh ?? row.repsLow ?? 0;

const ONE_UNIT_STEP_LBS = 5;

/** One step up in the load's own scale, as the ordinary rule would take it. */
function stepUp({ top, sets }: LoadedSession): number {
  if (top.scale === 'bar_total') return barStep(top.lbs / 2).upLbs * 2;
  return loggedLoadStepLbs(selectWorkingSets([...sets])) ?? ONE_UNIT_STEP_LBS;
}

/**
 * A step that is a large share of a light load. The rep range is used up first, and only then does
 * the load go up, with the reps back at the bottom. `null` when the ordinary step is fine enough.
 */
function coarseStep(
  context: WeekContext,
  { exerciseId }: WeekLift,
  sessions: readonly LoadedSession[],
  from: LoadedSession,
  { suggestion, row }: Judged,
): NextLoad | null {
  const isEarned = suggestion.delta > 0 || suggestion.repDelta > 0;
  const step = stepUp(from);
  const { lbs, scale } = from.top;
  if (!isEarned || step <= lbs * COACH_NUMBERS.coarseLoadStepShare.value) return null;
  const known = COACH_CATALOG.find(({ id }) => id === exerciseId);
  const high = highOf(row);
  const range = known === undefined ? null : repRangeOf(known, context.input.tier);
  const at = `${loadText(from.top)} for ${high} reps`;
  if (range !== null && high < range.high) {
    const text = `You did ${at}. One more rep is a smaller step than ${step} lb more.`;
    const why = reasonOf('rep_before_coarse_step', text, [
      'coarseLoadStepShare',
      'repsAddedPerWeek',
    ]);
    const repGoal = Math.min(range.high, high + COACH_NUMBERS.repsAddedPerWeek.value);
    return { ...loadFrom(from, 'weekly_step', lbs, why), repGoal };
  }
  // The ordinary step knows what to offer when the week has no room left for a whole one.
  if (lbs + step > weeklyCap(context, sessions)) return null;
  const floor = range === null ? '' : `, and the reps start again from ${range.low}`;
  const text = `You did ${at}, the top of the range. The load goes up${floor}.`;
  const why = reasonOf('load_up_after_reps', text, ['coarseLoadStepShare']);
  const next = loadFrom(from, 'weekly_step', settable(lbs + step, scale), why);
  return { ...next, repFloor: range?.low ?? null };
}

/** An effort nobody stated is not an easy one. */
function isTooLight({ sets }: LiftSession, row: PlannedLift): boolean {
  const working = selectWorkingSets([...sets]);
  const high = row.repsHigh ?? row.repsLow;
  const fewest = COACH_NUMBERS.repsLeftWhenTooLight.value;
  return (
    high !== null &&
    working.length > 0 &&
    working.every((set) => rowOrLoggedReps(set) >= high && (set.statedRir ?? 0) >= fewest)
  );
}

function tooLightReason(from: LoadedSession, row: PlannedLift): Reason {
  const fewest = COACH_NUMBERS.repsLeftWhenTooLight.value;
  const text =
    `Every set at ${loadText(from.top)} reached ${highOf(row)} reps with ${fewest} or more ` +
    'left, so it is too light.';
  return reasonOf('load_too_light', text, ['repsLeftWhenTooLight']);
}

function ordinaryStep(
  context: WeekContext,
  sessions: readonly LoadedSession[],
  from: LoadedSession,
  judged: Judged,
): NextLoad {
  const { suggestion, row } = judged;
  const { lbs, scale } = from.top;
  const wanted = lbs + suggestion.delta * unitsIn(scale);
  const cap = weeklyCap(context, sessions);
  const target = suggestion.delta > 0 ? Math.max(lbs, Math.min(wanted, cap)) : wanted;
  const next = loadFrom(from, 'weekly_step', target, stepReason(from, judged, target < wanted));
  const atHeaviest = suggestion.delta > 0 && settable(wanted, scale) <= lbs;
  const addRep = suggestion.repDelta > 0 || atHeaviest;
  return {
    ...next,
    repGoal: addRep ? highOf(row) + COACH_NUMBERS.repsAddedPerWeek.value : null,
    setsUnlocked: suggestion.gates.setsUnlocked,
  };
}

// --- returns ---

/** Feeling sore at the next session holds a climb where it is. */
function climbGate(context: WeekContext, { muscles }: WeekLift): ReturnStepGate {
  const sore = context.input.reports.some(
    (report) =>
      report.kind === 'recovery' &&
      report.value === 'still_sore' &&
      muscles.includes(report.muscle) &&
      saidThisWeek(context, report),
  );
  return sore ? { kind: 'hold', reason: 'still sore', dropSet: false } : { kind: 'step' };
}

/** Where the lift stood before the break: its heaviest recent day, past any easy week. */
function standingBefore(sessions: readonly LoadedSession[], firstBack: string) {
  const before = sessions.filter(({ on }) => on < firstBack);
  const last = before.at(-1);
  const recent = before.filter(
    ({ on }) => daysBetween(on, last?.on ?? on) <= COACH_NUMBERS.loadBeforeBreakDays.value,
  );
  return recent.reduce<LoadedSession | undefined>(
    (best, next) => (best === undefined || next.top.lbs >= best.top.lbs ? next : best),
    undefined,
  );
}

const NO_OLD_LOAD = reasonOf(
  'return_finds_weight',
  'After a break this long an old load says little, so find the weight again in light steps.',
);

const holdAt = (since: LoadedSession | undefined): NextLoad =>
  since === undefined
    ? unchanged(NO_OLD_LOAD)
    : loadFrom(
        since,
        'last_working_sets',
        since.top.lbs,
        reasonOf('return_holds', `You are coming back from a break, so stay at what you lifted.`),
      );

/** A scaled load that the lift's lightest setting is already above gives no number. */
function scaled(from: LoadedSession, factor: number, rule: LoadSource['rule'], reason: Reason) {
  const lbs = scaleReEntryLoad(from.top.lbs, factor);
  return settable(lbs, from.top.scale) > lbs
    ? unchanged(NO_OLD_LOAD)
    : loadFrom(from, rule, lbs, reason);
}

function returnLoad(
  context: WeekContext,
  lift: WeekLift,
  sessions: readonly LoadedSession[],
  { phase, firstBack, factor }: ReturnNow,
): NextLoad {
  const before = standingBefore(sessions, firstBack);
  const since = sessions.filter(({ on }) => on >= firstBack).at(-1);
  if (before === undefined) return holdAt(since);
  const light = reasonOf('return_window', 'You are just back from a break, so this starts light.');
  if (phase === 'window') {
    return factor === null ? holdAt(since) : scaled(before, factor, 'return_window', light);
  }
  const { trainingDays } = context.input;
  const ramp = selectReturnRamp({
    trainingDays,
    today: context.on,
    preBreakLoadLbs: before.top.lbs,
  });
  if (ramp === null) return holdAt(since);
  if (since === undefined) {
    return scaled(before, RE_ENTRY_RULES[ramp.band].value.loadFactor ?? 0, 'return_window', light);
  }
  const gates = judge(context, lift, since, since)?.suggestion.gates ?? NO_GATES;
  const climb = { kind: 'ramp', ramp, stepGate: climbGate(context, lift) } as const;
  const { loadLbs } = decideRampLoad(gates, climb, since.top.lbs);
  const goal = `the climb back to the ${loadText(before.top)} from before your break`;
  const text = loadLbs > since.top.lbs ? `One step of ${goal}.` : `No step up yet in ${goal}.`;
  return loadFrom(since, 'climb_back', loadLbs, reasonOf('climb_back', text));
}

// --- a lift left out on its own ---

function afterLongGap(last: LoadedSession, on: string) {
  const days = daysBetween(last.on, on);
  const band = classifyBreak(days);
  if (band === 'none') return null;
  const factor = RE_ENTRY_RULES[band].value.loadFactor;
  if (factor === null) return unchanged(NO_OLD_LOAD);
  const text = `You have not done this lift for ${days} days, so it starts lighter.`;
  return scaled(last, factor, 'lift_gap', reasonOf('lift_gap', text, ['recentHistoryDays']));
}

/** The climb back on one lift. Past its own number of weeks it only limits the ordinary step. */
function gapStep(
  context: WeekContext,
  lift: WeekLift,
  from: LoadedSession,
  next: NextLoad,
  gap: LiftGap,
  gates: ProgressionGates,
): NextLoad {
  const read = { gap, stepGate: climbGate(context, lift) };
  const { loadLbs } = decideGapLoad(gates, read, from.top.lbs);
  const overdue = climbWeeksPassed(gap, context.on);
  if (overdue && (next.load?.lbs ?? 0) <= loadLbs) return next;
  const step = loadLbs > from.top.lbs ? 'One step of' : 'No step up yet in';
  const text = `${step} the climb back on a lift you had left out.`;
  return loadFrom(from, 'lift_gap', loadLbs, reasonOf('lift_gap_climb', text));
}

const openGap = (sessions: readonly LoadedSession[]): LiftGap | null =>
  openLiftGap(sessions.map(({ on, top }) => ({ day: on, topLoadLbs: top.lbs })));

// --- one lift ---

const UNREADABLE = reasonOf(
  'setup_unreadable',
  'The setup of this lift cannot be read, so no load is offered for it.',
);
const NO_LOAD = reasonOf('no_load_on_record', 'No load is on record for this lift yet.');

/** The last day that says something about the lift: not one that was light on purpose. */
function lastJudged({ input }: WeekContext, { history }: WeekLift): LiftSession | undefined {
  return history?.sessions.filter(({ on }) => !wasEased(input, on)).at(-1);
}

export function nextLoad(context: WeekContext, lift: WeekLift): NextLoad {
  const { finished, on, input, returning } = context;
  if (lift.history?.units === 'unreadable') return unchanged(UNREADABLE);
  const sessions = loadedSessions(lift);
  if (returning !== null) return returnLoad(context, lift, sessions, returning);
  const last = sessions.at(-1);
  if (last === undefined) return unchanged(NO_LOAD);
  const stale = afterLongGap(last, on);
  if (stale !== null) return stale;
  const from = sessions.filter((session) => !wasEased(input, session.on)).at(-1) ?? last;
  const judgedOn = lastJudged(context, lift);
  const stays = reasonOf('load_stays', `Stays at the ${loadText(from.top)} you last lifted.`);
  const held = loadFrom(from, 'last_working_sets', from.top.lbs, stays);
  if (judgedOn === undefined || judgedOn.on < finished.startsOn) return held;
  const judged = judge(context, lift, judgedOn, from);
  if (judged === null) return held;
  const step =
    coarseStep(context, lift, sessions, from, judged) ??
    ordinaryStep(context, sessions, from, judged);
  // A return only the caller knows of: nothing goes up until it is over.
  if (isReturning(context) && (step.isRise || step.repGoal !== null)) return held;
  const gap = openGap(sessions);
  const light = gap === null && isTooLight(judgedOn, judged.row);
  const next = {
    ...step,
    judgedDay: judged.weekday,
    isTooLight: light,
    reason: light && step.isRise ? tooLightReason(from, judged.row) : step.reason,
  };
  const { gates } = judged.suggestion;
  return gap === null ? next : gapStep(context, lift, from, next, gap, gates);
}
