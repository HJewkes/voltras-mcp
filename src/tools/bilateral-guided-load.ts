// `bilateral.start_guided_load`: a guided load on two units of one bar (VW-1005).
//
// Started one slot at a time, the second side began seconds after the first,
// and a rigid bar with one side loaded and the other slack is worse than
// either both loaded or both released. So both sides are prepared, then both
// trigger writes go out in the same tick, then both are watched together. If
// a trigger write fails, or one side engages and the other has not within the
// skew limit, or a side's flow ends without engaging, both are unloaded at
// once and their flows ended, and the result says why.
//
// The abort writes the guided-load exit to every side whose flow has not
// already been ended, so a side that would have engaged late has its firmware
// flow ended. After that exit the SDK stops polling the unit, so nothing
// further is reported; the exit is the guard, and a side whose exit failed is
// reported as one that may still engage (`pair-call-off.ts`).

import { z } from 'zod';

import { UserFacingError } from '../errors.js';
import { DeviceStartGuidedLoadInput } from '../schemas/device.js';
import { bindUnit, type BoundUnit } from '../state/device-load-marks.js';
import { fence, type LeaseFence } from '../state/lease-fence.js';
import {
  PAIR_ENGAGE_SKEW_MS,
  decidePairEngagement,
  isEngaged,
  type PairAbortReason,
} from '../state/pair-engagement.js';
import { getSlot, type ServerState } from '../state/server-state.js';
import { trackLoadStart } from './motor-start.js';
import { trackSharedWork } from '../state/unit-work.js';
import { callOffError, callOffPair, callOffWarning } from './pair-call-off.js';

/** The SDK's default guided-load poll window: the pair's overall limit. */
const SDK_POLL_WINDOW_MS = 18_000;
const PAIR_POLL_MS = 50;

export const BilateralStartGuidedLoadInput = DeviceStartGuidedLoadInput.omit({
  slot: true,
  skipUnload: true,
  pollIntervalMs: true,
  watch: true,
})
  .extend({
    slots: z.array(z.string().min(1)).length(2).optional(),
    engageSkewMs: z.number().int().min(500).max(5000).optional(),
  })
  .strict();

type PairInput = z.infer<typeof BilateralStartGuidedLoadInput>;
type SlotInput = z.infer<typeof DeviceStartGuidedLoadInput>;

export const BILATERAL_START_GUIDED_LOAD_DESCRIPTION =
  'Guided load on the two units of one bar. Both are prepared as `device.start_guided_load` ' +
  'prepares one, then both triggers go out at once and both are watched together until each ' +
  'reports `active`. Both sides pass the load limit (as `device.start_guided_load`) before ' +
  'either is prepared, so an over-limit target writes nothing on either side. ' +
  'If a trigger fails, a side stops without engaging, or one side engages and ' +
  'the other has not within `engageSkewMs` (default 2000) of it, both are unloaded together and ' +
  'the result gives `reason`, `warning` first, and per side `release`, `flow_end` and ' +
  '`load_state`: `unknown` unless the release was confirmed and the flow end was sent. ' +
  'Omit `slots` for the two connected slots. Waits up to `pollDurationMs`.';

