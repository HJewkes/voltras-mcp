// VW-1102: on a bar two units share, the wall shows the bar's one count and, when the
// units disagree, a plain note about the units. An independent pair is unchanged.

import { createRep, type Rep } from '@voltras/workout-analytics';
import { describe, expect, it } from 'vitest';

import { recordWithEffort } from '../read-models/snapshot.js';
import {
  initialAccumulatorState,
  reduceSnapshot,
  type Snapshot,
  type SnapshotCompletedSet,
} from '../spa/adapter.js';
import { countBarReps } from '../../state/bar-count.js';
import type { ActiveSet, CompletedSetRecord } from '../../state/live-state.js';

const serverReps = (count: number): Rep[] =>
  Array.from({ length: count }, (_, i) => createRep(i + 1));

function finishedSet(setId: string, reps: number): CompletedSetRecord {
  const set: ActiveSet = {
    setId,
    sessionId: 'sess-bar',
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:01:00.000Z',
    status: 'ended',
    reps: serverReps(reps),
  };
  return {
    set,
    device: { connected: true, weightLbs: 40, trainingMode: 'WeightTraining' },
    bilateralGroupId: 'group-bar',
  };
}

const disagreeing = countBarReps(
  { setId: 'L', side: 'left', deviceCount: 8, cableReps: [] },
  { setId: 'R', side: 'right', deviceCount: 9, cableReps: [] },
);

function logOf(record: CompletedSetRecord) {
  const entry = recordWithEffort(record) as unknown as SnapshotCompletedSet;
  const snapshot: Snapshot = {
    session: { sessionId: 'sess-bar' },
    devices: [],
    sets: { active: null, completed: [entry] },
  };
  return reduceSnapshot(initialAccumulatorState(), snapshot, 0).setLog;
}

describe('the wall on a bar two units share (VW-1102)', () => {
  it("shows the bar's count and the units' note when they disagree", () => {
    const [set] = logOf({ ...finishedSet('R', 11), barCount: disagreeing });

    expect(set?.repCount).toBe(8);
    expect(set?.barNote).toBe('units 8/9, counted 8 (left unit 8, right unit 9)');
  });

  it('shows the count with no note when the units agree', () => {
    const agreeing = countBarReps(
      { setId: 'L', side: 'left', deviceCount: 8, cableReps: [] },
      { setId: 'R', side: 'right', deviceCount: 8, cableReps: [] },
    );

    const [set] = logOf({ ...finishedSet('R', 11), barCount: agreeing });

    expect(set?.repCount).toBe(8);
    expect(set?.barNote).toBeNull();
  });

  it('leaves an independent pair on its own count with no note', () => {
    const [set] = logOf(finishedSet('R', 11));

    expect(set?.repCount).toBe(11);
    expect(set?.barNote).toBeNull();
  });

  it('marks one unit of a bar as rigid so the rest recap can total its cables (VW-1105)', () => {
    expect(recordWithEffort({ ...finishedSet('R', 11), barCount: disagreeing }).coupling).toBe(
      'rigid',
    );
    expect(recordWithEffort(finishedSet('R', 11)).coupling).toBeUndefined();
  });

  it('never sends the raw bar record on the wire', () => {
    const entry = recordWithEffort({ ...finishedSet('R', 11), barCount: disagreeing });

    expect('barCount' in entry).toBe(false);
  });
});
