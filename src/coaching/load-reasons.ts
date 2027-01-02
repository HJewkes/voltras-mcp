// Why a lift has its load (VW-1298): every such reason a rule can give, what it rests on, and its
// sentence.
//
// A plan row keeps the code and the data, never the sentence, so the words can change without an
// old plan keeping the old ones. Rules and readers both get the sentence here, so they agree.

import { z } from 'zod';

import { TITAN_MUSCLE_GROUPS, type TitanMuscleGroup } from '../exercises/muscle-map.js';
import type { CoachNumberKey } from './numbers.js';
import { nameOf } from './pick-lifts.js';
import { LOAD_RULES, type Reason, type ScaledLbs } from './types.js';
import { plain } from './week-context.js';

export const loadText = ({ lbs, scale }: ScaledLbs): string => {
  if (scale === 'free_weight') return `${lbs} lb`;
  return scale === 'bar_total'
    ? `${lbs} lb in total (${lbs / 2} on each unit)`
    : `${lbs} lb on each unit`;
};

/** Quads were; the chest was. */
export const isPlural = (muscle: TitanMuscleGroup): boolean => plain(muscle).endsWith('s');

const scaledLbs = z.object({
  lbs: z.number().positive(),
  scale: z.enum(['each_unit', 'bar_total', 'free_weight']),
});
const reps = z.number().int().nonnegative();
const muscle = z.enum(TITAN_MUSCLE_GROUPS);
const exercise = z.string().min(1);

interface Rule<S extends z.ZodObject> {
  readonly data: S;
  readonly text: (data: z.infer<S>) => string;
  readonly numbers: readonly CoachNumberKey[];
}
const rule = <S extends z.ZodRawShape>(
  shape: S,
  text: (data: z.infer<z.ZodObject<S>>) => string,
  numbers: readonly CoachNumberKey[] = [],
): Rule<z.ZodObject<S>> => ({ data: z.strictObject(shape), text, numbers });
const always = (text: string, numbers: readonly CoachNumberKey[] = []) =>
  rule({}, () => text, numbers);

/** The load of week 1 of a block. `isLevel`: it goes up in steps too big to plan ahead. */
const LEVEL = ' The later weeks stay level, because this weight goes up in big steps.';
const opening = (text: string, numbers: readonly CoachNumberKey[] = []) =>
  rule(
    { isLevel: z.literal(true).optional() },
    ({ isLevel }) => `${text}${isLevel === true ? LEVEL : ''}`,
    numbers,
  );

const reached = { lifted: scaledLbs, reps };
const swap = (why: string, numbers: readonly CoachNumberKey[] = []) =>
  rule(
    { from: exercise, to: exercise },
    ({ from, to }) => `${nameOf(to)} trains the same muscles as ${nameOf(from)}, and ${why}.`,
    numbers,
  );
const easy = (stretch: string) =>
  rule(
    { muscles: z.array(muscle).min(1) },
    ({ muscles }) =>
      `${muscles.map(plain).join(', ')} did worse two sessions running, which calls for ${stretch}.`,
    ['musclesForEasyHalfWeek', 'easyWeekShare'],
  );

const FIND_IT: readonly CoachNumberKey[] = ['useFindItSteps', 'findItTopSetRir'];
const FIRST_SESSION = "You'll find the weight in your first session.";

