// Whether the cable is still, read from the live frame stream (VW-1001).
//
// Pure: a tracker value in, a tracker value out, with the clock passed in. The
// bridge feeds it one sample per frame; the deferred motor release reads it.
//
// The rule is deliberately one-sided. Only a run of frames showing the cable
// still counts as rest. A missing or stalled stream is NOT rest: with no frames
// nothing can be seen of the lifter, so the answer stays "not still".

/**
 * Cable speed, in m/s, under which a frame counts as still. Set below the
 * 0.05 m/s floor the idle-tail truncation uses for a parked cable
 * (`rep-finalize.ts`), so a slow grind that is still moving never reads as
 * still. Unproven for this use until a bench check.
 */
export const CABLE_STILL_SPEED_MPS = 0.03;

/**
 * How long the cable must stay still before it reads as at rest. Frames arrive
 * at about 11 Hz, so this is roughly 22 consecutive still frames. A paused rep
 * or a breath between hard reps routinely runs one to two seconds and then the
 * lifter keeps going; a shorter hold would release inside that pause. Holding
 * longer only keeps the cable loaded a little after the lifter stops, which is
 * the state the set was already in. Unproven until a bench check.
 */
export const CABLE_STILL_HOLD_MS = 2000;

/**
 * A gap between frames longer than this restarts the hold: for that stretch
 * nothing was seen, so stillness across it is not evidence.
 */
export const MAX_FRAME_GAP_MS = 500;

/** No frame for longer than this and the stream reads as stalled. */
export const FRAME_STREAM_STALL_MS = 1000;

export interface CableRestTracker {
  /** Arrival time (epoch ms) of the first frame of the current still run. */
  stillSince?: number;
  /** Arrival time (epoch ms) of the most recent frame of any kind. */
  lastFrameAt?: number;
}

/** One frame as the tracker sees it. `phaseKnown: false` frames never count as still. */
export interface CableSample {
  phaseKnown: boolean;
  velocityMps: number;
}

export function isStillSample(sample: CableSample): boolean {
  return sample.phaseKnown && Math.abs(sample.velocityMps) < CABLE_STILL_SPEED_MPS;
}

/**
 * Fold one frame into the tracker. Speed alone decides stillness, not the
 * phase label: a lifter stuck under the load at failure reads zero speed in
 * whatever phase the device reports, and must still read as stopped.
 */
export function noteCableSample(
  tracker: CableRestTracker,
  sample: CableSample,
  nowMs: number,
): CableRestTracker {
  if (!isStillSample(sample)) return { lastFrameAt: nowMs };
  const gapped =
    tracker.lastFrameAt === undefined || nowMs - tracker.lastFrameAt > MAX_FRAME_GAP_MS;
  const stillSince = gapped || tracker.stillSince === undefined ? nowMs : tracker.stillSince;
  return { stillSince, lastFrameAt: nowMs };
}

export function isFrameStreamStalled(
  tracker: CableRestTracker | undefined,
  nowMs: number,
): boolean {
  return tracker?.lastFrameAt === undefined || nowMs - tracker.lastFrameAt > FRAME_STREAM_STALL_MS;
}

/**
 * True only when live frames show the cable still for the full hold. The
 * span is measured between frames actually seen, so a stream that stops
 * mid-hold never completes it.
 */
export function isCableAtRest(tracker: CableRestTracker | undefined, nowMs: number): boolean {
  if (tracker?.stillSince === undefined || tracker.lastFrameAt === undefined) return false;
  if (isFrameStreamStalled(tracker, nowMs)) return false;
  return tracker.lastFrameAt - tracker.stillSince >= CABLE_STILL_HOLD_MS;
}
