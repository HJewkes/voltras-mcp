// Sets, reps, effort and rest for each picked lift, kept inside the time a day has (VW-1300).
//
// Every lift starts at two sets. If the day is still too long, lifts are taken off, from the least
// important end, and the draft says which. Only then do sets grow towards what the lifter is used
// to, one at a time, while the day fits and no ceiling is passed. So a long set count never pushes
// a lift off the plan.

import { defaultRestSeconds } from '../analytics/rest-defaults.js';
import type { TitanMuscleGroup } from '../exercises/muscle-map.js';
import { frequencyBand } from '../plan/muscle-frequency.js';
import type { Tier } from '../profile/tier.js';
import { startingPrescription } from '../profile/starting-prescription.js';
import { COACH_NUMBERS, type CoachNumberKey } from './numbers.js';
import { priorityMuscles, type PickedDay, type PickedLift } from './pick-lifts.js';
import { MUSCLE_ORDER } from './split.js';
import type {
  BlockDraft,
  BlockDraftInput,
  DraftDay,
  DraftLift,
  LiftChoice,
  LiftChoicePath,
  Reason,
  Unknown,
  Weekday,
} from './types.js';

export type DoseInput = Pick<
  BlockDraftInput,
  | 'tier'
  | 'tierConfidence'
  | 'tierSource'
  | 'goal'
  | 'sessionMinutes'
  | 'reportedSetsPerMuscle'
  | 'priorities'
  | 'carry'
>;

/** A lift with its work, before a load is put on it. */
export interface DosedLift extends Omit<DraftLift, 'load'> {
  readonly targets: readonly TitanMuscleGroup[];
}

export interface DosedDay extends Omit<DraftDay, 'lifts'> {
  readonly lifts: readonly DosedLift[];
}

export interface RemovedLift {
  readonly weekday: Weekday;
  readonly exerciseId: string;
  readonly reason: Reason;
}

export interface WeekDose {
  readonly days: readonly DosedDay[];
  /** `sets`, `reps`, `rir` and `rest` for each lift that stayed. */
  readonly reasons: Readonly<Record<LiftChoicePath, Reason>>;
  readonly removed: readonly RemovedLift[];
  /** Muscles that lost a lift they need, because there was no room for it. */
  readonly gaps: BlockDraft['gaps'];
  readonly unknowns: readonly Unknown[];
}

const reason = (code: string, text: string, numbers: readonly CoachNumberKey[] = []): Reason => ({
  code,
  text,
  numbers,
});

const plain = (slug: string): string => slug.replaceAll('_', ' ');

// --- the numbers for a tier ---

interface TierKeys {
  readonly perLift: CoachNumberKey;
  readonly perMuscle: CoachNumberKey;
  readonly compound: CoachNumberKey;
  readonly isolation: CoachNumberKey;
}

const TIER_KEYS = {
  beginner: {
    perLift: 'beginnerMostSetsPerLift',
    perMuscle: 'beginnerMostSetsPerMusclePerSession',
    compound: 'beginnerCompoundReps',
    isolation: 'beginnerIsolationReps',
  },
  intermediate: {
    perLift: 'intermediateMostSetsPerLift',
    perMuscle: 'intermediateMostSetsPerMusclePerSession',
    compound: 'intermediateCompoundReps',
    isolation: 'intermediateIsolationReps',
  },
  advanced: {
    perLift: 'advancedMostSetsPerLift',
    perMuscle: 'advancedMostSetsPerMusclePerSession',
    compound: 'advancedCompoundReps',
    isolation: 'advancedIsolationReps',
  },
} as const satisfies Record<Tier, TierKeys>;

/** The most sets a tier may have. `perWeek` is `null` where no source states a number. */
export function setCeilings(tier: Tier): {
  readonly perLift: number;
  readonly perMuscle: number;
  readonly perWeek: number | null;
} {
  const keys = TIER_KEYS[tier];
  return {
    perLift: COACH_NUMBERS[keys.perLift].value,
    perMuscle: COACH_NUMBERS[keys.perMuscle].value,
    perWeek: tier === 'beginner' ? COACH_NUMBERS.beginnerMostWeeklySetsPerMuscle.value : null,
  };
}

