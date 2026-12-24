import { describe, expect, it } from 'vitest';

import {
  CABLE_STILL_HOLD_MS,
  FRAME_STREAM_STALL_MS,
  MAX_FRAME_GAP_MS,
  isCableAtRest,
  noteCableSample,
  type CableRestTracker,
} from '../cable-rest.js';

const FRAME_MS = 90;

/** Fold a run of frames at one speed into the tracker, from `startMs` for `durationMs`. */
function run(
  tracker: CableRestTracker,
  velocityMps: number,
  startMs: number,
  durationMs: number,
  phaseKnown = true,
): CableRestTracker {
  let next = tracker;
  for (let t = startMs; t <= startMs + durationMs; t += FRAME_MS) {
    next = noteCableSample(next, { phaseKnown, velocityMps }, t);
  }
  return next;
}

describe('isCableAtRest', () => {
  it('reads a cable mid-concentric as moving', () => {
    const tracker = run({}, 0.6, 0, 3000);
    expect(isCableAtRest(tracker, 3000)).toBe(false);
  });

  it('reads a cable mid-eccentric as moving', () => {
    const tracker = run({}, -0.4, 0, 3000);
    expect(isCableAtRest(tracker, 3000)).toBe(false);
  });

  it('does not read a single slow sample at a rep turnaround as rest', () => {
    let tracker = run({}, 0.6, 0, 1000);
    tracker = noteCableSample(tracker, { phaseKnown: true, velocityMps: 0 }, 1090);
    expect(isCableAtRest(tracker, 1090)).toBe(false);
  });

  it('keeps a pause at the bottom shorter than the hold as moving', () => {
    const tracker = run(run({}, 0.6, 0, 1000), 0, 1090, CABLE_STILL_HOLD_MS - 500);
    expect(isCableAtRest(tracker, 1090 + CABLE_STILL_HOLD_MS - 500)).toBe(false);
  });

  it('reads a hold at the top longer than the hold window as rest', () => {
    const tracker = run(run({}, 0.6, 0, 1000), 0.01, 1090, CABLE_STILL_HOLD_MS + 100);
    expect(isCableAtRest(tracker, 1090 + CABLE_STILL_HOLD_MS + 100)).toBe(true);
  });

  it('reads a stalled stream as not at rest, however still it was', () => {
    const tracker = run({}, 0, 0, CABLE_STILL_HOLD_MS + 500);
    expect(isCableAtRest(tracker, CABLE_STILL_HOLD_MS + 500 + FRAME_STREAM_STALL_MS + 1)).toBe(
      false,
    );
  });

  it('reads no frames at all as not at rest', () => {
    expect(isCableAtRest({}, 10_000)).toBe(false);
    expect(isCableAtRest(undefined, 10_000)).toBe(false);
  });

  it('restarts the hold after a gap in the stream', () => {
    let tracker = run({}, 0, 0, CABLE_STILL_HOLD_MS - 300);
    const resumeAt = CABLE_STILL_HOLD_MS - 300 + MAX_FRAME_GAP_MS + 100;
    tracker = run(tracker, 0, resumeAt, 600);
    expect(isCableAtRest(tracker, resumeAt + 600)).toBe(false);
  });

  it('does not count frames of unknown phase as still', () => {
    const tracker = run({}, 0, 0, CABLE_STILL_HOLD_MS + 500, false);
    expect(isCableAtRest(tracker, CABLE_STILL_HOLD_MS + 500)).toBe(false);
  });

  it('does not count a grind still moving at 0.05 m/s as still', () => {
    const tracker = run({}, 0.05, 0, CABLE_STILL_HOLD_MS * 3);
    expect(isCableAtRest(tracker, CABLE_STILL_HOLD_MS * 3)).toBe(false);
  });
});
