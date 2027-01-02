// Loads, sets and dates in words, for the review and end-of-block pages.

import { shortDate } from '../../../src/ui/planner/dates';
import { lbsText, repsText } from '../../../src/ui/planner/load-words';
import type {
  Attendance,
  DoneSet,
  LiftCompared,
  LiftGain,
  PlanLift,
  ReadLbs,
} from '../../../src/ui/planner/types';

export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
export const range = (from: string, to: string): string => `${shortDate(from)} to ${shortDate(to)}`;
export const attendanceWords = ({ done, planned, sets }: Attendance): string =>
  `${done} of ${count(planned, 'workout')}, ${count(sets, 'set')}`;

export function setsWords(row: PlanLift): string {
  const isKnown = row.repsLow !== null || row.repsHigh !== null;
  return isKnown ? `${row.sets} × ${repsText(row)}` : `${count(row.sets, 'set')}, reps not set`;
}

// --- this week against the last ---

const repsIn = (sets: readonly DoneSet[]): number => sets.reduce((sum, { reps }) => sum + reps, 0);
const firstLoad = (sets: readonly DoneSet[]): ReadLbs | null => sets[0]?.load ?? null;

function doneWords(sets: readonly DoneSet[]): string {
  const load = firstLoad(sets);
  const reps = sets.map((set) => set.reps).join(', ');
  return `${reps} at ${load === null ? 'a load not known' : lbsText(load)}`;
}

/** The one thing that moved most: the load, or else the reps. */
export function movedWords({ now, before, way }: LiftCompared): string {
  if (now.length === 0) return 'not done this week';
  if (before.length === 0) return `${doneWords(now)}, not done last week`;
  const [to, from] = [firstLoad(now), firstLoad(before)];
  if (way === 'not_known' || to === null || from?.reads !== to.reads) return doneWords(now);
  if (to.lbs !== from.lbs) return `${from.lbs} to ${lbsText(to)}`;
  if (way === 'same') return lbsText(to);
  const more = repsIn(now) - repsIn(before);
  // A lift can go up on its best set with fewer reps in all. Then the sets speak for themselves.
  if (more === 0 || more > 0 !== (way === 'up')) return doneWords(now);
  return `${Math.abs(more)} ${more > 0 ? 'more' : 'fewer'} ${Math.abs(more) === 1 ? 'rep' : 'reps'}`;
}

// --- a block's first and best top set ---

/** `150 lb for 9`. */
export const setWords = ({ load, reps }: DoneSet): string =>
  load === null ? `${count(reps, 'rep')}, load not known` : `${lbsText(load)} for ${reps}`;

const isSameSet = (a: DoneSet, b: DoneSet): boolean =>
  a.reps === b.reps && a.load?.lbs === b.load?.lbs && a.load?.reads === b.load?.reads;

export interface GainWords {
  readonly text: string;
  readonly isGain: boolean;
}
const gainSet = ({ load, reps }: DoneSet): string =>
  load === null ? `${count(reps, 'rep')}, load not known` : `${lbsText(load)} × ${reps}`;

export function gainWords({ first, best }: LiftGain): GainWords {
  if (first === null && best === null) return { text: 'not done', isGain: false };
  if (first === null || best === null) {
    return { text: `${gainSet((best ?? first)!)}, only one known`, isGain: false };
  }
  if (isSameSet(first, best)) return { text: `${gainSet(best)}, no change`, isGain: false };
  const isOneScale = first.load !== null && first.load.reads === best.load?.reads;
  const from = isOneScale ? `${first.load.lbs} × ${first.reps}` : gainSet(first);
  return { text: `${from} to ${gainSet(best)}`, isGain: true };
}