const EFFORT_KEYS = {
  intermediate: 'intermediateRepsInReserve',
  advanced: 'advancedRepsInReserve',
} as const;

/**
 * Reps in reserve for a hard week, counted from 1: the easy end first, the hard end in the last
 * hard week, and even steps between. `null` for a beginner, who does not track it.
 */
export function repsInReserve(tier: Tier, hardWeek: number, hardWeeks: number): number | null {
  if (tier === 'beginner') return null;
  const { low, high } = COACH_NUMBERS[EFFORT_KEYS[tier]].value;
  if (hardWeeks <= 1) return high;
  const done = (Math.min(hardWeek, hardWeeks) - 1) / (hardWeeks - 1);
  return Math.round(high - (high - low) * done);
}

// --- time and ceilings ---

type TimedLift = Pick<DraftLift, 'sets' | 'restSec'>;

/** The sets, the rest after each, and a fixed time to set every lift up. Rounded up. */
export function sessionMinutesOf(lifts: readonly TimedLift[]): number {
  const working = lifts.reduce(
    (sum, { sets, restSec }) => sum + sets * (COACH_NUMBERS.secondsPerSet.value + restSec),
    0,
  );
  return Math.ceil(working / 60 + lifts.length * COACH_NUMBERS.minutesPerLiftSetup.value);
}

type CountedLift = TimedLift & Pick<DosedLift, 'exerciseId' | 'targets'>;
type CountedDay = { readonly lifts: readonly CountedLift[] };

function setsOn(muscle: TitanMuscleGroup, lifts: readonly CountedLift[]): number {
  const counted = lifts.filter(({ targets }) => targets.includes(muscle));
  return counted.reduce((sum, { sets }) => sum + sets, 0);
}

export const minutesAllowed = ({ sessionMinutes }: Pick<DoseInput, 'sessionMinutes'>): number =>
  sessionMinutes ?? COACH_NUMBERS.sessionMinutes.value;

const isTooLong = (day: CountedDay, input: DoseInput): boolean =>
  sessionMinutesOf(day.lifts) > minutesAllowed(input);

/** Muscles with more sets than they may have, on this day or across the week. */
function musclesOver(day: CountedDay, week: readonly CountedDay[], tier: Tier): TitanMuscleGroup[] {
  const { perMuscle, perWeek } = setCeilings(tier);
  const all = week.flatMap(({ lifts }) => lifts);
  return [...new Set(day.lifts.flatMap(({ targets }) => targets))].filter(
    (muscle) =>
      setsOn(muscle, day.lifts) > perMuscle || (perWeek !== null && setsOn(muscle, all) > perWeek),
  );
}

// --- what a day can lose ---

interface Work extends CountedLift {
  readonly picked: PickedLift;
  /** What the lifter is used to. Sets grow towards it. */
  readonly wanted: number;
  readonly isPriority: boolean;
  sets: number;
}

interface WorkDay {
  readonly weekday: Weekday;
  readonly name: string;
  lifts: Work[];
}

/** Lower is more important: the best of the lift's muscles. */
const rankOf = ({ targets }: Work): number =>
  Math.min(...targets.map((muscle) => MUSCLE_ORDER.indexOf(muscle)));

/** Least important first: other lifts before priorities, isolations before compounds. */
function inTrimOrder(lifts: readonly Work[]): Work[] {
  const keep = ({ isPriority, picked }: Work): number =>
    (isPriority ? 2 : 0) + (picked.exerciseType === 'compound' ? 1 : 0);
  return [...lifts].reverse().sort((a, b) => keep(a) - keep(b) || rankOf(b) - rankOf(a));
}

const trains = (day: WorkDay, muscle: TitanMuscleGroup, without?: Work): boolean =>
  day.lifts.some((lift) => lift !== without && lift.targets.includes(muscle));

/** Whether each of the lift's muscles keeps the days it needs once this one is gone. */
function canSpare(lift: Work, week: readonly WorkDay[], tier: Tier): boolean {
  return lift.targets.every((muscle) => {
    const low = frequencyBand(muscle, tier)?.low ?? 1;
    const needed = week.length >= low ? low : 1;
    return week.filter((day) => trains(day, muscle, lift)).length >= needed;
  });
}

