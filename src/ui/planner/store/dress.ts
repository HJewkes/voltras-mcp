// Plan rows as the screens show them (VW-1298).

import { localMidnightIso } from '../../../analytics/training-days.js';
import { estimateSessionMinutes } from '../../../dashboard/read-models/session-pace.js';
import { loadChange } from '../../../dashboard/read-models/load-change.js';
import { readLastSession } from '../../../dashboard/read-models/session-previous.js';
import { reasonFromKept } from '../../../coaching/load-reasons.js';
import type { BlockGoal, Reason } from '../../../coaching/types.js';
import { eachDumbbell } from '../../../plan/planned-scale.js';
import type { LiftUnits } from '../../../plan/lift-units.js';
import {
  LOCAL_USER_ID,
  type StoredPlannedExercise,
  type StoredSession,
} from '../../../store/types.js';
import type {
  BlockSummary,
  PlanDay,
  PlanLift,
  PlanLoad,
  PlanWeek,
  SinceLast,
  WeekKind,
} from '../types.js';
import { effortsFor } from './lift-days.js';
import { plannedLoad } from './loads.js';
import { EASY_WEEK, firstWeekBack } from '../reason-words.js';
import { weekMuscles } from './muscles.js';
import type { BreakOn, DatedBlock, StoredDay, StoredWeek } from './plan.js';
import { liftOf, type Reads } from './reads.js';

const GOALS: readonly BlockGoal[] = ['hypertrophy', 'strength'];
const STATUS = { ended: 'done', current: 'now', upcoming: 'next', undated: 'next' } as const;

export function blockSummary({ block, calendar }: DatedBlock): BlockSummary {
  const focus = block.focus?.trim().toLowerCase();
  return {
    blockId: block.id,
    name: block.name,
    // Any other focus is the coach's own word, and neither of the two goals.
    goal: GOALS.find((goal) => goal === focus) ?? null,
    startsOn: calendar.startsOn,
    endsOn: calendar.endsOn,
    status: STATUS[calendar.state],
  };
}

export async function planLift(
  reads: Reads,
  row: StoredPlannedExercise,
  { isLater, before, set }: { isLater: boolean; before: string; set?: PlanLoad | undefined },
): Promise<PlanLift> {
  const { exerciseId } = row;
  const units = await reads.units(exerciseId);
  const exercise = reads.exercises.getById(exerciseId);
  const load = set ?? plannedLoad(row, units, { exercise, isLater });
  return {
    rowId: row.id,
    lift: liftOf(reads, exerciseId),
    sets: row.targetSets,
    repsLow: row.targetRepsLow ?? null,
    repsHigh: row.targetRepsHigh ?? null,
    load,
    since: await sinceLast(reads, row, { units, load, before }),
    reason: row.loadReason === undefined ? null : reasonFromKept(row.loadReason),
  };
}

/** The load as a plan row holds it, so that it is compared with last time as the plan's own is. */
export function withWeight(row: StoredPlannedExercise, load: PlanLoad): StoredPlannedExercise {
  const { targetWeightLbs: _lbs, targetWeightScale: _scale, targetLoadBasis: _b, ...rest } = row;
  if (!('reads' in load)) return rest;
  const mark = load.scale === 'free_weight' ? {} : { targetWeightScale: load.scale };
  const basis = load.reads === 'each_dumbbell' ? { targetLoadBasis: 'dumbbell_each' as const } : {};
  return { ...rest, targetWeightLbs: load.lbs, ...mark, ...basis };
}

/** Against the last time before `before`. Not known unless both loads are, and mean the same. */
async function sinceLast(
  reads: Reads,
  row: StoredPlannedExercise,
  { units, load, before }: { units: LiftUnits; load: PlanLoad; before: string },
): Promise<SinceLast> {
  if (!('reads' in load)) return { kind: 'not_known' };
  const last = await readLastSession(reads.liftStore, row.exerciseId, before);
  const byLbs = last?.previous && loadChange(eachDumbbell(row), units, last.previous.sets);
  if (last === null || byLbs == null) return { kind: 'not_known' };
  if (byLbs !== 0) return { kind: 'load', byLbs };
  const by = row.targetSets - (await effortsFor(reads, row.exerciseId, last.rows)).length;
  return by === 0 ? { kind: 'same' } : { kind: 'sets', by };
}

