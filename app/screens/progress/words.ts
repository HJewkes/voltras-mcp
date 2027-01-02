// The words on the Progress pages that no other screen needs. Pure.

import { shortDate } from '../../../src/ui/planner/dates';
import { lbsText } from '../../../src/ui/planner/load-words';
import type {
  BodyweightNow,
  DoneSet,
  MuscleSets,
  PastWorkoutSummary,
  ProgressView,
} from '../../../src/ui/planner/types';
import { MUSCLE_WORDS } from '../../../src/ui/planner/muscle-words';
import type { ProgressPart } from '../../src/frame/routes';

const MONTHS = [
  ...['January', 'February', 'March', 'April', 'May', 'June', 'July'],
  ...['August', 'September', 'October', 'November', 'December'],
];

export const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** `Jan 12, 2026`. */
export const longDate = (day: string): string => `${shortDate(day)}, ${day.slice(0, 4)}`;

/** `January 2027`. */
export const monthName = (day: string): string =>
  `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

/** `10 sets, 31 min`. The time is left out when it is not known. */
export const workoutText = ({ sets, minutes }: PastWorkoutSummary): string =>
  minutes === null ? plural(sets, 'set') : `${plural(sets, 'set')}, ${minutes} min`;

const loadWords = ({ load }: DoneSet): string =>
  load === null ? 'a load not recorded' : lbsText(load);

/** `10, 10, 8 at 135 lb`, with a new load named where it changes. */
export function setsText(sets: readonly DoneSet[]): string {
  const runs: { at: string; reps: number[] }[] = [];
  for (const set of sets) {
    const at = loadWords(set);
    const last = runs.at(-1);
    if (last?.at === at) last.reps.push(set.reps);
    else runs.push({ at, reps: [set.reps] });
  }
  return runs.map(({ at, reps }) => `${reps.join(', ')} at ${at}`).join(', then ');
}

/** What was done beside what was planned. It never says whether that is enough. */
export function muscleText({ done, planned }: MuscleSets): string {
  if (planned === null || done === planned) return plural(done, 'set');
  if (done > planned) return `${plural(done, 'set')}, ${planned} planned`;
  return `${done} of ${plural(planned, 'set')}`;
}

export function bodyweightText({ weekAverageLbs, last }: BodyweightNow): string {
  if (weekAverageLbs !== null) return `${weekAverageLbs} lb this week`;
  return last === null ? 'Not weighed yet' : `${last.lbs} lb on ${shortDate(last.on)}`;
}

/** One line under each part's name. */
export function partTexts(view: ProgressView): Record<ProgressPart, string> {
  const { workouts, since, newestRecord, mostTrained, goals, bodyweight } = view;
  return {
    calendar:
      since === null
        ? 'No workouts yet'
        : `${plural(workouts, 'workout')} since ${longDate(since)}`,
    records:
      newestRecord === null
        ? 'No records yet'
        : `Newest: ${newestRecord.lift.name}, ${shortDate(newestRecord.on)}`,
    muscles:
      mostTrained === null
        ? 'No sets in the last full week'
        : `Last full week, most: ${MUSCLE_WORDS[mostTrained.muscle].toLowerCase()}, ${plural(mostTrained.done, 'set')}`,
    goals:
      goals.of === 0
        ? 'No lift goals this block'
        : `${goals.met} of ${plural(goals.of, 'lift goal')} met this block`,
    weight: bodyweightText(bodyweight),
  };
}
