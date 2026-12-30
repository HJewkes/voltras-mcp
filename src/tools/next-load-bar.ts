// The next load on a bar two units share (VW-1176): the step is stated on the total and split
// evenly, 4 lb up (2 each) and 6 lb down (3 each).
//
// The gates judge one unit's sets, so everything before this works on one unit's number. Here it
// becomes both numbers. When the two units did not do the same set, there is no total to step
// from: the load holds and says why, rather than doubling one unit's number.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import { LOCAL_USER_ID, type SessionStore, type StoredSet } from '../store/types.js';

/** What one unit goes up or down by. */
export interface LoadStep {
  upLbs: number;
  downLbs: number;
  /** Two units take the step, so it is worded as a total. */
  onBar: boolean;
}

const BAR_UP_LBS = 2;
const BAR_DOWN_LBS = 3;
/** Partner sets start together; the group id decides, and this only bounds the read. */
const PARTNER_WINDOW_MS = 60 * 60 * 1000;

/** The bar's step from `topLoadLbs` on one unit, never to under the lightest setting. */
export function barStep(topLoadLbs: number | undefined): LoadStep {
  const room = topLoadLbs === undefined ? BAR_DOWN_LBS : topLoadLbs - UNIT_LADDER.minLbs;
  const downLbs = Math.max(0, Math.min(BAR_DOWN_LBS, room));
  return { upLbs: BAR_UP_LBS, downLbs, onBar: true };
}

export function stepText(lbs: number, { onBar }: LoadStep): string {
  return onBar ? `${lbs * 2} lb total (${lbs} each)` : `${lbs} lb`;
}

/** Why the two units give no total, and the lightest either was set to. */
export interface BarProblem {
  why: string;
  lightestLbs: number | undefined;
}

/** `null` when every working set has a partner at the same setting. */
export async function readBarProblem(
  store: Pick<SessionStore, 'getSetsForExercise'>,
  exerciseId: string,
  working: readonly StoredSet[],
  lifter: string | undefined,
): Promise<BarProblem | null> {
  if (working.length === 0) return null;
  return barProblem(working, await readRowsAround(store, exerciseId, working, lifter));
}

/** The lift's rows from about the time of `sets`, on either unit and of any session kind. */
export async function readRowsAround(
  store: Pick<SessionStore, 'getSetsForExercise'>,
  exerciseId: string,
  sets: readonly StoredSet[],
  lifter: string | undefined,
): Promise<StoredSet[]> {
  const starts = sets.map((set) => Date.parse(set.startedAt));
  return store.getSetsForExercise({
    userId: LOCAL_USER_ID,
    exerciseId,
    kind: 'any',
    from: new Date(Math.min(...starts) - PARTNER_WINDOW_MS).toISOString(),
    to: new Date(Math.max(...starts) + PARTNER_WINDOW_MS).toISOString(),
    ...(lifter === undefined ? {} : { lifter }),
  });
}

/** The other unit's row of the same set, or `undefined` when there is not exactly one. */
export function partnerOf(set: StoredSet, rows: readonly StoredSet[]): StoredSet | undefined {
  const partners = rows.filter((row) => row.id !== set.id && isSameEffort(row, set));
  return partners.length === 1 ? partners[0] : undefined;
}

function barProblem(working: readonly StoredSet[], rows: readonly StoredSet[]): BarProblem | null {
  let missing = false;
  let uneven: [number | undefined, number | undefined] | undefined;
  for (const set of working) {
    const partner = partnerOf(set, rows);
    if (partner === undefined) missing = true;
    else if (partner.weightLbs !== set.weightLbs) uneven = [set.weightLbs, partner.weightLbs];
  }
  if (uneven !== undefined) {
    const known = uneven.filter((lbs): lbs is number => lbs !== undefined).sort((a, b) => a - b);
    const settings = known.length === 2 ? ` (${known.join(' and ')} lb)` : '';
    return { why: `the two units were not set the same${settings}`, lightestLbs: known[0] };
  }
  if (!missing) return null;
  return { why: "the other unit's set is not on record", lightestLbs: working[0]!.weightLbs };
}

function isSameEffort(row: StoredSet, set: StoredSet): boolean {
  return set.bilateralGroupId !== undefined && row.bilateralGroupId === set.bilateralGroupId;
}

export interface BarNextLoad {
  /** Both units together. */
  delta: number;
  perUnitDelta: number;
  nextLoad?: { totalLbs: number; perUnitLbs: number };
  reasoning: string;
}

export interface PerUnitNext {
  delta: number;
  loadLbs: number | null;
  reasoning: string;
  /** A return rule set the load, so it is a load to go to and not a step from the last one. */
  onReturn: boolean;
}

/** One unit's next load, said for the bar. */
export function onBar(next: PerUnitNext, problem: BarProblem | null): BarNextLoad {
  if (problem === null) return stated(next, next.reasoning);
  const { lightestLbs } = problem;
  if (!next.onReturn || next.loadLbs === null || lightestLbs === undefined) {
    const reasoning = `Hold: ${problem.why}, so there is no total to step from. ${next.reasoning}`;
    return { delta: 0, perUnitDelta: 0, reasoning };
  }
  const loadLbs = Math.min(next.loadLbs, lightestLbs);
  const delta = next.delta - (next.loadLbs - loadLbs);
  return stated({ ...next, loadLbs, delta }, `Note: ${problem.why}. ${next.reasoning}`);
}

function stated({ delta, loadLbs, onReturn }: PerUnitNext, reasoning: string): BarNextLoad {
  const both = { delta: delta * 2, perUnitDelta: delta };
  const scale = onReturn ? 'The loads below are for one unit. ' : '';
  if (loadLbs === null) {
    return { ...both, reasoning: `No load is on record to step from. ${scale}${reasoning}` };
  }
  const nextLoad = { totalLbs: loadLbs * 2, perUnitLbs: loadLbs };
  const said = `Next: ${nextLoad.totalLbs} lb total (${loadLbs} each). ${scale}`;
  return { ...both, nextLoad, reasoning: `${said}${reasoning}` };
}
