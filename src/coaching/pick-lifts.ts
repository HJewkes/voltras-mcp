// Which lifts go on each training day (VW-1300).
//
// A split says which muscles a day trains; this says with what. A lift the lifter has no gear for,
// or that uses a movement they avoid, is never picked, and a muscle that leaves short is named in
// `gaps` instead of being filled quietly.
//
// Among the lifts that are allowed, the order is: one the lifter made a priority, one kept from
// the last block, one with a recent load to start from, a compound, a cable lift over a free
// weight, then the id, so the same input always gives the same lifts.

import type { Exercise } from '@voltras/workout-analytics';

import { resolveMuscleRef, wholeBodyRefOf } from '../analytics/goal-metrics.js';
import { daysBetween } from '../analytics/re-entry.js';
import { barLiftKind } from '../exercises/bar-lift.js';
import { HISTORY_SEED_EXERCISES } from '../exercises/history-seed-catalog.js';
import { isLoggedLift } from '../exercises/logged-lift.js';
import { slugsOf, targetMuscles } from '../exercises/muscle-attribution.js';
import { isProxyMapping, type TitanMuscleGroup } from '../exercises/muscle-map.js';
import { attributionOfExercise } from '../exercises/seed-attribution.js';
import { SEED_CABLE_EXERCISES } from '../exercises/seed-catalog.js';
import { attachmentsAllow } from './attachments.js';
import { avoidedMovementsOf, movementsOf } from './movements.js';
import { COACH_NUMBERS } from './numbers.js';
import type {
  BlockDraft,
  BlockDraftInput,
  CoachPriority,
  FreeWeight,
  Gear,
  LiftHistory,
  Reason,
  Unknown,
  Weekday,
} from './types.js';

export const COACH_CATALOG: readonly Exercise[] = [
  ...SEED_CABLE_EXERCISES,
  ...HISTORY_SEED_EXERCISES,
];

export const nameOf = (exerciseId: string): string =>
  COACH_CATALOG.find(({ id }) => id === exerciseId)?.name ?? exerciseId;

export type PickInput = Pick<
  BlockDraftInput,
  'today' | 'tier' | 'priorities' | 'gear' | 'avoid' | 'attachments' | 'lifts' | 'carry'
>;

/** One training day as the split leaves it: its muscles in training order, priorities first. */
export interface SplitDay {
  readonly weekday: Weekday;
  readonly name: string;
  readonly muscles: readonly TitanMuscleGroup[];
}

export interface PickedLift {
  readonly exerciseId: string;
  readonly exerciseType: Exercise['exerciseType'];
  /** Always among the day's own muscles, so a lift never adds a day to another muscle. */
  readonly targets: readonly TitanMuscleGroup[];
  readonly reason: Reason;
}

export interface PickedDay {
  readonly weekday: Weekday;
  readonly name: string;
  /** In training order: priorities, then compounds, then the rest. */
  readonly lifts: readonly PickedLift[];
}

type Gap = BlockDraft['gaps'][number];

export type PickResult =
  | {
      readonly ok: true;
      readonly days: readonly PickedDay[];
      readonly gaps: readonly Gap[];
      readonly unknowns: readonly Unknown[];
    }
  | { readonly ok: false; readonly why: Reason; readonly needs: readonly Unknown[] };

/** An input whose gear has been asked about. */
type KnownGearInput = PickInput & { readonly gear: Gear };

const words = (slug: string): string => slug.replaceAll('_', ' ');

// --- what a lift is ---

const targetsOf = (lift: Exercise): TitanMuscleGroup[] =>
  targetMuscles(attributionOfExercise(lift));

/**
 * Whether a lift may be picked to train a muscle. A hip adduction counts toward quads only because
 * the muscle list has nothing closer, so it is never the quad lift.
 */
const trains = (lift: Exercise, muscle: TitanMuscleGroup): boolean =>
  targetsOf(lift).includes(muscle) &&
  lift.muscleGroups.some((group) => !isProxyMapping(group) && slugsOf(group).includes(muscle));

/** What holds a lift that is logged by hand. Null for a cable lift. */
export function freeWeightOf(lift: {
  readonly equipment: readonly { readonly name: string; readonly category: string }[];
}): FreeWeight | null {
  const item = lift.equipment[0];
  if (item?.name === 'Safety Squat Bar') return 'safety_squat_bar';
  const kinds: readonly FreeWeight[] = ['barbell', 'dumbbell', 'machine'];
  return kinds.find((kind) => kind === item?.category) ?? null;
}

/** An attachment nobody has answered for does not count against the lift. */
function gearAllows(lift: Exercise, { gear, attachments }: KnownGearInput): boolean {
  if (!attachmentsAllow(lift, attachments)) return false;
  if (isLoggedLift(lift)) {
    const kind = freeWeightOf(lift);
    return kind !== null && gear.freeWeights.includes(kind);
  }
  return barLiftKind(lift.id) === null ? gear.units >= 1 : gear.bar;
}

