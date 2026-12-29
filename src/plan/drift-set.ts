// Which set a load-drift check may judge, and the unit setting it is judged at (VW-1176).
//
// The drift check compares one unit's set with one unit's load, but a planned number on a shared
// bar is both cables together. The set close and the session summary both choose here, so they
// cannot read the same row two ways. Where the planned load is not known, nothing is judged.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import { loadMatchesPrescription } from '../analytics/load-drift.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredPlannedExercise,
  type StoredSet,
} from '../store/types.js';
import { readLiftUnits, type LiftUnitsSource } from './lift-units.js';
import { plannedUnitSetting } from './planned-load.js';

/** When a set ran. No `endedAt` means it is still running. */
export interface SetSpan {
  sessionId: string;
  startedAt: string;
  endedAt?: string | undefined;
}

export interface DriftSetSource {
  readonly units: LiftUnitsSource;
  readonly history: Pick<SessionStore, 'getSetsForExercise'>;
}

export interface DriftSet {
  measuredSet: StoredSet;
  /** One unit's setting, whatever scale the plan was written at. */
  prescribedLoadLbs: number;
}

/**
 * The first of `sets` done at the planned load, or `undefined`. `runningElsewhere` is what other
 * units are doing on this lift right now: a set still open is not in the store yet.
 */
export async function driftSetFor(
  source: DriftSetSource,
  row: StoredPlannedExercise,
  sets: readonly StoredSet[],
  runningElsewhere: readonly SetSpan[] = [],
): Promise<DriftSet | undefined> {
  if (row.targetWeightLbs === undefined || sets.length === 0) return undefined;
  const lift = await readLiftUnits(source.units, row.exerciseId);
  const setting = plannedUnitSetting(row, lift, UNIT_LADDER);
  if (setting.kind === 'no_load') return undefined;
  const prescribedLoadLbs = setting.perUnitLbs;
  const atLoad = sets.filter((s) => loadMatchesPrescription(s.weightLbs, prescribedLoadLbs));
  const judged =
    row.targetWeightScale === undefined
      ? await firstOnOneUnit(source, row.exerciseId, atLoad, runningElsewhere)
      : atLoad[0];
  return judged === undefined ? undefined : { measuredSet: judged, prescribedLoadLbs };
}

/** An unmarked number has one meaning on one unit; on two it could be each unit's or the sum. */
async function firstOnOneUnit(
  source: DriftSetSource,
  exerciseId: string,
  sets: readonly StoredSet[],
  runningElsewhere: readonly SetSpan[],
): Promise<StoredSet | undefined> {
  if (sets.length === 0) return undefined;
  const filter = { userId: LOCAL_USER_ID, exerciseId, kind: 'any' as const };
  const stored = await source.history.getSetsForExercise(filter);
  // A stored set with no end was cut off, not still running, so it says nothing about units.
  const others = [...runningElsewhere, ...stored.filter((s) => s.endedAt !== undefined)];
  return sets.find((set) => !others.some((other) => overlaps(set, other)));
}

/** Each unit has its own session, so sets that overlap across two sessions are two units. */
function overlaps(set: SetSpan, other: SetSpan): boolean {
  if (set.sessionId === other.sessionId) return false;
  return startsBeforeEnd(set, other) && startsBeforeEnd(other, set);
}

function startsBeforeEnd(a: SetSpan, b: SetSpan): boolean {
  return b.endedAt === undefined || Date.parse(a.startedAt) < Date.parse(b.endedAt);
}
