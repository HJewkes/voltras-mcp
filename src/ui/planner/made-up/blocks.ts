// The nine blocks of the made-up year, and what each week asks for. The week-by-week results are
// written by hand, not by the coaching rules.

import { programmedRampStepLbs } from '../../../analytics/goal-band.js';
import type { BlockGoal, LoadSource, Reason } from '../../../coaching/types.js';
import { addDays, daysBetween } from '../dates.js';
import type { SinceLast, YesNo } from '../types.js';
import { isBig, specFor, type LiftSpec, type Reps } from './lifts.js';

export interface BlockSpec {
  readonly id: string;
  readonly name: string;
  readonly goal: BlockGoal;
  readonly start: string;
  readonly weeks: number;
}

const block = (
  id: string,
  name: string,
  goal: BlockGoal,
  start: string,
  weeks: number,
): BlockSpec => ({ id, name, goal, start, weeks });

export const CURRENT = block('b9', 'Chest and back', 'hypertrophy', '2026-12-28', 6);
export const PAST_BLOCKS: readonly BlockSpec[] = [
  block('b1', 'Getting started', 'hypertrophy', '2026-01-12', 6),
  block('b2', 'First strength block', 'strength', '2026-02-23', 5),
  block('b3', 'Legs first', 'hypertrophy', '2026-03-30', 6),
  block('b4', 'Squat and press', 'strength', '2026-05-18', 6),
  block('b5', 'Shoulders and arms', 'hypertrophy', '2026-06-29', 6),
  block('b6', 'Heavy rows', 'strength', '2026-08-24', 6),
  block('b7', 'Back focus', 'hypertrophy', '2026-10-05', 6),
  block('b8', 'Year-end strength', 'strength', '2026-11-16', 5),
];
export const NEXT_ID = 'b10';
export const NEXT_START = '2027-02-08';

export type DayKey = 'upperA' | 'lowerA' | 'upperB' | 'lowerB';
export const DAYS: readonly {
  readonly key: DayKey;
  readonly name: string;
  readonly weekday: number;
  readonly lifts: readonly string[];
}[] = [
  {
    key: 'upperA',
    name: 'Upper A',
    weekday: 0,
    lifts: ['chest-press', 'row', 'chest-fly', 'pulldown', 'lateral-raise'],
  },
  { key: 'lowerA', name: 'Lower A', weekday: 1, lifts: ['squat', 'pull-through', 'db-curl'] },
  {
    key: 'upperB',
    name: 'Upper B',
    weekday: 3,
    lifts: ['incline-press', 'one-arm-row', 'high-fly', 'straight-arm', 'pushdown'],
  },
  {
    key: 'lowerB',
    name: 'Lower B',
    weekday: 5,
    lifts: ['rdl', 'kickback', 'cable-curl', 'face-pull'],
  },
];
const liftsOn = (day: DayKey): readonly string[] =>
  DAYS.find(({ key }) => key === day)?.lifts ?? [];

/** One planned lift before it is dressed for a screen. */
export interface PlanRow {
  readonly liftId: string;
  readonly sets: number;
  readonly reps: Reps;
  /** `null`: no history, so the first session finds it. */
  readonly load: number | null;
  /** `estimate` is a later week, worked out and not decided. `chosen` is the lifter's own number. */
  readonly state: 'settled' | 'estimate' | 'chosen';
  readonly rule: LoadSource['rule'];
  readonly since: SinceLast;
  readonly reason: Reason;
}

export const because = (code: string, text: string, numbers: Reason['numbers'] = []): Reason => ({
  code,
  text,
  numbers,
});

/** A fixed number from 0 to 1 for a name, so the year is the same on every visit. */
export function chance(name: string): number {
  let hash = 2166136261;
  for (const letter of name) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 2246822507);
  hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

