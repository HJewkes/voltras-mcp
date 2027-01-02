// A simple fixed plan, so the simulator runs before the real rules exist. It is careful, not good:
// the same few lifts every block, one small load step a week, and the return rules where they bind.
// Slices 8 and 9 put the real rules in its place.

import { addDays } from '../../../plan/block-calendar.js';
import { FEELER_DEFAULT_TOP_SET_RIR } from '../../../analytics/feeler-ramp.js';
import { RE_ENTRY_RULES } from '../../../analytics/re-entry.js';
import { HYPERTROPHY_REST_SECONDS } from '../../../analytics/rest-defaults.js';
import { COACH_NUMBERS, COACH_RULES_VERSION } from '../../numbers.js';
import type {
  BlockDraftInput,
  CoachInput,
  DraftDay,
  DraftLift,
  DraftReasons,
  DraftWeek,
  FindItLoad,
  KnownLoad,
  LiftChoicePath,
  Load,
  LoadSource,
  PlannedWeek,
  Reason,
  StartingLoad,
  WeekChange,
  WeekInput,
  Weekday,
} from '../../types.js';
import { estimateMinutes } from './checks/ceilings.js';
import {
  lightestFor,
  referenceSession,
  scaleFor,
  sessionsOf,
  setDown,
  unitsIn,
  type LoadedSession,
} from './observed.js';
import { dayOffset } from './plan-view.js';
import { breakOn, liftGapLimit, liftReturn, returnLimit, type Break } from './return-limit.js';
import type { CoachRules } from './rules.js';

const SETS = 2;
const STEP_PER_UNIT = 2;

type Split = Partial<Record<Weekday, readonly string[]>>;

const THREE_DAYS: Split = {
  Monday: ['squat', 'romanian-deadlift', 'bench-press', 'row', 'bicep-curl', 'lateral-raise'],
  Wednesday: ['glute-kickback', 'lat-pulldown', 'bicep-curl', 'tricep-pushdown', 'lateral-raise'],
  Friday: [
    'squat',
    'romanian-deadlift',
    'bench-press',
    'row',
    'glute-kickback',
    'bicep-curl',
    'tricep-pushdown',
    'lateral-raise',
  ],
};
const UPPER = ['bench-press', 'row', 'bicep-curl', 'tricep-pushdown', 'lateral-raise'];
const LOWER = ['squat', 'romanian-deadlift', 'glute-kickback'];
const FOUR_DAYS: Split = {
  Monday: UPPER,
  Tuesday: [...LOWER, 'bicep-curl', 'lateral-raise'],
  Thursday: UPPER,
  Friday: LOWER,
};

const COMPOUNDS = ['squat', 'romanian-deadlift', 'bench-press', 'row', 'lat-pulldown'];
const BAR_LIFTS = ['squat', 'romanian-deadlift', 'bench-press', 'row'];

function liftId(lift: string, gear: CoachInput['gear']): string {
  if (gear?.bar === true && BAR_LIFTS.includes(lift)) return `vts-${lift}`;
  return lift === 'bench-press' ? 'cable-chest-press' : `cable-${lift}`;
}

const reason = (code: string, text: string, numbers: Reason['numbers'] = []): Reason => ({
  code,
  text,
  numbers,
});

// --- loads ---

const findIt = (exerciseId: string): FindItLoad => ({
  kind: 'find_it',
  start: {
    weightLbs: lightestFor(scaleFor(exerciseId)),
    source: 'the lightest load that can be set',
  },
  topSetRir: FEELER_DEFAULT_TOP_SET_RIR.value,
});

function known(from: LoadedSession, lbs: number, rule: LoadSource['rule']): KnownLoad {
  const { scale } = from.top;
  const source = { rule, on: from.on, liftedLbs: from.top.lbs };
  return { kind: 'known', lbs: setDown(lbs, scale), scale, from: source };
}

