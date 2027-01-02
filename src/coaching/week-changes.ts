// Next week's changes, offered one by one (VW-1300).
//
// The order of the rules is the order of this file: not cleared to train, a return from a break, an
// easy week, pain, then load, reps, sets, and a swap. A lift gets one change at most, and room for
// added sets is shared out before anything is offered, so any mix of yes and no is a valid week.
//
// Before the new week has begun it offers changes to the lifts. Once it is being trained, only the
// days that were missed are still open.

import { DEFAULT_REST_SECONDS } from '../analytics/rest-defaults.js';
import { selectDeloadRung, type DeloadMuscleSignal } from '../analytics/deload-ladder.js';
import { slugsOf } from '../exercises/muscle-attribution.js';
import type { TitanMuscleGroup } from '../exercises/muscle-map.js';
import { clearanceBlock } from '../profile/return-clearance.js';
import { minutesAllowed, sessionMinutesOf, setCeilings } from './dose.js';
import { easedRows, liftsHeldByEasy } from './easy-days.js';
import { COACH_NUMBERS } from './numbers.js';
import type {
  KnownLoad,
  LifterReport,
  PlannedDay,
  PlannedWeek,
  PlannedWeight,
  Reason,
  Unknown,
  WeekChange,
  WeekInput,
  WeekProposal,
} from './types.js';
import {
  easyKeyFor,
  fingerprintOf,
  isReturning,
  liftsOf,
  plain,
  readContext,
  reasonOf,
  saidThisWeek,
  type ChangeOf,
  type WeekContext,
  type WeekLift,
} from './week-context.js';
import { LOADS_STAY, missedDays, musclesOf, proposeDayChanges } from './week-days.js';
import { nextLoad, type NextLoad } from './week-loads.js';
import { proposeSwaps, type SwapRead } from './week-swaps.js';

const NOTHING: WeekProposal = { changes: [], kept: [], unknowns: [] };

const NOT_CLEARED = reasonOf(
  'not_cleared',
  'You said you are not cleared to train yet, so nothing is offered until you are.',
);

export function proposeWeekChanges(input: WeekInput): WeekProposal {
  if (clearanceBlock(input.clearance) !== null) return { ...NOTHING, kept: [NOT_CLEARED] };
  const days = proposeDayChanges(input);
  const context = readContext(input);
  if (context === null || hasBegun(context)) return days;
  const lifts = liftChanges(context);
  return {
    changes: [...days.changes, ...lifts.changes.filter((change) => !wasDeclined(input, change))],
    kept: uniqueBy([...days.kept, ...lifts.kept], ({ code, text }) => `${code}/${text}`),
    unknowns: uniqueBy([...days.unknowns, ...lifts.unknowns], ({ field }) => field),
  };
}

const hasBegun = ({ input, week }: WeekContext): boolean =>
  input.done.some(({ on }) => on >= week.startsOn);

/** An easy change carries its week in its key, and the same evidence next week is no new reason. */
function wasDeclined({ answered }: WeekInput, { key, kind }: WeekChange): boolean {
  const evidenceOf = (one: string): string =>
    kind === 'easy' && one.startsWith('easy/') ? one.split('/').slice(2).join('/') : one;
  return answered.some(
    (answer) => answer.response === 'declined' && evidenceOf(answer.key) === evidenceOf(key),
  );
}

const uniqueBy = <T>(items: readonly T[], keyOf: (item: T) => string): T[] => [
  ...new Map(items.map((item) => [keyOf(item), item])).values(),
];

// --- every lift, one change each ---

function liftChanges(context: WeekContext): WeekProposal {
  const { input, finished, week } = context;
  const lifts = liftsOf(context);
  const swaps = proposeSwaps(context, lifts);
  const missed = missedDays(finished, input.done, input.today);
  const kept = [...(missed.length > 0 ? [LOADS_STAY] : []), ...swaps.kept];
  if (week.easy) return { ...swaps, kept: [EASY_NEXT, ...kept] };
  const easy = easyChange(context, lifts);
  const held = heldLifts(context, easy);
  const taken = new Set(swaps.changes.map(({ from }) => from));
  const open = lifts.filter(({ exerciseId }) => !taken.has(exerciseId) && !held.has(exerciseId));
  const work = open.map((lift) => workFor(context, lift, swaps));
  const sets = setChanges(context, work);
  return {
    changes: [
      ...(easy === null ? [] : [easy]),
      ...swaps.changes,
      ...work.flatMap(({ lift, change }) =>
        change === null || sets.changed.has(lift.exerciseId) ? [] : [change],
      ),
      ...sets.changes,
    ],
    kept: [...kept, ...work.flatMap((one) => one.kept)],
    unknowns: [...swaps.unknowns, ...sets.unknowns],
  };
}

