// What Build a block and the reviews read.

import { COACH_NUMBERS } from '../../../coaching/numbers.js';
import type { WeekChange } from '../../../coaching/types.js';
import { addDays, daysBetween, mondayOf, weekdayName } from '../dates.js';
import type {
  BlockEndView,
  BuildView,
  DraftView,
  DraftWeekView,
  LiftCompared,
  LiftGoal,
  MuscleArea,
  NextBlockOffer,
  NextBlockView,
  OfferedChange,
  PlannerAnswer,
  PlannerRead,
  WeekReviewView,
} from '../types.js';
import { BY_RULE, because } from './reasons.js';
import { CHANGES, CURRENT, PAST_BLOCKS, type Change } from './blocks.js';
import { HELD } from './answers.js';
import {
  AREAS,
  attachmentsToAsk,
  avoidUnknown,
  DEFAULT_ANSWERS,
  draftEnd,
  isEasyWeek,
  makeDraft,
  unconfirmedFor,
  type Draft,
} from './draft.js';
import {
  attendanceOf,
  dressPoint,
  mostFirst,
  dressRow,
  dressSet,
  summaryOf,
  swapsFor,
} from './dress.js';
import { lbsOf, liftFor, readAsFor, specFor } from './lifts.js';
import {
  bestSingle,
  inWeek,
  liftPoints,
  minutesOf,
  muscleSets,
  type LiftPoint,
  type SessionSet,
} from './log.js';
import { found, NONE, resultOf } from './plan-views.js';
import { draftPlanRow, nextStart, weekWith, type Year } from './year.js';

// --- a drafted block ---

function draftWeek(draft: Draft, week: number, year: Year): DraftWeekView {
  const startsOn = addDays(draft.answers.startsOn, week * 7);
  const days = draft.days.map(({ name, weekday, rows }) => {
    const on = addDays(startsOn, weekday);
    const planned = rows.map((row) => draftPlanRow(row, week, draft));
    const lifts = rows.map((row, i) => ({
      ...dressRow(planned[i]!, row.rowId, on, year.log),
      stepLbs: specFor(row.liftId).step,
      swaps: swapsFor(row.liftId, year),
      isChanged: row.isChanged,
      unconfirmed: unconfirmedFor(row.liftId, draft.answers),
    }));
    return { name, weekday: weekdayName(on), on, minutes: minutesOf(planned), lifts };
  });
  return { index: week + 1, isEasy: isEasyWeek(draft, week), startsOn, days };
}

export const AVOID_FIRST = because(
  'avoid_not_asked',
  'Say first if there is a movement to leave out.',
);

function busiestWeek({ answers, days }: Draft): DraftView['busiestWeek'] {
  const rows = days.flatMap((day) => day.rows);
  const inWeekAt = (week: number) =>
    rows.map(({ liftId, weeks }) => ({ liftId, sets: weeks[week]?.sets ?? 0 }));
  const totalAt = (week: number): number => inWeekAt(week).reduce((sum, { sets }) => sum + sets, 0);
  const weeks = Array.from({ length: answers.weeks }, (_, week) => week);
  const most = weeks.reduce((best, week) => (totalAt(week) > totalAt(best) ? week : best), 0);
  return { index: most + 1, muscles: mostFirst(muscleSets(inWeekAt(most))) };
}

export function draftView(draft: Draft, year: Year): DraftView {
  const { answers, name, gaps } = draft;
  const isAsked = answers.avoid !== null;
  return {
    ...{ name, gaps, goal: answers.goal, startsOn: answers.startsOn },
    endsOn: draftEnd(draft),
    weeks: Array.from({ length: answers.weeks }, (_, week) => draftWeek(draft, week, year)),
    busiestWeek: busiestWeek(draft),
    unknowns: isAsked ? [] : [avoidUnknown],
    blockedBy: isAsked ? null : AVOID_FIRST,
  };
}

