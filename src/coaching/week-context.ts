// What the weekly rules read before they propose anything (VW-1300): which week they are for,
// whether the lifter is coming back from a break, and which days were light on purpose.

import {
  lastClosedBreak,
  selectReEntry,
  selectReturnRamp,
  type ReEntryRead,
} from '../analytics/re-entry.js';
import type { TitanMuscleGroup } from '../exercises/muscle-map.js';
import { addDays } from '../plan/block-calendar.js';
import type {
  LifterReport,
  LiftHistory,
  PlannedLift,
  PlannedWeek,
  Reason,
  WeekChange,
  WeekInput,
} from './types.js';
import { musclesOf } from './week-days.js';

/** A break still being returned from. */
export interface ReturnNow {
  readonly phase: 'window' | 'ramp';
  /** The first training day back, or the day asked about when the break is still open. */
  readonly firstBack: string;
  /** What the window scales an old load by. `null`: no old load may be scaled. */
  readonly factor: number | null;
}

export interface WeekContext {
  readonly input: WeekInput;
  readonly finished: PlannedWeek;
  /** The week the changes are for. */
  readonly week: PlannedWeek;
  /** The day the loads are judged for. */
  readonly on: string;
  readonly returning: ReturnNow | null;
}

/** One lift of the week the changes are for, with everything known about it. */
export interface WeekLift {
  readonly exerciseId: string;
  readonly muscles: readonly TitanMuscleGroup[];
  readonly rows: readonly { readonly dayId: string; readonly row: PlannedLift }[];
  readonly history: LiftHistory | undefined;
}

/** `null` when there is no finished week to learn from, or no week left to change. */
export function readContext(input: WeekInput): WeekContext | null {
  const weekAt = (at: number) => input.plan.find(({ index }) => index === at);
  const finished = weekAt(input.finished);
  const week = weekAt(input.finished + 1);
  if (finished === undefined || week === undefined) return null;
  const on = input.today > week.startsOn ? input.today : week.startsOn;
  return { input, finished, week, on, returning: returnOn(input, on) };
}

function returnOn({ trainingDays, returning }: WeekInput, on: string): ReturnNow | null {
  const own = selectReEntry({ trainingDays, today: on });
  const inWindow = (read: ReEntryRead | null): read is ReEntryRead =>
    read !== null && read.rule !== null && on <= (read.windowEndsOn ?? on);
  // A declared break is in the caller's read only: no training day shows it.
  const read = own.rule === null ? returning : own;
  const closed = lastClosedBreak(trainingDays);
  if (inWindow(read)) {
    const back = closed?.endsOn ?? trainingDays[0] ?? on;
    const firstBack = read.phase === 'in_gap' ? on : back;
    return { phase: 'window', firstBack, factor: read.rule?.value.loadFactor ?? null };
  }
  // The dates of a climb do not depend on the load, so any load shows whether one is running.
  const ramp = selectReturnRamp({ trainingDays, today: on, preBreakLoadLbs: 1 });
  if (ramp === null || closed === null) return null;
  return { phase: 'ramp', firstBack: closed.endsOn, factor: null };
}

/** The caller's own word counts too: it may know of a return the training days do not show. */
export const isReturning = ({ returning, input }: WeekContext): boolean =>
  returning !== null || input.fatigue.reEntryActive;

export function liftsOf({ week, input }: WeekContext): WeekLift[] {
  const rows = week.days.flatMap(({ dayId, lifts }) => lifts.map((row) => ({ dayId, row })));
  const ids = [...new Set(rows.map(({ row }) => row.exerciseId))];
  return ids.map((exerciseId) => ({
    exerciseId,
    muscles: musclesOf(exerciseId),
    rows: rows.filter(({ row }) => row.exerciseId === exerciseId),
    history: input.lifts.find((lift) => lift.exerciseId === exerciseId),
  }));
}

const inWeek = (week: PlannedWeek, date: string): boolean =>
  date >= week.startsOn && date < addDays(week.startsOn, 7);

/** The start of every easy change's key, so a later week can tell which weeks were eased. */
export const easyKeyFor = ({ startsOn }: PlannedWeek): string => `easy/${startsOn}/`;

/** Whether a day was light on purpose: a planned easy week, or one the lifter agreed to ease. */
export function wasEased(
  { plan, answered }: Pick<WeekInput, 'plan' | 'answered'>,
  date: string,
): boolean {
  const week = plan.find((one) => inWeek(one, date));
  if (week === undefined) return false;
  const key = easyKeyFor(week);
  return week.easy || answered.some((a) => a.response === 'accepted' && a.key.startsWith(key));
}

/** What the lifter said since this block began. A report from an earlier block is settled. */
export function blockReports({ plan, reports }: WeekInput): LifterReport[] {
  const starts = plan.map(({ startsOn }) => startsOn).sort();
  return reports.filter(({ on }) => on >= (starts[0] ?? on));
}

export const saidThisWeek = ({ finished }: WeekContext, { on }: LifterReport): boolean =>
  on >= finished.startsOn;

// --- shared by the offers ---

/** One kind of change. `reps` and `sets` share a shape, so the kind is narrowed as well. */
export type ChangeOf<K extends WeekChange['kind'], C = WeekChange> = C extends WeekChange
  ? Extract<K, C['kind']> extends never
    ? never
    : C & { readonly kind: Extract<K, C['kind']> }
  : never;

/** Fingerprint of plan rows, whole: any edit to one of them makes the change stale. */
export const fingerprintOf = (rows: WeekLift['rows']): string =>
  JSON.stringify(rows.map(({ dayId, row }) => [dayId, row]));

export const reasonOf = (code: string, text: string, numbers: Reason['numbers'] = []): Reason => ({
  code,
  text,
  numbers,
});

export const plain = (slug: string): string => slug.replaceAll('_', ' ');
