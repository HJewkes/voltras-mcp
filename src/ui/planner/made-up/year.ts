// The whole made-up year as it stands on one day, with the lifter's answers in it. Every view is
// worked out from this, so two screens cannot disagree.

import { RE_ENTRY_RULES, rampSteps, scaleReEntryLoad } from '../../../analytics/re-entry.js';
import { COACH_NUMBERS } from '../../../coaching/numbers.js';
import { addDays, mondayOf } from '../dates.js';
import { EASY_WEEK, firstWeekBack } from '../reason-words.js';
import type { BlockSummary, DayStatus, WeekKind } from '../types.js';
import type { Reason } from '../../../coaching/types.js';
import { HELD, NOTHING_GIVEN, type Given, type TakenOffers } from './answers.js';
import {
  CHANGES,
  CURRENT,
  DAYS,
  easyReps,
  NEXT_ID,
  NEXT_START,
  nowPlan,
  PAST_BLOCKS,
  pastPlan,
  type BlockSpec,
  type DayKey,
  type Known,
  type PlanRow,
} from './blocks.js';
import {
  DEFAULT_ANSWERS,
  draftEnd,
  makeDraft,
  isEasyWeek,
  type Draft,
  type DraftRow,
} from './draft.js';
import { specFor } from './lifts.js';
import { BY_RULE, because } from './reasons.js';
import { logUntil, type Session } from './log.js';

/** The days the made-up year can be opened on. */
export const MADE_UP_DAYS = {
  workout: '2027-01-11',
  rest: '2027-01-10',
  missed: '2027-01-12',
  back: '2027-01-25',
  end: '2027-02-07',
} as const;
export type MadeUpDay = keyof typeof MADE_UP_DAYS;

export interface YearDay {
  readonly dayId: string;
  readonly name: string;
  readonly plannedOn: string;
  readonly on: string;
  readonly status: DayStatus;
  readonly rows: readonly PlanRow[];
  readonly sessionId: string | null;
}
export interface YearWeek {
  readonly weekId: string;
  readonly index: number | null;
  readonly kind: WeekKind;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly note: Reason | null;
  readonly days: readonly YearDay[];
}
export interface YearBlock extends BlockSummary {
  readonly weeks: readonly YearWeek[];
}
export interface Year {
  readonly day: MadeUpDay;
  readonly today: string;
  readonly given: Given;
  readonly log: readonly Session[];
  readonly blocks: readonly YearBlock[];
  readonly current: YearBlock;
  /** The next block as the rules would have it, before any change. */
  readonly proposal: Draft;
}

type Facts = Pick<Year, 'today' | 'given' | 'log'>;

function dayAt(plannedOn: string, name: string, rows: readonly PlanRow[], facts: Facts): YearDay {
  const dayId = `d-${plannedOn}`;
  const move = facts.given.moves[dayId];
  const on = move ?? plannedOn;
  const done = facts.log.find((one) => one.on === on && one.name === name);
  const status = done !== undefined ? 'done' : move === null ? 'skipped' : openStatus(on, facts);
  return { dayId, name, plannedOn, on, status, rows, sessionId: done?.sessionId ?? null };
}
function openStatus(on: string, { today }: Facts): DayStatus {
  if (on === today) return 'today';
  return on < today ? 'missed' : 'planned';
}

type WeekHead = Pick<YearWeek, 'weekId' | 'index' | 'kind' | 'startsOn' | 'note'>;
function weekAt(head: WeekHead, rowsFor: (day: DayKey) => PlanRow[], facts: Facts): YearWeek {
  const days = DAYS.map(({ key, name, weekday }) =>
    dayAt(addDays(head.startsOn, weekday), name, rowsFor(key), facts),
  );
  return { ...head, endsOn: addDays(head.startsOn, 6), days };
}
const numbered = (
  { id, weeks, hasNoEasyWeek }: BlockSpec,
  index: number,
  startsOn: string,
): WeekHead => ({
  ...{ weekId: `${id}-w${index}`, index, startsOn },
  ...(index === weeks && hasNoEasyWeek !== true
    ? { kind: 'easy', note: EASY_WEEK }
    : { kind: 'normal', note: null }),
});
const weekNumbers = ({ weeks }: BlockSpec): number[] =>
  Array.from({ length: weeks }, (_, i) => i + 1);