export function buildView(year: Year): BuildView {
  const first = nextStart(year.day);
  const priorities = year.given.approved?.answers.first ?? DEFAULT_ANSWERS.first;
  const usual = { ...DEFAULT_ANSWERS, first: priorities, startsOn: first };
  const answers = year.given.block ?? usual;
  const made = makeDraft(answers, year.log);
  return {
    answers,
    attachments: attachmentsToAsk(answers),
    starts: [0, 7, 14].map((days) => addDays(first, days)),
    usualDays: 4,
    preview: 'needs' in made ? made : draftView(made, year),
  };
}

// --- the weekly review ---

const REVIEWED_WEEK = 2;
const basedOn = ({ key, from }: Change): string => `${key}@${from}`;

const nextDayWith = (liftId: string, { current, today }: Year) =>
  weekWith(current, addDays(today, 1))?.days.find(({ rows }) =>
    rows.some((row) => row.liftId === liftId),
  );

function weekChange(change: Change, year: Year): WeekChange {
  const { key, kind, liftId, from, to, reason } = change;
  const last = liftPoints(year.log, liftId).at(-1);
  const on = last?.on ?? year.today;
  const base = { key, reason, evidence: [`s-${on}`], basedOn: basedOn(change) };
  if (kind === 'sets') {
    const dayId = nextDayWith(liftId, year)?.dayId ?? '';
    return { ...base, kind, exerciseId: liftId, dayId, from, to };
  }
  const source = { rule: 'weekly_step', on, liftedLbs: last?.top.load ?? from } as const;
  return {
    ...{ ...base, kind, exerciseId: liftId, from: lbsOf(liftId, from) },
    to: { kind: 'known', ...lbsOf(liftId, to), from: source },
  };
}
function dayOf({ kind, liftId }: Change, year: Year): OfferedChange['day'] {
  const day = kind === 'sets' ? nextDayWith(liftId, year) : undefined;
  return day === undefined ? null : { name: day.name, on: day.on };
}
const offeredChange = (change: Change, year: Year): OfferedChange => ({
  change: weekChange(change, year),
  lift: liftFor(change.liftId),
  swapTo: null,
  day: dayOf(change, year),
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

type Seen = Extract<PlannerAnswer, { kind: 'settle_week' }>['seen'];
/** Whether each change that has no answer yet stood on the screen as it is now. */
export const hasSeenAll = (seen: Seen, { given }: Year): boolean =>
  CHANGES.filter(({ key }) => given.changes[key] === undefined).every((change) =>
    seen.some((one) => one.key === change.key && one.basedOn === basedOn(change)),
  );

// --- the end of a block ---

const GOALS = [
  { liftId: 'chest-press', load: 150, reps: 8 },
  { liftId: 'row', load: 170, reps: 8 },
  { liftId: 'squat', load: 196, reps: 8 },
];
type GoalSpec = (typeof GOALS)[number];
/** Against a straight line from the block's first top set to the target, one step allowed. */
function paceOf({ load, liftId }: GoalSpec, points: readonly LiftPoint[], year: Year) {
  const [first] = points;
  if (first === undefined || points.length < 2) return null;
  const { startsOn, endsOn } = year.current;
  const share = daysBetween(startsOn, year.today) / daysBetween(startsOn, endsOn);
  const due = first.top.load + (load - first.top.load) * share;
  const best = Math.max(...points.map(({ top }) => top.load));
  return best >= due - specFor(liftId).step ? 'on_track' : 'behind';
}

export function goalsOf(year: Year): LiftGoal[] {
  const { current, log, day } = year;
  return GOALS.map((goal) => {
    const { liftId, load, reps } = goal;
    const points = liftPoints(log, liftId).filter(
      ({ on, isEasy }) => !isEasy && on >= current.startsOn,
    );
    const sets = points.flatMap((point) => point.sets);
    const [best] = [...sets].sort((a, b) => b.load - a.load || b.reps - a.reps);
    const isMet = sets.some((set) => set.load >= load && set.reps >= reps);
    const verdict = isMet ? 'met' : day === 'end' ? 'missed' : 'open';
    return {
      goalId: `${CURRENT.id}-${liftId}`,
      lift: liftFor(liftId),
      target: { load: lbsOf(liftId, load), reps },
      best: best === undefined ? null : dressSet(liftId, best),
      verdict,
      pace: verdict === 'open' ? paceOf(goal, points, year) : null,
      days: points.map((point) => dressPoint(liftId, point)),
    };
  });
}

export function blockEndView(year: Year): PlannerRead<BlockEndView> {
  if (year.day !== 'end') return NONE;
  const block = summaryOf(year.current);
  return found({ block, ...resultOf(year.current, year), goals: goalsOf(year) });
}

const LIGHT_WEEKS = COACH_NUMBERS.lightBlockWeeks.value;
const [USUAL_DAYS, MORE_DAYS] = [DEFAULT_ANSWERS.days, DEFAULT_ANSWERS.days + 1];
const lightBlock = BY_RULE.offerLightBlock(PAST_BLOCKS.length + 1, LIGHT_WEEKS);
const moreDays = BY_RULE.offerMoreDays(USUAL_DAYS, MORE_DAYS);

const otherPriority: NextBlockOffer = {
  ...{ kind: 'change_priority', ref: HELD.ref, name: HELD.ref, held: HELD.blocks },
  choices: AREAS.filter((area) => !DEFAULT_ANSWERS.first.includes(area)),
  reason: BY_RULE.offerPriority(HELD.ref, HELD.blocks),
};

/** What the rules put to the lifter. One that was taken is gone, and so are all once approved. */
export function offersOf({ given: { taken, approved } }: Year): NextBlockOffer[] {
  if (approved !== null) return [];
  return [
    ...(taken.isLight
      ? []
      : [{ kind: 'light_block', weeks: LIGHT_WEEKS, reason: lightBlock } as const]),
    ...(taken.first === null ? [otherPriority] : []),
    ...(taken.days === null
      ? [{ kind: 'days', from: USUAL_DAYS, to: MORE_DAYS, reason: moreDays } as const]
      : []),
  ];
}

type Headline = NextBlockView['headlines'][number];
const HEAVIER: Headline = {
  title: 'Lift heavier for five weeks',
  reason: because(
    'goal_turn',
    'You have built muscle for six. Next, the big lifts go to 5 to 8 reps.',
  ),
  taken: null,
};
const SAME_FIRST: Headline = {
  title: 'Chest and back still come first',
  reason: because('goal_missed', 'The row stopped one step short of its goal.'),
  taken: null,
};
const SWAPPED: Headline = {
  title: 'Dumbbell Incline Press in, Cable Incline Press out',
  reason: because('swap_stalled', 'The cable one stayed at 95 lb for five weeks.'),
  taken: null,
};
const nowFirst = (to: MuscleArea): Headline => ({
  title: `${to[0]!.toUpperCase()}${to.slice(1)} first, not ${HELD.ref}`,
  reason: BY_RULE.priorityChanges(to, HELD.ref),
  taken: { kind: 'change_priority', ref: HELD.ref, to },
});
function headlinesOf({ given: { taken } }: Year): Headline[] {
  const light: Headline = {
    title: `Train light for ${LIGHT_WEEKS} weeks`,
    reason: lightBlock,
    taken: { kind: 'light_block' },
  };
  const days = (to: number): Headline => ({
    title: `Train ${to} days a week, not ${USUAL_DAYS}`,
    reason: moreDays,
    taken: { kind: 'days', to },
  });
  const more = taken.days === null ? [] : [days(taken.days)];
  const first = taken.first === null ? SAME_FIRST : nowFirst(taken.first);
  return [taken.isLight ? light : HEAVIER, ...more, first, SWAPPED];
}
export function nextBlockView(year: Year): PlannerRead<NextBlockView> {
  if (year.day !== 'end') return NONE;
  const { approved } = year.given;
  const draft = draftView(approved ?? year.proposal, year);
  const headlines = headlinesOf(year);
  return found({ headlines, offers: offersOf(year), draft, isApproved: approved !== null });
}