/** Every muscle that shares a lift with these, so that removing them all leaves no muscle short. */
function linkedMuscles(lift: Work, week: readonly WorkDay[]): Set<TitanMuscleGroup> {
  const linked = new Set(lift.targets);
  const all = week.flatMap(({ lifts }) => lifts);
  for (let size = 0; size !== linked.size; ) {
    size = linked.size;
    for (const { targets } of all) {
      if (targets.some((muscle) => linked.has(muscle))) targets.forEach((m) => linked.add(m));
    }
  }
  return linked;
}

/** The lift's muscles taken off the whole week, or `null` when that would empty a day. */
function wholeMuscle(lift: Work, week: readonly WorkDay[]): Work[] | null {
  const linked = linkedMuscles(lift, week);
  const isLinked = ({ targets }: Work): boolean => targets.some((muscle) => linked.has(muscle));
  if (week.some(({ lifts }) => lifts.every(isLinked))) return null;
  const going = week.flatMap(({ lifts }) => lifts.filter(isLinked));
  return going.some(({ isPriority }) => isPriority) ? null : going;
}

/**
 * What to take off a day that is too full. In order: a lift its muscles can spare, then a whole
 * muscle from the week, then a priority's lift. Training a muscle too rarely is worse than saying
 * plainly that there is no room for it. A day's last lift always stays.
 */
function chooseRemoval(
  day: WorkDay,
  over: readonly TitanMuscleGroup[],
  week: readonly WorkDay[],
  tier: Tier,
): readonly Work[] {
  if (day.lifts.length <= 1) return [];
  const order = inTrimOrder(
    over.length === 0
      ? day.lifts
      : day.lifts.filter(({ targets }) => targets.some((muscle) => over.includes(muscle))),
  );
  const others = order.filter(({ isPriority }) => !isPriority);
  const spare = others.find((lift) => canSpare(lift, week, tier));
  if (spare !== undefined) return [spare];
  for (const lift of others) {
    const going = wholeMuscle(lift, week);
    if (going !== null) return going;
  }
  const last = order.find((lift) => canSpare(lift, week, tier)) ?? order[0];
  return last === undefined ? [] : [last];
}

function removalReason(over: readonly TitanMuscleGroup[], input: DoseInput): Reason {
  const [muscle] = over;
  if (muscle === undefined) {
    const numbers: CoachNumberKey[] = ['secondsPerSet', 'minutesPerLiftSetup'];
    if (input.sessionMinutes === undefined) numbers.push('sessionMinutes');
    const text = `Left out to keep the day within ${minutesAllowed(input)} minutes.`;
    return reason('removed_for_time', text, numbers);
  }
  const text = `Left out because ${plain(muscle)} would have more sets than your training age allows.`;
  return reason('removed_for_ceiling', text, [TIER_KEYS[input.tier].perMuscle]);
}

/** Takes lifts off until every day fits, changing `week` and returning what went. */
function trim(week: WorkDay[], input: DoseInput): RemovedLift[] {
  const removed: RemovedLift[] = [];
  for (const day of week) {
    for (;;) {
      const over = musclesOver(day, week, input.tier);
      if (over.length === 0 && !isTooLong(day, input)) break;
      const going = chooseRemoval(day, over, week, input.tier);
      if (going.length === 0) break;
      const why = removalReason(over, input);
      for (const from of week) {
        const gone = from.lifts.filter((lift) => going.includes(lift));
        removed.push(
          ...gone.map(({ exerciseId }) => ({ weekday: from.weekday, exerciseId, reason: why })),
        );
        from.lifts = from.lifts.filter((lift) => !going.includes(lift));
      }
    }
  }
  return removed;
}

// --- sets ---

interface SetsWanted {
  readonly sets: number;
  readonly reason: Reason;
}