const EASY_NEXT = reasonOf('easy_week_next', 'An easy week is next, so its loads stay as planned.');

// --- an easy week on signs of fatigue ---

const SCOPES = {
  recovery_session: 'session',
  recovery_half_week: 'half_week',
  deload_week: 'week',
} as const;

const EASY_TEXT = {
  session: 'an easy session',
  half_week: 'an easy half week for every lift',
  week: 'an easy week for every lift',
};

function easyChange(context: WeekContext, lifts: readonly WeekLift[]): ChangeOf<'easy'> | null {
  const { input, week } = context;
  const fatigue = { ...input.fatigue, reEntryActive: isReturning(context) };
  const { rung } = selectDeloadRung(fatigue);
  if (rung === null) return null;
  // Asked one at a time, the same rule says which muscles it counted.
  const counted = input.fatigue.muscles.filter(
    (signal) => selectDeloadRung({ ...fatigue, muscles: [signal] }).rung !== null,
  );
  const muscles = [...new Set(counted.flatMap(({ muscle }) => slugsOf(muscle)))].sort();
  if (!lifts.some((lift) => lift.muscles.some((muscle) => muscles.includes(muscle)))) return null;
  const evidence = sessionsBehind(counted);
  const scope = SCOPES[rung];
  return {
    kind: 'easy',
    key: `${easyKeyFor(week)}${scope}/${muscles.join('+')}/${evidence.join('+')}`,
    scope,
    muscles,
    reason: reasonOf(
      `easy_${scope}`,
      `${muscles.map(plain).join(', ')} did worse two sessions running, which calls for ` +
        `${EASY_TEXT[scope]}.`,
      ['musclesForEasyHalfWeek', 'easyWeekShare'],
    ),
    evidence,
    basedOn: fingerprintOf(easedRows(week, { scope, muscles })),
  };
}

/** Once the lifter says no, only the tired muscles' lifts are still left alone. */
function heldLifts({ input, week }: WeekContext, easy: ChangeOf<'easy'> | null): Set<string> {
  if (easy === null) return new Set();
  return liftsHeldByEasy(week, wasDeclined(input, easy) ? { ...easy, scope: 'session' } : easy);
}

const sessionsBehind = (signals: readonly DeloadMuscleSignal[]): string[] => [
  ...new Set(signals.flatMap(({ evidence }) => evidence.flatMap((one) => [...one.sessionIds]))),
];

// --- load, then reps ---

interface LiftWork {
  readonly lift: WeekLift;
  readonly next: NextLoad;
  readonly change: ChangeOf<'load' | 'reps'> | null;
  readonly kept: readonly Reason[];
  /** Pain on the lift: nothing is added to it. */
  readonly mayGrow: boolean;
}

/** The kinds of answer worth saying even when the plan stays as it is. */
const WORTH_SAYING = new Set(['setup_unreadable', 'return_finds_weight']);

function workFor(context: WeekContext, lift: WeekLift, swaps: SwapRead): LiftWork {
  const next = nextLoad(context, lift);
  const isSharp = swaps.noLoad.has(lift.exerciseId);
  const mayGrow = !isSharp && !swaps.noRise.has(lift.exerciseId);
  const planned = plannedWeight(lift);
  const said = WORTH_SAYING.has(next.reason.code) ? [next.reason] : [];
  const base = { lift, next, mayGrow, kept: said };
  if (isSharp) return { ...base, change: null };
  if (planned === 'differs') {
    const text = `${lift.exerciseId} has a different load on each day, so its loads are left to you.`;
    return { ...base, change: null, kept: [...said, reasonOf('load_differs_by_day', text)] };
  }
  const load = loadChange(lift, next, planned, mayGrow);
  return { ...base, change: load ?? (mayGrow ? repChange(context, lift, next) : null) };
}

