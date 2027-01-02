// What the weekly rules are told about the block being trained, read from the store (VW-1300).
//
// The lifter's own facts come from `readCoachInput`, as for a draft. This adds the plan, which days
// were trained, and what the lifter was asked. Gear, movements to avoid and reports have no table of
// their own yet, so they are read back from the block's accepted draft and its earlier reviews.

import { localDate, readTrainingDaysMatching, todayLocal } from '../analytics/training-days.js';
import { proposeDayChanges } from '../coaching/week-days.js';
import type {
  CoachInput,
  DoneDay,
  LifterReport,
  LoadScale,
  PlannedDay,
  PlannedLift,
  PlannedWeek,
  WeekInput,
  WeekProposal,
  Weekday,
} from '../coaching/types.js';
import { defaultLoadBasis } from '../exercises/load-basis.js';
import { addDays, type BlockCalendar } from '../plan/block-calendar.js';
import { resolveCurrentBlock } from '../plan/current-block.js';
import { droppedDayIds, WEEK_CHANGE_CODE } from '../plan/dropped-days.js';
import { readLiftUnits, type LiftUnits } from '../plan/lift-units.js';
import { eachDumbbell } from '../plan/planned-scale.js';
import { COMMITMENT_WEEKDAYS } from '../schemas/accountability.js';
import type { ServerState } from '../state/server-state.js';
import {
  LOCAL_USER_ID,
  type StoredAdvisoryDecision,
  type StoredPlannedExercise,
  type StoredSession,
  type StoredTrainingBlock,
} from '../store/types.js';
import {
  BLOCK_DRAFT_CODE,
  BLOCK_ROLLOVER_CODE,
  readCoachInput,
  type CoachAsked,
} from './coach-input.js';
import { assessDeloadAdvisory, collectDeloadBreaches } from './deload-advisory.js';
import { calendarOf } from './plan-schedule-tools.js';

/** The `advisory_decisions.code` of what the lifter said for a review. */
export const WEEK_REVIEW_CODE = 'week_review';

/** What only the lifter can say. A field left out was not asked. */
export type WeekFacts = Partial<Pick<CoachAsked, 'gear' | 'avoid' | 'sessionMinutes' | 'weekdays'>>;

export type WeekSaid = WeekFacts & { readonly reports: readonly LifterReport[] };

/** The answers alone: nothing else on a request, and no key for a question left out. */
export const factsIn = ({
  gear,
  avoid,
  sessionMinutes,
  weekdays,
}: { readonly [K in keyof WeekFacts]?: WeekFacts[K] | undefined }): WeekFacts => ({
  ...(gear === undefined ? {} : { gear }),
  ...(avoid === undefined ? {} : { avoid }),
  ...(sessionMinutes === undefined ? {} : { sessionMinutes }),
  ...(weekdays === undefined ? {} : { weekdays }),
});

export interface WeekRead {
  readonly block: StoredTrainingBlock;
  readonly input: WeekInput;
  /** Offers for days missed in the week under way. */
  readonly days: WeekProposal;
  readonly answers: readonly StoredAdvisoryDecision[];
  /** Planned and trained days of the finished week, its dropped days included. */
  readonly attendance: { readonly planned: number; readonly done: number };
}

/** One dated block as it was planned, dropped days included, under way or over. */
export interface BlockRead {
  readonly plan: readonly PlannedWeek[];
  readonly done: readonly DoneDay[];
  readonly said: WeekSaid;
}

export async function readBlock(
  state: ServerState,
  blockId: string,
  today: string,
): Promise<BlockRead> {
  const calendar = await calendarOf(state, blockId, today);
  const plan = await readPlan(state, blockId, calendar);
  const done = await readDoneDays(state, plan, calendar);
  return { plan, done, said: await readSaid(state, blockId) };
}

/** `null` when no dated block is being trained. */
export async function readWeek(state: ServerState): Promise<WeekRead | null> {
  const { store } = state;
  const now = new Date();
  const today = todayLocal();
  const { block, calendar, state: blockState } = await resolveCurrentBlock(store, today);
  if (blockState !== 'current' || block === null || calendar === null) return null;
  const { plan: whole, done, said } = await readBlock(state, block.id, today);
  const { reports, ...facts } = said;
  const dropped = await droppedDayIds(store);
  const plan = whole.map((week) => ({
    ...week,
    days: week.days.filter(({ dayId }) => !dropped.has(dayId)),
  }));
  const coach = await readCoachInput(state, {
    gear: null,
    avoid: null,
    ...facts,
    today,
    nowIso: now.toISOString(),
    before: calendar.startsOn!,
  });
  // A day put back is as if it was never answered, so it can be offered again.
  const answers = (
    await store.listAdvisoryDecisions(LOCAL_USER_ID, { code: WEEK_CHANGE_CODE })
  ).filter(({ inputs }) => inputs.restoredAt === undefined);
  const answered = answers.flatMap(answeredKey);
  const base = { ...coach, plan, done, reports, answered };
  const before = plan.filter(({ startsOn }) => addDays(startsOn, 6) < today).at(-1)?.index ?? 0;
  const quiet = { ...base, finished: before, fatigue: fatigueOf(coach, now, false) };
  const days = proposeDayChanges(quiet);
  const finished = isRunningWeekOver(quiet, days) ? before + 1 : before;
  const isEasy = plan.some(({ index, easy }) => index === finished && easy);
  const input: WeekInput = {
    ...base,
    finished,
    fatigue: await readFatigue(state, coach, now, isEasy),
  };
  return { block, input, days, answers, attendance: attendanceOf(whole, done, finished) };
}

