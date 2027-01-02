// What a lift's records are (VW-1298). Easy weeks set none, and nothing is compared across a change
// in what the number counts or across a restart of the lift's history.

import { addDays } from '../dates.js';
import { bestSingle, judgeLift, type IsEasy, type JudgedLift } from './lift-days.js';
import type { DoneSet, LiftDay, LiftRecord } from '../types.js';
import { liftOf, type Reads } from './reads.js';

const NEW_DAYS = 30;

/** Null: the lift was never done. */
export async function readRecord(
  reads: Reads,
  exerciseId: string,
  isEasy: IsEasy,
): Promise<{ record: LiftRecord; judged: JudgedLift } | null> {
  const judged = await judgeLift(reads, exerciseId, isEasy);
  if (judged.days.length === 0) return null;
  const days = comparable(judged);
  const [heaviest] = days
    .flatMap((day) => day.sets.map((set, at) => ({ day, set, at })))
    .filter(({ set }) => set.load !== null)
    .sort((a, b) => b.set.load!.lbs - a.set.load!.lbs || b.set.reps - a.set.reps);
  const [best] = days
    .flatMap((day) => (day.top === null ? [] : [{ day, single: bestSingle(day.top) ?? 0 }]))
    .sort((a, b) => b.single - a.single);
  const shown = [heaviest?.day, best?.day].filter((day) => day !== undefined);
  const full = new Map((await judged.dress(shown)).map((day) => [day.on, day]));
  const record: LiftRecord = {
    lift: liftOf(reads, exerciseId),
    heaviest:
      heaviest === undefined
        ? null
        : { on: heaviest.day.on, set: full.get(heaviest.day.on)!.sets[heaviest.at]! },
    bestSingle: best === undefined ? null : singleOf(full.get(best.day.on)!),
    isNew: best !== undefined && best.day.on >= addDays(reads.today, -NEW_DAYS),
  };
  return { record, judged };
}

const singleOf = ({ on, top, bestSingle: estimate }: LiftDay): LiftRecord['bestSingle'] =>
  top === null || estimate === null ? null : { on, from: top, estimate };

/** The days since the last restart whose numbers count what the newest one does. */
function comparable({ days, restartedOn }: JudgedLift): LiftDay[] {
  const since = restartedOn.reduce((a, b) => (b > a ? b : a), '');
  const counted = days.filter(({ on, isEasy }) => !isEasy && on >= since);
  const reads = counted.flatMap(({ sets }) => sets.flatMap(({ load }) => load ?? [])).at(-1)?.reads;
  const isSame = ({ load }: DoneSet): boolean => load?.reads === reads;
  return counted.filter(({ sets }) => sets.every(isSame));
}
