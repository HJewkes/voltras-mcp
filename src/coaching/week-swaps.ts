// Which lifts to swap out next week, and for what (VW-1300).
//
// Pain comes first: a sharp report swaps the lift at once, and a second joint report swaps it for
// one with another joint action. A disliked lift may go at any time, and a stalled one inside a
// block only when the lifter asks. A swap keeps the muscles the same, so it can never leave one
// short of sets or days, whatever else is accepted.

import type { Exercise } from '@voltras/workout-analytics';

import { UNIT_LADDER } from '../analytics/bar-target.js';
import { feelerStart } from '../analytics/feeler-ramp.js';
import { daysBetween } from '../analytics/re-entry.js';
import { barLiftKind } from '../exercises/bar-lift.js';
import { isLoggedLift } from '../exercises/logged-lift.js';
import { movementsOf } from './movements.js';
import { COACH_NUMBERS, type CoachNumberKey } from './numbers.js';
import { AVOID_UNKNOWN, COACH_CATALOG, GEAR_UNKNOWN, rankLifts } from './pick-lifts.js';
import type { LifterReport, Reason, StartingLoad, Unknown } from './types.js';
import {
  blockReports,
  fingerprintOf,
  isReturning,
  reasonOf,
  saidThisWeek,
  type ChangeOf,
  type WeekContext,
  type WeekLift,
} from './week-context.js';
import { musclesOf } from './week-days.js';
import { loadedSessions, unitsIn } from './week-loads.js';

type LiftReport = Exclude<LifterReport, { kind: 'recovery' }>;

export interface SwapRead {
  readonly changes: readonly ChangeOf<'swap'>[];
  readonly kept: readonly Reason[];
  readonly unknowns: readonly Unknown[];
  /** Lifts that hurt: their load never rises. */
  readonly noRise: ReadonlySet<string>;
  /** Lifts with sharp pain: no load is offered on them at all. */
  readonly noLoad: ReadonlySet<string>;
}

/** Why a lift should go, with the reports that say so. */
interface Wanted {
  readonly lift: WeekLift;
  readonly why: 'sharp' | 'joint' | 'dislike' | 'stall';
  readonly reports: readonly LiftReport[];
}

export const nameOf = (exerciseId: string): string =>
  COACH_CATALOG.find(({ id }) => id === exerciseId)?.name ?? exerciseId;

// --- what the lifter said ---

const isLiftReport = (report: LifterReport): report is LiftReport => report.kind !== 'recovery';

function reportsOn(context: WeekContext, exerciseId: string): LiftReport[] {
  return blockReports(context.input)
    .filter(isLiftReport)
    .filter((report) => report.exerciseId === exerciseId);
}

const isStalled = ({ history }: WeekLift): boolean =>
  history?.trend.trend === 'flat' || history?.trend.trend === 'declining';

function wantedFor(context: WeekContext, lift: WeekLift): Wanted | null {
  const reports = reportsOn(context, lift.exerciseId);
  const joint = reports.filter((report) => report.kind === 'joint');
  const sharp = joint.filter((report) => report.kind === 'joint' && report.sharp);
  if (sharp.length >= COACH_NUMBERS.sharpReportsBeforeSwap.value) {
    return { lift, why: 'sharp', reports: sharp };
  }
  if (joint.length >= COACH_NUMBERS.jointReportsBeforeSwap.value) {
    return { lift, why: 'joint', reports: joint };
  }
  // The weeks that are light on purpose are not the time to judge a lift.
  if (context.week.easy) return null;
  const dislikes = reports.filter(({ kind }) => kind === 'dislike');
  if (dislikes.length > 0) return { lift, why: 'dislike', reports: dislikes };
  const asked = reports.filter(({ kind }) => kind === 'swap_request');
  const stallCounts = isStalled(lift) && !isReturning(context);
  return asked.length > 0 && stallCounts ? { lift, why: 'stall', reports: asked } : null;
}

// --- what takes its place ---

export const sameMuscles = (a: string, b: string): boolean => {
  const [one, other] = [musclesOf(a), musclesOf(b)];
  return one.length === other.length && one.every((muscle) => other.includes(muscle));
};