export interface PairedGuidedLoadDeps {
  /** `prepareGuidedLoad`: resolves with a trigger that writes before it first yields. */
  prepare: (input: SlotInput, guidedFence: LeaseFence) => Promise<() => Promise<void>>;
  /** Throws when one side's target would put it over the load limit (VW-1052). */
  checkLoadLimit: (input: SlotInput) => void;
  /** `fenceGuidedLoadPoll`: keeps the lease fence on the SDK's poll. */
  fencePoll: (slotId: string, guidedFence: LeaseFence) => Promise<void>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface Watch {
  startedAtMs: number;
  engagedAtMs: Map<string, number>;
}

type Outcome = { kind: 'engaged' } | { kind: 'abort'; reason: AbortReason; notEngaged: string[] };
type AbortReason = PairAbortReason | 'trigger_rejected';

/**
 * Held as one piece of work on both units until both have engaged or been called
 * off, so `slot.swap` cannot exchange the sides part-way (VW-1216).
 */
export async function startPairedGuidedLoad(
  state: ServerState,
  input: PairInput,
  deps: PairedGuidedLoadDeps,
): Promise<Record<string, unknown>> {
  const slotIds = resolvePairSlots(state, input.slots);
  // Bound once: a side that goes missing must not stop the other's release (VW-1217).
  const units = slotIds.map((slotId) => bindUnit(getSlot(state, slotId)));
  const clients = units.map(({ client }) => client);
  return trackSharedWork(clients, () =>
    trackLoadStart(clients, () => startOnPair(state, units, input, deps)),
  );
}

async function startOnPair(
  state: ServerState,
  units: readonly BoundUnit[],
  input: PairInput,
  deps: PairedGuidedLoadDeps,
): Promise<Record<string, unknown>> {
  const now = deps.now ?? Date.now;
  const slotIds = units.map(({ slot }) => slot.slotId);
  // VW-1052: both sides pass the load limit before either side's preparation writes.
  for (const slotId of slotIds) deps.checkLoadLimit(slotInput(input, slotId));
  // One fence per side: the poll fence is disposed when that side's flow ends.
  const fences = slotIds.map(() => fence(state, 'bilateral.start_guided_load'));
  const triggers = await Promise.all(
    slotIds.map((slotId, i) => deps.prepare(slotInput(input, slotId), fences[i])),
  );
  slotIds.forEach((slotId, i) => fences[i].check(slotId));
  const watch: Watch = { startedAtMs: now(), engagedAtMs: new Map() };
  const written = await Promise.all(triggers.map((trigger) => writtenInTime(trigger())));
  const rejected = slotIds.filter((_, i) => !written[i]);
  const outcome: Outcome =
    rejected.length > 0
      ? { kind: 'abort', reason: 'trigger_rejected', notEngaged: rejected }
      : await watchOrUnload(state, units, () =>
          watchPair(state, units, input, deps, fences, watch),
        );
  if (outcome.kind === 'engaged') return engagedReport(state, units, watch);
  return abortPair(state, units, outcome, input, watch);
}

/** How long a trigger may take before its side counts as not triggered (VW-1202). */
export const TRIGGER_ANSWER_MS = 2000;

/**
 * Whether the trigger went out in time. A hung one must not delay calling off the other side,
 * which is armed and could load the bar alone. It may still go out later, but the call-off's
 * exit is queued behind it and ends the flow it started.
 */
async function writtenInTime(write: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), TRIGGER_ANSWER_MS);
  });
  const written = write.then(
    () => true,
    () => false,
  );
  const inTime = await Promise.race([written, limit]);
  clearTimeout(timer);
  return inTime;
}

/** A watch that throws (a lease steal, say) still calls off both sides, and says how each went. */
async function watchOrUnload(
  state: ServerState,
  units: readonly BoundUnit[],
  run: () => Promise<Outcome>,
): Promise<Outcome> {
  try {
    return await run();
  } catch (err) {
    throw callOffError(err, await callOffPair(state, units));
  }
}

async function watchPair(
  state: ServerState,
  units: readonly BoundUnit[],
  input: PairInput,
  deps: PairedGuidedLoadDeps,
  fences: readonly LeaseFence[],
  watch: Watch,
): Promise<Outcome> {
  await Promise.all(units.map(({ slot }, i) => deps.fencePoll(slot.slotId, fences[i])));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (;;) {
    const phases = new Map(units.map((unit) => [unit.slot.slotId, phaseOf(state, unit)]));
    const nowMs = now();
    for (const [slotId, phase] of phases) {
      if (isEngaged(phase) && !watch.engagedAtMs.has(slotId)) watch.engagedAtMs.set(slotId, nowMs);
    }
    const decision = decidePairEngagement({
      phases,
      startedAtMs: watch.startedAtMs,
      firstEngagedAtMs: firstEngagement(watch),
      nowMs,
      skewMs: skewOf(input),
      windowMs: windowOf(input),
    });
    if (decision.kind !== 'wait') return decision;
    await sleep(PAIR_POLL_MS);
  }
}

