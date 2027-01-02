// Every reason the made-up year gives. `BY_RULE` has the coaching rules' own codes and sentences,
// so a screen that looks at a code works the same on real data. `because` is for what no rule
// decides: an answer that is refused, or something the lifter did.

import { COACH_NUMBERS } from '../../../coaching/numbers.js';
import type { Reason } from '../../../coaching/types.js';
import type { NextBlockRefusal } from '../types.js';
import { specFor } from './lifts.js';

const BLOCKS_HELD = COACH_NUMBERS.steadyBlocksBeforeAddedDay.value;

const rule = (code: string, text: string, numbers: Reason['numbers'] = []): Reason => ({
  code,
  text,
  numbers,
});

/** A load as the rules write it. */
function ruleLoad(liftId: string, lbs: number): string {
  const { kind } = specFor(liftId);
  if (kind === 'pair') return `${lbs} lb`;
  return kind === 'bar' ? `${lbs} lb in total (${lbs / 2} on each unit)` : `${lbs} lb on each unit`;
}
const lifted = (liftId: string, lbs: number): string => `Most sets at ${ruleLoad(liftId, lbs)}`;

export const BY_RULE = {
  easyWeek: rule('easy_week_planned', 'Ends on 1 easy week: half the sets, reps and load.', [
    'easyWeeksPerBlock',
    'easyWeekShare',
  ]),
  laterWeek: rule(
    'ramp_by_tier',
    'Later weeks are estimates. Each week is set again from what you lift.',
  ),
  lastBlock: rule('load_last_block', 'Set by what you lifted in your last block.'),
  noHistory: rule(
    'load_find_it',
    "No history for this lift. You'll find the weight in your first session.",
    ['useFindItSteps', 'findItTopSetRir'],
  ),
  setAdded: rule(
    'set_added',
    'Your sets were hard, you reached your reps, and you came back recovered.',
    ['setsAdded', 'liftsGainingASetPerMuscle'],
  ),
  justBack: rule('return_window', 'You are just back from a break, so this starts light.'),
  loadUp: (liftId: string, from: number): Reason =>
    rule('load_up', `${lifted(liftId, from)} reached ${specFor(liftId).reps[1]} reps.`),
  loadDown: (liftId: string, from: number): Reason =>
    rule('load_down', `${lifted(liftId, from)} fell short of ${specFor(liftId).reps[0]} reps.`),
  loadHolds: (liftId: string, at: number): Reason =>
    rule(
      'load_holds',
      `You lifted ${ruleLoad(liftId, at)} last time, and it is still the right load.`,
    ),
  loadStays: (liftId: string, at: number): Reason =>
    rule('load_stays', `Stays at the ${ruleLoad(liftId, at)} you last lifted.`),
  climbBack: (liftId: string, before: number): Reason =>
    rule(
      'climb_back',
      `One step of the climb back to the ${ruleLoad(liftId, before)} from before your break.`,
    ),
  lightLoad: rule(
    'load_light_for_fewer_reps',
    'Starts light on purpose: the load of your last block, for fewer reps.',
  ),
  offerLightBlock: (hard: number, weeks: number): Reason =>
    rule(
      'offer_light_block',
      `You have trained ${hard} hard blocks in a row. A light block of ${weeks} weeks can help you recover before the next one.`,
      ['hardBlocksBeforeLightBlock', 'lightBlockWeeks'],
    ),
  offerPriority: (ref: string, held: number): Reason =>
    rule(
      'offer_priority',
      `You have put ${ref} first for ${held} blocks. Keep it, or pick something else to put first.`,
      ['blocksBeforePriorityChange'],
    ),
  priorityChanges: (to: string, from: string | number): Reason =>
    rule('priority_changes', `Accepting this draft also puts ${to} first in place of ${from}.`),
  offerMoreDays: (from: number, to: number): Reason =>
    rule(
      'offer_more_days',
      `You have held ${from} days a week for ${BLOCKS_HELD} blocks and can make ${to}. You could go to ${to}.`,
      ['steadyBlocksBeforeAddedDay', 'mostDaysAdded'],
    ),
  notAMonday: rule('not_a_monday', 'A block starts on a Monday.'),
  gearNotAsked: rule('gear_not_asked', 'Lifts cannot be picked before the gear is known.'),
} as const;

/** What no rule decides. A code that a rule gives too belongs in {@link BY_RULE}. */
export const OWN_CODES = [
  'already_done',
  'already_there',
  'avoid_not_asked',
  'climb_next_week',
  'day_taken',
  'goal_missed',
  'goal_turn',
  'no_draft',
  'no_review',
  'not_on_two_units',
  'nothing_logged',
  'not_in_plan',
  'plan_moved_on',
  'return_effort',
  'swap_fits',
  'swap_stalled',
  'swapped_today',
  'week_away',
  'week_climb',
  'wrong_block',
  'wrong_load',
  'wrong_sets',
  'wrong_weight',
  'you_changed',
] as const;
export type OwnCode = (typeof OWN_CODES)[number];

export const because = (code: OwnCode | NextBlockRefusal, text: string): Reason => rule(code, text);
