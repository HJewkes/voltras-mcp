// What the start screen says about today's workout (VW-1273), from the server's own answer. Pure.

import type { UnfinishedWorkout } from '../../../control/continue-workout.js';
import type {
  TodaysExercise,
  TodaysWorkout,
} from '../../../dashboard/read-models/todays-workout.js';
import { LOAD_LINES, TODAY_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { localDate } from '../../../analytics/training-days.js';
import { formatMass, type MassUnit } from '../../live/mass';
import type { SessionModel } from '../../live/model';
import { mapPlannedExercises } from '../../live/live-view';
import { loggedScaleLbs, shownPlannedLbs } from '../../../dashboard/spa/planned-weight-text';
import { dayText } from '../../../dashboard/spa/weight/weight-model';

/**
 * The session the rail draws before there is one: today's plan, with every lift still to come, and
 * the clock a workout started now would have. So Start moves no row. A workout that a restart `cutOff`
 * keeps its own start and its finished sets.
 */
export function withTodaysPlan(
  session: SessionModel,
  today: TodaysWorkout,
  nowMs: number,
  cutOff: UnfinishedWorkout | null = null,
): SessionModel {
  const { name, plannedMinutes, exercises } = today;
  const plannedExercises = mapPlannedExercises(today);
  if (plannedMinutes === null) return { ...session, title: name, plannedExercises };
  const planned = setsIn(exercises);
  const left = Math.max(0, planned - (cutOff?.setsDone ?? 0));
  const startedMs = cutOff === null ? nowMs : Date.parse(cutOff.startedAt);
  const minutesLeft = planned === 0 ? plannedMinutes : (plannedMinutes * left) / planned;
  const sessionPace = {
    plannedMinutes,
    elapsedMinutes: Math.max(0, (nowMs - startedMs) / 60_000),
    plannedSetsRemaining: left,
    projectedEndAt: new Date(nowMs + minutesLeft * 60_000).toISOString(),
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
  if (changeLbs === 0) return LINES.same.text;
  const line = changeLbs > 0 ? LINES.up : LINES.down;
  const plannedLbs = shownPlannedLbs(loggedScaleLbs(weightLbs, weightReading), weightReading);
  const each = weightReading?.counts === 'pair' || weightReading?.counts === 'each_dumbbell';
  const load = `${changeAmount(plannedLbs, changeLbs, unit)}${each ? ' each' : ''}`;
  return fillSlots(line.text, { load });
}

/** In kg, the difference between the two loads as shown, so it adds up with the number beside it. */
function changeAmount(plannedLbs: number, changeLbs: number, unit: MassUnit): string {
  if (unit === 'lbs') return `${Math.abs(changeLbs)} lb`;
  const lastLbs = plannedLbs - changeLbs;
  const kg = Math.abs(formatMass(plannedLbs, unit).value - formatMass(lastLbs, unit).value);
  return kg === 0 ? 'less than 1 kg' : `${kg} kg`;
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