const YEAR_START = '2026-01-12';
const YEAR_DAYS = daysBetween(YEAR_START, '2027-01-04');
function strengthAt({ from, stallsAt }: LiftSpec, day: string): number {
  const share = Math.min(Math.max(0, daysBetween(YEAR_START, day)) / YEAR_DAYS, stallsAt);
  return from + (1 - from) * (share / stallsAt) ** 0.85;
}

export const STRENGTH_REPS: Reps = [5, 8];
const STRENGTH_LOAD = 1.06;
const toStep = (load: number, step: number): number => Math.round(load / step) * step;

export const easyReps = ([low, high]: Reps): Reps => [Math.ceil(low / 2), Math.ceil(high / 2)];
/** Half the sets, reps and load (VW-1300). */
export function easyOf(spec: LiftSpec, row: { sets: number; load: number | null }) {
  const grain = spec.kind === 'bar' ? 2 : spec.step;
  return {
    sets: Math.ceil(row.sets / 2),
    load: row.load === null ? null : Math.floor(row.load / 2 / grain) * grain,
  };
}
export const EASY = because('easy_week', 'Easy week: half the sets, reps and load.', [
  'easyWeekShare',
]);

const LOWER = new Set(['squat', 'rdl', 'pull-through']);
/** The rules' yearly pace, shown in the steps a review can offer. Dumbbells have no rule: flat. */
export function projected(spec: LiftSpec, load: number | null, weeksOn: number): number | null {
  if (load === null || spec.kind === 'pair') return load;
  const big = isBig(spec) ? 'upper_compound' : 'isolation';
  const kind = LOWER.has(spec.id) ? 'lower_compound' : big;
  const rise = programmedRampStepLbs(load, kind, 'intermediate') * weeksOn;
  return load + Math.floor(rise / spec.step) * spec.step;
}
export const ESTIMATE = because('estimate', 'Each weekly review sets it from what you lifted.');

const NOT_KNOWN: SinceLast = { kind: 'not_known' };

/** A finished block's plan for one week. */
export function pastPlan(spec: BlockSpec, week: number, day: DayKey): PlanRow[] {
  return liftsOn(day).map((liftId) => {
    const lift = specFor(liftId);
    const isHeavy = spec.goal === 'strength' && isBig(lift);
    const ramp = 1 + ((week - 1) / (spec.weeks - 1) - 0.6) * 0.07;
    const full = lift.load * strengthAt(lift, addDays(spec.start, (week - 1) * 7)) * ramp;
    const grain = lift.kind === 'bar' ? 2 : lift.step;
    const load = toStep(full * (isHeavy ? STRENGTH_LOAD : 1), grain);
    const sets = week === 1 ? 2 : 3;
    const reps = isHeavy ? STRENGTH_REPS : lift.reps;
    const common = { liftId, state: 'settled', since: NOT_KNOWN } as const;
    if (week === spec.weeks) {
      const easy = easyOf(lift, { sets, load });
      return { ...common, ...easy, reps: easyReps(reps), rule: 'weekly_step', reason: EASY };
    }
    const reason = because('week_before', 'Set from the week before.');
    const rule = week === 1 ? 'last_block' : 'weekly_step';
    return { ...common, sets, reps, load, rule, reason };
  });
}

/** What each week's review settled on, week 1 to 5. The easy week is half of week 5. */
const NOW_LOADS: Record<string, readonly number[]> = {
  'chest-press': [130, 135, 140, 145, 150],
  row: [145, 150, 155, 160, 165],
  'chest-fly': [50, 50, 45, 45, 50],
  pulldown: [130, 130, 130, 135, 140],
  'lateral-raise': [20, 20, 20, 20, 20],
  squat: [182, 186, 190, 194, 198],
  'pull-through': [70, 75, 75, 80, 80],
  'db-curl': [30, 30, 30, 30, 30],
  'incline-press': [95, 95, 95, 95, 95],
  'one-arm-row': [70, 70, 70, 75, 75],
  'high-fly': [35, 35, 35, 40, 40],
  'straight-arm': [55, 55, 55, 60, 60],
  pushdown: [60, 60, 60, 65, 65],
  rdl: [162, 166, 166, 170, 174],
  kickback: [30, 30, 30, 35, 35],
  'cable-curl': [50, 50, 50, 55, 55],
  'face-pull': [50, 50, 50, 50, 50],
};
const plannedLoad = (liftId: string, week: number): number => NOW_LOADS[liftId]?.[week - 1] ?? 0;