/**
 * Whether the week under way has nothing left to train, so the next one can be reviewed before it
 * starts. A missed day that can still move keeps its week open.
 */
function isRunningWeekOver(
  { plan, done, today, finished: before }: WeekInput,
  { changes }: WeekProposal,
): boolean {
  const week = plan.find(({ index }) => index === before + 1);
  if (week === undefined || week.startsOn > today) return false;
  if (changes.some(({ kind }) => kind === 'move_day')) return false;
  const started = new Set(done.map(({ dayId }) => dayId));
  const dateOf = (day: Weekday): string => addDays(week.startsOn, COMMITMENT_WEEKDAYS.indexOf(day));
  return week.days
    .filter(({ dayId, lifts }) => lifts.length > 0 && !started.has(dayId))
    .every(({ weekday }) => weekday !== null && dateOf(weekday) < today);
}

function attendanceOf(plan: readonly PlannedWeek[], done: readonly DoneDay[], finished: number) {
  const week = plan.find(({ index }) => index === finished);
  const planned = (week?.days ?? []).filter(({ lifts }) => lifts.length > 0);
  const started = new Set(done.map(({ dayId }) => dayId));
  return {
    planned: planned.length,
    done: planned.filter(({ dayId }) => started.has(dayId)).length,
  };
}

export function answeredKey({
  inputs,
  userResponse,
}: StoredAdvisoryDecision): WeekInput['answered'] {
  const { key } = (inputs.change ?? {}) as { key?: unknown };
  const isAnswer = userResponse === 'accepted' || userResponse === 'declined';
  return typeof key === 'string' && isAnswer ? [{ key, response: userResponse }] : [];
}

// --- what the lifter said ---

/** The newest answer to each question, and every report since the block was drafted. */
async function readSaid({ store }: ServerState, blockId: string): Promise<WeekSaid> {
  const rowsOf = async (code: string): Promise<StoredAdvisoryDecision[]> => {
    const rows = await store.listAdvisoryDecisions(LOCAL_USER_ID, { code });
    return rows.filter(({ inputs }) => inputs.blockId === blockId).reverse();
  };
  const drafted = [...(await rowsOf(BLOCK_DRAFT_CODE)), ...(await rowsOf(BLOCK_ROLLOVER_CODE))];
  const drafts = drafted.map(({ inputs }) => inputs.request as WeekSaid);
  const reviews = (await rowsOf(WEEK_REVIEW_CODE)).map(({ inputs }) => inputs.said as WeekSaid);
  const reports = new Map(
    reviews.flatMap((said) => said.reports.map((report) => [JSON.stringify(report), report])),
  );
  const said = Object.assign({}, ...[...drafts, ...reviews].map(factsIn)) as WeekFacts;
  return { ...said, reports: [...reports.values()] };
}

// --- the plan ---

/** The block's weeks as they are dated now. A week held open by a skip has no plan and is left out. */
async function readPlan(
  state: ServerState,
  blockId: string,
  { weeks }: BlockCalendar,
): Promise<PlannedWeek[]> {
  const stored = await state.store.getTrainingWeeksForBlock(blockId);
  const units = new Map<string, LiftUnits>();
  const plan: PlannedWeek[] = [];
  for (const { planWeek, startsOn, isDeload } of weeks) {
    if (planWeek === null) continue;
    const row = stored.find(({ orderIndex }) => orderIndex === planWeek - 1);
    const days = row === undefined ? [] : await readDays(state, row.id, units);
    plan.push({ index: planWeek, startsOn, easy: isDeload, days });
  }
  return plan;
}

async function readDays(
  state: ServerState,
  weekId: string,
  units: Map<string, LiftUnits>,
): Promise<PlannedDay[]> {
  const days: PlannedDay[] = [];
  for (const { id, dayLabel, name } of await state.store.getWorkoutTemplatesForWeek(weekId)) {
    const rows = await state.store.getPlannedExercisesForTemplate(id);
    for (const { exerciseId } of rows) {
      if (!units.has(exerciseId)) units.set(exerciseId, await readLiftUnits(state, exerciseId));
    }
    const lifts = rows.map((row) => plannedLift(state, row, units.get(row.exerciseId)!));
    days.push({ dayId: id, weekday: weekdayOf(dayLabel), name, lifts });
  }
  return days;
}

