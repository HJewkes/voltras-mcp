// How many days a block trains, which weekdays, and which muscles each day trains (VW-1300).
//
// Muscles go onto days by how often each should be trained, not by the name of the split. On three
// whole-body days an intermediate trains quads on two of them, and on an upper / lower week biceps
// also go on a lower day, because their band asks for three.
//
// Among the days a muscle may use, the order is: days its split gives it, days that are not back to
// back unless that leaves the week uneven, the emptier days, then the earlier ones. So the same
// input always gives the same week.

import { frequencyBand } from '../plan/muscle-frequency.js';
import { startingPrescription } from '../profile/starting-prescription.js';
import { COMMITMENT_WEEKDAYS } from '../schemas/accountability.js';
import type { TitanMuscleGroup } from '../exercises/muscle-map.js';
import { COACH_NUMBERS, type CoachNumberKey } from './numbers.js';
import { priorityMuscles, type SplitDay } from './pick-lifts.js';
import type {
  BlockDraftInput,
  DraftReasons,
  PastBlock,
  Reason,
  Unknown,
  Weekday,
} from './types.js';

export type SplitInput = Pick<
  BlockDraftInput,
  | 'tier'
  | 'tierConfidence'
  | 'tierSource'
  | 'daysReliable'
  | 'daysWanted'
  | 'weekdays'
  | 'priorities'
  | 'pastBlocks'
  | 'carry'
>;

export type SplitKind = 'whole_body' | 'upper_lower' | 'push_legs_pull' | 'by_muscle';

export interface Split {
  readonly kind: SplitKind;
  /** In week order. */
  readonly days: readonly SplitDay[];
  readonly reasons: Pick<DraftReasons, 'block/days' | 'block/weekdays' | 'block/split'>;
  readonly unknowns: readonly Unknown[];
}

interface Chosen<T> {
  readonly value: T;
  readonly reason: Reason;
}

/**
 * Most worth training first. It orders a day, and time cuts from the far end. Our choice. Upper
 * back comes before lats, and obliques before abs, because one lift can then cover both.
 */
export const MUSCLE_ORDER: readonly TitanMuscleGroup[] = [
  'quads',
  'hamstrings',
  'upper_back',
  'lats',
  'chest',
  'glutes',
  'side_delts',
  'biceps',
  'triceps',
  'front_delts',
  'rear_delts',
  'obliques',
  'abs',
  'calves',
  'forearms',
];

const reason = (code: string, text: string, numbers: readonly CoachNumberKey[] = []): Reason => ({
  code,
  text,
  numbers,
});

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

// --- how many days ---

function daysAskedFor(input: SplitInput): Chosen<number> {
  const { daysWanted, daysReliable } = input;
  if (daysReliable !== undefined && (daysWanted === undefined || daysReliable <= daysWanted)) {
    const text = 'The number of days you can definitely make.';
    return { value: daysReliable, reason: reason('days_reliable', text) };
  }
  if (daysWanted !== undefined) {
    if (input.carry !== undefined && daysWanted === input.pastBlocks.at(-1)?.trainingDays) {
      const text = 'The same number of days as your last block.';
      return { value: daysWanted, reason: reason('days_as_last_block', text) };
    }
    const text = 'The number of days you asked for.';
    return { value: daysWanted, reason: reason('days_wanted', text) };
  }
  const seed = startingPrescription({
    tier: input.tier,
    confidence: input.tierConfidence,
    source: input.tierSource,
  }).seeds.sessionsPerWeek[0];
  const text =
    'The low end for your training age, because nobody has said how many days you can make.';
  return { value: seed, reason: reason('days_from_tier', text) };
}

/** How many blocks in a row, ending at the last, trained as many days as it did. */
export function steadyBlocks(blocks: readonly PastBlock[]): number {
  const last = blocks.at(-1)?.trainingDays;
  const change = [...blocks].reverse().findIndex(({ trainingDays }) => trainingDays !== last);
  return change === -1 ? blocks.length : change;
}

