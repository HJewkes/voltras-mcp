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
// The abort writes the guided-load exit to every side, whatever phase it
// reads, so a side that would have engaged late has its firmware flow ended.
// After that exit the SDK stops polling the unit, so nothing further is
// reported; the exit is the guard.

import { z } from 'zod';

import { UserFacingError } from '../errors.js';
import { log } from '../logger.js';
import { DeviceStartGuidedLoadInput } from '../schemas/device.js';
import { settleSideUnload, type SideUnload } from '../state/device-exit.js';
import { reapGuidedLoadScaffold } from '../state/guided-load-reap.js';
import { fence, type LeaseFence } from '../state/lease-fence.js';
import { markGuidedLoadTimeout } from '../state/load-state.js';
import {
  PAIR_ENGAGE_SKEW_MS,
  decidePairEngagement,
  isEngaged,
  type PairAbortReason,
} from '../state/pair-engagement.js';
import { getSlot, type ServerState } from '../state/server-state.js';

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
  'the result gives `reason`, `warning` first, and a `load_state` per side: `unknown` unless the ' +
  'release was confirmed. Omit `slots` for the two connected slots. Waits up to `pollDurationMs`.';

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

export async function startPairedGuidedLoad(
  state: ServerState,
  input: PairInput,
  deps: PairedGuidedLoadDeps,
): Promise<Record<string, unknown>> {
  const now = deps.now ?? Date.now;
  const slotIds = resolvePairSlots(state, input.slots);
  // VW-1052: both sides pass the load limit before either side's preparation writes.
  for (const slotId of slotIds) deps.checkLoadLimit(slotInput(input, slotId));
  // One fence per side: the poll fence is disposed when that side's flow ends.
  const fences = slotIds.map(() => fence(state, 'bilateral.start_guided_load'));
  const triggers = await Promise.all(
    slotIds.map((slotId, i) => deps.prepare(slotInput(input, slotId), fences[i])),
  );
  slotIds.forEach((slotId, i) => fences[i].check(slotId));
  const watch: Watch = { startedAtMs: now(), engagedAtMs: new Map() };
  const writes = await Promise.allSettled(triggers.map((trigger) => trigger()));
  const rejected = slotIds.filter((_, i) => writes[i].status === 'rejected');
  const outcome: Outcome =
    rejected.length > 0
      ? { kind: 'abort', reason: 'trigger_rejected', notEngaged: rejected }
      : await watchOrUnload(state, slotIds, () =>
          watchPair(state, slotIds, input, deps, fences, watch),
        );
  if (outcome.kind === 'engaged') return engagedReport(state, slotIds, watch);
  return abortPair(state, slotIds, outcome, input, watch);
}

/** A watch that throws (a lease steal, say) still leaves both sides unloaded. */
async function watchOrUnload(
  state: ServerState,
  slotIds: readonly string[],
  run: () => Promise<Outcome>,
): Promise<Outcome> {
  try {
    return await run();
  } catch (err) {
    await Promise.all(slotIds.map((slotId) => settleSideUnload(state, slotId)));
    await Promise.all(slotIds.map((slotId) => endFlow(state, slotId)));
    throw err;
  }
}

async function watchPair(
  state: ServerState,
  slotIds: readonly string[],
  input: PairInput,
  deps: PairedGuidedLoadDeps,
  fences: readonly LeaseFence[],
  watch: Watch,
): Promise<Outcome> {
  await Promise.all(slotIds.map((slotId, i) => deps.fencePoll(slotId, fences[i])));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (;;) {
    const phases = new Map(slotIds.map((slotId) => [slotId, phaseOf(state, slotId)]));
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

/**
 * Unload every side in the same tick, then end each side's guided-load flow.
 * A side whose release the device did not confirm is left reading `unknown`.
 */
async function abortPair(
  state: ServerState,
  slotIds: readonly string[],
  outcome: Extract<Outcome, { kind: 'abort' }>,
  input: PairInput,
  watch: Watch,
): Promise<Record<string, unknown>> {
  const releases = await Promise.all(slotIds.map((slotId) => settleSideUnload(state, slotId)));
  await Promise.all(slotIds.map((slotId) => endFlow(state, slotId)));
  for (const side of releases) {
    const slot = getSlot(state, side.slotId);
    // A mark already standing (a drop mid-load, VW-1012) keeps its own reason.
    if (side.outcome !== 'confirmed' && slot.loadUncertainty === undefined) {
      markGuidedLoadTimeout(slot);
    }
  }
  const sides = releases
    .map((side) => abortedSide(side, watch))
    .sort((a, b) => Number(a.release === 'confirmed') - Number(b.release === 'confirmed'));
  const why = abortReasonText(outcome, input, watch);
  return { ok: false, warning: abortWarning(why, sides), reason: outcome.reason, sides };
}

async function endFlow(state: ServerState, slotId: string): Promise<void> {
  const slot = getSlot(state, slotId);
  if (slot.client.guidedLoadState.phase === 'exited') return;
  try {
    await slot.client.exitGuidedLoad();
    await reapGuidedLoadScaffold(state, slotId);
  } catch (err) {
    log.warn(`bilateral.start_guided_load: could not end the flow on slot ${slotId}`, err);
  }
}

interface AbortedSide {
  slot: string;
  engaged: boolean;
  release: SideUnload['outcome'];
  load_state: 'unloaded' | 'unknown';
}

function abortedSide(side: SideUnload, watch: Watch): AbortedSide {
  return {
    slot: side.slotId,
    engaged: watch.engagedAtMs.has(side.slotId),
    release: side.outcome,
    load_state: side.outcome === 'confirmed' ? 'unloaded' : 'unknown',
  };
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
      return `the trigger write to ${missing} failed`;
    case 'skew':
      return `${engaged} engaged but ${missing} had not within ${skewOf(input) / 1000} s`;
    case 'flow_ended':
      return `${missing} stopped its guided load without engaging`;
    case 'window':
      return `${missing} did not engage within ${windowOf(input) / 1000} s`;
  }
}

function abortWarning(why: string, sides: readonly AbortedSide[]): string {
  const open = sides.filter((side) => side.release !== 'confirmed').map((side) => side.slot);
  const head = `Guided load called off: ${why}. Both units were unloaded together.`;
  if (open.length === 0) return `${head} Both releases were confirmed.`;
  return (
    `${head} Not confirmed released: ${open.join(', ')}. Tell the lifter now that this side ` +
    'may still be loaded: keep hold of the bar and rack it. Then call bilateral.unload.'
  );
}

function engagedReport(
  state: ServerState,
  slotIds: readonly string[],
  watch: Watch,
): Record<string, unknown> {
  const times = slotIds.map((slotId) => watch.engagedAtMs.get(slotId) ?? watch.startedAtMs);
  return {
    ok: true,
    engaged: true,
    skew_ms: Math.max(...times) - Math.min(...times),
    sides: slotIds.map((slotId, i) => ({
      slot: slotId,
      observed_phase: phaseOf(state, slotId),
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

/** A side whose link dropped has no running flow, whatever phase the SDK left behind. */
function phaseOf(state: ServerState, slotId: string): string {
  const client = getSlot(state, slotId).client;
  return client.isConnected ? client.guidedLoadState.phase : 'disconnected';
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