/** An untagged lift may share the movement that hurts, so it does not count as another one. */
export function otherAction(from: string, to: string): boolean {
  const [hurts, next] = [movementsOf(from), movementsOf(to)];
  return hurts !== undefined && next !== undefined && !next.some((one) => hurts.includes(one));
}

function replacementFor(
  context: WeekContext,
  { lift, why }: Wanted,
  taken: ReadonlySet<string>,
): Exercise | undefined {
  const { input } = context;
  const [muscle] = lift.muscles;
  if (input.gear === null || muscle === undefined) return undefined;
  const hurts = why === 'sharp' || why === 'joint';
  return rankLifts({ ...input, gear: input.gear }, muscle).find(
    (one) =>
      !taken.has(one.id) &&
      sameMuscles(lift.exerciseId, one.id) &&
      (!hurts || otherAction(lift.exerciseId, one.id)) &&
      !(isReturning(context) && isLoggedLift(one)) &&
      reportsOn(context, one.id).every(({ kind }) => kind === 'swap_request'),
  );
}

/** A swapped-in lift starts from its own recent load, or from nothing. */
function openingLoad(context: WeekContext, { id, ...rest }: Exercise): StartingLoad {
  const history = context.input.lifts.find(({ exerciseId }) => exerciseId === id);
  if (history?.units === 'unreadable') return { kind: 'held', why: 'setup_unreadable' };
  const last = loadedSessions({ history }).at(-1);
  const age = last === undefined ? Infinity : daysBetween(last.on, context.on);
  if (last !== undefined && !isReturning(context) && age <= COACH_NUMBERS.recentHistoryDays.value) {
    const { lbs, scale } = last.top;
    const from = { rule: 'last_working_sets', on: last.on, liftedLbs: lbs } as const;
    return { kind: 'known', lbs, scale, from };
  }
  const units = unitsIn(barLiftKind(id) === null ? 'each_unit' : 'bar_total');
  const ladder = {
    ...UNIT_LADDER,
    stepLbs: UNIT_LADDER.stepLbs * units,
    minLbs: UNIT_LADDER.minLbs * units,
  };
  return {
    kind: 'find_it',
    start: isLoggedLift({ id, ...rest }) ? null : feelerStart(null, ladder),
    topSetRir: COACH_NUMBERS.findItTopSetRir.value,
  };
}

// --- the offers ---

const WHY: Record<Wanted['why'], { readonly text: string; readonly numbers: CoachNumberKey[] }> = {
  sharp: { text: 'you felt sharp pain on it', numbers: ['sharpReportsBeforeSwap'] },
  joint: {
    text: 'a joint has bothered you on it more than once',
    numbers: ['jointReportsBeforeSwap'],
  },
  dislike: { text: 'you said you do not like it', numbers: [] },
  stall: { text: 'it has stopped going up and you asked for a change', numbers: [] },
};

function swapOf(context: WeekContext, { lift, why, reports }: Wanted, to: Exercise) {
  const { text, numbers } = WHY[why];
  const evidence = [...new Set(reports.map(({ on }) => on))];
  const change: ChangeOf<'swap'> = {
    kind: 'swap',
    key: `swap/${lift.exerciseId}/${why}/${evidence.join('+')}`,
    from: lift.exerciseId,
    to: to.id,
    load: openingLoad(context, to),
    reason: reasonOf(
      `swap_${why}`,
      `${to.name} trains the same muscles as ${nameOf(lift.exerciseId)}, and ${text}.`,
      numbers,
    ),
    evidence,
    basedOn: fingerprintOf(lift.rows),
  };
  return change;
}

/** How many lifts may still change for taste or a stall. Swaps for pain are never held back. */
function swapsLeft({ input, week }: WeekContext, lifts: readonly WeekLift[]): number {
  const first = input.plan.reduce((a, b) => (b.index < a.index ? b : a), week);
  const opening = new Set(
    first.days.flatMap((day) => day.lifts.map(({ exerciseId }) => exerciseId)),
  );
  const already = lifts.filter(({ exerciseId }) => !opening.has(exerciseId)).length;
  const share = COACH_NUMBERS[swapShareKey(input.tier)].value;
  return Math.floor(opening.size * share) - already;
}

