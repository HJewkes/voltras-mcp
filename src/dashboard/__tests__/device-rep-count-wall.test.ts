// VW-1084: the wall shows the unit's rep count where the unit reports reps, for one unit
// and for two, while the per-rep rows stay the server's.

import { createRep, type Rep } from '@voltras/workout-analytics';
import { describe, expect, it } from 'vitest';

import { recordWithEffort } from '../read-models/snapshot.js';
import {
  buildCurrentSet,
  initialAccumulatorState,
  reduceSnapshot,
  type Snapshot,
  type SnapshotActiveSet,
  type SnapshotCompletedSet,
} from '../spa/adapter.js';
import type { ActiveSet, CompletedSetRecord, FirmwareRep } from '../../state/live-state.js';

const serverReps = (count: number): Rep[] =>
  Array.from({ length: count }, (_, i) => createRep(i + 1));

const unitReps = (count: number): FirmwareRep[] =>
  Array.from({ length: count }, (_, i) => ({
    ts: i,
    repNumber: i + 1,
    setCounter: 1,
    frameCounter: i,
    targetWeightTenths: 200,
  }));

function finishedSet(setId: string, server: number, unit: number): CompletedSetRecord {
  const set: ActiveSet = {
    setId,
    sessionId: 'sess-wall',
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:01:00.000Z',
    status: 'ended',
    reps: serverReps(server),
    ...(unit > 0 ? { firmwareReps: unitReps(unit) } : {}),
  };
  return { set, device: { connected: true, weightLbs: 20, trainingMode: 'WeightTraining' } };
}

function snapshotOf(left: SnapshotCompletedSet, right: SnapshotCompletedSet): Snapshot {
  const device = { connected: true, weightLbs: 20, trainingMode: 'WeightTraining' };
  return {
    session: { sessionId: 'sess-wall' },
    devices: [
      { slotId: 'primary', device, sets: { active: null, completed: [left] } },
      { slotId: 'secondary', device, sets: { active: null, completed: [right] } },
    ],
    sets: { active: null, completed: [left, right] },
  };
}

describe('the wall reads the unit count (VW-1084)', () => {
  it('two units with different counts each show their own count on the finished-set cards', () => {
    const left = recordWithEffort(finishedSet('left', 14, 12)) as unknown as SnapshotCompletedSet;
    const right = recordWithEffort(finishedSet('right', 9, 6)) as unknown as SnapshotCompletedSet;

    const state = reduceSnapshot(initialAccumulatorState(), snapshotOf(left, right), 0);

    expect(state.setLog.map((set) => set.repCount)).toEqual([12, 6]);
    expect(state.setLog.map((set) => set.reps.length)).toEqual([14, 9]);
  });

  it('a finished set with no unit rep events shows the server count', () => {
    const record = recordWithEffort(finishedSet('plain', 5, 0));

    expect(record.set.repCount).toBe(5);
  });

  it('the live set shows the count the server sent, not one per rep row', () => {
    const active: SnapshotActiveSet = { reps: serverReps(14), repCount: 12 };
    const snapshot: Snapshot = {
      session: { sessionId: 'sess-wall' },
      devices: [],
      sets: { active },
    };

    const view = buildCurrentSet(snapshot);

    expect(view.reps).toBe(12);
    expect(view.repsLabel).toBe('12 reps');
  });

  it('a live set from an older server still counts its rep rows', () => {
    const snapshot: Snapshot = {
      session: { sessionId: 'sess-wall' },
      devices: [],
      sets: { active: { reps: serverReps(3) } },
    };

    expect(buildCurrentSet(snapshot).reps).toBe(3);
  });
});