/** Every lift starts at two sets. These got a third in a weekly review. */
const THIRD_SET_FROM: Record<string, number> = { 'chest-press': 2, row: 2, squat: 2, pulldown: 3 };

const NOW_REPS: Record<string, readonly (readonly number[])[]> = {
  'chest-press': [
    [10, 10],
    [10, 10, 10],
    [10, 10, 10],
    [10, 10, 10],
    [9, 8, 8],
  ],
  row: [
    [10, 10],
    [10, 10, 10],
    [10, 10, 10],
    [10, 10, 10],
    [10, 9, 9],
  ],
  'chest-fly': [
    [12, 9],
    [11, 8],
    [14, 12],
    [15, 15],
    [13, 11],
  ],
  pulldown: [
    [10, 9],
    [10, 10],
    [10, 10, 10],
    [10, 10, 10],
    [9, 8, 8],
  ],
  'lateral-raise': [
    [15, 12],
    [15, 13],
    [15, 13],
    [15, 14],
    [15, 14],
  ],
  squat: [
    [10, 10],
    [10, 10, 10],
    [10, 10, 10],
    [10, 10, 10],
    [9, 8, 8],
  ],
  'pull-through': [
    [12, 12],
    [12, 10],
    [12, 12],
    [12, 11],
    [12, 11],
  ],
  'db-curl': [
    [12, 10],
    [12, 10],
    [12, 11],
    [12, 11],
    [12, 11],
  ],
  'incline-press': [
    [10, 8],
    [10, 8],
    [10, 8],
    [9, 8],
    [9, 8],
  ],
  'one-arm-row': [
    [12, 10],
    [12, 11],
    [12, 12],
    [12, 10],
    [12, 11],
  ],
  'high-fly': [
    [15, 12],
    [15, 14],
    [15, 15],
    [13, 11],
    [14, 12],
  ],
  'straight-arm': [
    [15, 12],
    [15, 14],
    [15, 15],
    [13, 11],
    [14, 12],
  ],
  pushdown: [
    [12, 10],
    [12, 11],
    [12, 12],
    [12, 10],
    [12, 11],
  ],
  rdl: [
    [10, 10],
    [10, 9],
    [10, 10],
    [10, 10],
    [9, 8],
  ],
  kickback: [
    [15, 12],
    [15, 13],
    [15, 15],
    [13, 11],
    [14, 12],
  ],
  'cable-curl': [
    [12, 10],
    [12, 11],
    [12, 12],
    [11, 10],
    [12, 10],
  ],
  'face-pull': [
    [14, 12],
    [14, 12],
    [14, 12],
    [14, 12],
    [14, 12],
  ],
};
export const nowReps = ({ liftId, sets, reps }: PlanRow, week: number): number[] =>
  Array.from({ length: sets }, (_, i) => NOW_REPS[liftId]?.[week - 1]?.[i] ?? reps[1]);

