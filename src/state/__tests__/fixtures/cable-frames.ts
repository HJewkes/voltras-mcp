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

/** A cable that has been still for well over the hold, right up to now. */
export function feedStillCable(state: ServerState, slot: SlotState): void {
  feedFrames(state, slot, { velocityMps: 0, durationMs: 3000 });
}