function pastBlock(spec: BlockSpec, facts: Facts): YearBlock {
  const weeks = weekNumbers(spec).map((index) => {
    const head = numbered(spec, index, addDays(spec.start, (index - 1) * 7));
    return weekAt(head, (day) => pastPlan(spec, index, day), facts);
  });
  return blockOf(spec, 'done', weeks);
}
function blockOf(spec: BlockSpec, status: BlockSummary['status'], weeks: YearWeek[]): YearBlock {
  const endsOn = weeks.at(-1)?.endsOn ?? spec.start;
  const { id: blockId, name, goal, start: startsOn } = spec;
  return { blockId, name, goal, startsOn, endsOn, status, weeks };
}

const AWAY_DAYS = 28;
const RETURN_FACTOR = RE_ENTRY_RULES.short.value.loadFactor ?? 1;
/** What the card and the first week back both say. */
export const WAY_BACK = firstWeekBack(RETURN_FACTOR, true);
const CLIMBING = because('week_climb', 'Halfway back to your last loads.');
const settledBy = (week: number): Known => ({ answers: {}, week });

/** The app's own rule after 15 to 28 days off. A bar is worked out for each unit. */
function returnRows(day: DayKey, step: 'back' | 'climb'): PlanRow[] {
  return nowPlan(2, day, settledBy(2)).flatMap((row) => {
    const { kind } = specFor(row.liftId);
    // A unit can let go of a cable. Nothing can let go of a dumbbell.
    if (step === 'back' && kind === 'pair') return [];
    const units = kind === 'bar' ? 2 : 1;
    const last = (row.load ?? 0) / units;
    const back = scaleReEntryLoad(last, RETURN_FACTOR);
    const load = (step === 'back' ? back : (rampSteps(back, last, 2)[0] ?? back)) * units;
    const since = { kind: 'load', byLbs: load - (row.load ?? 0) } as const;
    const isBack = step === 'back';
    return [
      {
        ...row,
        ...{ load, since, rule: isBack ? 'return_window' : 'climb_back' },
        reason: isBack ? BY_RULE.justBack : BY_RULE.climbBack(row.liftId, row.load ?? 0),
      },
    ];
  });
}
/** The week the climb ends: the last loads again, with nothing added. */
const resumedRows = (day: DayKey): PlanRow[] =>
  nowPlan(2, day, settledBy(2)).map((row) => ({
    ...row,
    since: { kind: 'not_known' },
    reason: BY_RULE.climbBack(row.liftId, row.load ?? 0),
  }));

function breakWeeks(facts: Facts): YearWeek[] {
  const note = because('week_away', 'No training.');
  const away = { weekId: 'b9-away', index: null, kind: 'away', note, days: [] } as const;
  const back = { index: null, kind: 'return' } as const;
  return [
    { ...away, startsOn: '2027-01-11', endsOn: '2027-01-24' },
    weekAt(
      { ...back, weekId: 'b9-back', startsOn: '2027-01-25', note: WAY_BACK },
      (day) => returnRows(day, 'back'),
      facts,
    ),
    weekAt(
      { ...back, weekId: 'b9-climb', startsOn: '2027-02-01', note: CLIMBING },
      (day) => returnRows(day, 'climb'),
      facts,
    ),
  ];
}
function currentAfterBreak(facts: Facts): YearBlock {
  const weeks = weekNumbers(CURRENT).map((index) => {
    const shift = index > 2 ? AWAY_DAYS : 0;
    const head = numbered(CURRENT, index, addDays(CURRENT.start, (index - 1) * 7 + shift));
    // Week 3 picks up where week 2 stopped, so the estimates run a week behind.
    const planned = index > 3 && index < CURRENT.weeks ? index - 1 : index;
    return weekAt(
      head,
      (day) => (index === 3 ? resumedRows(day) : nowPlan(planned, day, settledBy(2))),
      facts,
    );
  });
  return blockOf(CURRENT, 'now', [...weeks.slice(0, 2), ...breakWeeks(facts), ...weeks.slice(2)]);
}
function currentBlock(known: Known, facts: Facts): YearBlock {
  const weeks = weekNumbers(CURRENT).map((index) => {
    const head = numbered(CURRENT, index, addDays(CURRENT.start, (index - 1) * 7));
    return weekAt(head, (day) => nowPlan(index, day, known), facts);
  });
  return blockOf(CURRENT, 'now', weeks);
}