/** A lift with no movement tag is refused too: nobody can say it is not one to avoid. */
const avoidAllows = (lift: Exercise, { avoid }: PickInput): boolean =>
  movementsOf(lift.id) !== undefined && avoidedMovementsOf(lift.id, avoid ?? []).length === 0;

// --- the order ---

/** Taken out when the last block ended. */
const isLeftOut = ({ id }: Exercise, { carry }: PickInput): boolean =>
  carry?.leftOut?.includes(id) ?? false;

/** A day when the lift was done with a load on record, recent enough to start from. */
function hasRecentLoad(history: LiftHistory | undefined, { today, gear }: KnownGearInput): boolean {
  if (history === undefined || history.units === 'unreadable') return false;
  // A total lifted on a shared bar is no start for a lifter who has no bar today.
  if (history.units === 'shared_bar' && !gear.bar) return false;
  return history.sessions.some(({ on, top, sets }) => {
    const age = daysBetween(on, today);
    const usable = top !== null && sets.length > 0;
    return usable && age >= 0 && age <= COACH_NUMBERS.recentHistoryDays.value;
  });
}

type Trait = 'priority' | 'kept' | 'recent' | 'compound' | 'cable';

export const isLiftPriority = ({ kind, level }: CoachPriority): boolean =>
  kind === 'lift' && level !== 'deprioritize';

/** In the order they count. */
function traitsOf(lift: Exercise, input: KnownGearInput): readonly (readonly [Trait, boolean])[] {
  const history = input.lifts.find(({ exerciseId }) => exerciseId === lift.id);
  return [
    ['priority', input.priorities.some((p) => isLiftPriority(p) && p.ref === lift.id)],
    ['kept', input.carry?.lifts.some(({ exerciseId }) => exerciseId === lift.id) ?? false],
    ['recent', hasRecentLoad(history, input)],
    ['compound', lift.exerciseType === 'compound'],
    ['cable', !isLoggedLift(lift)],
  ];
}

function inPickOrder(lifts: readonly Exercise[], input: KnownGearInput): Exercise[] {
  const keyed = lifts.map((lift) => ({
    lift,
    // '0' sorts before '1', so an earlier trait always outweighs every later one.
    key: `${traitsOf(lift, input)
      .map(([, has]) => (has ? '0' : '1'))
      .join('')}/${lift.id}`,
  }));
  return keyed.sort((a, b) => (a.key < b.key ? -1 : 1)).map(({ lift }) => lift);
}

/** Every allowed lift for a muscle, best first. A swap takes the first one not already planned. */
export function rankLifts(
  input: KnownGearInput,
  muscle: TitanMuscleGroup,
  catalog: readonly Exercise[] = COACH_CATALOG,
): Exercise[] {
  const allowed = catalog.filter(
    (lift) =>
      trains(lift, muscle) &&
      gearAllows(lift, input) &&
      avoidAllows(lift, input) &&
      !isLeftOut(lift, input),
  );
  return inPickOrder(allowed, input);
}

// --- reasons ---

const TRAIT_REASONS: Readonly<
  Record<Trait, (lift: string, muscle: string) => Omit<Reason, 'code'>>
> = {
  priority: (lift) => ({ text: `${lift} is one of your priorities.`, numbers: [] }),
  kept: (lift) => ({ text: `${lift} is kept from your last block.`, numbers: [] }),
  recent: (lift) => ({
    text: `You did ${lift} recently, so there is a load to start from.`,
    numbers: ['recentHistoryDays'],
  }),
  compound: (lift, muscle) => ({
    text: `${lift} trains ${muscle} together with other muscles.`,
    numbers: [],
  }),
  cable: (lift, muscle) => ({ text: `${lift} trains ${muscle} on the cable.`, numbers: [] }),
};

/** Why a lift fits. `passedOver`: the better one that only an avoided movement rules out. */
export function pickReason(
  lift: Exercise,
  muscle: TitanMuscleGroup,
  input: KnownGearInput,
  passedOver: Exercise | undefined,
): Reason {
  if (passedOver !== undefined) {
    const avoided = avoidedMovementsOf(passedOver.id, input.avoid ?? [])
      .map(words)
      .join(', ');
    return {
      code: 'pick_around_avoided',
      text: `${lift.name} trains ${words(muscle)} without a movement you avoid (${avoided}).`,
      numbers: ['avoidedMovement'],
    };
  }
  const from = input.carry?.lifts.find(({ exerciseId }) => exerciseId === lift.id)?.insteadOf;
  if (from !== undefined) {
    const old = COACH_CATALOG.find(({ id }) => id === from)?.name ?? from;
    return {
      code: 'pick_swapped_in',
      text: `${lift.name} takes the place of ${old}.`,
      numbers: [],
    };
  }
  const trait = traitsOf(lift, input).find(([, has]) => has)?.[0];
  if (trait !== undefined) {
    return { code: `pick_${trait}`, ...TRAIT_REASONS[trait](lift.name, words(muscle)) };
  }
  const text = `${lift.name} trains ${words(muscle)} with the gear you have.`;
  return { code: 'pick_gear', text, numbers: [] };
}

