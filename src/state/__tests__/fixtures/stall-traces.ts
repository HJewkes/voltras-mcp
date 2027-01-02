// Synthetic bar-lift frame traces for the stall watch (VW-1004). Positions are
// metres of cable extension (lockout at the top), speeds m/s, force lb. Frames
// are spaced at the ~90 ms native cadence. None of this is recorded data.

import { STALL_RELEASE_HOLD_MS, type StallArming, type StallSample } from '../../stall-watch.js';

export const FRAME_MS = 90;
export const LOAD_LBS = 100;
export const BOTTOM_M = 0.1;
export const TOP_M = 0.5;
/** 70% of the way up the range: short of lockout by 30%. */
export const SEVENTY_PCT_M = BOTTOM_M + (TOP_M - BOTTOM_M) * 0.7;

export const ARMING: StallArming = {
  range: { bottomM: BOTTOM_M, topM: TOP_M },
  loadLbs: LOAD_LBS,
  holdMs: STALL_RELEASE_HOLD_MS,
};

export interface Frame {
  atMs: number;
  sample: StallSample;
}

/** A trace under construction: frames so far and the cable's last position. */
export class Trace {
  readonly frames: Frame[] = [];
  private atMs: number;
  private positionM: number;

  constructor(startMs = 0, startPositionM = BOTTOM_M) {
    this.atMs = startMs;
    this.positionM = startPositionM;
  }

  get endMs(): number {
    return this.atMs;
  }

  /** Move the cable to `toM` at an even speed over `durationMs`. */
  move(toM: number, durationMs: number, forceLbs = LOAD_LBS): this {
    const steps = Math.max(1, Math.round(durationMs / FRAME_MS));
    const fromM = this.positionM;
    const velocityMps = ((toM - fromM) / (steps * FRAME_MS)) * 1000;
    for (let i = 1; i <= steps; i += 1) {
      this.push(fromM + ((toM - fromM) * i) / steps, velocityMps, forceLbs);
    }
    return this;
  }

  /** Hold the cable where it is for `durationMs`, drifting at `velocityMps`. */
  hold(durationMs: number, forceLbs = LOAD_LBS, velocityMps = 0): this {
    const steps = Math.max(1, Math.round(durationMs / FRAME_MS));
    for (let i = 0; i < steps; i += 1) this.push(this.positionM, velocityMps, forceLbs);
    return this;
  }

  /** Leave a hole in the stream: no frames for `durationMs`. */
  gap(durationMs: number): this {
    this.atMs += durationMs;
    return this;
  }

  /** One full rep from the bottom: up, a beat at lockout, down. */
  rep(opts: { upMs?: number; downMs?: number; bottomPauseMs?: number } = {}): this {
    this.move(TOP_M, opts.upMs ?? 1000).hold(300);
    this.move(BOTTOM_M, opts.downMs ?? 1500);
    if (opts.bottomPauseMs !== undefined) this.hold(opts.bottomPauseMs);
    return this;
  }

  private push(positionM: number, velocityMps: number, forceLbs: number): void {
    this.atMs += FRAME_MS;
    this.positionM = positionM;
    this.frames.push({
      atMs: this.atMs,
      sample: { phaseKnown: true, velocityMps, positionM, forceLbs },
    });
  }
}

/** Eight steady reps. */
export function normalSet(): Trace {
  const trace = new Trace();
  for (let i = 0; i < 8; i += 1) trace.rep();
  return trace;
}

/** Six reps, each paused 5 s on the chest under the full load. */
export function pausedSet(): Trace {
  const trace = new Trace();
  for (let i = 0; i < 6; i += 1) trace.rep({ bottomPauseMs: 5000 });
  return trace;
}

/**
 * Five reps slowing down, then a last rep that sticks for 3 s just below
 * halfway, creeping under the still floor, and finishes.
 */
export function grindingSet(): Trace {
  const trace = new Trace();
  [1000, 1300, 1700, 2200, 2800].forEach((upMs) => trace.rep({ upMs }));
  trace.move(0.28, 1500).hold(3000, LOAD_LBS, 0.01).move(TOP_M, 2500).hold(300);
  return trace.move(BOTTOM_M, 1500);
}

/** Five reps, then a rep that stops at 70% of the range under the load and stays. */
export function stalledSet(stallMs: number): Trace {
  const trace = new Trace();
  for (let i = 0; i < 5; i += 1) trace.rep();
  return trace.move(SEVENTY_PCT_M, 1200).hold(stallMs);
}
