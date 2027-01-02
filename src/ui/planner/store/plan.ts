// The stored plan put on the calendar (VW-1298): blocks, their weeks, and for each day the date the
// plan gives it and the day it was done. Dates and skipped weeks come from `block-calendar.ts`, and
// "missed" from the coaching rule (`week-days.ts`).

import { selectReEntry, type ReEntryRead } from '../../../analytics/re-entry.js';
import { profileBreakDays } from '../../../analytics/re-entry-window.js';
import { readTrainingDaysMatching } from '../../../analytics/training-days.js';
import type { PlannedDay, PlannedLift, PlannedWeek, Weekday } from '../../../coaching/types.js';
import { missedDays } from '../../../coaching/week-days.js';
import {
  addDays,
  blockCalendar,
  isIsoDate,
  planWeeksOf,
  type BlockCalendar,
  type CalendarWeek,
} from '../../../plan/block-calendar.js';
import { coachedWeight } from '../../../plan/planned-weight-view.js';
import { isRestTemplate, trainingDayKey } from '../../../plan/lint-plan.js';
import { COMMITMENT_WEEKDAYS } from '../../../schemas/accountability.js';
import {
  LOCAL_USER_ID,
  type StoredBlockSchedule,
  type StoredPlannedExercise,
  type StoredSession,
  type StoredTrainingBlock,
  type StoredTrainingWeek,
  type StoredWorkoutTemplate,
} from '../../../store/types.js';
import { weekdayName } from '../dates.js';
import type { DayStatus } from '../types.js';
import { dayOfSession, type IsEasy } from './lift-days.js';
import type { Reads } from './reads.js';

export interface DatedBlock {
  readonly block: StoredTrainingBlock;
  readonly live: StoredBlockSchedule;
  readonly weekRows: readonly StoredTrainingWeek[];
  readonly calendar: BlockCalendar & { readonly startsOn: string; readonly endsOn: string };
}

/** Every block with dates, oldest first. An archived program's are left out, as in the reports. */
export async function readDatedBlocks({ store, today }: Reads): Promise<DatedBlock[]> {
  const found: DatedBlock[] = [];
  for (const program of await store.listTrainingPrograms({ includeArchived: false })) {
    for (const block of await store.getTrainingBlocksForProgram(program.id)) {
      const live = await store.getLiveBlockSchedule(block.id);
      if (live?.startsOn === undefined) continue;
      const weekRows = await store.getTrainingWeeksForBlock(block.id);
      const calendar = blockCalendar(live, planWeeksOf(weekRows), today);
      found.push({ block, live, weekRows, calendar: calendar as DatedBlock['calendar'] });
    }
  }
  return found.sort((a, b) => a.calendar.startsOn.localeCompare(b.calendar.startsOn));
}

/** One planned workout with what was done for it. */
export interface StoredDay {
  readonly template: StoredWorkoutTemplate;
  readonly block: StoredTrainingBlock;
  /** In the order planned. */
  readonly rows: readonly StoredPlannedExercise[];
  /** Where the plan first put it. */
  readonly plannedOn: string | null;
  /** Where the lifter moved it. Null: it was not moved. */
  readonly movedTo: string | null;
  readonly on: string | null;
  readonly status: DayStatus;
  /** What was done for it, the first one first. */
  readonly sessions: readonly StoredSession[];
}

export interface StoredWeek {
  readonly row: StoredTrainingWeek | undefined;
  readonly calendar: CalendarWeek;
  /** In the shape the coaching rules read. */
  readonly planned: PlannedWeek;
  readonly days: readonly StoredDay[];
}