export const LOAD_REASONS = {
  // --- week 1 of a block ---
  load_last_working_sets: opening('Starts from what you lifted last.', [
    'startingLoadLookbackDays',
  ]),
  load_weekly_step: opening('One step from what you lifted last.'),
  load_return_window: opening('Light on purpose, because you are coming back from a break.'),
  load_climb_back: opening('Climbing back to the load from before your break.'),
  load_lift_gap: opening('Lighter, because you have not done this lift for a while.'),
  load_last_block: opening('Set by what you lifted in your last block.'),
  load_light_for_fewer_reps: opening(
    'Starts light on purpose: the load of your last block, for fewer reps.',
  ),
  load_no_early_week: always(
    `Your last block has no early week of this lift to start from. ${FIRST_SESSION}`,
    FIND_IT,
  ),
  load_find_it: rule(
    { wasLifted: z.boolean() },
    ({ wasLifted }) =>
      `${wasLifted ? 'No recent weight to go by' : 'No history'} for this lift. ${FIRST_SESSION}`,
    FIND_IT,
  ),
  load_not_cleared: always('No load until you say you are cleared to train.'),
  load_setup_unreadable: always('No load until the setup of this lift is clear.'),

  // --- the later weeks of a block ---
  ramp_by_tier: always('Later weeks are estimates. Each week is set again from what you lift.'),
  easy_week_planned: rule(
    { weeks: z.number().int().positive() },
    ({ weeks }) => `Ends on ${weeks} easy week: half the sets, reps and load.`,
    ['easyWeeksPerBlock', 'easyWeekShare'],
  ),

  // --- next week's load ---
  load_down: rule(
    reached,
    (data) => `Most sets at ${loadText(data.lifted)} fell short of ${data.reps} reps.`,
  ),
  load_holds: rule(
    { lifted: scaledLbs },
    ({ lifted }) => `You lifted ${loadText(lifted)} last time, and it is still the right load.`,
  ),
  load_up: rule(
    reached,
    (data) => `Most sets at ${loadText(data.lifted)} reached ${data.reps} reps.`,
  ),
  load_up_to_weekly_cap: rule(
    reached,
    (data) =>
      `Most sets at ${loadText(data.lifted)} reached ${data.reps} reps. ` +
      'This is as much as one week may add.',
    ['mostLoadRisePerWeekLbsPerUnit'],
  ),
  rep_before_coarse_step: rule(
    { ...reached, stepLbs: z.number().positive() },
    (data) =>
      `You did ${loadText(data.lifted)} for ${data.reps} reps. ` +
      `One more rep is a smaller step than ${data.stepLbs} lb more.`,
    ['coarseLoadStepShare', 'repsAddedPerWeek'],
  ),
  load_up_after_reps: rule(
    { ...reached, againFrom: reps.optional() },
    ({ lifted, reps: done, againFrom }) =>
      `You did ${loadText(lifted)} for ${done} reps, the top of the range. The load goes up` +
      `${againFrom === undefined ? '' : `, and the reps start again from ${againFrom}`}.`,
    ['coarseLoadStepShare'],
  ),
  load_too_light: rule(
    { ...reached, repsLeft: reps },
    (data) =>
      `Every set at ${loadText(data.lifted)} reached ${data.reps} reps with ${data.repsLeft} ` +
      'or more left, so it is too light.',
    ['repsLeftWhenTooLight'],
  ),
  load_stays: rule(
    { lifted: scaledLbs },
    ({ lifted }) => `Stays at the ${loadText(lifted)} you last lifted.`,
  ),
  load_waits_for_pain: always('It hurt last time, so no weight is added.'),
  load_waits_for_soreness: rule(
    { muscle },
    (data) => `${stillSore(data.muscle)}, so no weight is added.`,
  ),
  return_holds: always('You are coming back from a break, so stay at what you lifted.'),
  return_window: always('You are just back from a break, so this starts light.'),
  climb_back: rule({ goal: scaledLbs, isStep: z.boolean() }, ({ goal, isStep }) => {
    const climb = `the climb back to the ${loadText(goal)} from before your break`;
    return isStep ? `One step of ${climb}.` : `No step up yet in ${climb}.`;
  }),
  lift_gap: rule(
    { days: z.number().int().positive() },
    ({ days }) => `You have not done this lift for ${days} days, so it starts lighter.`,
    ['recentHistoryDays'],
  ),
  lift_gap_climb: rule(
    { isStep: z.boolean() },
    ({ isStep }) =>
      `${isStep ? 'One step of' : 'No step up yet in'} the climb back on a lift you had left out.`,
  ),

  // --- another lift, and easier days ---
  swap_sharp: swap('you felt sharp pain on it', ['sharpReportsBeforeSwap']),
  swap_joint: swap('a joint has bothered you on it more than once', ['jointReportsBeforeSwap']),
  swap_dislike: swap('you said you do not like it'),
  swap_stall: swap('it has stopped going up and you asked for a change'),
  easy_session: easy('an easy session'),
  easy_half_week: easy('an easy half week for every lift'),
  easy_week: easy('an easy week for every lift'),

  // --- people ---
  you_changed: always('You changed this.'),
  coach_set: always('Your coach set this.'),
  swapped_today: rule({ from: exercise }, ({ from }) => `In for ${nameOf(from)}, today only.`),
} as const;

export type LoadReasonCode = keyof typeof LOAD_REASONS;
type DataOf<C extends LoadReasonCode> = z.infer<(typeof LOAD_REASONS)[C]['data']>;
/** The code alone is enough where nothing is needed beside it. */
type DataArgs<C extends LoadReasonCode> =
  Record<never, never> extends DataOf<C> ? [data?: DataOf<C>] : [data: DataOf<C>];

export const stillSore = (sore: TitanMuscleGroup): string =>
  `Your ${plain(sore)} ${isPlural(sore) ? 'were' : 'was'} still sore at the next session`;

export function loadReason<C extends LoadReasonCode>(code: C, ...[data]: DataArgs<C>): Reason {
  const { text, numbers } = LOAD_REASONS[code] as unknown as Rule<z.ZodObject>;
  const given: Record<string, unknown> = data ?? {};
  const isBare = Object.keys(given).length === 0;
  return { code, text: text(given), numbers, ...(isBare ? {} : { data: given }) };
}

// --- as a plan row keeps it ---

/** Why a row has its load. `from`: the sets behind a load that was worked out from sets. */
export const KeptReason = z.object({
  code: z.string().min(1),
  data: z.record(z.string(), z.unknown()).optional(),
  from: z
    .object({
      rule: z.enum(LOAD_RULES),
      on: z.string().regex(/^\d{4}-\d\d-\d\d$/),
      liftedLbs: z.number().positive(),
    })
    .optional(),
});
export type KeptReason = z.infer<typeof KeptReason>;

/** `null`: a code or data this version does not know. Never another reason in its place. */
export function reasonFromKept({ code, data = {} }: KeptReason): Reason | null {
  if (!Object.hasOwn(LOAD_REASONS, code)) return null;
  const known = LOAD_REASONS[code as LoadReasonCode] as unknown as Rule<z.ZodObject>;
  const read = known.data.safeParse(data);
  if (!read.success) return null;
  return (loadReason as (one: string, its: unknown) => Reason)(code, read.data);
}

export const keptReason = ({ code, data }: Reason, from?: KeptReason['from']): KeptReason => ({
  code,
  ...(data === undefined ? {} : { data }),
  ...(from === undefined ? {} : { from }),
});