/** What to lift on `on`: the return rules first, then the last load plus `stepUp`. */
function loadOn(input: CoachInput, exerciseId: string, on: string, stepUp: number): StartingLoad {
  const sessions = sessionsOf(input.lifts, exerciseId);
  const from = referenceSession(sessions);
  if (from === undefined) return findIt(exerciseId);
  const back = liftReturn(input, exerciseId, on);
  if (back !== null) {
    const limit = returnLimit(back, on);
    return limit === null || limit < lightestFor(from.top.scale)
      ? findIt(exerciseId)
      : known(from, limit, on <= back.found.windowEndsOn ? 'return_window' : 'climb_back');
  }
  const gapLimit = liftGapLimit(sessions, input.today);
  if (gapLimit === null) return findIt(exerciseId);
  if (gapLimit !== undefined) return known(from, gapLimit, 'lift_gap');
  return known(from, from.top.lbs + stepUp, stepUp === 0 ? 'last_working_sets' : 'weekly_step');
}

/** A lift has one load a week, so it takes the lightest that any of its days allows. */
function lightestLoad(loads: readonly StartingLoad[]): StartingLoad {
  return loads.reduce((least, next) => {
    if (least.kind !== 'known') return least;
    return next.kind !== 'known' || next.lbs < least.lbs ? next : least;
  });
}

/**
 * Later weeks repeat week 1, except that a return climbs as its own rule allows. Once the climb is
 * over, the ordinary weekly cap holds, so an unfinished climb does not end in a jump.
 */
function laterLoad(input: BlockDraftInput, lift: DraftLift, week: number, days: Weekday[]): Load {
  const { exerciseId, load: opening } = lift;
  if (opening.kind === 'find_it') return { kind: 'after_week_one' };
  if (opening.kind !== 'known') return opening;
  const mostRise = COACH_NUMBERS.mostLoadRisePerWeekLbsPerUnit.value * unitsIn(opening.scale);
  let { lbs } = opening;
  for (let at = 2; at <= week; at += 1) {
    const allowed = datesIn(input, at, days).map((on) => {
      const next = loadOn(input, exerciseId, on, 0);
      const most = liftReturn(input, exerciseId, on) === null ? lbs + mostRise : Infinity;
      return next.kind === 'known' ? Math.min(next.lbs, most) : lbs;
    });
    lbs = Math.min(...allowed);
  }
  return { kind: 'projected', lbs, scale: opening.scale };
}

const datesIn = (input: BlockDraftInput, week: number, days: readonly Weekday[]): string[] =>
  days.map((day) => addDays(input.startsOn, (week - 1) * 7 + dayOffset(day)));

// --- the block ---

function liftsFor(input: BlockDraftInput, names: readonly string[], split: Split): DraftLift[] {
  const advanced = input.tier === 'advanced';
  return names.map((name) => {
    const exerciseId = liftId(name, input.gear);
    const days = (Object.keys(split) as Weekday[]).filter((day) => split[day]?.includes(name));
    const reps = COMPOUNDS.includes(name)
      ? COACH_NUMBERS.intermediateCompoundReps.value
      : COACH_NUMBERS.beginnerIsolationReps.value;
    return {
      exerciseId,
      sets: SETS,
      repsLow: reps.low,
      repsHigh: reps.high,
      rir: input.tier === 'beginner' ? null : advanced ? 2 : 3,
      restSec: HYPERTROPHY_REST_SECONDS,
      load: lightestLoad(datesIn(input, 1, days).map((on) => loadOn(input, exerciseId, on, 0))),
    };
  });
}

/** The return window's own sets, reps and effort. */
function inWindow(lift: DraftLift, found: Break, on: string): DraftLift {
  const { setsPerMuscle, repsLow, repsHigh, rirFloor } = RE_ENTRY_RULES[found.band].value;
  const firstWeek = on < addDays(found.firstBack, 7);
  const floor = firstWeek ? rirFloor?.value.week1 : rirFloor?.value.week2;
  return {
    ...lift,
    sets: setsPerMuscle ?? lift.sets,
    repsLow: repsLow ?? lift.repsLow,
    repsHigh: repsHigh ?? lift.repsHigh,
    rir: lift.rir === null ? null : Math.max(lift.rir, floor ?? 0),
  };
}

