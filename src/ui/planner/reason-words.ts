// The short line for a reason, for rows and cards. The rules' own sentence stays in the data, and
// shows on a lift's page or sheet. A code with no short line here shows its sentence.

import type { Reason } from '../../coaching/types.js';
import { lbsText } from './load-words.js';
import type { OfferedChange, PlanLift, PlanLoad, ReadLbs } from './types.js';

/** ` at 135 lb`, or nothing when the data does not say what was lifted. */
type Lifted = string;

const SAME = (): string => 'Same again.';
const SHORT: Readonly<Record<string, (lifted: Lifted) => string>> = {
  load_up: (lifted) => `Reached your reps${lifted}.`,
  load_up_after_reps: (lifted) => `Reached the top of the range${lifted}.`,
  load_up_to_weekly_cap: (lifted) => `Reached your reps${lifted}. The most for one week.`,
  load_down: (lifted) => `Fell short${lifted}.`,
  load_holds: SAME,
  load_stays: SAME,
  return_holds: SAME,
  load_last_working_sets: () => 'From your last time.',
  load_last_block: () => 'From your last block.',
  load_light_for_fewer_reps: () => 'Light on purpose, for fewer reps.',
  load_weekly_step: () => 'One step up.',
  load_find_it: () => "You'll find the weight.",
  return_finds_weight: () => 'Find the weight again.',
  load_return_window: () => 'Light after your break.',
  return_window: () => 'Light after your break.',
  load_climb_back: () => 'Climbing back.',
  climb_back: () => 'Climbing back.',
  load_lift_gap: () => 'Lighter after time off this lift.',
  lift_gap: () => 'Lighter after time off this lift.',
  lift_gap_climb: () => 'Climbing back on this lift.',
  load_waits_for_pain: () => 'It hurt last time. No weight added.',
  ramp_by_tier: () => 'Loads are set again each week.',
  easy_week_planned: () => 'Easy week.',
  easy_week_next: () => 'Easy week next.',
  rep_added: () => 'One more rep first.',
  rep_before_coarse_step: () => 'One more rep first.',
  set_added: () => 'Recovered well, one more set.',
  set_dropped: () => 'Still sore, one set less.',
  swap_sharp: () => 'Sharp pain on the old lift.',
  swap_joint: () => 'The old lift bothered a joint.',
  swap_dislike: () => 'You do not like the old lift.',
  swap_stall: () => 'The old lift stopped going up.',
  offer_light_block: () => 'Many hard blocks in a row.',
  offer_priority: () => 'First for a while now.',
  priority_changes: () => 'It changes when you use this block.',
  offer_more_days: () => 'You keep to your days.',
  offer_fewer_days: () => 'You missed some days.',
  swapped_today: () => 'Swapped for today.',
};

export const hasShortReason = (code: string): boolean => Object.hasOwn(SHORT, code);

/** `lifted`: the load the reason was worked out from. Without it the line gives no number. */
export function shortReason({ code, text }: Reason, lifted: ReadLbs | null = null): string {
  if (!hasShortReason(code)) return text;
  return SHORT[code]!(lifted === null ? '' : ` at ${lbsText(lifted)}`);
}

/** What was lifted to set this load. `null`: an estimate, a number the lifter chose, or none. */
export function liftedFor(load: PlanLoad): ReadLbs | null {
  return load.kind === 'known' ? { ...load, lbs: load.from.liftedLbs } : null;
}

/** These say only that the weight is still to be found, which a `find_it` load says itself. */
const SAID_BY_LOAD: readonly string[] = ['load_find_it', 'return_finds_weight'];

/** The short line under a lift. `null`: it has no reason, or its load already says it. */
export function rowReason({ reason, load }: Pick<PlanLift, 'reason' | 'load'>): string | null {
  if (reason === null) return null;
  if (load.kind === 'find_it' && SAID_BY_LOAD.includes(reason.code)) return null;
  return shortReason(reason, liftedFor(load));
}

/** The one short line that every lift has. `null`: they differ, or a lift has none. */
export function sharedReason(lifts: readonly Pick<PlanLift, 'reason' | 'load'>[]): string | null {
  const [first = null, ...others] = lifts.map(rowReason);
  return others.every((line) => line === first) ? first : null;
}

/** The short line for a change that a review offers. */
export function shortChange({ change, reads }: Pick<OfferedChange, 'change' | 'reads'>): string {
  if (change.kind !== 'load' || reads === null) return shortReason(change.reason);
  const lifted = { lbs: change.to.from.liftedLbs, scale: change.to.scale, reads } as ReadLbs;
  return shortReason(change.reason, lifted);
}

// --- for a whole week ---

/** An easy week about itself. The rules' sentence is about the whole block. */
export const EASY_WEEK: Reason = {
  code: 'easy_week_planned',
  text: 'Easy week: half the sets, reps and load.',
  numbers: ['easyWeekShare'],
};

/**
 * The first week back, said once on its card. `loadFactor` is the re-entry rule's own; `null`
 * when it gives no number. It has the code each lift's reason has, so the rows need not repeat it.
 */
export function firstWeekBack(loadFactor: number | null, hasNoDumbbells: boolean): Reason {
  const loads =
    loadFactor === null
      ? 'Find your loads again'
      : `${Math.round(loadFactor * 100)}% of your last loads`;
  const text = `${loads}${hasNoDumbbells ? ', no dumbbells' : ''}.`;
  return { code: 'return_window', text, numbers: [] };
}