/** The week's one weight for the lift, or `differs` when its days do not share one. */
function plannedWeight({ rows }: WeekLift): PlannedWeight | null | 'differs' {
  const [first, ...rest] = rows.map(({ row }) => row.weight);
  const same = rest.every((one) => one?.lbs === first?.lbs && one?.scale === first?.scale);
  return same ? (first ?? null) : 'differs';
}

function loadChange(
  { exerciseId, rows }: WeekLift,
  next: NextLoad,
  planned: PlannedWeight | null,
  mayGrow: boolean,
): ChangeOf<'load'> | null {
  const { load, reason, evidence, isRise } = next;
  if (load === null) return null;
  const held = isRise && !mayGrow;
  const to = held ? asLifted(load) : load;
  const isPlanned = planned?.lbs === to.lbs && planned.scale === to.scale;
  // A lift that did not earn a step is never raised to meet an old load either.
  const isHold = to.from.rule === 'last_working_sets';
  if (isPlanned || (isHold && isLighter(planned, to))) return null;
  const why = held
    ? reasonOf('load_waits_for_pain', 'It hurt last time, so no weight is added.')
    : reason;
  const repsBy = mayGrow ? repShift(rows, next) : 0;
  return {
    kind: 'load',
    key: `load/${exerciseId}/${evidence.join('+')}/${to.lbs}`,
    exerciseId,
    from: planned,
    to,
    ...(repsBy === 0 ? {} : { repsBy }),
    reason: why,
    evidence,
    basedOn: fingerprintOf(rows),
  };
}

const asLifted = (load: KnownLoad): KnownLoad => ({
  ...load,
  lbs: load.from.liftedLbs,
  from: { ...load.from, rule: 'last_working_sets' },
});

const isLighter = (planned: PlannedWeight | null, to: PlannedWeight): boolean =>
  planned !== null && planned.scale === to.scale && planned.lbs < to.lbs;

/** What a load change does to the reps: one more, or back to the bottom after a coarse step. */
function repShift(rows: WeekLift['rows'], { repGoal, repFloor }: NextLoad): number {
  const [first] = rows;
  const { repsLow: low, repsHigh: high } = first?.row ?? { repsLow: null, repsHigh: null };
  const isShared = rows.every(({ row }) => row.repsLow === low && row.repsHigh === high);
  if (!isShared || low === null) return 0;
  if (repGoal !== null) return Math.max(0, repGoal - (high ?? low));
  return repFloor === null ? 0 : Math.min(0, repFloor - low);
}

function repChange(
  { week }: WeekContext,
  { exerciseId, rows }: WeekLift,
  { evidence, repGoal, judgedDay, reason }: NextLoad,
): ChangeOf<'reps'> | null {
  const isJudgedDay = ({ dayId }: WeekLift['rows'][number]): boolean =>
    week.days.some((day) => day.dayId === dayId && day.weekday === judgedDay);
  const at = rows.find(isJudgedDay) ?? rows[0];
  const from = at?.row.repsHigh ?? at?.row.repsLow;
  if (repGoal === null || at === undefined || from === undefined || from === null) return null;
  if (repGoal <= from) return null;
  const text = `You reached your reps, and here one more is a better step than more weight.`;
  return {
    kind: 'reps',
    key: `reps/${exerciseId}/${evidence.join('+')}`,
    exerciseId,
    dayId: at.dayId,
    from,
    to: repGoal,
    reason:
      reason.code === 'rep_before_coarse_step'
        ? reason
        : reasonOf('rep_added', text, ['repsAddedPerWeek']),
    evidence,
    basedOn: fingerprintOf([at]),
  };
}

// --- sets ---

interface SetsRead {
  readonly changes: readonly ChangeOf<'sets' | 'load'>[];
  /** Lifts whose one change is now one of these, in place of a raise. */
  readonly changed: ReadonlySet<string>;
  readonly unknowns: readonly Unknown[];
}

type Recovery = Extract<LifterReport, { kind: 'recovery' }>;