// --- one day ---

interface DayPicks {
  readonly lifts: readonly PickedLift[];
  readonly gaps: readonly Gap[];
}

interface PickContext {
  readonly input: KnownGearInput;
  readonly catalog: readonly Exercise[];
  readonly priorityMuscles: readonly TitanMuscleGroup[];
}

const fitsDay = (lift: Exercise, day: SplitDay): boolean =>
  targetsOf(lift).every((muscle) => day.muscles.includes(muscle));

const picked = (lift: Exercise, reason: Reason): PickedLift => ({
  exerciseId: lift.id,
  exerciseType: lift.exerciseType,
  targets: targetsOf(lift),
  reason,
});

function liftsWanted(muscle: TitanMuscleGroup, { input, priorityMuscles }: PickContext): number {
  const doubled = input.tier !== 'beginner' && priorityMuscles.includes(muscle);
  return doubled ? COACH_NUMBERS.priorityMuscleLiftsPerSession.value : 1;
}

/** The best lift for the muscle that only an avoided movement rules out, when it beats `lift`. */
function passedOverFor(
  lift: Exercise,
  muscle: TitanMuscleGroup,
  day: SplitDay,
  { input, catalog }: PickContext,
): Exercise | undefined {
  const everything = rankLifts({ ...input, avoid: [] }, muscle, catalog);
  const best = everything.find((one) => fitsDay(one, day));
  if (best === undefined || best.id === lift.id || avoidAllows(best, input)) return undefined;
  return best;
}

function gapText(
  muscle: TitanMuscleGroup,
  counts: { readonly have: number; readonly want: number },
  day: SplitDay,
  { input, catalog }: PickContext,
): string {
  const name = words(muscle);
  const enough = counts.have === 0 ? 1 : counts.want;
  const { carry: _, ...fresh } = input;
  const byGear = rankLifts({ ...fresh, avoid: [] }, muscle, catalog).length;
  const notAvoided = rankLifts(fresh, muscle, catalog).length;
  const allowed = rankLifts(input, muscle, catalog).length;
  const cause =
    byGear < enough
      ? 'with the gear you have'
      : notAvoided < enough
        ? 'without a movement you avoid'
        : allowed < enough
          ? 'without a lift that hurt you'
          : `that fits on ${day.name} without training a muscle from another day`;
  if (counts.have === 0) return `No lift trains ${name} ${cause}.`;
  return `A priority gets ${counts.want} lifts a session, and ${name} has only ${counts.have} ${cause}.`;
}

/** Adds what one muscle still needs. A lift already on the day counts for every muscle it targets. */
function addMuscle(
  soFar: DayPicks,
  muscle: TitanMuscleGroup,
  day: SplitDay,
  context: PickContext,
): DayPicks {
  const { input, catalog } = context;
  const want = liftsWanted(muscle, context);
  const covering = soFar.lifts.filter(({ targets }) => targets.includes(muscle)).length;
  const fresh = rankLifts(input, muscle, catalog)
    .filter((lift) => fitsDay(lift, day))
    .filter((lift) => soFar.lifts.every(({ exerciseId }) => exerciseId !== lift.id))
    .slice(0, Math.max(0, want - covering))
    .map((lift) =>
      picked(lift, pickReason(lift, muscle, input, passedOverFor(lift, muscle, day, context))),
    );
  const have = covering + fresh.length;
  const gap = { muscle, text: gapText(muscle, { have, want }, day, context) };
  return {
    lifts: [...soFar.lifts, ...fresh],
    gaps: have < want ? [...soFar.gaps, gap] : soFar.gaps,
  };
}

/** The lifter's priority lifts go on first, so no other lift takes their place. */
function priorityLiftsOn(day: SplitDay, { input, catalog }: PickContext): PickedLift[] {
  return priorityLifts(input, catalog)
    .filter((lift) => liftBlocker(lift, input) === null && fitsDay(lift, day))
    .map((lift) => picked(lift, pickReason(lift, targetsOf(lift)[0]!, input, undefined)));
}

