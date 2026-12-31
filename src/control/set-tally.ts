// How many planned sets of one lift are done, for the rest screen only (VW-1273). Pure.
//
// Stricter than the server's working-set rule, and on purpose. A set nobody labelled reads as a
// working set everywhere else, and most warm-ups are not labelled. Here a wrong count takes the
// load card away before the lift is done, so a set counts only when it is certain: someone
// stated it as working, or it was lifted at the planned load. What is not certain is reported.

import type { CompletedSetRecord } from '../state/live-state.js';
import { effortKeyOf } from '../store/effort-count.js';
import { countedReps } from '../store/rep-count.js';
import { setPurposeOf } from '../store/set-purpose.js';
import type { StoredSet } from '../store/types.js';

type MaybeUndefined<T> = { [K in keyof T]?: T[K] | undefined };

/** A finished set of this workout. */
export interface DoneSet
  extends
    Pick<StoredSet, 'id' | 'sessionId' | 'startedAt'>,
    MaybeUndefined<
      Pick<StoredSet, 'exerciseId' | 'bilateralGroupId' | 'lifter' | 'purposeStated'>
    > {
  /** Neither a warm-up, a probe nor a technique set, and it had a rep. */
  isWork: boolean;
  /** Every reading of the unit's setting during the set; undefined where one is not known. */
  loads: (number | undefined)[];
}

export interface Tally {
  done: number;
  /** Sets that may or may not be planned ones. */
  unclear: number;
}

type SetFacts = Omit<DoneSet, 'isWork' | 'loads'> &
  Parameters<typeof setPurposeOf>[0] &
  Parameters<typeof countedReps>[0] & { weightLbs?: number | undefined };

function read(set: SetFacts, isChanged: boolean): DoneSet {
  const isWork = setPurposeOf(set) === 'working' && countedReps(set) > 0;
  return { ...set, isWork, loads: isChanged ? [undefined] : [set.weightLbs] };
}

export const fromStore = (set: StoredSet): DoneSet =>
  read(set, set.effortContext?.['settingChangedAtRep'] !== undefined);

/** The unit's own record, whose load is the one it had when the set closed. */
export const fromUnit = ({ set, device, ...record }: CompletedSetRecord): DoneSet =>
  read(
    { ...set, ...record, id: set.setId, weightLbs: device.weightLbs },
    set.settingChangedAtRep !== undefined,
  );

/** The stored row and the unit's own record of one set. The row has any later correction. */
export function joined(stored: DoneSet, unit: DoneSet): DoneSet {
  const bilateralGroupId = stored.bilateralGroupId ?? unit.bilateralGroupId;
  return { ...stored, bilateralGroupId, loads: [...stored.loads, ...unit.loads] };
}

/** One lift's sets, against the load of each of its planned sets in plan order. */
export function tally(
  sets: readonly DoneSet[],
  plannedLbs: readonly (number | undefined)[],
): Tally {
  const efforts = effortsOf(sets);
  let done = 0;
  let unclear = 0;
  let lighterFirst = 0;
  for (const effort of efforts) {
    const verdict = judge(effort, plannedLbs[Math.min(done, plannedLbs.length - 1)]);
    if (verdict === 'done') done += 1;
    else if (verdict === 'lighter' && done === 0) lighterFirst += 1;
    else unclear += 1;
  }
  // Two units whose sets were never joined may have done one set or two.
  if (isSplit(efforts)) return { done: 0, unclear: efforts.length };
  // Lighter sets before the first one at the load were the way up to it.
  return { done, unclear: unclear + (done === 0 ? lighterFirst : 0) };
}

/** Oldest first; the two rows of a set done on two units are one. */
function effortsOf(sets: readonly DoneSet[]): DoneSet[][] {
  const efforts = new Map<string, DoneSet[]>();
  const work = sets.filter(({ isWork }) => isWork);
  for (const set of work.sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const key = effortKeyOf(set);
    efforts.set(key, [...(efforts.get(key) ?? []), set]);
  }
  return [...efforts.values()];
}

function isSplit(efforts: readonly DoneSet[][]): boolean {
  const alone = efforts.filter((effort) => effort.length === 1);
  return new Set(alone.map(([set]) => set!.sessionId)).size > 1;
}

function judge(
  effort: readonly DoneSet[],
  target: number | undefined,
): 'done' | 'lighter' | 'unclear' {
  if (effort.some(({ purposeStated }) => purposeStated === true)) return 'done';
  const [load, ...others] = new Set(effort.flatMap(({ loads }) => loads));
  if (load === undefined || target === undefined || others.length > 0) return 'unclear';
  return load >= target ? 'done' : 'lighter';
}
