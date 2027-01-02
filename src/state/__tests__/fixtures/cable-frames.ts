// Synthetic live-frame runs for the cable-rest read (VW-1001). Speeds are in
// m/s; frames are spaced at the ~90 ms native cadence.

import { noteCableFrame } from '../../motor-release.js';
import type { ServerState, SlotState } from '../../server-state.js';

export const FRAME_SPACING_MS = 90;

/**
 * Feed `durationMs` of frames at one speed, ending at `endMs`. Each frame is
 * fed with its own arrival time, so a pending release sees them in order.
 */
export function feedFrames(
  state: ServerState,
  slot: SlotState,
  opts: { velocityMps: number; durationMs: number; endMs?: number; phaseKnown?: boolean },
): number {
  const endMs = opts.endMs ?? Date.now();
  const startMs = endMs - opts.durationMs;
  for (let t = startMs; t <= endMs; t += FRAME_SPACING_MS) {
    noteCableFrame(
      state,
      slot,
      { phaseKnown: opts.phaseKnown ?? true, velocityMps: opts.velocityMps },
      t,
    );
  }
  return endMs;
}

/** The queue is read over a few turns of the event loop, not within the same millisecond. */
const QUEUE_READ_MS = 20;

/**
 * Block the process as a slow disk does (VW-1312): no frame is read meanwhile. The frames the
 * unit sent in that time queue up, and are all read at once when the process runs again.
 */
export function blockForSlowSave(
  state: ServerState,
  slot: SlotState,
  opts: { blockMs: number; queuedFrames: number },
): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, opts.blockMs);
  setTimeout(() => {
    for (let i = 0; i < opts.queuedFrames; i += 1) feedMovingFrame(state, slot);
  }, QUEUE_READ_MS);
}

/** One frame every ~90 ms, as a unit that is still sending; the returned function stops it. */
export function sendFrames(state: ServerState, slot: SlotState): () => void {
  const timer = setInterval(() => feedMovingFrame(state, slot), FRAME_SPACING_MS);
  return () => clearInterval(timer);
}

function feedMovingFrame(state: ServerState, slot: SlotState): void {
  noteCableFrame(state, slot, { phaseKnown: true, velocityMps: 0.6 }, Date.now());
}

/** A cable that has been still for well over the hold, right up to now. */
export function feedStillCable(state: ServerState, slot: SlotState): void {
  feedFrames(state, slot, { velocityMps: 0, durationMs: 3000 });
}
