// A synthetic stored set whose reps carry sample curves at a realistic density
// (VW-1022): about 50 samples a second, a half-sine velocity profile per phase,
// position integrated from velocity, and a slow velocity loss across the set.
// Every number here is made up; it only has to be the size and shape of a real
// set so the `set.get` size budget is measured against something honest.

import type { Rep } from '@voltras/workout-analytics';

import type { StoredRep, StoredSet } from '../../../store/types.js';

type Phase = Rep['concentric'];
type Sample = Phase['samples'][number];

const SAMPLE_INTERVAL_MS = 20;
const CONCENTRIC = 1 as Sample['phase'];
const ECCENTRIC = 3 as Sample['phase'];

function sampledPhase(
  kind: Sample['phase'],
  start: { time: number; position: number; sequence: number },
  durationMs: number,
  peakMps: number,
): Phase {
  const count = Math.round(durationMs / SAMPLE_INTERVAL_MS);
  const direction = kind === CONCENTRIC ? 1 : -1;
  let position = start.position;
  const samples: Sample[] = Array.from({ length: count }, (_, i) => {
    const velocity = peakMps * Math.sin((Math.PI * (i + 0.5)) / count);
    position += (direction * velocity * SAMPLE_INTERVAL_MS) / 1000;
    return {
      sequence: start.sequence + i,
      timestamp: start.time + i * SAMPLE_INTERVAL_MS,
      phase: kind,
      position,
      velocity: direction * velocity,
      force: 140 + 25 * Math.sin((Math.PI * i) / count) + (i % 3) * 0.37,
    };
  });
  const peakIndex = Math.floor(count / 2);
  return {
    samples,
    startTime: start.time,
    endTime: start.time + durationMs,
    startPosition: start.position,
    endPosition: position,
    _totalVelocity: samples.reduce((sum, s) => sum + Math.abs(s.velocity), 0),
    _totalForce: samples.reduce((sum, s) => sum + s.force, 0),
    _totalLoad: 0,
    _movementSampleCount: count,
    _totalHoldDuration: 0,
    _peakVelocityTime: start.time + peakIndex * SAMPLE_INTERVAL_MS,
    _lastMovementVelocity: Math.abs(samples[count - 1]?.velocity ?? 0),
    peakVelocity: peakMps,
    peakForce: 165.4,
    peakLoad: 0,
  };
}

function sampledRep(setId: string, index: number): StoredRep {
  const repStart = 1_000 + index * 2_600;
  const concPeak = 0.92 - index * 0.021;
  const concentric = sampledPhase(
    CONCENTRIC,
    { time: repStart, position: 0.05, sequence: index * 200 },
    900 + index * 25,
    concPeak,
  );
  const eccentric = sampledPhase(
    ECCENTRIC,
    {
      time: concentric.endTime + 100,
      position: concentric.endPosition,
      sequence: index * 200 + 100,
    },
    1_300,
    concPeak * 0.8,
  );
  return { repNumber: index + 1, concentric, eccentric, id: `rep-${index + 1}`, setId, index };
}

/** A closed set of `repCount` sampled reps; the device's per-rep list repeats them. */
export function sampledStoredSet(repCount: number): StoredSet {
  const setId = 'set-sampled';
  const reps = Array.from({ length: repCount }, (_, i) => sampledRep(setId, i));
  const firmwareReps = reps.map((rep) => ({
    ts: rep.concentric.startTime,
    repNumber: rep.repNumber,
    setCounter: 1,
    frameCounter: rep.repNumber,
    targetWeightTenths: 0,
    enriched: rep,
  }));
  return {
    id: setId,
    sessionId: 'sess-sampled',
    startedAt: '2025-01-01T00:00:00.000Z',
    endedAt: '2025-01-01T00:00:40.000Z',
    partial: false,
    trainingMode: 'WeightTraining',
    weightLbs: 60,
    reps,
    firmwareRepsJson: JSON.stringify(firmwareReps),
  };
}
