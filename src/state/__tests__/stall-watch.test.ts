import type { Rep } from '@voltras/workout-analytics';
import { describe, expect, it } from 'vitest';

import { MAX_FRAME_GAP_MS } from '../cable-rest.js';
import {
  STALL_RELEASE_HOLD_MS,
  isStallDue,
  newStallWatch,
  noteStallSample,
  rangeOfFinishedReps,
  stalledForMs,
  type StallWatch,
} from '../stall-watch.js';
import { phaseFromVelocities } from './fixtures/bench-2026-07-26.js';
import {
  ARMING,
  BOTTOM_M,
  LOAD_LBS,
  SEVENTY_PCT_M,
  TOP_M,
  Trace,
  grindingSet,
  normalSet,
  pausedSet,
  stalledSet,
} from './fixtures/stall-traces.js';

interface Replay {
  /** When the release first came due, if it did. */
  dueAtMs?: number;
  /** The longest stall seen, in ms: how close the trace came to firing. */
  closestMs: number;
}

function replay(
  trace: Trace,
  watch: StallWatch = { ...newStallWatch('s'), arming: ARMING },
): Replay {
  let current = watch;
  const result: Replay = { closestMs: 0 };
  for (const { atMs, sample } of trace.frames) {
    current = noteStallSample(current, sample, atMs);
    result.closestMs = Math.max(result.closestMs, stalledForMs(current, atMs));
    if (result.dueAtMs === undefined && isStallDue(current, atMs)) result.dueAtMs = atMs;
  }
  return result;
}

describe('stall watch', () => {
  it('comes due for a bar stuck at 70% of the range under the load for 7.1 s', () => {
    expect(replay(stalledSet(7100)).dueAtMs).toBeDefined();
  });

  it('does not come due for a 6.9 s stall that then moves on', () => {
    const trace = stalledSet(6900).move(TOP_M, 1500).hold(300).move(BOTTOM_M, 1500);
    expect(replay(trace).dueAtMs).toBeUndefined();
  });

  it('does not come due for a 5 s paused rep on the chest', () => {
    const result = replay(new Trace().rep({ bottomPauseMs: 5000 }).rep());
    expect(result.dueAtMs).toBeUndefined();
  });

  it('does not come due resting at lockout under the load for 20 s', () => {
    const trace = new Trace().move(TOP_M, 1000).hold(20_000);
    expect(replay(trace)).toEqual({ closestMs: 0 });
  });

  it('does not come due with a slack cable at the bottom', () => {
    const trace = new Trace().rep().hold(20_000, 0);
    expect(replay(trace)).toEqual({ closestMs: 0 });
  });

  it('does not come due with the bar racked short of lockout and no force on the cable', () => {
    const trace = new Trace().move(SEVENTY_PCT_M, 1000, 5).hold(20_000, 5);
    expect(replay(trace).dueAtMs).toBeUndefined();
  });

  it('comes due for a bar resting on the lifter at the bottom under the load after a failed rep', () => {
    const trace = new Trace().rep().move(0.2, 1500).move(BOTTOM_M, 800).hold(7500);
    expect(replay(trace).dueAtMs).toBeDefined();
  });

  it('restarts the count across a gap in the stream', () => {
    const trace = new Trace().move(SEVENTY_PCT_M, 1000).hold(4000);
    trace.gap(MAX_FRAME_GAP_MS + 100).hold(4000);
    const result = replay(trace);
    expect(result.dueAtMs).toBeUndefined();
    expect(result.closestMs).toBeLessThan(4000);
  });

  it('reads a stream that stops mid-stall as no stall at all', () => {
    const trace = new Trace().move(SEVENTY_PCT_M, 1000).hold(6000);
    const watch = replay(trace);
    expect(watch.closestMs).toBeGreaterThan(5000);
    const ended = trace.frames.reduce<StallWatch>((w, f) => noteStallSample(w, f.sample, f.atMs), {
      ...newStallWatch('s'),
      arming: ARMING,
    });
    expect(stalledForMs(ended, trace.endMs + 5000)).toBe(0);
  });

  it('never comes due before a finished rep has given the range', () => {
    const trace = new Trace().move(SEVENTY_PCT_M, 1000).hold(20_000);
    expect(replay(trace, newStallWatch('s'))).toEqual({ closestMs: 0 });
  });

  it('fires once: a fired watch stays quiet', () => {
    const watch: StallWatch = { ...newStallWatch('s'), arming: ARMING, firedAt: 0 };
    expect(replay(stalledSet(20_000), watch).dueAtMs).toBeUndefined();
  });

  it('holds the delay the owner set', () => {
    expect(STALL_RELEASE_HOLD_MS).toBe(7000);
  });
});

describe('the release threshold against synthetic sets', () => {
  it.each([
    ['a normal set', 0, normalSet],
    ['a set of 5 s paused reps', 5000, pausedSet],
    ['a grinding set that sticks for 3 s', 3000, grindingSet],
  ])('never fires on %s, peaking near %d ms', (_name, peakMs, build) => {
    const result = replay(build());
    expect(result.dueAtMs).toBeUndefined();
    expect(result.closestMs).toBeLessThanOrEqual(peakMs);
    expect(result.closestMs).toBeGreaterThan(peakMs - 200);
  });
});

describe('rangeOfFinishedReps', () => {
  function repSpanning(bottomM: number, topM: number): Rep {
    const at = { startTime: 0 };
    return {
      repNumber: 1,
      concentric: phaseFromVelocities([400, 500], {
        ...at,
        startPosition: bottomM,
        endPosition: topM,
      }),
      eccentric: phaseFromVelocities([-400, -500], {
        ...at,
        startPosition: topM,
        endPosition: bottomM,
      }),
    };
  }

  it('takes the widest finished rep, so a partial rep cannot pull lockout down', () => {
    const range = rangeOfFinishedReps([repSpanning(0.1, 0.5), repSpanning(0.1, 0.3)]);
    expect(range?.topM).toBeCloseTo(0.5);
    expect(range?.bottomM).toBeCloseTo(0.1);
  });

  it('gives no range when no rep spans enough cable', () => {
    expect(rangeOfFinishedReps([repSpanning(0.2, 0.25)])).toBeUndefined();
  });
});

describe('fixture sanity', () => {
  it('builds the stalled trace at the load it says', () => {
    const last = stalledSet(1000).frames.at(-1)!;
    expect(last.sample.forceLbs).toBe(LOAD_LBS);
    expect(last.sample.positionM).toBeCloseTo(SEVENTY_PCT_M);
  });
});