/** A new day is a big step, so it waits until the current number has held. */
function afterLastBlock(asked: Chosen<number>, pastBlocks: readonly PastBlock[]): Chosen<number> {
  const hard = pastBlocks.filter(({ light }) => !light);
  const last = hard.at(-1)?.trainingDays;
  if (last === undefined || asked.value <= last) return asked;
  const needed = COACH_NUMBERS.steadyBlocksBeforeAddedDay.value;
  const mayAdd = steadyBlocks(hard) >= needed;
  const most = mayAdd ? last + COACH_NUMBERS.mostDaysAdded.value : last;
  if (asked.value <= most) return asked;
  const text = mayAdd
    ? `${most} days a week: one more than last block, because days are added one at a time.`
    : `${count(most, 'day')} a week, as last block. A day is added after ${needed} blocks at the same number.`;
  const numbers = ['steadyBlocksBeforeAddedDay', 'mostDaysAdded'] as const;
  return { value: most, reason: reason('days_added_slowly', text, numbers) };
}

function chooseDayCount(input: SplitInput): Chosen<number> {
  const asked = afterLastBlock(daysAskedFor(input), input.pastBlocks);
  const named = new Set(input.weekdays).size;
  if (named > 0 && named < asked.value) {
    const text = 'Only the weekdays you gave.';
    return { value: named, reason: reason('days_from_weekdays', text) };
  }
  const most = COACH_NUMBERS.mostTrainingDays.value;
  if (asked.value <= most) return { ...asked, value: Math.max(1, asked.value) };
  const text = `${most} days a week, so that one day stays free.`;
  return { value: most, reason: reason('days_keep_one_off', text, ['mostTrainingDays']) };
}

// --- which weekdays ---

const DAYS_IN_WEEK = COMMITMENT_WEEKDAYS.length;

/** Every way to take `size` of `items`, in the items' own order. */
function combinations<T>(items: readonly T[], size: number): T[][] {
  if (size === 0) return [[]];
  return items.flatMap((item, at) =>
    combinations(items.slice(at + 1), size - 1).map((rest) => [item, ...rest]),
  );
}

/** Days from each one to the next, round the end of the week. */
const gapsBetween = (offsets: readonly number[]): number[] =>
  offsets.map((day, at) => (offsets[at + 1] ?? offsets[0]! + DAYS_IN_WEEK) - day);

/** The most days in a row, round the end of the week. */
function longestRun(offsets: readonly number[]): number {
  const gaps = gapsBetween(offsets);
  let run = 1;
  let longest = 1;
  for (const gap of [...gaps, ...gaps]) {
    run = gap === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  return Math.min(longest, offsets.length);
}

const sumOfSquares = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value * value, 0);

/** The option with the lowest cost, comparing the costs part by part. The first wins a tie. */
function cheapest<T>(options: readonly T[], costOf: (option: T) => readonly number[]): T {
  const [first, ...others] = options.map((option) => ({ option, cost: costOf(option) }));
  if (first === undefined) throw new Error('nothing to choose from');
  return others.reduce((best, next) => (isLower(next.cost, best.cost) ? next : best), first).option;
}

function isLower(a: readonly number[], b: readonly number[]): boolean {
  const at = a.findIndex((part, i) => part !== b[i]);
  return at !== -1 && a[at]! < b[at]!;
}

function chooseWeekdays(days: number, given: readonly Weekday[] = []): Chosen<number[]> {
  const named = COMMITMENT_WEEKDAYS.flatMap((day, at) => (given.includes(day) ? [at] : []));
  const from = named.length > 0 ? named : COMMITMENT_WEEKDAYS.map((_, at) => at);
  const value = cheapest(combinations(from, days), (option) => [
    longestRun(option),
    sumOfSquares(gapsBetween(option)),
  ]);
  if (named.length === days)
    return { value, reason: reason('weekdays_given', 'The days you gave.') };
  const text =
    named.length > 0
      ? 'The most evenly spread of the days you gave.'
      : 'Spread evenly across the week, because nobody has said which days suit you.';
  return { value, reason: reason('weekdays_spread', text) };
}