/** The last thing said this week about how a muscle came back. */
function recoveryOf(context: WeekContext, muscle: TitanMuscleGroup): Recovery | undefined {
  return context.input.reports
    .filter((report): report is Recovery => report.kind === 'recovery')
    .filter((report) => report.muscle === muscle && saidThisWeek(context, report))
    .reduce<Recovery | undefined>(
      (last, next) => (last === undefined || next.on >= last.on ? next : last),
      undefined,
    );
}

function setChanges(context: WeekContext, work: readonly LiftWork[]): SetsRead {
  const eased = easedForSoreness(context, work);
  const changed = new Set(eased.map(({ exerciseId }) => exerciseId));
  const added = isReturning(context)
    ? { changes: [], unknowns: [] }
    : addedSets(
        context,
        work.filter(({ lift, change }) => change === null && !changed.has(lift.exerciseId)),
      );
  return { changes: [...eased, ...added.changes], changed, unknowns: added.unknowns };
}

const mostSets = ({ lift }: LiftWork): number => Math.max(...lift.rows.map(({ row }) => row.sets));

const LAST_TO_DROP = 3;

/**
 * Which lift a set comes off first: one with no change, then one that would go up. A lift planned
 * below what was just lifted comes after those, since losing its change takes it back down. One
 * that is clearly too light keeps its raise, and a cut in load is never given up.
 */
function dropOrder(work: LiftWork): number {
  const { change, next, mayGrow } = work;
  if (change === null) return 0;
  const isRaise = change.kind === 'reps' || next.isRise;
  if (!isRaise || (next.isTooLight && mayGrow)) return LAST_TO_DROP;
  return raiseFromBelow(work) === null ? 1 : 2;
}

/** The raise of a lift planned lighter than it was just lifted. After pain, lighter is right. */
function raiseFromBelow({ change, mayGrow }: LiftWork): ChangeOf<'load'> | null {
  if (!mayGrow || change?.kind !== 'load') return null;
  return isLighter(change.from, asLifted(change.to)) ? change : null;
}

/** One set less, or no more weight, on one lift for each muscle still sore at its next session. */
function easedForSoreness(
  context: WeekContext,
  work: readonly LiftWork[],
): ChangeOf<'sets' | 'load'>[] {
  const muscles = [...new Set(work.flatMap(({ lift }) => lift.muscles))];
  const eased = new Map<string, ChangeOf<'sets' | 'load'>>();
  for (const muscle of muscles) {
    const report = recoveryOf(context, muscle);
    if (report?.value !== 'still_sore') continue;
    const trains = work.filter(({ lift }) => lift.muscles.includes(muscle));
    if (trains.some(({ lift }) => eased.has(lift.exerciseId))) continue;
    const one = trains
      .filter((each) => mostSets(each) > 1 && dropOrder(each) < LAST_TO_DROP)
      .sort((a, b) => dropOrder(a) - dropOrder(b) || mostSets(b) - mostSets(a))[0];
    if (one === undefined) continue;
    eased.set(one.lift.exerciseId, easierFor(one, muscle, report.on));
  }
  return [...eased.values()];
}

function easierFor(
  work: LiftWork,
  muscle: TitanMuscleGroup,
  saidOn: string,
): ChangeOf<'sets' | 'load'> {
  const sore = `Your ${plain(muscle)} ${isPlural(muscle) ? 'were' : 'was'} still sore at the next session`;
  const raise = raiseFromBelow(work);
  if (raise !== null) return heldLoad(raise, sore);
  const { rows } = work.lift;
  const reason = reasonOf('set_dropped', `${sore}, so do a set less.`, ['setsDropped']);
  const at = rows.reduce((best, one) => (one.row.sets > best.row.sets ? one : best));
  return setChange(at, -COACH_NUMBERS.setsDropped.value, reason, [saidOn]);
}

/** The load just lifted, in place of a raise. */
function heldLoad({ repsBy: _, ...change }: ChangeOf<'load'>, sore: string): ChangeOf<'load'> {
  const to = asLifted(change.to);
  return {
    ...change,
    key: `load/${change.exerciseId}/${change.evidence.join('+')}/${to.lbs}`,
    to,
    reason: reasonOf('load_waits_for_soreness', `${sore}, so no weight is added.`),
  };
}

