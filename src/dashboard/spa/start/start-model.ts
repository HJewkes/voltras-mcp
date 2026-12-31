// What the start screen says about today's workout (VW-1273), from the server's own answer. Pure.

import type { TodaysExercise, TodaysWorkout } from '../../read-models/todays-workout.js';
import { LOAD_LINES, TODAY_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { localDate } from '../../../analytics/training-days.js';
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

/** Null when nobody knows, so an unknown never reads as "same". */
export function changeWords(changeLbs: number | undefined): string | null {
  if (changeLbs === undefined) return null;
  if (changeLbs === 0) return LINES.same.text;
  const line = changeLbs > 0 ? LINES.up : LINES.down;
  return fillSlots(line.text, { lbs: String(Math.abs(changeLbs)) });
}

/** What a lift says about its load, or null when the log has nothing to compare it with. */
export function loadNote({ weightLbs, changeLbs }: TodaysExercise): string | null {
  return weightLbs == null ? LOAD_LINES.noOffer.text : changeWords(changeLbs);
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