function easyLift(lift: DraftLift): DraftLift {
  const { sets, reps, load: kept } = COACH_NUMBERS.easyWeekShare.value;
  const { load } = lift;
  return {
    ...lift,
    sets: Math.max(1, Math.floor(lift.sets * sets)),
    repsLow: Math.floor(lift.repsLow * reps),
    repsHigh: Math.floor(lift.repsHigh * reps),
    load: load.kind === 'projected' ? { ...load, lbs: setDown(load.lbs * kept, load.scale) } : load,
  };
}

type OpeningDay = Omit<DraftDay, 'minutes'>;

const daysOf = (opening: readonly OpeningDay[], exerciseId: string): Weekday[] =>
  opening
    .filter(({ lifts }) => lifts.some((lift) => lift.exerciseId === exerciseId))
    .map(({ weekday }) => weekday);

function weekOf(
  input: BlockDraftInput,
  opening: readonly OpeningDay[],
  index: number,
  easy: boolean,
): DraftWeek {
  const on = addDays(input.startsOn, (index - 1) * 7);
  const found = breakOn(input, on);
  const days = opening.map((day) => {
    const lifts = day.lifts.map((lift) => {
      const load =
        index === 1 ? lift.load : laterLoad(input, lift, index, daysOf(opening, lift.exerciseId));
      const placed = { ...lift, load };
      if (found !== null && on <= found.windowEndsOn) return inWindow(placed, found, on);
      return easy ? easyLift(placed) : placed;
    });
    return { ...day, lifts, minutes: estimateMinutes(lifts) };
  });
  return { index, easy, days };
}

const LOAD_REASONS: Partial<Record<Load['kind'], string>> = {
  known: 'Starts from what you lifted last.',
  find_it: "No usable history for this lift. You'll find the weight in your first session.",
};

function liftReasons({ weekday, lifts }: DraftDay): [LiftChoicePath, Reason][] {
  return lifts.flatMap(({ exerciseId, load }): [LiftChoicePath, Reason][] => [
    [`lift/${weekday}/${exerciseId}/pick`, reason('fixed_pick', 'Part of the fixed plan.')],
    [`lift/${weekday}/${exerciseId}/sets`, reason('fixed_sets', 'The low end, to start.')],
    [
      `lift/${weekday}/${exerciseId}/reps`,
      reason('reps_by_lift', '5 to 10 reps.', ['intermediateCompoundReps']),
    ],
    [`lift/${weekday}/${exerciseId}/rir`, reason('effort_by_tier', 'Set by training age.')],
    [`lift/${weekday}/${exerciseId}/rest`, reason('rest_default', 'The usual rest.')],
    [
      `lift/${weekday}/${exerciseId}/load`,
      reason(`load_${load.kind}`, LOAD_REASONS[load.kind] ?? 'Held.'),
    ],
  ]);
}

function reasonsFor(week: DraftWeek, hard: number, easy: number): DraftReasons {
  const lengthKey =
    easy === 0 ? 'beginnerBlockWeeks' : ('intermediateHardWeeksWhenUnknown' as const);
  const entries = week.days.flatMap(liftReasons);
  return {
    ...(Object.fromEntries(entries) as Record<LiftChoicePath, Reason>),
    'block/days': reason('days_reliable', 'The days you can definitely make.'),
    'block/weekdays': reason('spread', 'Spread across the week.'),
    'block/split': reason('fixed_split', 'Part of the fixed plan.'),
    'block/length': reason('length', `${hard} hard weeks.`, [lengthKey]),
    'block/easy_week': reason('easy_week', `${easy} easy weeks.`, ['easyWeeksPerBlock']),
    'block/ramp': reason('flat_ramp', 'The same each week until you have lifted it.'),
  };
}