function pickDay(day: SplitDay, context: PickContext): PickedDay & DayPicks {
  const first: DayPicks = { lifts: priorityLiftsOn(day, context), gaps: [] };
  const { lifts, gaps } = day.muscles.reduce(
    (soFar, muscle) => addMuscle(soFar, muscle, day, context),
    first,
  );
  const place = ({ exerciseType, targets, reason }: PickedLift): number => {
    const isPriority =
      reason.code === 'pick_priority' || targets.some((m) => context.priorityMuscles.includes(m));
    return (isPriority ? 0 : 2) + (exerciseType === 'compound' ? 0 : 1);
  };
  const ordered = [...lifts].sort((a, b) => place(a) - place(b));
  return { weekday: day.weekday, name: day.name, lifts: ordered, gaps };
}

// --- priorities ---

const isMusclePriority = (priority: CoachPriority): boolean =>
  priority.kind === 'muscle' &&
  priority.level === 'specialize' &&
  wholeBodyRefOf(priority) === null;

const musclesNamed = (ref: string): TitanMuscleGroup[] => resolveMuscleRef(ref).flatMap(slugsOf);

/**
 * The muscles the lifter put first. Wider than `specializedMuscles`, which knows the catalog's
 * words only and drops a body-map name such as `side_delts`.
 */
export function priorityMuscles(priorities: readonly CoachPriority[]): TitanMuscleGroup[] {
  return [...new Set(priorities.filter(isMusclePriority).flatMap(({ ref }) => musclesNamed(ref)))];
}

function priorityLifts({ priorities }: PickInput, catalog: readonly Exercise[]): Exercise[] {
  const wanted = priorities.filter(isLiftPriority).map(({ ref }) => ref);
  return [...new Set(wanted)].flatMap((ref) => catalog.filter(({ id }) => id === ref));
}

/** Why a priority lift cannot be drafted, or `null` when it can. */
function liftBlocker(lift: Exercise, input: KnownGearInput): string | null {
  if (!gearAllows(lift, input)) return 'you do not have the gear for it';
  if (isLeftOut(lift, input)) return 'it was taken out when your last block ended';
  const avoided = avoidedMovementsOf(lift.id, input.avoid ?? []);
  if (avoided.length > 0) return `it uses a movement you avoid (${avoided.map(words).join(', ')})`;
  return avoidAllows(lift, input) ? null : 'nobody has said which movements it uses';
}

function priorityLiftGaps(days: readonly SplitDay[], { input, catalog }: PickContext): Gap[] {
  return priorityLifts(input, catalog).flatMap((lift) => {
    const noDay = days.some((day) => fitsDay(lift, day))
      ? null
      : 'no day trains all the muscles it targets';
    const why = liftBlocker(lift, input) ?? noDay;
    if (why === null) return [];
    const text = `${lift.name} is a priority, but ${why}.`;
    return targetsOf(lift).map((muscle) => ({ muscle, text }));
  });
}

// --- what nobody said ---

export const GEAR_UNKNOWN: Unknown = {
  field: 'gear',
  text: 'Nobody has said what gear there is.',
  ask: 'How many units do you have, do you have the shared bar, and which free weights?',
};

export const AVOID_UNKNOWN: Unknown = {
  field: 'avoid',
  text: 'Nobody has said whether there is a movement to avoid, so no lift was left out for it.',
  ask: 'Is there any movement you want to avoid?',
};

const NO_GEAR: PickResult = {
  ok: false,
  why: {
    code: 'gear_not_asked',
    text: 'Lifts cannot be picked before the gear is known.',
    numbers: [],
  },
  needs: [GEAR_UNKNOWN],
};

function unknownsOf({ avoid, priorities }: PickInput, catalog: readonly Exercise[]): Unknown[] {
  const unread = priorities.filter((priority) =>
    isLiftPriority(priority)
      ? catalog.every(({ id }) => id !== priority.ref)
      : isMusclePriority(priority) && musclesNamed(priority.ref).length === 0,
  );
  return [
    ...(avoid === null ? [AVOID_UNKNOWN] : []),
    ...unread.map(({ kind, ref }) => ({
      field: 'priorities',
      text: `"${ref}" is a priority, but it is not a ${kind} this app knows.`,
    })),
  ];
}

// --- the picker ---

export function pickLifts(
  input: PickInput,
  days: readonly SplitDay[],
  catalog: readonly Exercise[] = COACH_CATALOG,
): PickResult {
  const { gear } = input;
  if (gear === null) return NO_GEAR;
  const context: PickContext = {
    input: { ...input, gear },
    catalog,
    priorityMuscles: priorityMuscles(input.priorities),
  };
  const filled = days.map((day) => pickDay(day, context));
  const gaps = [...priorityLiftGaps(days, context), ...filled.flatMap((day) => day.gaps)];
  return {
    ok: true,
    days: filled.map(({ weekday, name, lifts }) => ({ weekday, name, lifts })),
    gaps: [...new Map(gaps.map((gap) => [`${gap.muscle}/${gap.text}`, gap])).values()],
    unknowns: unknownsOf(input, catalog),
  };
}
