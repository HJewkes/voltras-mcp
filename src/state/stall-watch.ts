// Whether a lifter is stuck under a loaded bar, read from the live frame stream (VW-1004).
//
// Pure: a watch value in, a watch value out, with the clock passed in. The
// bridge feeds it one sample per frame; `stall-release.ts` acts on it.
//
// The still-cable rule is the one `cable-rest.ts` already keeps: the same
// speed floor, the same frame-gap restart, and the same "silence is not
// evidence" stance. A frame counts towards a stall only when it is still AND
// under load AND short of lockout, so the run restarts the moment any of the
// three stops holding.

import type { Rep } from '@voltras/workout-analytics';

import {
  isFrameStreamStalled,
  isStillSample,
  noteCableSample,
  type CableRestTracker,
  type CableSample,
} from './cable-rest.js';

/**
 * How long a lifter must stay stalled under load before the server releases
 * the bar. The owner chose 7 s on 2026-12-06, over the 3 s first proposed,
 * because a 3 s stop can be a deliberate pause.
 */
export const STALL_RELEASE_HOLD_MS = 7000;

/** Force at or above this share of the set load means the lifter is holding the load. */
export const STALL_MIN_FORCE_FRACTION = 0.5;

/** Further than this share of the set's range below lockout reads as stuck short of it. */
export const STALL_LOCKOUT_MARGIN_FRACTION = 0.25;

/** A rep spanning less cable than this gives no usable range: a jiggle, not a rep. */
export const STALL_MIN_RANGE_M = 0.1;

/**
 * How much of its own range a rep must cover both up and down to read as finished
 * while no later rep has started. A rep stuck on the way up or halfway down falls
 * short, and so does lifting the bar off the rack before the first real descent.
 */
export const STALL_FINISHED_REP_FRACTION = 0.75;

/** The set's range of motion, in metres of cable extension. Lockout is the top. */
export interface StallRange {
  bottomM: number;
  topM: number;
}

/** What arms the watch: the set's range from a finished rep and the load it was set at. */
export interface StallArming {
  range: StallRange;
  loadLbs: number;
}

export interface StallWatch {
  setId: string;
  /** Whether the set's exercise is one the release covers; an uncovered watch never arms. */
  covered: boolean;
  /**
   * How many reps the set held when an earlier rep last settled the arming. Absent
   * while the arming rests on the newest rep, which each frame can still change.
   */
  armedAtReps?: number;
  /** Absent until a finished rep gives the range: rep 1 is never covered. */
  arming?: StallArming;
  /** The run of frames that were still, under load and short of lockout. */
  run: CableRestTracker;
  /** Set once the release has fired: one release per stall. */
  firedAt?: number;
}

export interface StallSample extends CableSample {
  positionM: number;
  forceLbs: number;
}

export function newStallWatch(setId: string, covered = true): StallWatch {
  return { setId, covered, run: {} };
}

/** The cable one rep covered, or undefined when it is too short to be a range. */
export function rangeOfRep(rep: Rep): StallRange | undefined {
  const topM = Math.max(rep.concentric.endPosition, rep.eccentric.startPosition);
  const bottomM = Math.min(rep.concentric.startPosition, rep.eccentric.endPosition);
  return topM - bottomM >= STALL_MIN_RANGE_M ? { bottomM, topM } : undefined;
}

/**
 * The widest range among the finished reps. A partial rep cannot shrink it,
 * so the lockout stays where the full reps put it.
 */
export function rangeOfFinishedReps(finishedReps: readonly Rep[]): StallRange | undefined {
  let widest: StallRange | undefined;
  for (const rep of finishedReps) {
    const range = rangeOfRep(rep);
    if (range === undefined) continue;
    if (widest === undefined || range.topM - range.bottomM > widest.topM - widest.bottomM) {
      widest = range;
    }
  }
  return widest;
}

/** Whether the set's newest rep went up and came back down, with the next rep not yet started. */
export function isBackAtBottom(rep: Rep): boolean {
  const range = rangeOfRep(rep);
  if (range === undefined || rep.eccentric.samples.length === 0) return false;
  const needM = (range.topM - range.bottomM) * STALL_FINISHED_REP_FRACTION;
  const upM = range.topM - rep.concentric.startPosition;
  const downM = range.topM - rep.eccentric.endPosition;
  return upM >= needM && downM >= needM;
}

/** One frame that is still, carries at least half the load, and sits short of lockout. */
export function isStallSample(arming: StallArming, sample: StallSample): boolean {
  if (!isStillSample(sample)) return false;
  if (sample.forceLbs < arming.loadLbs * STALL_MIN_FORCE_FRACTION) return false;
  const { bottomM, topM } = arming.range;
  return sample.positionM < topM - (topM - bottomM) * STALL_LOCKOUT_MARGIN_FRACTION;
}

/** Fold one frame into the watch. An unarmed or fired watch is left as it is. */
export function noteStallSample(watch: StallWatch, sample: StallSample, nowMs: number): StallWatch {
  if (watch.arming === undefined || watch.firedAt !== undefined) return watch;
  const counts = isStallSample(watch.arming, sample);
  const run = noteCableSample(
    watch.run,
    { phaseKnown: sample.phaseKnown && counts, velocityMps: sample.velocityMps },
    nowMs,
  );
  return { ...watch, run };
}

/** How long the current stall has lasted on fresh frames, in ms; 0 when there is none. */
export function stalledForMs(watch: StallWatch, nowMs: number): number {
  const { stillSince, lastFrameAt } = watch.run;
  if (watch.arming === undefined || stillSince === undefined || lastFrameAt === undefined) return 0;
  if (isFrameStreamStalled(watch.run, nowMs)) return 0;
  return lastFrameAt - stillSince;
}

/** True once a stall has held for the full release hold and has not yet fired. */
export function isStallDue(watch: StallWatch, nowMs: number): boolean {
  return watch.firedAt === undefined && stalledForMs(watch, nowMs) >= STALL_RELEASE_HOLD_MS;
}
