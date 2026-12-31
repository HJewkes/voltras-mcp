// What the start screen says about today's workout (VW-1273), from the server's own answer. Pure.

import type { TodaysExercise, TodaysWorkout } from '../../read-models/todays-workout.js';
import { LOAD_LINES, TODAY_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { localDate } from '../../../analytics/training-days.js';
import { formatMass, type MassUnit } from '../live-page/mass';
import type { SessionModel } from '../live-page/model';
import { mapPlannedExercises } from '../panels/live-view';
import { dayText } from '../weight/weight-model';

/**
 * The session the rail draws before there is one: today's plan, with every lift still to come, and
 * the clock a workout started now would have. So Start moves no row.
 */
export function withTodaysPlan(
  session: SessionModel,
  today: TodaysWorkout,
  nowMs: number,
): SessionModel {
  const { name, plannedMinutes, exercises } = today;
  const plannedExercises = mapPlannedExercises(today);
  if (plannedMinutes === null) return { ...session, title: name, plannedExercises };
  const sessionPace = {
    plannedMinutes,
    elapsedMinutes: 0,
    plannedSetsRemaining: setsIn(exercises),
    projectedEndAt: new Date(nowMs + plannedMinutes * 60_000).toISOString(),
    state: 'idle' as const,
    slipMinutes: 0,
  };
  return { ...session, title: name, plannedExercises, sessionPace };
}

const setsIn = (exercises: readonly TodaysExercise[]): number =>
  exercises.reduce((sum, exercise) => sum + exercise.sets, 0);

export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

export function plannedCounts(exercises: readonly TodaysExercise[]): Record<string, string> {
  return { exercises: count(exercises.length, 'exercise'), sets: count(setsIn(exercises), 'set') };
}

/**
 * What a lift says about its load, in the unit the loads beside it are in. Null when the log has
 * nothing to compare it with, so an unknown never reads as "same".
 */
export function loadNote(exercise: TodaysExercise, unit: MassUnit): string | null {
  const { weightLbs, weightReading, changeLbs } = exercise;
  if (weightLbs == null) return LOAD_LINES.noOffer.text;
  if (changeLbs === undefined) return null;
  const plannedLbs = weightReading?.eachLbs === undefined ? weightLbs : weightReading.eachLbs * 2;
  const change = shownChange(plannedLbs, changeLbs, unit);
  if (change === 0) return LINES.same.text;
  const line = change > 0 ? LINES.up : LINES.down;
  return fillSlots(line.text, { load: `${Math.abs(change)} ${unit === 'kg' ? 'kg' : 'lb'}` });
}

/** In kg, the difference between the two loads as shown, so it adds up with the number beside it. */
function shownChange(plannedLbs: number, changeLbs: number, unit: MassUnit): number {
  if (unit === 'lbs') return changeLbs;
  return formatMass(plannedLbs, unit).value - formatMass(plannedLbs - changeLbs, unit).value;
}

/** `Plan made Nov 12`, for a plan old enough to need its date. */
export function oldPlanWords({ oldPlanFrom }: TodaysWorkout): string | null {
  if (oldPlanFrom === undefined) return null;
  return fillSlots(LINES.oldPlan.text, { date: dateText(oldPlanFrom) });
}

/** `Nov 12`, from a local date. */
export function dateText(date: string): string {
  return dayText(date, localDate(new Date().toISOString()));
}