function tierSets(input: DoseInput): SetsWanted {
  const { setsPerExercise } = startingPrescription({
    tier: input.tier,
    confidence: input.tierConfidence,
    source: input.tierSource,
    ...(input.reportedSetsPerMuscle === undefined
      ? {}
      : { reportedSetsPerMuscle: input.reportedSetsPerMuscle }),
  }).seeds;
  if (setsPerExercise === 'reported_minus_one') {
    const text = 'Low to start, because you have not said how many sets you do now.';
    const numbers = ['advancedSetsWhenNotReported'] as const;
    const sets = COACH_NUMBERS.advancedSetsWhenNotReported.value;
    return { sets, reason: reason('sets_not_reported', text, numbers) };
  }
  const [sets] = setsPerExercise;
  if (input.tier === 'advanced') {
    const text = 'One set under what you said you do now.';
    return { sets, reason: reason('sets_from_report', text) };
  }
  const text = 'Low to start. Sets are added later, when you recover well.';
  return { sets, reason: reason('sets_start_low', text, ['startingSetsPerLift']) };
}

function setsWanted(exerciseId: string, input: DoseInput): SetsWanted {
  const carried = input.carry?.lifts.find((lift) => lift.exerciseId === exerciseId);
  const wanted =
    carried?.sets === undefined
      ? tierSets(input)
      : {
          sets: carried.sets,
          reason:
            input.carry?.light === true
              ? reason(
                  'sets_light_block',
                  'About half the sets, because the whole block is light.',
                  ['easyWeekShare'],
                )
              : reason('sets_from_last_block', 'Set by how your last block went.'),
        };
  const { perLift } = setCeilings(input.tier);
  if (wanted.sets <= perLift) return wanted;
  const text = `${perLift} sets, the most one lift gets at your training age.`;
  const capped = reason('sets_at_ceiling', text, [TIER_KEYS[input.tier].perLift]);
  return { sets: perLift, reason: capped };
}

/** One set at a time to each lift in turn, priorities first, until nothing more fits. */
function growSets(week: readonly WorkDay[], input: DoseInput): void {
  const inTurn = week.flatMap((day) =>
    inTrimOrder(day.lifts)
      .reverse()
      .map((lift) => ({ day, lift })),
  );
  const addOne = ({ day, lift }: (typeof inTurn)[number]): boolean => {
    if (lift.sets >= lift.wanted) return false;
    lift.sets += 1;
    const over = musclesOver(day, week, input.tier);
    const fits = !isTooLong(day, input) && !lift.targets.some((muscle) => over.includes(muscle));
    if (!fits) lift.sets -= 1;
    return fits;
  };
  while (inTurn.map(addOne).some(Boolean));
}

// --- the week ---

function workOn(
  picked: PickedLift,
  input: DoseInput,
  priorities: readonly TitanMuscleGroup[],
): Work {
  const { exerciseId, targets } = picked;
  const wanted = setsWanted(exerciseId, input).sets;
  return {
    picked,
    exerciseId,
    targets,
    wanted,
    sets: Math.min(wanted, COACH_NUMBERS.startingSetsPerLift.value),
    restSec: defaultRestSeconds(input.goal),
    isPriority:
      targets.some((muscle) => priorities.includes(muscle)) ||
      input.priorities.some(
        ({ kind, ref, level }) => kind === 'lift' && level !== 'deprioritize' && ref === exerciseId,
      ),
  };
}

const repsKey = ({ exerciseType }: Pick<PickedLift, 'exerciseType'>, tier: Tier) =>
  TIER_KEYS[tier][exerciseType === 'compound' ? 'compound' : 'isolation'];

/** The reps a lift works through at a tier. */
export const repRangeOf = (
  lift: Pick<PickedLift, 'exerciseType'>,
  tier: Tier,
): { readonly low: number; readonly high: number } => COACH_NUMBERS[repsKey(lift, tier)].value;

function dosed({ picked, exerciseId, targets, sets, restSec }: Work, tier: Tier): DosedLift {
  const { low, high } = COACH_NUMBERS[repsKey(picked, tier)].value;
  const rir = repsInReserve(tier, 1, 2);
  return { exerciseId, targets, sets, repsLow: low, repsHigh: high, rir, restSec };
}