export function draftPlanRow(row: DraftRow, week: number, draft: Draft): PlanRow {
  const { sets, load } = row.weeks[week] ?? { sets: 0, load: null };
  const isFirst = week === 0;
  const isEasy = isEasyWeek(draft, week);
  return {
    ...{
      liftId: row.liftId,
      sets,
      load,
      reps: isEasy ? easyReps(row.reps) : row.reps,
      rule: 'last_block',
    },
    state: isFirst ? (row.isLoadChosen ? 'chosen' : 'settled') : 'estimate',
    since: { kind: 'not_known' },
    reason: isFirst ? row.reason : isEasy ? BY_RULE.easyWeek : BY_RULE.laterWeek,
  };
}
function nextBlock(draft: Draft, facts: Facts): YearBlock {
  const { startsOn: start, weeks: count, goal } = draft.answers;
  const head = { id: NEXT_ID, name: draft.name, goal, start };
  const spec: BlockSpec = { ...head, weeks: count, hasNoEasyWeek: draft.isLight };
  const weeks = weekNumbers(spec).map((index): YearWeek => {
    const head = numbered(spec, index, addDays(start, (index - 1) * 7));
    const days = draft.days.map(({ name, weekday, rows }) =>
      dayAt(
        addDays(head.startsOn, weekday),
        name,
        rows.map((row) => draftPlanRow(row, index - 1, draft)),
        facts,
      ),
    );
    return { ...head, endsOn: addDays(head.startsOn, 6), days };
  });
  return { ...blockOf(spec, 'next', weeks), endsOn: draftEnd(draft) };
}

const ALL_ACCEPTED = Object.fromEntries(CHANGES.map(({ key }) => [key, 'accepted'] as const));
function knownOn(day: MadeUpDay, given: Given): Known {
  if (day === 'back') return settledBy(2);
  // Until the review is answered, next week is the plan as it stood.
  const answers = day === 'rest' ? given.changes : ALL_ACCEPTED;
  return { answers, week: day === 'end' ? CURRENT.weeks : 3 };
}

export const nextStart = (day: MadeUpDay): string =>
  day === 'back' ? addDays(NEXT_START, AWAY_DAYS) : NEXT_START;

/** The next block as the rules propose it, with the offers taken so far. */
function proposed(day: MadeUpDay, taken: TakenOffers, log: readonly Session[]): Draft {
  const { isLight, days, first } = taken;
  const answers = {
    ...{ ...DEFAULT_ANSWERS, startsOn: nextStart(day), days: days ?? DEFAULT_ANSWERS.days },
    first: DEFAULT_ANSWERS.first.map((area) => (area === HELD.ref ? (first ?? area) : area)),
    weeks: isLight ? COACH_NUMBERS.lightBlockWeeks.value : DEFAULT_ANSWERS.weeks,
  };
  const draft = makeDraft(answers, log, isLight);
  if ('needs' in draft) throw new Error('The made-up answers always make a block');
  return draft;
}

export function buildYear(day: MadeUpDay, given: Given = NOTHING_GIVEN): Year {
  const today = MADE_UP_DAYS[day];
  const known = knownOn(day, given);
  const log = logUntil(today, day === 'end' ? CURRENT.weeks : 2, known);
  const facts: Facts = { today, given, log };
  const proposal = proposed(day, given.taken, log);
  const current = day === 'back' ? currentAfterBreak(facts) : currentBlock(known, facts);
  const next = nextBlock(given.approved ?? proposal, facts);
  const past = PAST_BLOCKS.map((spec) => pastBlock(spec, facts));
  return { ...facts, day, current, proposal, blocks: [...past, current, next] };
}

/** The current block's week with `day` in it. */
export const weekWith = ({ weeks }: YearBlock, day: string): YearWeek | undefined =>
  weeks.find(({ startsOn, endsOn }) => startsOn <= mondayOf(day) && day <= endsOn);