// --- which muscles on which day ---

const LOWER: readonly TitanMuscleGroup[] = ['quads', 'hamstrings', 'glutes', 'calves'];
const CORE: readonly TitanMuscleGroup[] = ['obliques', 'abs'];
const PUSH: readonly TitanMuscleGroup[] = ['chest', 'side_delts', 'triceps', 'front_delts'];
const LOWER_DAY = [...LOWER, ...CORE];
const PULL_DAY = MUSCLE_ORDER.filter((m) => !LOWER_DAY.includes(m) && !PUSH.includes(m));

/** Muscles placed together, so that a lift training both never adds a day to one of them. */
const TOGETHER: readonly (readonly TitanMuscleGroup[])[] = [['upper_back', 'lats'], CORE];

interface DayShape {
  readonly name: string;
  /** The muscles the split gives this day. Another muscle comes here only to reach its band. */
  readonly home: readonly TitanMuscleGroup[];
}

const UPPER_LOWER: readonly DayShape[] = [
  { name: 'Upper body', home: [...PUSH, ...PULL_DAY] },
  { name: 'Lower body', home: LOWER_DAY },
];
const PUSH_LEGS_PULL: readonly DayShape[] = [
  { name: 'Push', home: PUSH },
  { name: 'Legs', home: LOWER_DAY },
  { name: 'Pull', home: PULL_DAY },
];
const SHAPES: Readonly<Record<SplitKind, readonly DayShape[]>> = {
  whole_body: [{ name: 'Whole body', home: MUSCLE_ORDER }],
  upper_lower: UPPER_LOWER,
  push_legs_pull: PUSH_LEGS_PULL,
  by_muscle: [{ name: '', home: MUSCLE_ORDER }],
};

function chooseKind({ tier }: SplitInput, days: number): Chosen<SplitKind> {
  if (tier === 'advanced') {
    const text = 'Each muscle is placed by how often it should be trained, not by a fixed split.';
    return { value: 'by_muscle', reason: reason('split_by_muscle', text) };
  }
  if (tier === 'beginner' && days >= COACH_NUMBERS.beginnerPushLegsPullDays.value) {
    const text = `Push, legs and pull, twice each over ${days} days.`;
    const numbers = ['beginnerPushLegsPullDays'] as const;
    return { value: 'push_legs_pull', reason: reason('split_push_legs_pull', text, numbers) };
  }
  if (tier === 'intermediate' && days >= COACH_NUMBERS.intermediateUpperLowerFewestDays.value) {
    const text = `Upper and lower body on different days, because you train ${days} days.`;
    const numbers = ['intermediateUpperLowerFewestDays'] as const;
    return { value: 'upper_lower', reason: reason('split_upper_lower', text, numbers) };
  }
  const text = `Whole-body days, which suit ${count(days, 'day')} a week.`;
  const key =
    tier === 'beginner' ? 'beginnerWholeBodyMostDays' : 'intermediateUpperLowerFewestDays';
  return { value: 'whole_body', reason: reason('split_whole_body', text, [key]) };
}

/** A beginner repeats the whole body each day up to the band's top; others take its low end. */
function daysFor(muscle: TitanMuscleGroup, { tier }: SplitInput, kind: SplitKind): number {
  const band = frequencyBand(muscle, tier);
  if (band === null) return COACH_NUMBERS.daysForAMuscleWithNoBand.value;
  return tier === 'beginner' && kind === 'whole_body' ? band.high : band.low;
}

interface OpenDay {
  readonly offset: number;
  readonly shape: DayShape;
  readonly muscles: TitanMuscleGroup[];
  /** Lifts the day will need, near enough to keep the days even. */
  slots: number;
}

/** How many more lifts one day may have than another before it is worth training back to back. */
const UNEVEN_LIFTS_ALLOWED = 2;

