// Synthetic two-unit snapshots for the shared-bar wall tests (VW-1105). Made-up numbers only.

import { MovementPhase, type Phase, type Rep } from '@voltras/workout-analytics';

import type {
  Snapshot,
  SnapshotDevice,
  SnapshotDeviceEntry,
} from '../../../dashboard/spa/adapter.js';

const EMPTY: Phase = {
  samples: [],
  startTime: 0,
  endTime: 0,
  startPosition: 0,
  endPosition: 0,
  _totalVelocity: 0,
  _totalForce: 0,
  _totalLoad: 0,
  _movementSampleCount: 0,
  _totalHoldDuration: 0,
  _peakVelocityTime: 0,
  _lastMovementVelocity: 0,
  peakVelocity: 0,
  peakForce: 0,
  peakLoad: 0,
};

const LOWERING = { sequence: 0, timestamp: 0, phase: MovementPhase.ECCENTRIC, position: 0 };

/** A settled rep at `mps` mean concentric speed over `travelM` metres of cable. */
export function barRep(repNumber: number, mps: number, travelM = 0.5): Rep {
  return {
    repNumber,
    concentric: {
      ...EMPTY,
      peakVelocity: mps,
      _totalVelocity: mps,
      _movementSampleCount: 1,
      endPosition: travelM,
    },
    eccentric: { ...EMPTY, samples: [{ ...LOWERING, velocity: mps / 2, force: 0 }] },
  };
}

/** Settled reps at the given speeds. */
export function repsAt(speeds: readonly number[], travelM = 0.5): Rep[] {
  return speeds.map((mps, i) => barRep(i + 1, mps, travelM));
}

/** One unit's slot entry, with an open set of `reps` (none when `reps` is null). */
export function unit(
  slotId: string,
  reps: Rep[] | null,
  device: SnapshotDevice = { connected: true, weightLbs: 40 },
): SnapshotDeviceEntry {
  return { slotId, device, sets: { active: reps === null ? null : { setId: slotId, reps } } };
}

/** A set armed for eight reps, so the header shows its `sets × reps @ load` lockup. */
const EIGHT_REPS = { notifyOn: [{ type: 'rep_count_reached', value: 8 }] };

/** A snapshot with these unit entries and the given coupling for the active exercise. */
export function snapshotOf(
  devices: SnapshotDeviceEntry[],
  unitCoupling: Snapshot['unitCoupling'] = 'rigid',
): Snapshot {
  const first = devices[0]?.sets?.active ?? null;
  return {
    session: { sessionId: 'sess-bar', exerciseName: 'VTS Squat' },
    devices,
    sets: { active: first === null ? null : { ...first, watch: EIGHT_REPS } },
    unitCoupling,
  };
}
