// A block's length, its loads week by week, and its easy week (VW-1300).
//
// Week 1 opens on what was lifted. Later weeks are estimates for the screen: the weekly rule
// replaces each with a load worked out from the week before it, and none of them reaches a unit.
// An estimate moves only by a step that rule can offer. In a week with no step, the low end of the
// rep range goes up by one instead.
//
// A lift with no history has no number until week 1 is done.

import { programmedRampStepLbs } from '../analytics/goal-band.js';
import { rampClassOf } from '../exercises/ramp-class.js';
import { addDays } from '../plan/block-calendar.js';
import { COMMITMENT_WEEKDAYS } from '../schemas/accountability.js';
import { repsInReserve, sessionMinutesOf, type DosedDay, type DosedLift } from './dose.js';
import { COACH_NUMBERS, type CoachNumberKey } from './numbers.js';
import { COACH_CATALOG } from './pick-lifts.js';
import {
  returnLimitOn,
  returnOn,
  setDown,
  startingLoad,
  unitsIn,
  type LoadInput,
} from './starting-load.js';
import type {
  BlockDraftInput,
  DraftDay,
  DraftLift,
  DraftReasons,
  DraftWeek,
  LiftChoicePath,
  Load,
  LoadScale,
  Reason,
  StartingLoad,
  Weekday,
} from './types.js';

const reason = (code: string, text: string, numbers: readonly CoachNumberKey[] = []): Reason => ({
  code,
  text,
  numbers,
});

// --- length ---

export type LengthInput = Pick<
  BlockDraftInput,
  'tier' | 'startsOn' | 'endsBy' | 'placed' | 'pastBlocks' | 'carry'
>;

export type BlockLength =
  | {
      readonly ok: true;
      readonly hardWeeks: number;
      readonly easyWeeks: number;
      readonly reasons: Pick<DraftReasons, 'block/length' | 'block/easy_week'>;
    }
  | { readonly ok: false; readonly why: Reason };