function costOfDays(
  days: readonly OpenDay[],
  week: readonly OpenDay[],
  group: readonly TitanMuscleGroup[],
): number[] {
  const isHome = ({ shape }: OpenDay): boolean => shape.home.includes(group[0]!);
  const away = days.filter((day) => !isHome(day)).length;
  const after = week.filter(isHome).map((day) => day.slots + (days.includes(day) ? 1 : 0));
  const uneven = Math.max(0, Math.max(...after) - Math.min(...after) - UNEVEN_LIFTS_ALLOWED);
  const gaps = gapsBetween(days.map(({ offset }) => offset));
  const backToBack = gaps.filter((gap) => gap === 1).length;
  const busy = sumOfSquares(days.map(({ slots }) => slots + 1));
  return [away, backToBack + uneven, busy, sumOfSquares(gaps)];
}

function placeMuscles(
  days: readonly OpenDay[],
  input: SplitInput,
  kind: SplitKind,
  first: readonly TitanMuscleGroup[],
): void {
  const order = [...first, ...MUSCLE_ORDER.filter((muscle) => !first.includes(muscle))];
  const placed = new Set<TitanMuscleGroup>();
  for (const muscle of order) {
    if (placed.has(muscle)) continue;
    const group = TOGETHER.find((muscles) => muscles.includes(muscle)) ?? [muscle];
    const wanted = Math.min(days.length, daysFor(muscle, input, kind));
    const chosen = cheapest(combinations(days, wanted), (option) =>
      costOfDays(option, days, group),
    );
    const doubled = input.tier !== 'beginner' && group.some((m) => first.includes(m));
    for (const day of chosen) {
      day.muscles.push(...group);
      day.slots += doubled ? COACH_NUMBERS.priorityMuscleLiftsPerSession.value : 1;
    }
    group.forEach((m) => placed.add(m));
  }
}

// --- names ---

const plain = (muscle: TitanMuscleGroup): string => muscle.replaceAll('_', ' ');

/** An advanced day is named after what it ended up with. */
function nameOf({ shape, muscles }: OpenDay): string {
  if (shape.name !== '') return shape.name;
  const main = muscles.filter((muscle) => !CORE.includes(muscle));
  if (main.length > 0 && main.every((muscle) => LOWER.includes(muscle))) return 'Lower body';
  if (main.every((muscle) => !LOWER.includes(muscle))) return 'Upper body';
  const [one, two] = muscles.map(plain);
  const name = two === undefined ? one! : `${one} and ${two}`;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** "Upper body 1" and "Upper body 2"; a name used once stays as it is. */
function numbered(names: readonly string[]): string[] {
  return names.map((name, at) => {
    if (names.filter((other) => other === name).length === 1) return name;
    return `${name} ${names.slice(0, at + 1).filter((other) => other === name).length}`;
  });
}

// --- the split ---

const DAYS_UNKNOWN: Unknown = {
  field: 'daysReliable',
  text: 'Nobody has said how many days a week you can definitely train.',
  ask: 'How many days a week can you definitely train?',
};

export function chooseSplit(input: SplitInput): Split {
  const dayCount = chooseDayCount(input);
  const weekdays = chooseWeekdays(dayCount.value, input.weekdays);
  const kind = chooseKind(input, dayCount.value);
  const shapes = SHAPES[kind.value];
  const open = weekdays.value.map(
    (offset, at): OpenDay => ({
      offset,
      shape: shapes[at % shapes.length]!,
      muscles: [],
      slots: 0,
    }),
  );
  const first = priorityMuscles(input.priorities);
  placeMuscles(open, input, kind.value, first);
  const names = numbered(open.map(nameOf));
  return {
    kind: kind.value,
    days: open.map(({ offset, muscles }, at) => ({
      weekday: COMMITMENT_WEEKDAYS[offset]!,
      name: names[at]!,
      muscles,
    })),
    reasons: {
      'block/days': dayCount.reason,
      'block/weekdays': weekdays.reason,
      'block/split': kind.reason,
    },
    unknowns: input.daysReliable === undefined ? [DAYS_UNKNOWN] : [],
  };
}
