// Synthetic two-unit rows for the shared-bar history tests (VW-1106). Every id, time and
// load is invented.

import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredRep,
  type StoredSet,
  type UnitCoupling,
} from '../../types.js';

const REP_GAP_MS = 3000;

function cableRep(setId: string, startMs: number, n: number): StoredRep {
  const phase = {
    samples: [],
    startTime: startMs + n * REP_GAP_MS - 1000,
    endTime: startMs + n * REP_GAP_MS,
    startPosition: 0,
    endPosition: 0.6,
    _totalVelocity: 0,
    _totalForce: 0,
    _totalLoad: 0,
    _movementSampleCount: 0,
    _totalHoldDuration: 0,
    _peakVelocityTime: 0,
    _lastMovementVelocity: 0,
    peakVelocity: 0.5,
    peakForce: 100,
    peakLoad: 100,
  };
  return {
    repNumber: n,
    concentric: phase,
    eccentric: { ...phase, startPosition: 0.6, endPosition: 0 },
    id: `${setId}-rep-${n}`,
    setId,
    index: n - 1,
  };
}

export interface UnitRowSpec {
  id: string;
  side: 'left' | 'right';
  startedAt: string;
  weightLbs: number;
  reps: number;
  exerciseId?: string;
  groupId?: string;
  coupling?: UnitCoupling;
}

/** One unit's stored row with its own count and full-travel cable reps. */
export function unitRow(spec: UnitRowSpec): StoredSet {
  const startMs = Date.parse(spec.startedAt);
  const reps = Array.from({ length: spec.reps }, (_, i) => cableRep(spec.id, startMs, i + 1));
  const device = reps.map((_, i) => ({ ts: startMs + (i + 1) * REP_GAP_MS, repNumber: i + 1 }));
  return {
    id: spec.id,
    sessionId: `sess-${spec.id}`,
    userId: LOCAL_USER_ID,
    startedAt: spec.startedAt,
    endedAt: new Date(startMs + 60_000).toISOString(),
    partial: false,
    exerciseId: spec.exerciseId ?? 'vts-squat',
    weightLbs: spec.weightLbs,
    trainingMode: 'Weight Training',
    side: spec.side,
    deviceId: `synthetic-unit-${spec.side}`,
    firmwareRepCount: spec.reps,
    firmwareRepsJson: JSON.stringify(device),
    setPurpose: 'working',
    reps,
    ...(spec.groupId !== undefined ? { bilateralGroupId: spec.groupId, groupSource: 'live' } : {}),
    ...(spec.coupling !== undefined ? { coupling: spec.coupling } : {}),
  };
}

export interface PairSpec {
  key: string;
  startedAt: string;
  loads?: [number, number];
  reps?: [number, number];
  exerciseId?: string;
  /** Omitted: a row stored before the coupling was recorded. */
  coupling?: UnitCoupling;
}

/** Both units' rows of one two-unit effort, sharing a group id. */
export function pairRows(spec: PairSpec): [StoredSet, StoredSet] {
  const [leftLoad, rightLoad] = spec.loads ?? [40, 40];
  const [leftReps, rightReps] = spec.reps ?? [8, 8];
  const common = {
    startedAt: spec.startedAt,
    groupId: `group-${spec.key}`,
    ...(spec.exerciseId !== undefined ? { exerciseId: spec.exerciseId } : {}),
    ...(spec.coupling !== undefined ? { coupling: spec.coupling } : {}),
  };
  return [
    unitRow({ ...common, id: `${spec.key}-L`, side: 'left', weightLbs: leftLoad, reps: leftReps }),
    unitRow({
      ...common,
      id: `${spec.key}-R`,
      side: 'right',
      weightLbs: rightLoad,
      reps: rightReps,
    }),
  ];
}

/** Store each row with its own unit session. */
export async function putRows(store: SessionStore, rows: readonly StoredSet[]): Promise<void> {
  for (const row of rows) {
    await store.putSession({
      kind: 'training',
      id: row.sessionId,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      ...(row.exerciseId !== undefined ? { exerciseId: row.exerciseId } : {}),
    });
    await store.putSet(row);
  }
}

/**
 * Turn every stored set of `exerciseId` into one unit of a bar pair: the row joins a group
 * and gains a partner row at the same load in its own session.
 */
export async function pairEveryStoredSet(
  store: SessionStore,
  exerciseId: string,
  coupling: UnitCoupling | undefined,
): Promise<StoredSet[]> {
  const rows = await store.getSetsForExercise({ userId: LOCAL_USER_ID, exerciseId });
  const partners: StoredSet[] = [];
  for (const row of rows) {
    const groupId = `group-${row.id}`;
    const joined: StoredSet = {
      ...row,
      side: 'left',
      bilateralGroupId: groupId,
      groupSource: 'live',
      ...(coupling !== undefined ? { coupling } : {}),
    };
    await store.putSet(joined);
    const partnerId = `${row.id}-partner`;
    const partner: StoredSet = {
      ...joined,
      id: partnerId,
      sessionId: `${row.sessionId}-partner`,
      side: 'right',
      reps: row.reps.map((rep) => ({ ...rep, id: `${partnerId}-${rep.id}`, setId: partnerId })),
    };
    await putRows(store, [partner]);
    partners.push(partner);
  }
  return partners;
}