function reasonsFor(lift: Work, input: DoseInput): Partial<Record<LiftChoice, Reason>> {
  const { tier, goal } = input;
  const key = repsKey(lift.picked, tier);
  const { low, high } = COACH_NUMBERS[key].value;
  const isCompound = lift.picked.exerciseType === 'compound';
  const held = `${lift.sets} sets rather than ${lift.wanted}, because more would not fit.`;
  return {
    sets:
      lift.sets < lift.wanted
        ? reason('sets_held_to_fit', held, [TIER_KEYS[tier].perMuscle, 'secondsPerSet'])
        : setsWanted(lift.exerciseId, input).reason,
    reps: reason(
      isCompound ? 'reps_compound' : 'reps_isolation',
      `${low} to ${high} reps, for a lift that works ${isCompound ? 'several joints' : 'one joint'}.`,
      [key],
    ),
    rir:
      tier === 'beginner'
        ? reason('effort_not_tracked', 'Work on good form and stop a rep or two before you must.')
        : reason('effort_by_tier', 'Starts easy and gets harder through the block.', [
            EFFORT_KEYS[tier],
          ]),
    rest: reason(
      'rest_by_goal',
      `The usual rest when the goal is ${goal === 'strength' ? 'strength' : 'muscle size'}.`,
    ),
  };
}

const SETS_UNKNOWN: Unknown = {
  field: 'reportedSetsPerMuscle',
  text: 'Nobody has said how many sets a muscle you do now, so every lift starts low.',
  ask: 'How many hard sets do you do for a muscle in one session now?',
};

function gapsAfter(
  before: readonly PickedDay[],
  week: readonly WorkDay[],
  input: DoseInput,
): BlockDraft['gaps'] {
  const limit = `in ${minutesAllowed(input)} minutes`;
  const planned = new Set(before.flatMap(({ lifts }) => lifts.flatMap(({ targets }) => targets)));
  const gone = [...planned]
    .filter((muscle) => !week.some((day) => trains(day, muscle)))
    .map((muscle) => ({ muscle, text: `No room for ${plain(muscle)} ${limit}.` }));
  if (input.tier === 'beginner') return gone;
  const wanted = COACH_NUMBERS.priorityMuscleLiftsPerSession.value;
  const countOn = (lifts: readonly Pick<PickedLift, 'targets'>[], muscle: TitanMuscleGroup) =>
    lifts.filter(({ targets }) => targets.includes(muscle)).length;
  const short = priorityMuscles(input.priorities).filter((muscle) =>
    week.some(({ lifts }, at) => {
      const left = countOn(lifts, muscle);
      return left > 0 && left < wanted && countOn(before[at]!.lifts, muscle) >= wanted;
    }),
  );
  const text = (muscle: string): string =>
    `A priority gets ${wanted} lifts a session, and there is no room for both for ${plain(muscle)} ${limit}.`;
  return [...gone, ...short.map((muscle) => ({ muscle, text: text(muscle) }))];
}

/** Week 1's work. `days` come from `pickLifts`, in week order. */
export function doseWeek(input: DoseInput, days: readonly PickedDay[]): WeekDose {
  const priorities = priorityMuscles(input.priorities);
  const week = days.map(
    ({ weekday, name, lifts }): WorkDay => ({
      weekday,
      name,
      lifts: lifts.map((lift) => workOn(lift, input, priorities)),
    }),
  );
  const removed = trim(week, input);
  growSets(week, input);
  const reasons = week.flatMap(({ weekday, lifts }) =>
    lifts.flatMap((lift) =>
      Object.entries(reasonsFor(lift, input)).map(([choice, why]) => [
        `lift/${weekday}/${lift.exerciseId}/${choice}`,
        why,
      ]),
    ),
  );
  const unreported = input.tier === 'advanced' && input.reportedSetsPerMuscle === undefined;
  return {
    days: week.map(({ weekday, name, lifts }) => ({
      weekday,
      name,
      minutes: sessionMinutesOf(lifts),
      lifts: lifts.map((lift) => dosed(lift, input.tier)),
    })),
    reasons: Object.fromEntries(reasons) as Record<LiftChoicePath, Reason>,
    removed,
    gaps: gapsAfter(days, week, input),
    unknowns: unreported ? [SETS_UNKNOWN] : [],
  };
}
