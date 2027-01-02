import { describe, expect, it } from 'vitest';

import { RE_ENTRY_RULES } from '../../../analytics/re-entry.js';
import { createMadeUpSource } from '../made-up/source.js';
import { BY_RULE, OWN_CODES } from '../made-up/reasons.js';
import {
  EASY_WEEK,
  firstWeekBack,
  hasShortReason,
  liftedFor,
  rowReason,
  sharedReason,
  shortChange,
  shortReason,
} from '../reason-words.js';
import type { PlanLoad } from '../types.js';

/** Every code the rules put on a lift's load, sets or reps, or on a change (VW-1300). */
const LIFT_CODES = [
  ...['load_light_for_fewer_reps', 'offer_light_block', 'offer_priority', 'offer_more_days'],
  'priority_changes',
  ...[
    'offer_fewer_days',
    'load_up',
    'load_up_after_reps',
    'load_up_to_weekly_cap',
    'load_down',
    'load_holds',
  ],
  ...['load_stays', 'load_waits_for_pain', 'load_differs_by_day', 'no_load_on_record'],
  ...['load_last_working_sets', 'load_weekly_step', 'load_return_window', 'load_climb_back'],
  ...['load_lift_gap', 'load_last_block', 'load_find_it', 'load_not_cleared'],
  ...['load_setup_unreadable', 'return_window', 'return_holds', 'return_finds_weight'],
  ...['climb_back', 'lift_gap', 'lift_gap_climb', 'not_cleared', 'setup_unreadable'],
  ...['ramp_by_tier', 'easy_week_planned', 'easy_week_next', 'rep_added'],
  ...['rep_before_coarse_step', 'set_added', 'set_dropped'],
  ...['swap_sharp', 'swap_joint', 'swap_dislike', 'swap_stall', 'swap_limit', 'swap_not_needed'],
  ...['stall_waits', 'joint_first_report', 'no_swap_sharp', 'no_swap_joint', 'no_swap_dislike'],
  ...['no_swap_stall', 'missed_day_moves', 'missed_day_moves_beside_same_muscles'],
  ...['missed_day_drops_no_free_day', 'missed_day_drops_keeps_day_off'],
  ...['missed_day_drops_breaks_plan_checks', 'missed_day_keeps_loads', 'whole_week_missed'],
];
/** These show their whole sentence. A new code has to be given a short line or be put here. */
const WITHOUT_SHORT_LINE = [
  ...['load_differs_by_day', 'no_load_on_record', 'load_not_cleared', 'load_setup_unreadable'],
  ...['not_cleared', 'setup_unreadable', 'swap_limit', 'swap_not_needed', 'stall_waits'],
  ...['joint_first_report', 'no_swap_sharp', 'no_swap_joint', 'no_swap_dislike', 'no_swap_stall'],
  ...['missed_day_moves', 'missed_day_moves_beside_same_muscles', 'missed_day_drops_no_free_day'],
  ...['missed_day_drops_keeps_day_off', 'missed_day_drops_breaks_plan_checks'],
  ...['missed_day_keeps_loads', 'whole_week_missed', 'not_a_monday', 'gear_not_asked'],
  ...OWN_CODES.filter((code) => code !== 'swapped_today'),
];
const BAR: PlanLoad = {
  ...{ kind: 'known', lbs: 190, scale: 'bar_total', reads: 'bar_total' },
  from: { rule: 'weekly_step', on: '2027-01-05', liftedLbs: 186 },
};

const FIND_IT: PlanLoad = { kind: 'find_it', start: null, topSetRir: 3 };
const because = (code: string) => ({ code, text: 'The whole sentence.', numbers: [] });

describe('the line under a lift', () => {
  it.each(['load_find_it', 'return_finds_weight'])(
    'is left out for %s when the load already says the weight is to find',
    (code) => {
      expect(rowReason({ reason: because(code), load: FIND_IT })).toBeNull();
      expect(rowReason({ reason: because(code), load: { kind: 'not_set' } })).not.toBeNull();
    },
  );

  it('stays when it says more than the load does', () => {
    const reason = because('swap_joint');
    expect(rowReason({ reason, load: FIND_IT })).toBe('The old lift bothered a joint.');
  });

  it('is shared only when every lift has the same one', () => {
    const later = { reason: because('ramp_by_tier'), load: BAR };
    const easy = { reason: because('easy_week_planned'), load: BAR };
    expect(sharedReason([later, later])).toBe('Loads are set again each week.');
    expect(sharedReason([later, easy])).toBeNull();
    expect(sharedReason([later, { ...later, reason: null }])).toBeNull();
    expect(sharedReason([])).toBeNull();
  });
});

describe('the short line for a reason', () => {
  it('names what was lifted, and what it counts', () => {
    const reason = BY_RULE.loadUp('squat', 186);
    expect(shortReason(reason, liftedFor(BAR))).toBe('Reached your reps at 186 lb total.');
  });

  it('gives no number when the data has none', () => {
    const chosen: PlanLoad = { kind: 'chosen', lbs: 50, scale: 'each_unit', reads: 'each_unit' };
    const reason = BY_RULE.loadDown('chest-fly', 50);
    expect(shortReason(reason, liftedFor(chosen))).toBe('Fell short.');
  });

  it('names the loads for a later week, as it can stand alone above a workout', () => {
    const reason = { code: 'ramp_by_tier', text: 'The whole sentence.', numbers: [] };
    expect(shortReason(reason)).toBe('Loads are set again each week.');
  });

  it('is the whole sentence for a code that has none', () => {
    const reason = { code: 'a_new_code', text: 'The whole sentence.', numbers: [] };
    expect(shortReason(reason, liftedFor(BAR))).toBe('The whole sentence.');
  });

  it('is there for every code but these', () => {
    const made = Object.values(BY_RULE).map((one) =>
      typeof one === 'function' ? one('row' as never, 150).code : one.code,
    );
    const codes = [...new Set([...LIFT_CODES, ...made, ...OWN_CODES])];
    const without = codes.filter((code) => !hasShortReason(code));
    expect(without.sort()).toEqual([...WITHOUT_SHORT_LINE].sort());
  });

  it('reads for each change of a review', async () => {
    const read = await createMadeUpSource('rest').read({ page: 'week_review' });
    const changes = read.kind === 'found' ? read.view.changes : [];
    expect(changes.map(shortChange)).toEqual([
      'Reached your reps at 135 lb.',
      'Reached your reps at 150 lb.',
      'Reached your reps at 186 lb total.',
      'Recovered well, one more set.',
      'Fell short at 50 lb.',
    ]);
  });
});

describe('a whole week', () => {
  it('back after a break says how much lighter, from the rule', async () => {
    const share = RE_ENTRY_RULES.short.value.loadFactor! * 100;
    const read = await createMadeUpSource('back').read({ page: 'today' });
    const news = read.kind === 'found' ? read.view.news[0] : undefined;
    const reasons = news?.kind === 'back_after_break' ? news.reasons : [];
    const said = reasons.filter(({ text }) => text.includes('%'));
    expect(said.map(({ text }) => text)).toEqual([`${share}% of your last loads, no dumbbells.`]);
  });

  it('back after a break with no share to give says no number', () => {
    expect(firstWeekBack(null, false).text).toBe('Find your loads again.');
  });

  it('that is easy speaks of itself, not of the block', async () => {
    const read = await createMadeUpSource().read({ page: 'block', blockId: 'b9' });
    const weeks = read.kind === 'found' ? read.view.weeks : [];
    expect(weeks.filter(({ kind }) => kind === 'easy').map(({ note }) => note)).toEqual([
      EASY_WEEK,
    ]);
  });
});