/** One thing the week 2 review offers to change from week 3 on. */
export interface Change {
  readonly key: string;
  readonly liftId: string;
  readonly kind: 'load' | 'sets';
  readonly from: number;
  readonly to: number;
  readonly reason: Reason;
  readonly ifDeclined: string;
}
const change = (
  kind: Change['kind'],
  liftId: string,
  [from, to]: readonly [number, number],
  why: string,
  ifDeclined: string,
): Change => ({
  key: `week-3/${liftId}/${kind}`,
  ...{ liftId, kind, from, to, ifDeclined },
  reason: because(to > from ? 'made_every_rep' : 'fell_short_twice', why),
});
export const CHANGES: readonly Change[] = [
  change(
    'load',
    'chest-press',
    [135, 140],
    'You made all 3 sets of 10 at 135 lb.',
    'Stay at 135 lb',
  ),
  change('load', 'row', [150, 155], 'You made all 3 sets of 10 at 150 lb.', 'Stay at 150 lb'),
  change(
    'load',
    'squat',
    [186, 190],
    'You made all 3 sets of 10 at 186 lb total.',
    'Stay at 186 lb total',
  ),
  change(
    'sets',
    'pulldown',
    [2, 3],
    'You made every rep, and you said your back had recovered.',
    'Stay at 2 sets',
  ),
  change(
    'load',
    'chest-fly',
    [50, 45],
    'Your last set fell short two weeks in a row: 9, then 8, of 10.',
    'Stay at 50 lb',
  ),
];

const STEADY: Record<string, string> = {
  'lateral-raise': 'Same again: your last set was 13 of 15.',
  'incline-press': 'Same again: 10, then 8 last time.',
  'face-pull': 'Same again: 14, then 12 last time.',
};

/** What the reviews so far have settled. */
export interface Known {
  readonly answers: Readonly<Record<string, YesNo>>;
  /** The last week whose loads are settled. */
  readonly week: number;
}

export const nowPlan = (week: number, day: DayKey, known: Known): PlanRow[] =>
  liftsOn(day).map((id) => nowRow(specFor(id), week, known));

function nowRow(spec: LiftSpec, week: number, known: Known): PlanRow {
  const state = week > known.week ? 'estimate' : 'settled';
  if (week === CURRENT.weeks) {
    const last = nowRow(spec, week - 1, known);
    const easy = { ...easyOf(spec, last), reps: easyReps(spec.reps) };
    return { ...last, ...easy, state, since: NOT_KNOWN, reason: EASY };
  }
  if (state === 'settled') return settledRow(spec, week, known);
  const base = nowRow(spec, known.week, known);
  const load = projected(spec, base.load, week - known.week);
  return { ...base, load, state, since: NOT_KNOWN, reason: ESTIMATE };
}

function settledRow({ id, reps }: LiftSpec, week: number, { answers }: Known): PlanRow {
  const offered = week === 3 ? CHANGES.find(({ liftId }) => liftId === id) : undefined;
  const isTaken = offered !== undefined && answers[offered.key] === 'accepted';
  const before = plannedLoad(id, week - 1);
  const isHeld = offered?.kind === 'load' && !isTaken;
  const load = isHeld ? before : plannedLoad(id, week);
  const isThird = week >= (THIRD_SET_FROM[id] ?? Infinity);
  const sets = isThird && !(offered?.kind === 'sets' && !isTaken) ? 3 : 2;
  const moreSets = offered?.kind === 'sets' && isTaken ? offered.to - offered.from : 0;
  return {
    ...{ liftId: id, sets, reps, load, state: 'settled' },
    rule: week === 1 ? 'last_block' : 'weekly_step',
    since: week === 1 ? NOT_KNOWN : sinceLast(load - before, moreSets),
    reason: isTaken ? offered.reason : steadyReason(id, week, load - before, offered !== undefined),
  };
}
function sinceLast(byLbs: number, moreSets: number): SinceLast {
  if (moreSets !== 0) return { kind: 'sets', by: moreSets };
  return byLbs === 0 ? { kind: 'same' } : { kind: 'load', byLbs };
}
function steadyReason(id: string, week: number, step: number, isOffered: boolean): Reason {
  if (week === 1) return because('last_block', 'What you lifted in week 2 of the block before.');
  if (isOffered) return because('as_planned', 'Same as last week.');
  if (step > 0) return because('made_every_rep', 'You made every rep the week before.');
  const steady = week === 3 ? STEADY[id] : undefined;
  return because(
    'same_again',
    steady ?? `Same again until every set reaches ${specFor(id).reps[1]}.`,
  );
}