const draftBlock: CoachRules['draftBlock'] = (input) => {
  const beginner = input.tier === 'beginner';
  const hard = beginner
    ? COACH_NUMBERS.beginnerBlockWeeks.value
    : COACH_NUMBERS.intermediateHardWeeksWhenUnknown.value;
  const easy = beginner ? 0 : COACH_NUMBERS.easyWeeksPerBlock.value;
  const split = input.daysReliable === 4 ? FOUR_DAYS : THREE_DAYS;
  const opening = (Object.entries(split) as [Weekday, readonly string[]][]).map(
    ([weekday, names]) => ({
      weekday,
      name: `${weekday} lifts`,
      lifts: liftsFor(input, names, split),
    }),
  );
  const weeks = Array.from({ length: hard + easy }, (_, at) =>
    weekOf(input, opening, at + 1, at >= hard),
  );
  const avoidsOverhead = input.avoid?.includes('press_overhead') ?? false;
  return {
    ok: true,
    draft: {
      weeks,
      reasons: reasonsFor(weeks[0], hard, easy),
      unknowns: [],
      gaps: avoidsOverhead
        ? [{ muscle: 'front_delts', text: 'No lift trains the front of the shoulder.' }]
        : [],
      warnings: [],
      rulesVersion: COACH_RULES_VERSION,
    },
  };
};

// --- the next week ---

/** Up when every set reached the top of its range, down when one fell short of the bottom. */
function stepFor(session: LoadedSession, repsLow: number, repsHigh: number): number {
  const reps = session.sets.map((set) => set.loggedReps ?? 0);
  const step = STEP_PER_UNIT * unitsIn(session.top.scale);
  if (reps.every((count) => count >= repsHigh)) return step;
  return reps.some((count) => count < repsLow) ? -step : 0;
}

function loadChange(
  input: WeekInput,
  week: PlannedWeek,
  exerciseId: string,
  doneThisWeek: ReadonlySet<string>,
): WeekChange[] {
  const rows = week.days.flatMap(({ lifts }) => lifts).filter((r) => r.exerciseId === exerciseId);
  const row = rows[0];
  const last = sessionsOf(input.lifts, exerciseId).at(-1);
  if (row === undefined || last === undefined || !doneThisWeek.has(last.sessionId)) return [];
  const load = loadOn(
    input,
    exerciseId,
    week.startsOn,
    stepFor(last, row.repsLow ?? 0, row.repsHigh ?? 0),
  );
  if (load.kind !== 'known' || load.lbs === row.weight?.lbs) return [];
  return [
    {
      kind: 'load',
      key: `load/${week.startsOn}/${exerciseId}`,
      exerciseId,
      from: row.weight,
      to: load,
      reason: reason('last_session', 'From your last session.'),
      evidence: [last.sessionId],
      basedOn: rows.map(({ rowId, weight }) => `${rowId}=${weight?.lbs ?? 'none'}`).join(','),
    },
  ];
}

const proposeWeekChanges: CoachRules['proposeWeekChanges'] = (input) => {
  const finished = input.plan.find(({ index }) => index === input.finished);
  const week = input.plan.find(({ index }) => index === input.finished + 1);
  const nothing = { changes: [], kept: [], unknowns: [] };
  if (finished === undefined || week === undefined) return nothing;
  if (week.easy) return { ...nothing, kept: [reason('easy_week', 'An easy week is next.')] };
  const dayIds = new Set(finished.days.map(({ dayId }) => dayId));
  const doneThisWeek = new Set(
    input.done
      .filter(({ dayId }) => dayId !== null && dayIds.has(dayId))
      .map(({ sessionId }) => sessionId),
  );
  const ids = new Set(week.days.flatMap(({ lifts }) => lifts.map(({ exerciseId }) => exerciseId)));
  const changes = [...ids].flatMap((id) => loadChange(input, week, id, doneThisWeek));
  return { ...nothing, changes };
};

export const fixedRules: CoachRules = { draftBlock, proposeWeekChanges };