const swapShareKey = (tier: string) =>
  tier === 'beginner' ? ('beginnerMostSwappedShare' as const) : ('mostSwappedShare' as const);

function keptFor(context: WeekContext, lift: WeekLift): Reason[] {
  const name = nameOf(lift.exerciseId);
  const reports = reportsOn(context, lift.exerciseId);
  const fresh = (kind: LiftReport['kind']): boolean =>
    reports.some((report) => report.kind === kind && saidThisWeek(context, report));
  if (fresh('joint')) {
    const text =
      `A joint bothered you on ${name}. Keep the lift and its load, and work on your form ` +
      'first. If it happens again, the lift is swapped.';
    return [reasonOf('joint_first_report', text, ['jointReportsBeforeSwap'])];
  }
  if (context.week.easy || isReturning(context)) return [];
  if (fresh('swap_request')) {
    const why =
      lift.history?.trend.trend === 'progressing'
        ? 'is still going up, so finish the block on it'
        : 'has too little history to say whether it has stalled, so it stays for now';
    return [reasonOf('swap_not_needed', `${name} ${why}.`)];
  }
  const text = `${name} has stopped going up. It can be swapped when this block ends, or now if you ask.`;
  return isStalled(lift) ? [reasonOf('stall_waits', text)] : [];
}

function noReplacement({ lift, why }: Wanted): Reason {
  const name = nameOf(lift.exerciseId);
  const advice = why === 'sharp' ? ` Leave ${name} out while it hurts.` : '';
  const text = `No other lift you can do trains just the same muscles as ${name}.${advice}`;
  return reasonOf(`no_swap_${why}`, text);
}

const ORDER: readonly Wanted['why'][] = ['sharp', 'joint', 'dislike', 'stall'];

export function proposeSwaps(context: WeekContext, lifts: readonly WeekLift[]): SwapRead {
  const { input } = context;
  const wanted = lifts
    .flatMap((lift) => wantedFor(context, lift) ?? [])
    .sort((a, b) => ORDER.indexOf(a.why) - ORDER.indexOf(b.why));
  const isWanted = new Set(wanted.map(({ lift }) => lift.exerciseId));
  const kept = lifts
    .filter(({ exerciseId }) => !isWanted.has(exerciseId))
    .flatMap((lift) => keptFor(context, lift));
  const taken = new Set(lifts.map(({ exerciseId }) => exerciseId));
  const changes: ChangeOf<'swap'>[] = [];
  let left = swapsLeft(context, lifts);
  for (const want of input.gear === null ? [] : wanted) {
    const isForPain = want.why === 'sharp' || want.why === 'joint';
    if (!isForPain && left <= 0) {
      const key = swapShareKey(input.tier);
      const text = `${nameOf(want.lift.exerciseId)} stays: enough lifts have changed in this block.`;
      kept.push(reasonOf('swap_limit', text, [key]));
      continue;
    }
    const to = replacementFor(context, want, taken);
    if (to === undefined) {
      kept.push(noReplacement(want));
      continue;
    }
    taken.add(to.id);
    left -= 1;
    changes.push(swapOf(context, want, to));
  }
  return { changes, kept, unknowns: unknownsFor(context, wanted), ...painOf(context, lifts) };
}

const unknownsFor = ({ input }: WeekContext, wanted: readonly Wanted[]): Unknown[] =>
  wanted.length === 0
    ? []
    : [
        ...(input.gear === null ? [GEAR_UNKNOWN] : []),
        ...(input.avoid === null ? [AVOID_UNKNOWN] : []),
      ];

function painOf(context: WeekContext, lifts: readonly WeekLift[]) {
  const withPain = (count: (report: LiftReport) => boolean): Set<string> =>
    new Set(
      lifts
        .map(({ exerciseId }) => exerciseId)
        .filter((id) => reportsOn(context, id).some((report) => count(report))),
    );
  const repeated = new Set(
    lifts.filter((l) => wantedFor(context, l)?.why === 'joint').map((l) => l.exerciseId),
  );
  const fresh = withPain((report) => report.kind === 'joint' && saidThisWeek(context, report));
  return {
    noRise: new Set([...fresh, ...repeated]),
    noLoad: withPain((report) => report.kind === 'joint' && report.sharp),
  };
}