/** `null` for a label that names no weekday, such as "Day 1": the day then has no date. */
export function weekdayOf(label: string | undefined): Weekday | null {
  const said = label?.trim().toLowerCase() ?? '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(said)) {
    return COMMITMENT_WEEKDAYS[(new Date(said).getUTCDay() + 6) % 7] ?? null;
  }
  const isNamed = (day: Weekday): boolean =>
    said === day.toLowerCase() || said === day.slice(0, 3).toLowerCase();
  return COMMITMENT_WEEKDAYS.find(isNamed) ?? null;
}

function plannedLift(
  { exercises }: ServerState,
  row: StoredPlannedExercise,
  units: LiftUnits,
): PlannedLift {
  const lbs = eachDumbbell(row).targetWeightLbs;
  const exercise = exercises.getById(row.exerciseId);
  const isPair = exercise !== undefined && defaultLoadBasis(exercise) === 'dumbbell_each';
  const isUnclear = units === 'no_unit' && isPair && row.targetLoadBasis === undefined;
  return {
    rowId: row.id,
    exerciseId: row.exerciseId,
    sets: row.targetSets,
    repsLow: row.targetRepsLow ?? null,
    repsHigh: row.targetRepsHigh ?? null,
    rir: row.targetRir ?? null,
    restSec: row.restSec ?? null,
    weight: lbs === undefined ? null : { lbs, scale: isUnclear ? null : scaleOf(row, units) },
  };
}

/** What the row's number counts, by the same reading `plannedUnitSetting` makes. */
function scaleOf(
  { targetWeightScale, externalId }: StoredPlannedExercise,
  units: LiftUnits,
): LoadScale | null {
  if (units === 'no_unit') return 'free_weight';
  if (targetWeightScale !== undefined) return targetWeightScale;
  if (units === 'one_unit') return 'each_unit';
  const isOneUnits = units === 'separate' || units === 'not_stated';
  return isOneUnits && externalId === undefined ? 'each_unit' : null;
}

// --- what was trained ---

/** Generous for one block. The store lists 50 when nobody says. */
const MOST_SESSIONS = 500;

/** The days linked to a workout, then training outside the plan: both take up a date. */
async function readDoneDays(
  { store }: ServerState,
  plan: readonly PlannedWeek[],
  { startsOn, endsOn }: BlockCalendar,
): Promise<DoneDay[]> {
  if (startsOn === null || endsOn === null) return [];
  const done: DoneDay[] = [];
  for (const { dayId } of plan.flatMap(({ days }) => days)) {
    for (const { sessionId } of await store.getAssignmentsForTemplate(dayId)) {
      const session = await store.getSession(sessionId);
      if (session !== undefined) done.push({ dayId, sessionId, on: dayOf(session) });
    }
  }
  const linked = new Set(done.map(({ sessionId }) => sessionId));
  // A day wider on each side, since a local day can begin on the UTC day before or after.
  const from = `${addDays(startsOn, -1)}T00:00:00.000Z`;
  const to = `${addDays(endsOn, 2)}T00:00:00.000Z`;
  const trainingDays = new Set(await readTrainingDaysMatching(store, { from, to }));
  const sessions = await store.listSessions({ from, to, limit: MOST_SESSIONS });
  const outside = sessions
    .filter(({ id }) => !linked.has(id))
    .map((session) => ({ dayId: null, sessionId: session.id, on: dayOf(session) }))
    .filter(({ on }) => on >= startsOn && on <= endsOn && trainingDays.has(on));
  return [...done, ...outside];
}

const dayOf = ({ endedAt, startedAt }: StoredSession): string => localDate(endedAt ?? startedAt);

// --- signs of fatigue ---

type Fatigue = WeekInput['fatigue'];

function fatigueOf(
  { tier, tierConfidence: confidence, returning, today }: CoachInput,
  now: Date,
  currentWeekIsDeload: boolean,
  muscles: Fatigue['muscles'] = [],
): Fatigue {
  const reEntryActive =
    returning !== null && returning.rule !== null && today <= (returning.windowEndsOn ?? today);
  const priorDecisions: Fatigue['priorDecisions'] = [];
  return {
    muscles,
    tier: { tier, confidence },
    currentWeekIsDeload,
    reEntryActive,
    priorDecisions,
    now,
  };
}

/** The signals count only while the ladder itself still offers them: an answer there holds here. */
async function readFatigue(
  state: ServerState,
  coach: CoachInput,
  now: Date,
  isEasy: boolean,
): Promise<Fatigue> {
  const { read } = await assessDeloadAdvisory(state, { now, currentWeekIsDeload: isEasy });
  const muscles = read.status === 'advise' ? await collectDeloadBreaches(state, now) : [];
  return fatigueOf(coach, now, isEasy, muscles);
}
