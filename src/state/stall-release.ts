// The server's own release for a lifter stuck under a loaded bar (VW-1004).
//
// The bridge feeds every frame here. When `stall-watch.ts` says a stall has
// held for the full delay, the slot and every unit on its bar are unloaded in
// one tick through the paired unload (`startBarUnload`), with no agent turn.
// Only after the writes are out does anything speak or push: a busy or failed
// speech path can neither delay nor stop the release.
//
// Covered: an open set of a bar lift over the lifter (bench, squat, overhead
// press), from the end of rep 1 on, and before rep 1 once the bar has come down
// from the rack. Not covered: a rep 1 from the bottom (no range yet), rows and RDLs
// (the lifter can let go, so arm's length under load is not a stall), and any
// cable exercise. `set.start` says which, so the coach can tell the lifter.

import { barLiftKind } from '../exercises/bar-lift.js';
import { log } from '../logger.js';
import { isFrameStreamStalled } from './cable-rest.js';
import { buildStallReleasedPayload, type StallReleaseSide } from './channel-payloads.js';
import { settleRelease, settleSideUnload, startBarUnload, type SideUnload } from './device-exit.js';
import { type ServerState, type SlotState } from './server-state.js';
import { barPartners } from './slot-pair.js';
import {
  STALL_DESCENT_HOLD_MS,
  STALL_RELEASE_HOLD_MS,
  isBackAtBottom,
  isStallDue,
  newStallWatch,
  noteStallSample,
  noteTravel,
  rangeOfDescent,
  rangeOfFinishedReps,
  stalledForMs,
  type StallSample,
  type StallWatch,
} from './stall-watch.js';
import { isReleaseHeld } from './unload-hold.js';

/** Further writes to a side whose release was not confirmed, before giving up loudly. */
export const STALL_RELEASE_RETRIES = 2;
export const STALL_RELEASE_RETRY_GAP_MS = 250;