async function abortPair(
  state: ServerState,
  units: readonly BoundUnit[],
  outcome: Extract<Outcome, { kind: 'abort' }>,
  input: PairInput,
  watch: Watch,
): Promise<Record<string, unknown>> {
  const untriggered = outcome.reason === 'trigger_rejected' ? outcome.notEngaged : [];
  const calledOff = await callOffPair(state, units, untriggered);
  const warning = callOffWarning(abortReasonText(outcome, input, watch), calledOff);
  const sides = calledOff.map(({ slot, ...facts }) => ({
    slot,
    engaged: watch.engagedAtMs.has(slot),
    ...facts,
  }));
  return { ok: false, warning, reason: outcome.reason, sides };
}

function abortReasonText(
  outcome: Extract<Outcome, { kind: 'abort' }>,
  input: PairInput,
  watch: Watch,
): string {
  const missing = outcome.notEngaged.join(' and ');
  const engaged = [...watch.engagedAtMs.keys()].join(' and ');
  switch (outcome.reason) {
    case 'trigger_rejected':
      return `the trigger write to ${missing} failed or did not finish in time`;
    case 'skew':
      return `${engaged} engaged but ${missing} had not within ${skewOf(input) / 1000} s`;
    case 'flow_ended':
      return `${missing} stopped its guided load without engaging`;
    case 'window':
      return `${missing} did not engage within ${windowOf(input) / 1000} s`;
  }
}

function engagedReport(
  state: ServerState,
  units: readonly BoundUnit[],
  watch: Watch,
): Record<string, unknown> {
  const times = units.map(
    ({ slot: { slotId } }) => watch.engagedAtMs.get(slotId) ?? watch.startedAtMs,
  );
  return {
    ok: true,
    engaged: true,
    skew_ms: Math.max(...times) - Math.min(...times),
    sides: units.map((unit, i) => ({
      slot: unit.slot.slotId,
      observed_phase: phaseOf(state, unit),
      source: 'device',
      engaged_after_ms: times[i] - watch.startedAtMs,
    })),
  };
}

function resolvePairSlots(state: ServerState, slots: string[] | undefined): string[] {
  const ids = slots ?? [...state.slots.keys()].filter((id) => isConnected(state, id));
  const offline = ids.filter((id) => !isConnected(state, id));
  if (new Set(ids).size !== 2 || offline.length > 0) {
    const err = new UserFacingError(
      'bilateral.start_guided_load needs two distinct connected slots; ' +
        `got ${ids.length === 0 ? 'none' : ids.join(', ')}` +
        (offline.length > 0 ? ` (not connected: ${offline.join(', ')})` : '') +
        '. Connect both units, or pass `slots`.',
    ) as UserFacingError & { code: string };
    err.code = 'INVALID_INPUT';
    throw err;
  }
  return ids;
}

function slotInput(input: PairInput, slotId: string): SlotInput {
  const { slots: _slots, engageSkewMs: _skew, ...shared } = input;
  return { ...shared, slot: slotId };
}

function isConnected(state: ServerState, slotId: string): boolean {
  return state.slots.get(slotId)?.client.isConnected === true;
}

/**
 * A side whose link dropped, or whose slot was removed or given to another
 * connection, has no flow to watch, whatever phase the SDK left behind.
 */
function phaseOf(state: ServerState, { slot, client }: BoundUnit): string {
  const isThere = state.slots.get(slot.slotId)?.client === client && client.isConnected;
  return isThere ? client.guidedLoadState.phase : 'disconnected';
}

function firstEngagement(watch: Watch): number | undefined {
  const times = [...watch.engagedAtMs.values()];
  return times.length === 0 ? undefined : Math.min(...times);
}

function skewOf(input: PairInput): number {
  return input.engageSkewMs ?? PAIR_ENGAGE_SKEW_MS;
}

function windowOf(input: PairInput): number {
  return input.pollDurationMs ?? SDK_POLL_WINDOW_MS;
}