/** Whole minutes from the first start to the last end. Null while one has no end. */
export function minutesOf(sessions: readonly StoredSession[]): number | null {
  const ends = sessions.flatMap(({ endedAt }) => endedAt ?? []);
  if (sessions.length === 0 || ends.length < sessions.length) return null;
  const from = Math.min(...sessions.map(({ startedAt }) => Date.parse(startedAt)));
  return Math.round((Math.max(...ends.map((end) => Date.parse(end))) - from) / 60_000);
}

/** `set`: by plan row, a load that is not the plan's own. */
export async function planDay(
  reads: Reads,
  day: StoredDay,
  isLater: boolean,
  set?: ReadonlyMap<string, PlanLoad>,
): Promise<PlanDay> {
  // What was lifted earlier today is not the last time.
  const before =
    day.status === 'today'
      ? localMidnightIso(reads.today)
      : (day.sessions[0]?.startedAt ?? reads.nowIso);
  const liftOn = (row: StoredPlannedExercise): Promise<PlanLift> =>
    planLift(reads, row, { isLater, before, set: set?.get(row.id) });
  const isDone = day.status === 'done';
  return {
    dayId: day.template.id,
    name: day.template.name,
    on: day.on,
    plannedOn: day.plannedOn,
    status: day.status,
    lifts: await Promise.all(day.rows.map(liftOn)),
    minutes: isDone ? minutesOf(day.sessions) : estimateSessionMinutes(day.rows, reads.exercises),
    sessionId: day.sessions[0]?.id ?? null,
  };
}

export async function planWeek(
  reads: Reads,
  week: StoredWeek,
  { live, block }: DatedBlock,
  breakOn: BreakOn,
): Promise<PlanWeek> {
  const { startsOn, endsOn, planWeek: index } = week.calendar;
  const isLater = startsOn > reads.today;
  const skip = live.skips.find(({ weekOf }) => weekOf === startsOn);
  const broke = isLater ? null : breakOn(endsOn);
  const { kind, note } = await kindOf(reads, week, broke, skip?.reason);
  return {
    weekId: week.row?.id ?? `${block.id}/${startsOn}`,
    index,
    kind,
    startsOn,
    endsOn,
    note,
    days: await Promise.all(week.days.map((day) => planDay(reads, day, isLater))),
    muscles: (await weekMuscles(reads, week, startsOn)).sort(
      (a, b) => (b.planned ?? 0) - (a.planned ?? 0),
    ),
  };
}

async function kindOf(
  reads: Reads,
  { calendar, days }: StoredWeek,
  broke: ReturnType<BreakOn> | null,
  skipReason: string | undefined,
): Promise<{ kind: WeekKind; note: Reason | null }> {
  if (calendar.skipped !== null) {
    const note =
      skipReason === undefined ? null : { code: 'week_skipped', text: skipReason, numbers: [] };
    return { kind: 'away', note };
  }
  if (broke?.phase === 'returning') {
    return { kind: 'return', note: await returnNote(reads, broke, days) };
  }
  return calendar.isDeload ? { kind: 'easy', note: EASY_WEEK } : { kind: 'normal', note: null };
}

/** How the first week back is loaded. Dumbbells are named only when the lifter has them. */
export async function returnNote(
  { store, exercises }: Reads,
  { rule }: ReturnType<BreakOn>,
  days: readonly StoredDay[],
): Promise<Reason> {
  const gear = (await store.getTrainingProfile(LOCAL_USER_ID))?.gear;
  const isDumbbell = ({ exerciseId }: StoredPlannedExercise): boolean =>
    liftOf({ exercises }, exerciseId).freeWeight === 'dumbbell';
  const isLeftOut = !days.some(({ rows }) => rows.some(isDumbbell));
  const hasThem = gear?.freeWeights.includes('dumbbell') ?? false;
  return firstWeekBack(rule?.value.loadFactor ?? null, hasThem && isLeftOut);
}