export async function readWeek(
  reads: Reads,
  { block, weekRows }: Pick<DatedBlock, 'block' | 'weekRows'>,
  calendar: CalendarWeek,
): Promise<StoredWeek> {
  const row = weekRows.find(({ orderIndex }) => orderIndex + 1 === calendar.planWeek);
  const templates = row === undefined ? [] : await reads.store.getWorkoutTemplatesForWeek(row.id);
  const drafts = await Promise.all(
    templates.map((template, at) => readDay(reads, { template, block }, calendar.startsOn, at)),
  );
  const days = drafts.filter(({ template, rows }) => rows.length > 0 || !isRestTemplate(template));
  const planned: PlannedWeek = {
    index: calendar.planWeek ?? calendar.calendarWeek,
    startsOn: calendar.startsOn,
    easy: calendar.isDeload,
    // The rules are not told of a skipped day, as in a weekly review: it is neither missed nor taken.
    days: await Promise.all(
      days
        .filter(({ status }) => status !== 'skipped')
        .map((day) => plannedDayOf(reads, day, calendar)),
    ),
  };
  const done = days.filter(({ status }) => status === 'done').map(({ template }) => template.id);
  const missed = missedDays(
    planned,
    done.map((dayId) => ({ dayId, sessionId: '', on: '' })),
    reads.today,
  ).map(({ dayId }) => dayId);
  return {
    row,
    calendar,
    planned,
    days: days
      .map((day) => ({ ...day, status: statusOf(day, calendar, missed) }))
      .sort((a, b) => (a.on ?? calendar.endsOn).localeCompare(b.on ?? calendar.endsOn)),
  };
}

function statusOf(
  { status, template }: StoredDay,
  { skipped }: CalendarWeek,
  missed: readonly string[],
): DayStatus {
  if (status !== 'planned') return status;
  // The lifter said the week was off, so nothing in it was missed.
  if (skipped !== null) return 'skipped';
  return missed.includes(template.id) ? 'missed' : 'planned';
}

/** A day on its own, before its week says whether it was missed. */
export async function readDay(
  reads: Reads,
  { template, block }: Pick<StoredDay, 'template' | 'block'>,
  weekStartsOn: string | null,
  at = 0,
): Promise<StoredDay> {
  const rows = await reads.store.getPlannedExercisesForTemplate(template.id);
  const sessions = await sessionsFor(reads, template.id);
  const { skipped, firstLabel } = await reads.dayChanges();
  const dayLabel = firstLabel.get(template.id);
  const dateOn = (label: StoredWorkoutTemplate): string | null =>
    weekStartsOn === null ? null : dateOf(label, weekStartsOn, at);
  const nowOn = dateOn(template);
  const plannedOn = dayLabel === undefined ? nowOn : dateOn({ ...template, dayLabel });
  const first = sessions[0];
  const on = first === undefined ? nowOn : await dayDone(reads, first);
  const isOpen = on === reads.today && sessions.some(({ endedAt }) => endedAt === undefined);
  const isToday = first === undefined ? on === reads.today : isOpen;
  return {
    template,
    block,
    rows: [...rows].sort((a, b) => a.orderIndex - b.orderIndex),
    plannedOn,
    movedTo: dayLabel === undefined ? null : nowOn,
    on,
    status: statusAlone(first !== undefined, isToday, skipped.has(template.id)),
    sessions,
  };
}

function statusAlone(isStarted: boolean, isToday: boolean, isSkipped: boolean): DayStatus {
  if (isSkipped && !isStarted) return 'skipped';
  if (isToday) return 'today';
  return isStarted ? 'done' : 'planned';
}

/** What was done for a planned workout, without its plan rows. Null: nothing was. */
export async function readDone(
  reads: Reads,
  templateId: string,
): Promise<{ on: string; sessions: StoredSession[] } | null> {
  const sessions = await sessionsFor(reads, templateId);
  const [first] = sessions;
  return first === undefined ? null : { on: await dayDone(reads, first), sessions };
}

/** A session's sets say its day only when it was never ended. */
export const dayDone = async (reads: Reads, session: StoredSession): Promise<string> =>
  dayOfSession(session, session.endedAt ? [] : await reads.setsOfSession(session.id));