interface Wanted {
  readonly hardWeeks: number;
  readonly easyWeeks: number;
  readonly reason: Reason;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** An earlier block that closed on an easy week has shown how long this lifter lasts. */
const toleranceKnown = ({ pastBlocks }: LengthInput): boolean =>
  pastBlocks.some(({ hadEasyWeek, light }) => hadEasyWeek && !light);

function wantedLength(input: LengthInput): Wanted {
  const { tier, carry } = input;
  const easyWeeks = COACH_NUMBERS.easyWeeksPerBlock.value;
  if (carry?.light === true) {
    const hardWeeks = COACH_NUMBERS.lightBlockWeeks.value;
    const text = `A light block of ${hardWeeks} weeks.`;
    return { hardWeeks, easyWeeks: 0, reason: reason('length_light', text, ['lightBlockWeeks']) };
  }
  if (tier === 'beginner') {
    const hardWeeks = COACH_NUMBERS.beginnerBlockWeeks.value;
    const text = `${hardWeeks} weeks, long enough to get good at the same lifts.`;
    const numbers = ['beginnerBlockWeeks'] as const;
    return { hardWeeks, easyWeeks: 0, reason: reason('length_beginner', text, numbers) };
  }
  const key = tier === 'advanced' ? 'advancedHardWeeks' : 'intermediateHardWeeks';
  const { min, max } = COACH_NUMBERS[key].value;
  const unknownWeeks = COACH_NUMBERS.intermediateHardWeeksWhenUnknown.value;
  const fewest = tier === 'advanced' ? min : unknownWeeks;
  if (carry !== undefined) {
    const hardWeeks = clamp(carry.hardWeeks, fewest, max);
    const text = `${hardWeeks} hard weeks, set by how your last block went.`;
    return { hardWeeks, easyWeeks, reason: reason('length_from_last_block', text, [key]) };
  }
  if (tier === 'intermediate' && !toleranceKnown(input)) {
    const text = `${unknownWeeks} hard weeks, because no block has shown yet how long you last.`;
    const numbers = ['intermediateHardWeeksWhenUnknown'] as const;
    return { hardWeeks: fewest, easyWeeks, reason: reason('length_unknown', text, numbers) };
  }
  const text = `${min} hard weeks, the low end for your training age.`;
  return { hardWeeks: min, easyWeeks, reason: reason('length_by_tier', text, [key]) };
}

/** Whole weeks from the start to the end date, or to the next block already placed. */
function weeksFree({ startsOn, endsBy, placed }: LengthInput): number {
  const starts = placed.map((block) => block.startsOn).filter((on) => on > startsOn);
  const lastDays = [
    ...starts.map((on) => addDays(on, -1)),
    ...(endsBy === undefined ? [] : [endsBy]),
  ];
  let weeks = 0;
  const fits = (on: string): boolean => lastDays.every((last) => on <= last);
  if (lastDays.length === 0) return Infinity;
  while (fits(addDays(startsOn, (weeks + 1) * 7 - 1))) weeks += 1;
  return weeks;
}

function easyWeekReason(input: LengthInput, easyWeeks: number): Reason {
  if (easyWeeks > 0) {
    const text = `Ends on ${easyWeeks} easy week: half the sets, reps and load.`;
    return reason('easy_week_planned', text, ['easyWeeksPerBlock', 'easyWeekShare']);
  }
  if (input.carry?.light === true) {
    return reason('easy_week_light_block', 'No easy week, because the whole block is light.');
  }
  const text = 'No easy week is planned. You get one when your results drop.';
  return reason('easy_week_on_signs', text, ['beginnerPlannedEasyWeek']);
}

/** How many weeks the block runs. Too little room shortens the hard weeks and keeps the easy one. */
export function chooseLength(input: LengthInput): BlockLength {
  const { startsOn, placed } = input;
  const clash = placed.find((block) => block.startsOn <= startsOn && startsOn <= block.endsOn);
  if (clash !== undefined) {
    const text = `"${clash.name}" is already planned for that week.`;
    return { ok: false, why: reason('dates_taken', text) };
  }
  const { hardWeeks: wanted, easyWeeks, reason: why } = wantedLength(input);
  const free = weeksFree(input);
  const hardWeeks = Math.min(wanted, free - easyWeeks);
  const fewest = COACH_NUMBERS.fewestHardWeeks.value;
  if (hardWeeks < fewest) {
    const text = `There is no room for ${fewest} hard weeks before the end date or the next block.`;
    return { ok: false, why: reason('too_short', text, ['fewestHardWeeks']) };
  }
  const cut = `${hardWeeks} hard weeks rather than ${wanted}, to end in time.`;
  return {
    ok: true,
    hardWeeks,
    easyWeeks,
    reasons: {
      'block/length':
        hardWeeks < wanted ? reason('length_cut_to_fit', cut, ['fewestHardWeeks']) : why,
      'block/easy_week': easyWeekReason(input, easyWeeks),
    },
  };
}

// --- week 1 ---

const dateOf = (startsOn: string, week: number, weekday: Weekday): string =>
  addDays(startsOn, (week - 1) * 7 + COMMITMENT_WEEKDAYS.indexOf(weekday));

const datesIn = (input: LoadInput, week: number, weekdays: readonly Weekday[]): string[] =>
  weekdays.map((weekday) => dateOf(input.startsOn, week, weekday));

/** A lift has one load a week, so it takes the lightest that any of its days allows. */
function lightest(loads: readonly StartingLoad[]): StartingLoad {
  return loads.reduce((least, next) => {
    if (least.kind !== 'known') return least;
    return next.kind !== 'known' || next.lbs < least.lbs ? next : least;
  });
}

const LEVEL = ' The later weeks stay level, because this weight goes up in big steps.';

function loadReason(load: StartingLoad, lift: DosedLift, { lifts, carry }: LoadInput): Reason {
  const { exerciseId } = lift;
  const carried = carry?.lifts.find((one) => one.exerciseId === exerciseId);
  if (load.kind === 'find_it') {
    if (carried?.load.kind === 'find_it' && carried.insteadOf === undefined) {
      const text =
        'Your last block has no early week of this lift to start from. ' +
        "You'll find the weight in your first session.";
      return reason('load_no_early_week', text, ['useFindItSteps', 'findItTopSetRir']);
    }
    const wasLifted = lifts.some((lift) => lift.exerciseId === exerciseId && lift.sessions.length);
    const why = wasLifted ? 'No recent weight to go by' : 'No history';
    const text = `${why} for this lift. You'll find the weight in your first session.`;
    return reason('load_find_it', text, ['useFindItSteps', 'findItTopSetRir']);
  }
  if (load.kind === 'held') {
    return load.why === 'not_cleared'
      ? reason('load_not_cleared', 'No load until you say you are cleared to train.')
      : reason('load_setup_unreadable', 'No load until the setup of this lift is clear.');
  }
  const texts: Readonly<Record<KnownRule, string>> = {
    last_working_sets: 'Starts from what you lifted last.',
    weekly_step: 'One step from what you lifted last.',
    return_window: 'Light on purpose, because you are coming back from a break.',
    climb_back: 'Climbing back to the load from before your break.',
    lift_gap: 'Lighter, because you have not done this lift for a while.',
    last_block: 'Set by what you lifted in your last block.',
  };
  const { rule } = load.from;
  const level = stepFor(exerciseId, load.scale) === null ? LEVEL : '';
  if (rule === 'last_block' && (carried?.repsHigh ?? 0) > lift.repsHigh) {
    const text = `Starts light on purpose: the load of your last block, for fewer reps.${level}`;
    return reason('load_light_for_fewer_reps', text);
  }
  const numbers = rule === 'last_working_sets' ? (['startingLoadLookbackDays'] as const) : [];
  return reason(`load_${rule}`, `${texts[rule]}${level}`, numbers);
}

type KnownRule = Extract<StartingLoad, { kind: 'known' }>['from']['rule'];

// --- weeks 2 and on ---

/** What an estimate moves by, or `null` for a dumbbell or a machine, whose next size is unknown. */
export function stepFor(exerciseId: string, scale: LoadScale): number | null {
  const { eachUnit, barTotal, barbell } = COACH_NUMBERS.estimateStepLbs.value;
  if (scale === 'bar_total') return barTotal;
  if (scale === 'each_unit') return eachUnit;
  const kind = COACH_CATALOG.find(({ id }) => id === exerciseId)?.equipment[0]?.category;
  return kind === 'dumbbell' || kind === 'machine' ? null : barbell;
}

interface Estimate {
  readonly load: Load;
  /** Reps added to the low end since the load last went up. */
  readonly repsUp: number;
}

/** A climb starts again from `fromLbs`, `weeks` ago. */
interface Climb {
  readonly fromLbs: number;
  readonly weeks: number;
  readonly lbs: number;
  readonly repsUp: number;
}

/** A return in force this week sets the load. An estimate never runs ahead of its limit. */
function heldByReturn(
  climb: Climb,
  input: LoadInput,
  exerciseId: string,
  scale: LoadScale,
  dates: readonly string[],
): Climb | null {
  const limits = dates.map((date) => returnLimitOn(input, exerciseId, date));
  if (limits.every((limit) => limit === undefined)) return null;
  const known = limits.filter((limit): limit is number => typeof limit === 'number');
  const lbs = setDown(Math.min(...(known.length > 0 ? known : [climb.lbs])), scale);
  return { fromLbs: lbs, weeks: 0, lbs, repsUp: 0 };
}

function nextWeek(
  climb: Climb,
  exerciseId: string,
  scale: LoadScale,
  tier: LoadInput['tier'],
): Climb {
  const step = stepFor(exerciseId, scale);
  if (step === null) return climb;
  const weeks = climb.weeks + 1;
  const lift = COACH_CATALOG.find(({ id }) => id === exerciseId);
  const perWeek = programmedRampStepLbs(climb.fromLbs, rampClassOf(lift), tier);
  const gained = Math.floor((perWeek * weeks) / step) * step;
  const most = climb.lbs + COACH_NUMBERS.mostLoadRisePerWeekLbsPerUnit.value * unitsIn(scale);
  const lbs = Math.min(most, setDown(climb.fromLbs + gained, scale));
  const repsUp = lbs > climb.lbs ? 0 : climb.repsUp + COACH_NUMBERS.repsAddedPerWeek.value;
  return { ...climb, weeks, lbs, repsUp };
}

/** The load of each hard week, from week 1. */
function hardWeekLoads(
  input: LoadInput,
  exerciseId: string,
  opening: StartingLoad,
  weekdays: readonly Weekday[],
  hardWeeks: number,
): Estimate[] {
  const first: Estimate = { load: opening, repsUp: 0 };
  const later = Array.from({ length: hardWeeks - 1 }, (_, at) => at + 2);
  if (opening.kind !== 'known') {
    const load: Load = opening.kind === 'held' ? opening : { kind: 'after_week_one' };
    return [first, ...later.map(() => ({ load, repsUp: 0 }))];
  }
  const { lbs: fromLbs, scale } = opening;
  let climb: Climb = { fromLbs, weeks: 0, lbs: fromLbs, repsUp: 0 };
  const estimates = later.map((week): Estimate => {
    const dates = datesIn(input, week, weekdays);
    climb =
      heldByReturn(climb, input, exerciseId, scale, dates) ??
      nextWeek(climb, exerciseId, scale, input.tier);
    return { load: { kind: 'projected', lbs: climb.lbs, scale }, repsUp: climb.repsUp };
  });
  return [first, ...estimates];
}

// --- one lift in one week ---

type Placed = DosedLift & { readonly load: Load };

/** The return window's own sets, reps and effort. */
function inReturnWindow(lift: Placed, input: LoadInput, monday: string): Placed {
  const back = returnOn(input, monday);
  if (back === null || monday > back.windowEndsOn) return lift;
  const { setsPerMuscle, repsLow, repsHigh, rirFloor } = back.rule;
  const isFirstWeek = monday < addDays(back.firstBack, 7);
  const floor = (isFirstWeek ? rirFloor?.value.week1 : rirFloor?.value.week2) ?? 0;
  return {
    ...lift,
    sets: Math.min(lift.sets, setsPerMuscle ?? lift.sets),
    repsLow: repsLow ?? lift.repsLow,
    repsHigh: repsHigh ?? lift.repsHigh,
    rir: lift.rir === null ? null : Math.max(lift.rir, floor),
  };
}

const share = (count: number, kept: number): number => Math.max(1, Math.floor(count * kept));

/** Half of the last hard week, and no closer to failure than week 1. */
function easier(lift: Placed, tier: LoadInput['tier']): Placed {
  const { sets, reps, load: kept } = COACH_NUMBERS.easyWeekShare.value;
  const { load } = lift;
  const isNumber = load.kind === 'known' || load.kind === 'projected';
  return {
    ...lift,
    sets: share(lift.sets, sets),
    repsLow: share(lift.repsLow, reps),
    repsHigh: share(lift.repsHigh, reps),
    rir: repsInReserve(tier, 1, 2),
    load: isNumber
      ? { kind: 'projected', lbs: setDown(load.lbs * kept, load.scale), scale: load.scale }
      : load,
  };
}

const drafted = ({ targets: _, ...lift }: Placed): DraftLift => lift;

// --- the block ---

export interface BlockWeeks {
  readonly weeks: readonly DraftWeek[];
  /** `block/ramp`, and one `load` for each lift of week 1. */
  readonly reasons: Pick<DraftReasons, 'block/ramp'> & Readonly<Record<LiftChoicePath, Reason>>;
}

const RAMP_REASON = reason(
  'ramp_by_tier',
  'Later weeks are estimates. Each week is set again from what you lift.',
);

function weekdaysOf(days: readonly DosedDay[], exerciseId: string): Weekday[] {
  return days
    .filter(({ lifts }) => lifts.some((lift) => lift.exerciseId === exerciseId))
    .map(({ weekday }) => weekday);
}

interface LiftPlan {
  readonly opening: StartingLoad;
  /** One for each hard week. */
  readonly estimates: readonly Estimate[];
}

function planLifts(
  input: LoadInput,
  days: readonly DosedDay[],
  hardWeeks: number,
): ReadonlyMap<string, LiftPlan> {
  const ids = new Set(days.flatMap(({ lifts }) => lifts.map(({ exerciseId }) => exerciseId)));
  return new Map(
    [...ids].map((id) => {
      const weekdays = weekdaysOf(days, id);
      const dates = datesIn(input, 1, weekdays);
      const opening = lightest(dates.map((on) => startingLoad(input, id, on)));
      return [id, { opening, estimates: hardWeekLoads(input, id, opening, weekdays, hardWeeks) }];
    }),
  );
}

/** One lift in one week: harder each hard week, then easy, and never past the return rules. */
function liftInWeek(
  input: LoadInput,
  lift: DosedLift,
  { estimates }: LiftPlan,
  week: number,
): DraftLift {
  const hardWeeks = estimates.length;
  const { load, repsUp } = estimates[Math.min(week, hardWeeks) - 1]!;
  if (week > hardWeeks) return drafted(easier({ ...lift, load }, input.tier));
  const repsLow = Math.min(lift.repsHigh, lift.repsLow + repsUp);
  const rir = repsInReserve(input.tier, week, hardWeeks);
  const monday = addDays(input.startsOn, (week - 1) * 7);
  return drafted(inReturnWindow({ ...lift, load, repsLow, rir }, input, monday));
}

/** Every week of the block, from the work `doseWeek` gave week 1. */
export function loadBlock(
  input: LoadInput,
  days: readonly DosedDay[],
  { hardWeeks, easyWeeks }: { readonly hardWeeks: number; readonly easyWeeks: number },
): BlockWeeks {
  const plans = planLifts(input, days, hardWeeks);
  const weeks = Array.from({ length: hardWeeks + easyWeeks }, (_, at): DraftWeek => {
    const index = at + 1;
    const placed = days.map(({ weekday, name, lifts: work }): DraftDay => {
      const lifts = work.map((lift) => liftInWeek(input, lift, plans.get(lift.exerciseId)!, index));
      return { weekday, name, minutes: sessionMinutesOf(lifts), lifts };
    });
    return { index, easy: index > hardWeeks, days: placed };
  });
  const loadReasons = days.flatMap(({ weekday, lifts }) =>
    lifts.map((lift): [LiftChoicePath, Reason] => [
      `lift/${weekday}/${lift.exerciseId}/load`,
      loadReason(plans.get(lift.exerciseId)!.opening, lift, input),
    ]),
  );
  return { weeks, reasons: { ...Object.fromEntries(loadReasons), 'block/ramp': RAMP_REASON } };
}