export interface StallReleaseDeps {
  speak: (text: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
}

const RELEASED_LINE = 'Released.';
const UNCONFIRMED_LINE = "Release not confirmed. Use the unit's own controls.";

/** Whether the stall release covers an exercise, and why not when it does not. */
export type StallCoverage = { covered: true } | { covered: false; reason: string };

export function stallCoverage(exerciseId: string | undefined): StallCoverage {
  const kind = barLiftKind(exerciseId);
  if (kind === 'over_lifter') return { covered: true };
  if (exerciseId === undefined) return { covered: false, reason: 'no exercise is set' };
  if (kind === 'bar') {
    return { covered: false, reason: `${exerciseId} is not over the lifter, who can let go` };
  }
  return { covered: false, reason: `${exerciseId} is not a bar lift` };
}

/** The one-line `set.start` field: armed, or off and why. */
export function describeStallCoverage(exerciseId: string | undefined): string {
  const coverage = stallCoverage(exerciseId);
  const seconds = STALL_RELEASE_HOLD_MS / 1000;
  return coverage.covered
    ? `armed from rep 2: stuck under load for ${seconds} s releases every unit on the bar`
    : `off: ${coverage.reason}`;
}

export function defaultStallReleaseDeps(state: ServerState): StallReleaseDeps {
  return {
    speak: (text) => state.safetySpeak?.(text) ?? Promise.resolve(undefined),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** Feed one live frame; releases the bar when the slot's stall has held for the full delay. */
export function noteStallFrame(
  state: ServerState,
  slot: SlotState,
  sample: StallSample,
  nowMs: number = Date.now(),
  deps?: StallReleaseDeps,
): void {
  const watch = currentWatch(slot, sample);
  if (watch === undefined) return;
  slot.stallWatch = noteStallSample(watch, sample, nowMs);
  if (!isStallDue(slot.stallWatch, nowMs)) return;
  if (partnerIsMoving(state, slot, nowMs)) return;
  fireStallRelease(state, slot, nowMs, deps ?? defaultStallReleaseDeps(state));
}

/**
 * The slot's watch for its open set, made fresh when the set changes and
 * re-armed whenever another rep starts or finishes. Undefined with no open set or an
 * uncovered exercise, which costs one field read per frame.
 */
function currentWatch(slot: SlotState, sample: StallSample): StallWatch | undefined {
  const set = slot.live.set;
  if (set === undefined) {
    delete slot.stallWatch;
    return undefined;
  }
  let watch = slot.stallWatch;
  if (watch?.setId !== set.setId) {
    watch = newStallWatch(set.setId, stallCoverage(set.exerciseId).covered);
    slot.stallWatch = watch;
  }
  if (!watch.covered) return undefined;
  return watch.armedAtReps === set.reps.length ? watch : rearm(slot, watch, set.reps, sample);
}

/**
 * Every rep before the last has finished, and their range settles the arming until
 * the next rep starts. With no range from them, the last rep gives it once the bar
 * is back at the bottom: a lifter pinned there after rep 1 never starts the rep that
 * would mark rep 1 finished (VW-1045). Before that, a descent from the rack gives it,
 * with a longer hold.
 */
function rearm(
  slot: SlotState,
  watch: StallWatch,
  reps: StallRepList,
  sample: StallSample,
): StallWatch {
  const settled = rangeOfFinishedReps(reps.slice(0, -1));
  const ofReps = settled ?? rangeOfFinishedReps(reps.slice(-1).filter(isBackAtBottom));
  const loadLbs = slot.live.snapshotDevice().weightLbs;
  const travel = noteTravel(watch.travel, sample, loadLbs);
  const range = ofReps ?? rangeOfDescent(travel);
  const holdMs = ofReps === undefined ? STALL_DESCENT_HOLD_MS : STALL_RELEASE_HOLD_MS;
  const next: StallWatch = { ...watch };
  if (travel !== undefined) next.travel = travel;
  if (settled !== undefined) next.armedAtReps = reps.length;
  if (range !== undefined && loadLbs !== undefined && loadLbs > 0) {
    next.arming = { range, loadLbs, holdMs };
  } else delete next.arming;
  return next;
}

type StallRepList = NonNullable<SlotState['live']['set']>['reps'];

/**
 * One side meeting the rule releases the whole bar, unless a partner's cable
 * is moving on live frames right now. On one rigid bar the two cables move
 * together, so a moving partner means the sides are not one bar after all,
 * or the lifter is still driving it; the release then waits for the next
 * frame. A partner that is silent or offline does not hold it back: silence
 * is not movement, and releasing is the safe direction.
 */
function partnerIsMoving(state: ServerState, slot: SlotState, nowMs: number): boolean {
  return barPartners(state, slot.slotId).some((id) => {
    const partner = state.slots.get(id);
    if (partner === undefined || !partner.client.isConnected) return false;
    const rest = partner.cableRest;
    return !isFrameStreamStalled(rest, nowMs) && rest?.stillSince === undefined;
  });
}

function fireStallRelease(
  state: ServerState,
  slot: SlotState,
  nowMs: number,
  deps: StallReleaseDeps,
): void {
  const stalledMs = slot.stallWatch === undefined ? 0 : stalledForMs(slot.stallWatch, nowMs);
  const bar = startBarUnload(state, slot.slotId);
  for (const id of [slot.slotId, ...bar.partnerIds]) markFired(state.slots.get(id), nowMs);
  const setId = slot.stallWatch?.setId ?? '';
  log.warn(
    `stall release: ${slot.slotId} stalled under load for ${stalledMs} ms in set ${setId}; ` +
      `unloading ${[slot.slotId, ...bar.partnerIds].join(', ')}`,
  );
  const named = settleRelease(slot.slotId, bar.named);
  void Promise.all([named, bar.partners])
    .then(([own, partners]) => retryUnconfirmed(state, [own, ...partners], deps))
    .then((sides) => announce(state, slot.slotId, { setId, stalledMs, sides }, deps))
    .catch((err: unknown) => log.error('stall release report failed', err));
}

/** Stop the slot's watch from firing again for this set, creating it when the frame has not yet. */
function markFired(slot: SlotState | undefined, nowMs: number): void {
  const set = slot?.live.set;
  if (slot === undefined || set === undefined) return;
  const watch = slot.stallWatch?.setId === set.setId ? slot.stallWatch : newStallWatch(set.setId);
  slot.stallWatch = { ...watch, firedAt: nowMs };
}

function isSettled(state: ServerState, side: SideUnload): boolean {
  const slot = state.slots.get(side.slotId);
  // Disconnected since: nothing is left to write to, and the report must still go out.
  if (slot === undefined) return true;
  // Nothing more can reach a side whose release is still queued.
  if (isReleaseHeld(slot)) return true;
  return side.outcome === 'confirmed' || side.outcome === 'offline';
}

/** Write again to each side the device has not confirmed, a bounded number of times. */
async function retryUnconfirmed(
  state: ServerState,
  sides: SideUnload[],
  deps: StallReleaseDeps,
): Promise<SideUnload[]> {
  let current = sides;
  for (let attempt = 0; attempt < STALL_RELEASE_RETRIES; attempt += 1) {
    if (current.every((side) => isSettled(state, side))) return current;
    await deps.sleep(STALL_RELEASE_RETRY_GAP_MS);
    current = await Promise.all(
      current.map((side) => (isSettled(state, side) ? side : settleSideUnload(state, side.slotId))),
    );
  }
  return current;
}

function announce(
  state: ServerState,
  slotId: string,
  report: { setId: string; stalledMs: number; sides: SideUnload[] },
  deps: StallReleaseDeps,
): void {
  const released = report.sides.every((side) => side.outcome === 'confirmed');
  if (!released) log.error(`stall release NOT confirmed on every unit: ${describeSides(report)}`);
  speakSafely(deps, released ? RELEASED_LINE : UNCONFIRMED_LINE);
  const sides: StallReleaseSide[] = report.sides.map((side) => ({
    slot: side.slotId,
    outcome: side.outcome,
  }));
  const payload = buildStallReleasedPayload({ ...report, sides });
  state.channels.forSlot(slotId).publish(payload);
}

function describeSides(report: { sides: SideUnload[] }): string {
  return report.sides.map((side) => `${side.slotId} ${side.outcome}`).join(', ');
}

/** Best effort: the release is already out, so nothing here may throw. */
function speakSafely(deps: StallReleaseDeps, text: string): void {
  try {
    void deps.speak(text).catch(() => undefined);
  } catch {
    // The speech path failed synchronously; the release does not depend on it.
  }
}