function setChange(
  at: WeekLift['rows'][number],
  step: number,
  reason: Reason,
  evidence: readonly string[],
): ChangeOf<'sets'> {
  const { exerciseId, sets } = at.row;
  return {
    kind: 'sets',
    key: `sets/${exerciseId}/${step}/${evidence.join('+')}`,
    exerciseId,
    dayId: at.dayId,
    from: sets,
    to: sets + step,
    reason,
    evidence,
    basedOn: fingerprintOf([at]),
  };
}

/**
 * One set for each lift that earned it, when its muscles came back and there is room. `trial` holds
 * every set offered so far, so the last offer fits even when all of them are taken.
 */
function addedSets(context: WeekContext, work: readonly LiftWork[]) {
  const earned = work.filter(({ next, mayGrow }) => mayGrow && next.setsUnlocked);
  const changes: ChangeOf<'sets'>[] = [];
  const unknowns: Unknown[] = [];
  const grown = new Set<TitanMuscleGroup>();
  let trial = context.week;
  for (const { lift, next } of earned) {
    const reports = lift.muscles.map((muscle) => recoveryOf(context, muscle));
    unknowns.push(...lift.muscles.filter((_m, at) => reports[at] === undefined).map(notSaid));
    const recovered =
      reports.length > 0 && reports.every((one) => one !== undefined && one.value !== 'still_sore');
    if (!recovered || lift.muscles.some((muscle) => grown.has(muscle))) continue;
    const step = COACH_NUMBERS.setsAdded.value;
    const at = lift.rows.find(({ row }) => fits(context, withSets(trial, row.rowId, step), lift));
    if (at === undefined) continue;
    trial = withSets(trial, at.row.rowId, step);
    lift.muscles.forEach((muscle) => grown.add(muscle));
    const text = 'Your sets were hard, you reached your reps, and you came back recovered.';
    const reason = reasonOf('set_added', text, ['setsAdded', 'liftsGainingASetPerMuscle']);
    changes.push(setChange(at, step, reason, next.evidence));
  }
  return { changes, unknowns };
}

/** Quads were; the chest was. */
const isPlural = (muscle: TitanMuscleGroup): boolean => muscle.endsWith('s');

const notSaid = (muscle: TitanMuscleGroup): Unknown => ({
  field: `recovery/${muscle}`,
  text: `Nobody has said how your ${plain(muscle)} recovered, so no set is added for it.`,
  ask: `Had your ${plain(muscle)} recovered by ${isPlural(muscle) ? 'their' : 'its'} last session?`,
});

const withSets = (week: PlannedWeek, rowId: string, step: number): PlannedWeek => ({
  ...week,
  days: week.days.map((day) => ({
    ...day,
    lifts: day.lifts.map((row) => (row.rowId === rowId ? { ...row, sets: row.sets + step } : row)),
  })),
});

/** Whether the lift, its muscles and every day it is on stay inside their limits. */
function fits({ input }: WeekContext, week: PlannedWeek, lift: WeekLift): boolean {
  const { perLift, perMuscle, perWeek } = setCeilings(input.tier);
  const days = week.days.filter((day) => day.lifts.some((r) => r.exerciseId === lift.exerciseId));
  const dayFits = (day: PlannedDay): boolean =>
    day.lifts.every((row) => row.exerciseId !== lift.exerciseId || row.sets <= perLift) &&
    lift.muscles.every((muscle) => setsFor(muscle, [day]) <= perMuscle) &&
    minutesOf(day) <= minutesAllowed(input);
  return (
    days.every(dayFits) &&
    (perWeek === null || lift.muscles.every((muscle) => setsFor(muscle, week.days) <= perWeek))
  );
}

const minutesOf = ({ lifts }: PlannedDay): number =>
  sessionMinutesOf(
    lifts.map(({ sets, restSec }) => ({ sets, restSec: restSec ?? DEFAULT_REST_SECONDS })),
  );

const setsFor = (muscle: TitanMuscleGroup, days: readonly PlannedDay[]): number =>
  days
    .flatMap(({ lifts }) => lifts)
    .filter(({ exerciseId }) => musclesOf(exerciseId).includes(muscle))
    .reduce((sum, { sets }) => sum + sets, 0);