async function sessionsFor(reads: Reads, templateId: string): Promise<StoredSession[]> {
  const links = await reads.store.getAssignmentsForTemplate(templateId);
  const ids = [...new Set(links.map(({ sessionId }) => sessionId))];
  const found = await Promise.all(ids.map((id) => reads.session(id)));
  return found
    .filter((session) => session !== undefined)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

const SHORT_WEEKDAYS = COMMITMENT_WEEKDAYS.map((name) => name.slice(0, 3).toLowerCase());

/** The date a day's label names: a weekday or a date. Null for any other label, such as "Day 1". */
function dateOf(template: StoredWorkoutTemplate, startsOn: string, at: number): string | null {
  const key = trainingDayKey(template, at);
  if (isIsoDate(key)) return key;
  const weekday = SHORT_WEEKDAYS.indexOf(key);
  return weekday === -1 ? null : addDays(startsOn, weekday);
}

async function plannedDayOf(
  reads: Reads,
  day: StoredDay,
  { startsOn, endsOn }: CalendarWeek,
): Promise<PlannedDay> {
  const { template, rows } = day;
  const date = day.movedTo ?? day.plannedOn;
  const isInWeek = date !== null && startsOn <= date && date <= endsOn;
  return {
    dayId: template.id,
    weekday: isInWeek ? (weekdayName(date) as Weekday) : null,
    name: template.name,
    lifts: await Promise.all(rows.map((row) => plannedLiftOf(reads, row))),
  };
}

async function plannedLiftOf(reads: Reads, row: StoredPlannedExercise): Promise<PlannedLift> {
  return {
    rowId: row.id,
    exerciseId: row.exerciseId,
    sets: row.targetSets,
    repsLow: row.targetRepsLow ?? null,
    repsHigh: row.targetRepsHigh ?? null,
    rir: row.targetRir ?? null,
    restSec: row.restSec ?? null,
    weight: coachedWeight(row, await reads.units(row.exerciseId)),
  };
}

// --- easy weeks and breaks ---

export interface IsEasyAndLinks {
  /** A session done for an easy week's workout, or on a day inside a dated easy week. */
  readonly isEasy: IsEasy;
  /** The planned workout each session was done for. */
  readonly links: ReadonlyMap<string, { readonly dayId: string; readonly name: string }>;
}

/** For a page that does not ask which workout a session was for. */
export const readEasy = async (reads: Reads, blocks: readonly DatedBlock[]): Promise<IsEasy> =>
  (await readLinks(reads, blocks, ({ isDeload }) => isDeload)).isEasy;

/** Archived programs too: what was done for them was done. */
export async function readLinks(
  reads: Reads,
  blocks: readonly DatedBlock[],
  isWanted: (week: StoredTrainingWeek) => boolean = () => true,
): Promise<IsEasyAndLinks> {
  const { store } = reads;
  const easyWeeks = blocks.flatMap(({ calendar }) => calendar.weeks.filter((w) => w.isDeload));
  const links = new Map<string, { dayId: string; name: string }>();
  const easy = new Set<string>();
  for (const program of await store.listTrainingPrograms({ includeArchived: true })) {
    for (const block of await store.getTrainingBlocksForProgram(program.id)) {
      for (const week of (await store.getTrainingWeeksForBlock(block.id)).filter(isWanted)) {
        for (const { id, name } of await store.getWorkoutTemplatesForWeek(week.id)) {
          for (const { sessionId } of await store.getAssignmentsForTemplate(id)) {
            links.set(sessionId, { dayId: id, name });
            if (week.isDeload) easy.add(sessionId);
          }
        }
      }
    }
  }
  const isEasy: IsEasy = (sessionId, on) =>
    easy.has(sessionId) || easyWeeks.some((week) => week.startsOn <= on && on <= week.endsOn);
  return { isEasy, links };
}

export type BreakOn = (date: string) => ReEntryRead;

/** What the break rule says on a date. Days after today are read as today. */
export async function readBreaks({ store, nowIso, today }: Reads): Promise<BreakOn> {
  const days = await readTrainingDaysMatching(store, { to: nowIso });
  const declared = profileBreakDays(await store.getTrainingProfile(LOCAL_USER_ID));
  return (date) => {
    const on = date < today ? date : today;
    return selectReEntry({
      trainingDays: days.filter((day) => day <= on),
      today: on,
      declaredBreakDays: declared,
    });
  };
}
