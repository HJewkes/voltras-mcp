// What Build a block and the reviews read.

import type { WeekChange } from '../../../coaching/types.js';
import { addDays, mondayOf, weekdayName } from '../dates.js';
import type {
  BlockEndView,
  BuildView,
  DraftView,
  DraftWeekView,
  LiftCompared,
  LiftGoal,
  NextBlockView,
  OfferedChange,
  PlannerRead,
  WeekReviewView,
} from '../types.js';
import { because, CHANGES, CURRENT, type Change } from './blocks.js';
import { avoidUnknown, DEFAULT_ANSWERS, draftEnd, makeDraft, type Draft } from './draft.js';
import { attendanceOf, dressPoint, dressRow, dressSet, summaryOf, swapsFor } from './dress.js';
import { lbsOf, liftFor, readAsFor, specFor } from './lifts.js';
import { bestSingle, inWeek, liftPoints, minutesOf, type SessionSet } from './log.js';
import { found, NONE, resultOf } from './plan-views.js';
import { draftPlanRow, nextStart, weekWith, type Year } from './year.js';

// --- a drafted block ---

function draftWeek(draft: Draft, week: number, year: Year): DraftWeekView {
  const startsOn = addDays(draft.answers.startsOn, week * 7);
  const days = draft.days.map(({ name, weekday, rows }) => {
    const on = addDays(startsOn, weekday);
    const planned = rows.map((row) => draftPlanRow(row, week));
    const lifts = rows.map((row, i) => ({
      ...dressRow(planned[i]!, row.rowId, on, year.log),
      stepLbs: specFor(row.liftId).step,
      swaps: swapsFor(row.liftId, year),
      isChanged: row.isChanged,
    }));
    return { name, weekday: weekdayName(on), on, minutes: minutesOf(planned), lifts };
  });
  return { index: week + 1, isEasy: week === draft.answers.weeks - 1, startsOn, days };
}

export const AVOID_FIRST = because(
  'avoid_not_asked',
  'Say first if there is a movement to leave out.',
);

export function draftView(draft: Draft, year: Year): DraftView {
  const { answers, name, gaps } = draft;
  const isAsked = answers.avoid !== null;
  return {
    ...{ name, gaps, goal: answers.goal, startsOn: answers.startsOn },
    endsOn: draftEnd(draft),
    weeks: Array.from({ length: answers.weeks }, (_, week) => draftWeek(draft, week, year)),
    unknowns: isAsked ? [] : [avoidUnknown],
    blockedBy: isAsked ? null : AVOID_FIRST,
  };
}

export function buildView(year: Year): BuildView {
  const first = nextStart(year.day);
  const answers = year.given.block ?? { ...DEFAULT_ANSWERS, startsOn: first };
  const made = makeDraft(answers, year.log);
  return {
    answers,
    starts: [0, 7, 14].map((days) => addDays(first, days)),
    usualDays: 4,
    preview: 'needs' in made ? made : draftView(made, year),
  };
}

// --- the weekly review ---

const REVIEWED_WEEK = 2;
const basedOn = ({ key, from }: Change): string => `${key}@${from}`;

function weekChange(change: Change, year: Year): WeekChange {
  const { key, kind, liftId, from, to, reason } = change;
  const last = liftPoints(year.log, liftId).at(-1);
  const on = last?.on ?? year.today;
  const base = { key, reason, evidence: [`s-${on}`], basedOn: basedOn(change) };
  if (kind === 'sets') {
    const day = weekWith(year.current, addDays(year.today, 1))?.days.find(({ rows }) =>
      rows.some((row) => row.liftId === liftId),
    );
    return { ...base, kind, exerciseId: liftId, dayId: day?.dayId ?? '', from, to };
  }
  const source = { rule: 'weekly_step', on, liftedLbs: last?.top.load ?? from } as const;
  return {
    ...{ ...base, kind, exerciseId: liftId, from: lbsOf(liftId, from) },
    to: { kind: 'known', ...lbsOf(liftId, to), from: source },
  };
}
const offeredChange = (change: Change, year: Year): OfferedChange => ({
  change: weekChange(change, year),
  lift: liftFor(change.liftId),
  reads: change.kind === 'load' ? readAsFor(change.liftId).reads : null,
  ifDeclined: change.ifDeclined,
  answer: year.given.changes[change.key] ?? null,
});

