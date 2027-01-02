// Loads, sets and dates in words, for the review and end-of-block pages.

import { shortDate } from '../../../src/ui/planner/dates';
import type {
  Attendance,
  DoneSet,
  LiftCompared,
  LiftGain,
  LoadReading,
  PlanLift,
  PlanLoad,
  ReadLbs,
} from '../../../src/ui/planner/types';

export const UNIT_WORDS: Record<LoadReading, string> = {
  each_unit: 'lb',
  bar_total: 'lb total',
  each_dumbbell: 'lb each',
  whole_weight: 'lb',
};

export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
export const range = (from: string, to: string): string => `${shortDate(from)} to ${shortDate(to)}`;
export const attendanceWords = ({ done, planned, sets }: Attendance): string =>
  `${done} of ${count(planned, 'workout')}, ${count(sets, 'set')}`;

export const lbsWords = ({ lbs, reads }: ReadLbs): string => `${lbs} ${UNIT_WORDS[reads]}`;

/** A load with no number to say, in words. */
type Wordless = Exclude<PlanLoad, { lbs: number }>;
export function loadWords(load: Pick<Wordless, 'kind'>): string {
  switch (load.kind) {
    case 'find_it':
      return 'weight to find';
    case 'after_week_one':
      return 'weight after week 1';
    case 'held':
      return 'weight on hold';
    case 'not_set':
      return 'no weight set';
  }
}

export function planLoadWords(load: PlanLoad): string {
  switch (load.kind) {
    case 'known':
    case 'chosen':
      return lbsWords(load);
    case 'projected':
      return `about ${lbsWords(load)}`;
    case 'unclear':
      return `${load.lbs} lb, unit or total not known`;
    default:
      return loadWords(load);
  }
}

export function setsWords({ sets, repsLow, repsHigh }: PlanLift): string {
  const [low, high] = [repsLow ?? repsHigh, repsHigh ?? repsLow];
  if (low === null || high === null) return `${count(sets, 'set')}, reps not set`;
  return `${sets} × ${low === high ? low : `${low}–${high}`}`;
}

// --- this week against the last ---

const repsIn = (sets: readonly DoneSet[]): number => sets.reduce((sum, { reps }) => sum + reps, 0);
const firstLoad = (sets: readonly DoneSet[]): ReadLbs | null => sets[0]?.load ?? null;

function doneWords(sets: readonly DoneSet[]): string {
  const load = firstLoad(sets);
  const reps = sets.map((set) => set.reps).join(', ');
  return `${reps} at ${load === null ? 'a load not known' : lbsWords(load)}`;
}

/** The one thing that moved most: the load, or else the reps. */
export function movedWords({ now, before, way }: LiftCompared): string {
  if (now.length === 0) return 'not done this week';
  if (before.length === 0) return `${doneWords(now)}, not done last week`;
  const [to, from] = [firstLoad(now), firstLoad(before)];
  if (way === 'not_known' || to === null || from?.reads !== to.reads) return doneWords(now);
  if (to.lbs !== from.lbs) return `${from.lbs} to ${lbsWords(to)}`;
  if (way === 'same') return lbsWords(to);
  const more = repsIn(now) - repsIn(before);
  // A lift can go up on its best set with fewer reps in all. Then the sets speak for themselves.
  if (more === 0 || more > 0 !== (way === 'up')) return doneWords(now);
  return `${Math.abs(more)} ${more > 0 ? 'more' : 'fewer'} ${Math.abs(more) === 1 ? 'rep' : 'reps'}`;
}

// --- a block's first and best top set ---

export const setWords = ({ load, reps }: DoneSet): string =>
  load === null ? `${count(reps, 'rep')}, load not known` : `${lbsWords(load)} for ${reps}`;

const isSameSet = (a: DoneSet, b: DoneSet): boolean =>
  a.reps === b.reps && a.load?.lbs === b.load?.lbs && a.load?.reads === b.load?.reads;

export interface GainWords {
  readonly text: string;
  readonly isGain: boolean;
}
export function gainWords({ first, best }: LiftGain): GainWords {
  if (first === null && best === null) return { text: 'not done', isGain: false };
  if (first === null || best === null) {
    return { text: `${setWords((best ?? first)!)}, only one known`, isGain: false };
  }
  if (isSameSet(first, best)) return { text: `${setWords(best)}, no change`, isGain: false };
  const isOneScale = first.load !== null && first.load.reads === best.load?.reads;
  const from = isOneScale ? `${first.load.lbs} for ${first.reps}` : setWords(first);
  return { text: `${from} to ${setWords(best)}`, isGain: true };
}