const bestOf = (sets: readonly SessionSet[]): number => Math.max(...sets.map(bestSingle));
const totalOf = (sets: readonly SessionSet[]): number =>
  sets.reduce((sum, { load, reps }) => sum + load * reps, 0);
const SAME_WITHIN = 0.01;

function compared(liftId: string, year: Year): LiftCompared {
  const monday = mondayOf(year.today);
  const points = liftPoints(year.log, liftId);
  const inWeekOf = (start: string): readonly SessionSet[] =>
    points.find(({ on }) => mondayOf(on) === start)?.sets ?? [];
  const [now, before] = [inWeekOf(monday), inWeekOf(addDays(monday, -7))];
  const dressed = (sets: readonly SessionSet[]) => sets.map((set) => dressSet(liftId, set));
  const both = { lift: liftFor(liftId), now: dressed(now), before: dressed(before) };
  if (now.length === 0 || before.length === 0) return { ...both, way: 'not_known' };
  const gain = bestOf(now) - bestOf(before) || totalOf(now) - totalOf(before);
  const way = gain > SAME_WITHIN ? 'up' : gain < -SAME_WITHIN ? 'down' : 'same';
  return { ...both, way };
}

export function weekReviewView(year: Year): PlannerRead<WeekReviewView> {
  const week = weekWith(year.current, year.today);
  if (year.day !== 'rest' || week === undefined) return NONE;
  const done = inWeek(year.log, week.startsOn);
  const ids = done.flatMap(({ lifts }) => lifts.map(({ liftId }) => liftId));
  return found({
    week: REVIEWED_WEEK,
    startsOn: week.startsOn,
    endsOn: week.endsOn,
    attendance: attendanceOf(year.log, week.days, week),
    changes: CHANGES.map((change) => offeredChange(change, year)),
    kept: [],
    unknowns: [],
    lifts: ids.map((id) => compared(id, year)),
    isSettled: year.given.isWeekSettled,
  });
}

/** The change an answer is about, if the plan is still as it was when the screen showed it. */
export function changeFor(key: string, seenOn: string): Change | 'moved_on' | undefined {
  const change = CHANGES.find((one) => one.key === key);
  return change !== undefined && basedOn(change) !== seenOn ? 'moved_on' : change;
}

// --- the end of a block ---

const GOALS = [
  { liftId: 'chest-press', load: 150, reps: 8 },
  { liftId: 'row', load: 170, reps: 8 },
  { liftId: 'squat', load: 196, reps: 8 },
];
export function goalsOf({ current, log, day }: Year): LiftGoal[] {
  return GOALS.map(({ liftId, load, reps }) => {
    const points = liftPoints(log, liftId).filter(
      ({ on, isEasy }) => !isEasy && on >= current.startsOn,
    );
    const sets = points.flatMap((point) => point.sets);
    const [best] = [...sets].sort((a, b) => b.load - a.load || b.reps - a.reps);
    const isMet = sets.some((set) => set.load >= load && set.reps >= reps);
    return {
      goalId: `${CURRENT.id}-${liftId}`,
      lift: liftFor(liftId),
      target: { load: lbsOf(liftId, load), reps },
      best: best === undefined ? null : dressSet(liftId, best),
      verdict: isMet ? 'met' : day === 'end' ? 'missed' : 'open',
      days: points.map((point) => dressPoint(liftId, point)),
    };
  });
}

export function blockEndView(year: Year): PlannerRead<BlockEndView> {
  if (year.day !== 'end') return NONE;
  const block = summaryOf(year.current);
  return found({ block, ...resultOf(year.current, year), goals: goalsOf(year) });
}

const HEADLINES: NextBlockView['headlines'] = [
  {
    title: 'Lift heavier for five weeks',
    reason: because(
      'goal_turn',
      'You have built muscle for six. Next, the big lifts go to 5 to 8 reps.',
    ),
  },
  {
    title: 'Chest and back still come first',
    reason: because('goal_missed', 'The row stopped one step short of its goal.'),
  },
  {
    title: 'Dumbbell Incline Press in, Cable Incline Press out',
    reason: because('swap_stalled', 'The cable one stayed at 95 lb for five weeks.'),
  },
];
export function nextBlockView(year: Year): PlannerRead<NextBlockView> {
  if (year.day !== 'end') return NONE;
  const { approved } = year.given;
  const draft = draftView(approved ?? year.proposal, year);
  return found({ headlines: HEADLINES, offers: [], draft, isApproved: approved !== null });
}
