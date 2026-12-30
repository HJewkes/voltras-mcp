// SDK event-bridge — funnels VoltraClient events into LiveState mutations
// and emits MCP `sendResourceUpdated` hints for the affected resource URIs.
//
// Wave 2C wiring (Task 09). Subscribes once per connect; the returned
// unsubscribe handles are kept on the slot (`slot.unwireBridge`) so a slot
// teardown / primary reset can detach listeners from the stale client before
// rebinding to a fresh one.
//
// ── Per-slot fan-out (Step 4 of P0 dual-Voltras) ──────────────────────────
//
// Bilateral lifts run two devices simultaneously, each owning its own slot.
// `wireEventBridge(state)` is the bootstrap orchestrator that calls
// `wireBridgeForSlot(state, slot)` for every slot currently in the slots map
// (today: just primary). New slots wire/unwire automatically through the
// `slot-manager.ts` lifecycle helpers (`createSlot` / `removeSlot` /
// `resetPrimarySlot`), which import `wireBridgeForSlot` directly. Each
// per-slot wirer captures the originating `slot.slotId` in its closures,
// so every published channel event is tagged with `slot: <slotId>` (via
// `state.channels.forSlot(...)`) and the autonomous device-signal finalize
// knows which slot's set to close.
//
// ── Event mapping ─────────────────────────────────────────────────────────
//
//   onFrame                     → buffer telemetry samples; detect rep cycle
//                                 completion via phase transitions; emit one
//                                 Rep at the *end* of each cycle.
//   onPerRep                    → debug-only — the device fires this at every
//                                 phase transition (pull start, return start),
//                                 so it produces ~2 splits per real rep. We
//                                 log it to the debug event buffer and
//                                 otherwise ignore it. Subscribing keeps the
//                                 listener slot bound so the SDK does not
//                                 buffer events.
//   onInProgress                → suppressed within a SET_START_GRACE_MS
//                                 window of `set.start` (the device fires
//                                 in-progress events in response to our
//                                 Workout.GO engage command, which would
//                                 otherwise reset the rep counter mid-set).
//                                 The pre-noble heuristic ("first
//                                 onInProgress after the grace window
//                                 finalizes the set") was retired —
//                                 onInProgress now only refreshes
//                                 LiveState's `latestInProgress` for
//                                 `set.live_metrics` reads. Canonical
//                                 per-set close in WT/RB/Damper flows
//                                 through `onSetSummary` and emits
//                                 `set_ended` with
//                                 `meta.closed_by='device'`. (Critic gap
//                                 Q6.)
//   onSettingsUpdate            → applySettings + notify voltra://device/current.
//                                 Also feeds the per-slot ModeRevertGuard
//                                 (Bug 22) so trainingMode drift inside the
//                                 detection window can latch a safety abort
//                                 visible to set.start, and synthesises a
//                                 `settings_update` channel event whenever
//                                 `damperLevel` transitions (Bug 27).
//   onStateDump                 → applyStateDump + notify voltra://device/current.
//                                 Synthesises a `settings_update` channel
//                                 event for each field that transitions
//                                 (assistMode, trainingModeRaw,
//                                 chainTargetForceTenths, weightLbsTenths,
//                                 eccentricPercentTenths). State dumps
//                                 reporting Idle are dropped entirely — these
//                                 are the transitional mid-mode-switch reports
//                                 that produce assistMode burst noise without
//                                 carrying any stable post-switch state. The
//                                 device's idle sentinel for assistMode (no
//                                 active fitness mode) is surfaced as-is in
//                                 channel events and `device.get_state` so
//                                 consumers can distinguish it from assist-off
//                                 (Bug 26).
//   onConnectionStateChange     → applySettings({ connected }) + notify
//                                 voltra://device/current. On 'disconnected'
//                                 also markDisconnected and notify both
//                                 voltra://session/active and
//                                 voltra://set/active (R24).
//
// ── Why frame-driven cycle detection ──────────────────────────────────────
//
// The SDK's BLE `rep_boundary` notification fires at every phase transition
// (end of concentric or of eccentric), so a single user-perceived rep
// produces two notifications: one at
// CONCENTRIC→ECCENTRIC and another at ECCENTRIC→IDLE. The pre-fix bridge
// invoked `live.appendRep` on each, doubling the rep count and splitting
// telemetry across two records. The fix is to ignore the device-level
// boundary entirely and detect cycle completion ourselves from the frame
// phase stream. A rep is considered complete when we observe the buffered
// frames cover a CONCENTRIC phase (with the user pulling) followed by an
// ECCENTRIC phase, then transition out of ECCENTRIC. Emitting at that
// transition guarantees one rep per pull-and-release cycle, matching the
// device UI's count.
//
// ── Notification fire-and-forget ──────────────────────────────────────────
//
// `Server.sendResourceUpdated` returns a `Promise<void>` because the
// underlying transport is async. The bridge invokes it synchronously and
// awaits nothing — a notification failure is not actionable from the event
// callback (it is best-effort per spec R14) and we do not want to delay the
// LiveState mutation. The promise is `void`-discarded to satisfy
// `no-floating-promises` linting.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  GuidedLoadState,
  InProgressEvent,
  PerRepEvent,
  SetSummaryEvent,
  SummaryEvent,
  TelemetryFrame,
  VoltraClient,
} from '@voltras/node-sdk';
import { TrainingMode, TrainingModeNames } from '@voltras/node-sdk';
import type { Rep, WorkoutSample } from '@voltras/workout-analytics';
import {
  addSampleToSet,
  completeSet,
  createRep,
  createSet,
  getPhaseMeanVelocity,
  getRepRangeOfMotion,
} from '@voltras/workout-analytics';
import { randomUUID } from 'node:crypto';

import { selectSetReps } from './live-state.js';
import { deviceRepCount } from './device-rep-count.js';
import type {
  LiveState,
  DeviceSnapshot,
  ActiveSet,
  FirmwareRep,
  IdleRepReclaim,
} from './live-state.js';
import {
  LiveSignalEmitter,
  type LiveSignalHub,
  mapPhase,
  mmsToMps,
  mmToM,
  roundMps,
  FRAME_FORCE_TENTHS_PER_LB,
} from './live-signal.js';
import { getDebugBuffers } from './debug-buffer.js';
import { getSessionRecorder } from './session-recorder.js';
import type { ChannelPublisher } from './channel-publisher.js';
import {
  buildCoachLinePayload,
  buildConnectionChangedPayload,
  buildPendingDisconnectNotice,
  buildGuidedLoadStatePayload,
  buildIdleRepPayload,
  buildIdleRepReclaimedPayload,
  buildIdleRepSummaryPayload,
  buildRepFinalizedPayload,
  buildSetTargetReachedPayload,
  buildSettingCoercedPayload,
  buildSettingsUpdatePayload,
  buildVelocityLossExceededPayload,
  triggerDedupeKey,
  velocityLossBaseline,
  type ActiveSetAtDisconnect,
  type CoachLinePayloadInput,
  type CoercionSetContext,
  type SettingsUpdateAll,
  type SettingsUpdateField,
} from './channel-payloads.js';
import type { CoercionWatch } from './coercion-watch.js';
import {
  publishVelocityLossSuppression,
  velocityLossWatchSuppressed,
  velocityLossWindow,
} from './velocity-loss-gate.js';
import { movementClassForExerciseId } from '../exercises/movement-class.js';
import type { ServerState, SlotState } from './server-state.js';
import { armIdleWatchdog, finalizeSet, resetIdleWatchdog } from '../tools/set-tools.js';
import { cancelSetStart } from './set-start-latch.js';
import { reapGuidedLoadScaffold } from './guided-load-reap.js';
import {
  clientMayHoldLoad,
  isGuidedLoadTriggerInFlight,
  markGuidedLoadCutOff,
  markGuidedLoadTimeout,
  noteSlotDisconnect,
  observeMotorState,
} from './load-state.js';
import { autoArmSet } from './auto-arm.js';
import { endStaleLiveSession, noteLiveRep } from './idle-session-close.js';
import { LOCAL_USER_ID } from '../store/sqlite-store.js';
import { clearMotorRelease, noteCableFrame } from './motor-release.js';
import { noteStallFrame } from './stall-release.js';
import { purposeStatedFields, setPurposeFields } from '../store/set-purpose.js';
import type { StoredIdleRep } from '../store/types.js';
import { log } from '../logger.js';
import { evaluateEffortCue } from './effort-cue.js';
import { logEffortGateDisagreement } from './effort-gate-disagreement.js';
import { markSettingChange, repinEffortContext } from './effort-pin.js';
import { onSetStarted } from './set-start-seam.js';
import { guardClientListeners, guardStep } from './guard-listener.js';

// The SDK declares a numeric `MovementPhase` enum with UNKNOWN = -1; the
// analytics-set state machine doesn't model UNKNOWN. Frames carrying it are
// dropped before reaching `live.processSample`.
const SDK_PHASE_UNKNOWN = -1;

// The settings-update payload is the SDK's protocol-layer `DeviceSettings`.
// Re-declared structurally here to avoid pulling in the protocol module's
// type path (which is not exported from the package's public entry).
//
// `damperLevel` was added in SDK 0.6.0's `VoltraDeviceSettings` and surfaces
// through this same callback whenever the settings-update echo carries it.
interface SdkSettingsUpdate {
  baseWeight?: number;
  weight?: number;
  chains?: number;
  inverseChains?: number;
  eccentric?: number;
  mode?: TrainingMode;
  trainingMode?: TrainingMode;
  battery?: number | null;
  damperLevel?: number;
}

// Structural mirror of SDK 0.7.x's `StateDumpEvent` (from the internal
// `src/voltra/protocol/types.ts`). Not imported from the public entry
// because `StateDumpEvent` is not re-exported from `@voltras/node-sdk`'s
// root `index.ts` — the bridge only consumes it via the `onStateDump`
// callback, so the structural alias is sufficient and keeps the bridge
// decoupled from the SDK's private module paths.
//
// The SDK's decode of these fields was validated on-device in session E
// (2026-05-07). `trainingMode` here is the device's own raw value, which has a
// distinct transitional (mid-mode-switch) reading; the bridge uses the SDK's
// numeric `TrainingMode` enum for typed comparisons.
interface SdkStateDump {
  trainingMode: TrainingMode;
  assistMode: number;
  weightLbsTenths: number;
  chainTargetForceTenths: number;
  eccentricPercentTenths: number;
  raw: Uint8Array;
}

const DEVICE_URI = 'voltra://device/current';
const SESSION_URI = 'voltra://session/active';
const SET_URI = 'voltra://set/active';

// Per-slot URI builders. The legacy static URIs above remain as
// primary-slot aliases (Phase 0.5.2 backwards-compat); every notify also
// fans out to the templated `voltra://<kind>/{slot}/<sub>` form so
// bilateral consumers subscribing to the templated URI receive pushes too.
const deviceUriForSlot = (slotId: string): string => `voltra://device/${slotId}/current`;
const sessionUriForSlot = (slotId: string): string => `voltra://session/${slotId}/active`;
const setUriForSlot = (slotId: string): string => `voltra://set/${slotId}/active`;

/**
 * Inactivity safety-net: the bridge finalizes an active set as `partial` /
 * `inactivity_timeout` if no SDK activity (`onInProgress` / `onSetSummary` /
 * WA rep boundary) lands on it for this many milliseconds. 90s is wide
 * enough to cover heavy slow lifts (15s+ per rep) plus a brief mid-set
 * pause, but short enough that a forgotten or disconnected set surfaces
 * before the user starts a new session. VW-164: this is the FLOOR, not a cap
 * — a set that asked for a longer window keeps it (`inactivityThresholdFor`).
 *
 * In WT/RB/Damper modes the device's `onSetSummary` is the canonical per-set
 * close marker and the watchdog rarely fires. Modes that
 * don't emit a per-set close (rowing, iso, custom-curves) fall through to
 * this watchdog for v1.
 *
 * Replaces the legacy `SET_START_GRACE_MS = 500` heuristic, which used the
 * first `onInProgress` outside a 500ms window after `set.start` as the
 * close signal — wrong on noble + fast-tempo WT (the device fires
 * `onInProgress` continuously during workout mode, so the post-grace event
 * arrives well before the user finishes reps).
 */
const SET_INACTIVITY_TIMEOUT_MS = 90_000;

/**
 * Polling cadence for the inactivity watchdog (per slot). 10s is far below
 * the 90s timeout so worst-case detection latency is one tick. Cheap because
 * we run it once per slot and it only inspects the active set's
 * `lastActivityAt` field.
 */
const SET_INACTIVITY_POLL_MS = 10_000;

/**
 * The inactivity threshold this set's safety net should honour (VW-164).
 *
 * A set that asked for a longer window via `watch.inactivityTimeoutMs` gets
 * it: the 90s net used to force-close every set regardless, so a `set.start`
 * asking for 180s or 300s — pre-arming before a rest period, exactly the case
 * the field asks for — still died at 90-99s. The net never shortens below the
 * default; a set asking for LESS (guided load's 30s) is reaped by its own
 * `state.setWatchdog` timer, which stays the tighter of the two.
 */
function inactivityThresholdFor(set: Pick<ActiveSet, 'watch'>): number {
  const requested = set.watch?.inactivityTimeoutMs;
  if (requested === undefined) return SET_INACTIVITY_TIMEOUT_MS;
  return Math.max(SET_INACTIVITY_TIMEOUT_MS, requested);
}

/**
 * Capacity of the per-slot WorkoutSample ring buffer used by the VMCP-02.29
 * Phase 1 parity scaffold. At ~40 Hz this covers ~15 s of active-set
 * telemetry — long enough that Phase 2 can slice the buffer between two
 * firmware boundaries to synthesize per-phase velocity/ROM metrics for the
 * just-completed rep. The buffer is per-slot (so bilateral lifts don't
 * contaminate each other) and bounded; oldest samples are dropped as new
 * ones arrive. Process-local — cleared when the slot's listeners are
 * unwired.
 */
const FIRMWARE_SAMPLE_BUFFER_CAP = 600;

/**
 * One entry in the per-slot firmware sample ring. Pairs the raw
 * `WorkoutSample` with the wall-clock `capturedAt` (`Date.now()` at
 * `onFrame`) so PR2 can correlate buffered samples to a firmware rep boundary
 * by time window rather than by the un-alignable `frameCounter` (D3).
 */
interface BufferedSample {
  sample: WorkoutSample;
  capturedAt: number;
}

/**
 * Cadence for the batched `idle_rep_summary` channel event (VMCP-02.11).
 * The bridge accumulates idle-rep boundaries detected while no MCP set is
 * armed and emits a single summary per window so the channel doesn't drown
 * in per-rep noise during long rests. Empty windows are skipped — the
 * timer fires every 5s but only publishes when at least one idle rep was
 * recorded in the window.
 *
 * Verbose mode (`session.start { verboseIdleReps: true }`) bypasses the
 * batch entirely and emits per-occurrence `idle_rep` events as before.
 */
const IDLE_REP_SUMMARY_WINDOW_MS = 5_000;

/**
 * Settle an auto-arm reclaim against the idle reporting already on the wire
 * (VW-185).
 *
 * Reps whose `idle_rep_summary` has not been flushed yet simply leave the
 * pending batch — the consumer never learns they were idle. Reps a published
 * summary (or a verbose `idle_rep`) already counted cannot be withdrawn that
 * way: decrementing for them would drive the batch below the reps it actually
 * holds and understate the next window. Those get `idle_rep_reclaimed`, which
 * is the only signal in verbose mode, where there is no batch at all.
 */
function reconcileIdleReclaim(args: {
  reclaimed: IdleRepReclaim;
  batch: { count: number; sinceMs: number };
  channels: ChannelPublisher;
  slotId: string;
  setId: string;
  idleRepCount: number;
}): void {
  const { reclaimed, batch, channels, slotId, setId, idleRepCount } = args;
  batch.count = Math.max(0, batch.count - reclaimed.pending);
  if (reclaimed.published === 0) {
    return;
  }
  channels.publish(
    buildIdleRepReclaimedPayload({
      slot: slotId,
      count: reclaimed.published,
      setId,
      idleRepCount,
    }),
  );
}

/**
 * Peak CONCENTRIC force across the reps closed so far in a set (indices 0
 * through `throughIndex`, inclusive), in lbs — a running set-level max the live
 * telemetry echoes on each finalized rep. Concentric-only to match the rest of
 * the live per-rep signal family (`vCon`/`rom`/`peakVelocity`); the both-phase
 * `getRepPeakForce` used by the coach channel is deliberately NOT reused here.
 * Self-resetting each set: the caller passes the fresh set's rep list, so the
 * fold starts from 0 every set with no cross-set accumulator to manage.
 */
export function peakConcentricForceSoFar(reps: readonly Rep[], throughIndex: number): number {
  return reps
    .slice(0, throughIndex + 1)
    .reduce((max, rep) => Math.max(max, rep.concentric.peakForce), 0);
}

/**
 * Persist one idle-arm rep at the instant it was detected (Wave 1-S).
 *
 * The live surfaces for idle reps — the `idle_rep` / `idle_rep_summary` channel
 * events and `LiveState.idleReps` — are coaching signals, not a record: the
 * ring is capped at 20 entries, lives in memory, and is reset by
 * `session.start`. Flushing it later would lose everything past the cap and
 * everything before a crash, so the row is written here, per rep, or not at all.
 *
 * FIRE-AND-FORGET BY CONSTRUCTION. `onFrame` is synchronous and runs at
 * telemetry rate; awaiting a write here would stall live telemetry behind disk
 * I/O. The promise is detached with an explicit `.catch`, and the whole body is
 * wrapped so a store that throws synchronously cannot escape into the frame
 * handler either. Idle-rep capture is additive: when the write fails, the
 * channel events and the ring behave exactly as they did before this existed.
 *
 * Context is populated from what is genuinely knowable at this call site and
 * omitted otherwise — no `0` weight, no invented session, no defaulted side.
 */
function persistIdleRep(
  state: ServerState,
  slotId: string,
  client: VoltraClient,
  live: LiveState,
  rep: Rep,
): void {
  try {
    const stored: StoredIdleRep = {
      id: randomUUID(),
      userId: LOCAL_USER_ID,
      observedAt: new Date().toISOString(),
      slot: slotId,
      rep,
    };
    // An idle rep with no active session is a NORMAL case — the user walks up
    // and pulls the handle. The column is nullable for exactly that; the rep is
    // just as real, so it is persisted session-less rather than dropped.
    const sessionId = live.session?.sessionId;
    if (sessionId !== undefined) stored.sessionId = sessionId;
    const deviceId = client.connectedDeviceId;
    if (typeof deviceId === 'string') {
      stored.deviceId = deviceId;
      // Resolved at WRITE time from the same `deviceId → physicalSide` binding
      // `resolvePersistedSide` (set-tools.ts) reads for sets. Unresolvable — an
      // unbound device — leaves `side` absent; never defaulted.
      const side = state.slotBindings?.get(deviceId)?.physicalSide;
      if (side === 'left' || side === 'right') stored.side = side;
    }
    // Header weight only when the device actually reported one. A `0` here
    // would read downstream as a measured unloaded pull.
    const weightLbs = live.snapshotDevice().weightLbs;
    if (typeof weightLbs === 'number') stored.weightLbs = weightLbs;
    // `state.store?.` tolerates the bridge's partial test harnesses (which omit
    // `store`), matching the `state.config?.repSource` read below; production
    // state always carries one.
    void state.store?.putIdleRep(stored).catch((err: unknown) => {
      log.warn(`idle-rep persist failed on slot ${slotId}: ${String(err)}`);
    });
  } catch (err) {
    log.warn(`idle-rep persist threw on slot ${slotId}: ${String(err)}`);
  }
}

/** What {@link publishCoachLine} needs off the server state — nothing device-shaped. */
export interface CoachLineTarget {
  channels: ChannelPublisher;
  liveSignals?: LiveSignalHub;
}

/**
 * Publish a `coach_line` push event (VW-289) for a line the trainer just spoke,
 * and echo it to the dashboard's live-signal hub so the wall can caption it.
 *
 * Called from the ONE `speak()` both `system.speak` and the cue emitter go
 * through, so one utterance produces exactly one event. Unlike every other
 * signal on the hub this has no device origin to be teed off, which is why it
 * emits here directly instead of decoding its own channel event back out.
 *
 * The text is whatever the trainer chose to say; nothing device-derived reaches
 * it, and no slot is stamped — a spoken line addresses the person.
 */
export function publishCoachLine(target: CoachLineTarget, line: CoachLinePayloadInput): void {
  target.channels.publish(buildCoachLinePayload(line));
  target.liveSignals?.emit({ type: 'coach_line', data: { ...line } });
}

/**
 * Bootstrap orchestrator: wire the bridge for every slot currently in
 * `state.slots` and populate each slot's `unwireBridge` tear-down hook in
 * place. Each slot's listeners persist for the slot's lifetime and are torn
 * down when the slot is removed (`removeSlot`) or its client is replaced
 * (`resetPrimarySlot`). At bootstrap time only the primary slot exists;
 * new slots subscribe on allocation through `createSlot` (slot-manager.ts).
 *
 * Returns a single `unwireAll` function that tears down every per-slot
 * subscription. Mostly useful in tests; `runServer` keeps the
 * subscriptions for the process lifetime and lets `manager.dispose()`
 * clear listeners on shutdown.
 */
export function wireEventBridge(state: ServerState): () => void {
  const unwirers: Array<() => void> = [];
  for (const slot of state.slots.values()) {
    const unwire = wireBridgeForSlot(state, slot);
    slot.unwireBridge = unwire;
    unwirers.push(unwire);
  }
  return () => {
    for (const u of unwirers) {
      u();
    }
  };
}

/**
 * Subscribe the bridge to a single slot's `client`. Returns the unwire hook
 * the caller stashes on `slot.unwireBridge` so the slot can detach listeners
 * when its client is swapped or the slot itself is removed.
 *
 * Captures the slot reference in a closure so every event handler knows
 * which slot's `live` / `client` to operate on, and every published channel
 * event is auto-tagged with `slot: slot.slotId` via
 * `state.channels.forSlot(...)`. `finalizeSet` calls thread the slot id so
 * the autonomous device-signal path closes the correct slot's set instead
 * of always defaulting to primary.
 *
 * Tolerates `state.server === undefined` (test wiring that constructs a
 * partial ServerState) by skipping resource-updated notifications. The
 * channel + finalize paths still run so unit tests can observe them.
 */
export function wireBridgeForSlot(state: ServerState, slot: SlotState): () => void {
  const { client, live } = slot;
  const slotId = slot.slotId;
  const listeners = guardClientListeners(client, slot);
  // VW-869: the non-critical steps of the frame and set-summary listeners run
  // through these, so a throw in one cannot skip the rep publish or set close.
  const frameStep = (step: string, fn: () => void): void => guardStep('frame', slot, step, fn);
  const setSummaryStep = (step: string, fn: () => void): void =>
    guardStep('set_summary', slot, step, fn);
  const server = state.server;
  const channels = state.channels;
  const slotChannels = channels.forSlot(slotId);
  const debug = getDebugBuffers();
  const unsubs: Array<() => void> = [];
  // Latest known damperLevel; the bridge synthesizes a `settings_update`
  // channel event only on transition (Bug 27). Initialised to `undefined`
  // so the very first settings-update echo carrying damperLevel emits a baseline
  // event — without that, cold-start consumers would never see the initial
  // damper value and would have to call `device.get_state` to discover it.
  let lastDamperLevel: number | undefined = undefined;
  // Per-slot accumulator for the batched `idle_rep_summary` emission
  // (VMCP-02.11). `sinceMs` is set when the first rep of a window lands
  // (Date.now() at that moment); the timer below reads + resets the batch
  // every IDLE_REP_SUMMARY_WINDOW_MS. Verbose mode bypasses the accumulator
  // entirely (count stays 0).
  const idleRepBatch = { count: 0, sinceMs: 0 };
  // VMCP-01.59: per-slot derived live-signal emitter. Wraps a phase clock +
  // ~20 Hz safety throttle and fans `phase` / `phaseflip` / `rep` signals into
  // the shared hub the dashboard SSE endpoint subscribes to. Undefined when the
  // state was constructed without a hub (partial test wiring) — the tap no-ops.
  // The derived schema (`src/state/live-signal.ts`) is shared with VMCP-02.58's
  // Tier-1 cue matcher: same tap, same fields, derived once.
  //
  // VW-48: this slot's `slotId` is threaded into the emitter so every event it
  // fans onto the (process-wide, shared-across-slots) hub is stamped with its
  // origin — the fix for the SSE stream being slot-blind on bilateral sessions.
  const liveSignals =
    state.liveSignals !== undefined ? new LiveSignalEmitter(state.liveSignals, slotId) : undefined;
  // Latest known state-dump values; transitions synthesize `settings_update`
  // channel events (Bug 26 / C1). Initialised to `undefined` so the first
  // state-dump frame always emits a baseline event.
  //
  // VMCP-02.40: `chainTargetForceTenths` and `weightLbsTenths` are no longer
  // tracked here — they were the firmware's lazily-computed effective-force
  // values, false-positive on the Damper→WeightTraining mode-bounce and stale
  // across settings writes. User-facing chain/weight transitions are
  // now sourced from the settings-update echo (see `lastChainSettingLbs` /
  // `lastBaseWeight` below).
  let lastAssistMode: number | undefined = undefined;
  let lastTrainingModeRaw: number | undefined = undefined;
  let lastEccentricPercentTenths: number | undefined = undefined;
  // VMCP-02.40: user-set values sourced from the settings-update echo.
  // Transition publish for `settings_update` channel events lives in the
  // `onSettingsUpdate` handler below — fires when the echo carries a new
  // value, which is the reliable per-write signal (the state dump's
  // corresponding fields are lazy and unsuitable for this purpose).
  let lastChainSettingLbs: number | undefined = undefined;
  let lastBaseWeight: number | undefined = undefined;
  // VMCP-02.29 parity scaffold. The ring holds the most recent
  // `FIRMWARE_SAMPLE_BUFFER_CAP` samples processed while a set is active so
  // PR2 can slice the buffer between two firmware-anchored rep boundaries and
  // replay the slice through workout-analytics to synthesize a per-rep VBT
  // `Rep`.
  //
  // Boundary→buffer correlation (D3). `PerRepEvent` carries no timestamp and
  // only a uint8 `frameCounter` that wraps at 256 — it does NOT share an
  // origin with `WorkoutSample.sequence`, so aligning them would be unsafe.
  // Instead each buffered sample is stamped with a wall-clock `capturedAt`
  // (`Date.now()` at `onFrame`) and each 'return' boundary is stamped with a
  // wall-clock `boundaryTs` (`Date.now()` in the `onPerRep` handler). A rep's
  // slice is the half-open window `(floor, boundaryTs]`, where
  // `floor = max(priorBoundaryTs, setStartMs)`: `priorBoundaryTs` excludes the
  // previous rep's samples, and the set-start floor excludes any trailing
  // samples the bounded ring still holds from a prior set. Tolerates ~50ms of
  // clock slop between the frame stream and the boundary event.
  const sampleRing: BufferedSample[] = [];
  const pushSample = (sample: WorkoutSample): void => {
    sampleRing.push({ sample, capturedAt: Date.now() });
    if (sampleRing.length > FIRMWARE_SAMPLE_BUFFER_CAP) {
      sampleRing.shift();
    }
  };
  // Firmware-rep dedupe key. The SDK fires `onPerRep` twice per real rep
  // (pull start + return start, same `repCount`). We append exactly one
  // FirmwareRep per `(setCounter, repCount)` pair on the 'return' event —
  // the canonical "end of concentric = rep complete" moment from the
  // firmware's perspective. `lastFirmwareKey` is the `${setCounter}:${repCount}`
  // we last appended; the comparison short-circuits the dedupe lookup so
  // the hot path stays a single string compare.
  let lastFirmwareKey: string | undefined = undefined;
  // Wall-clock ms of the last firmware boundary appended on this slot; the
  // lower bound of the next rep's buffer slice (see D3 note above). Reset
  // implicitly per set via the `setStartMs` floor in the slice window.
  let priorBoundaryTs = 0;
  // VMCP-02.03: last guided-load phase published to the channel. The SDK
  // re-fires `onGuidedLoadState` on every countdown tick; gating the channel
  // publish on a phase change collapses intra-countdown spam to one event per
  // transition (the debug event still records every tick).
  let lastGuidedLoadPhase: string | undefined = undefined;
  // VW-1012: whether the client last read as holding a load while linked. The
  // SDK resets those readings before it reports a disconnect, so the drop
  // handler consults this instead.
  let mayHoldLoadWhileLinked = false;
  const sampleLoad = (): void => {
    if (client.isConnected) mayHoldLoadWhileLinked = clientMayHoldLoad(client);
  };

  // ── Sample-driven rep detection (canonical workout-analytics pipeline) ─
  //
  // Workout-analytics's `addSampleToSet` is the source of truth for
  // rep-boundary detection — it's what the mobile app uses, and it lives
  // inside `LiveState.processSample`. The bridge's only job here is to
  // convert each `TelemetryFrame` into a `WorkoutSample` and forward it.
  // The state machine (eccentric→concentric starts a new rep, IDLE folds
  // into hold time) is owned by the model. We do NOT subscribe to
  // `onPerRep` for state mutation — the device fires it at every phase
  // transition, which produces split reps. We do NOT subscribe to
  // `onInProgress` for state mutation either — the device emits it
  // continuously during workout mode, not just at end-of-set, and the set
  // lifecycle is owned by the explicit `set.start`/`set.end` tools.
  // Diagnostic raw-frame capture (SDK 0.6.2+). Fires for every inbound BLE
  // notification BEFORE decode, including frames the decoder can't classify
  // (the settings-echo family, until Phase 1a lands). Pushed into the events ring as
  // a 'raw_frame' event for byte-level analysis. The client.onRawFrame
  // method itself is no-op on SDK <0.6.2; the optional-chain guards against
  // pre-0.6.2 SDK builds in case a consumer pins an older version.
  if (typeof client.onRawFrame === 'function') {
    pushUnsub(
      unsubs,
      listeners.onRawFrame((data: Uint8Array) => {
        debug.events.push({
          capturedAt: Date.now(),
          type: 'raw_frame',
          payload: {
            bytesHex: Buffer.from(data).toString('hex'),
            bytesLength: data.length,
          },
        });
        // Opt-in flight recorder: persist the same inbound frame to a JSONL
        // capture (no-op unless VMCP_RECORD_SESSION is set) so the session can
        // be replayed off-hardware later. Never throws.
        getSessionRecorder().record(data);
      }),
    );
  }

  pushUnsub(
    unsubs,
    listeners.onFrame((frame: TelemetryFrame) => {
      observeMotorState(slot);
      sampleLoad();
      debug.frames.push({
        sequence: frame.sequence,
        timestamp: frame.timestamp,
        phase: frame.phase as unknown as number,
        position: frame.position,
        velocity: frame.velocity,
        // Raw diagnostics buffer: force is the device's native unit (tenths of
        // a pound), left unconverted on purpose so the debug trace mirrors the
        // wire exactly. Fitness-units conversion happens on the WorkoutSample
        // below, not here.
        force: frame.force,
      });

      const phase = frame.phase as unknown as number;
      // VW-1001: every frame, unknown phase included, feeds the cable-rest read
      // that a deferred between-sets release waits on.
      frameStep('cable_rest', () =>
        noteCableFrame(state, slot, {
          phaseKnown: phase !== SDK_PHASE_UNKNOWN,
          velocityMps: mmsToMps(frame.velocity),
        }),
      );
      // VW-1004: the same frame feeds the stall watch, which releases a lifter
      // stuck under a loaded bar without waiting for an agent turn.
      frameStep('stall_release', () =>
        noteStallFrame(state, slot, {
          phaseKnown: phase !== SDK_PHASE_UNKNOWN,
          velocityMps: mmsToMps(frame.velocity),
          positionM: mmToM(frame.position),
          forceLbs: frame.force / FRAME_FORCE_TENTHS_PER_LB,
        }),
      );
      if (phase === SDK_PHASE_UNKNOWN) return;

      const sample: WorkoutSample = {
        sequence: frame.sequence,
        timestamp: frame.timestamp,
        phase: phase as unknown as WorkoutSample['phase'],
        // Single mm→m conversion point (WA 2.0.0). WA's `WorkoutSample.position`
        // contract is cable extension in metres, converted at the producer's
        // bridge — WA itself performs no conversion and validates nothing at
        // runtime. `frame.position` is the device-native 0-600 (mm) cable
        // extension; converting here means every downstream position-derived
        // output (ROM, work, power) is already in metres/lbs·m with no
        // per-emit-site re-correction.
        position: mmToM(frame.position),
        // Single mm/s→m/s conversion point (VW-160). WA's
        // `WorkoutSample.velocity` contract is m/s; `frame.velocity` is
        // device-native mm/s. Converting here means every downstream absolute
        // velocity (peak, mean, envelope, e1RM inputs) is already m/s with no
        // per-emit-site re-correction — the same shape position and force
        // already use. Ratio outputs (velocity loss %, RIR) were always
        // scale-invariant and are unchanged.
        velocity: mmsToMps(frame.velocity),
        // Single tenths→lb conversion point. WA's `WorkoutSample.force`
        // contract is pounds; the device reports tenths. Converting here means
        // every downstream force-derived output (peak force, impulse, mean
        // power) is in pounds with no per-emit-site re-correction.
        force: frame.force / FRAME_FORCE_TENTHS_PER_LB,
      };

      // ── VMCP-01.59: SSE live-signal tap ───────────────────────────────────
      // Derive a fitness-units-only live signal (phase clock + instantaneous
      // velocity/position/force) at this frame choke point and fan it out to
      // the dashboard SSE bridge. Runs for every classified frame — including
      // idle-arm movement — so the live phase/velocity readout always tracks
      // the cable. Velocity and force are read from the WorkoutSample above,
      // already converted to m/s and lbs (VW-160); position is the normalized
      // 0-600 cable extension — the RAW device-native reading
      // (`frame.position`), NOT `sample.position`, which is now WA's
      // metres-converted value (2.0.0) and would break this wire contract. No
      // protocol bytes cross this tap. Shared derivation with VMCP-02.58's
      // Tier-1 cue matcher.
      if (liveSignals !== undefined) {
        frameStep('live_signal', () =>
          liveSignals.frame({
            t: sample.timestamp,
            phase: mapPhase(phase),
            position: frame.position,
            velocity: sample.velocity,
            force: sample.force,
            repInProgress: live.set !== undefined ? live.set.reps.length : null,
          }),
        );
      }

      // ── Idle-arm rep detection ────────────────────────────────────────────
      // When no MCP set is active, route frames through the idle analytics
      // pipeline. A rep boundary in the idle pipeline means the user lifted
      // a rep that will NOT be captured by any `set.start`/`set.end` pair.
      // We record it on LiveState so the PT skill can detect the gap and
      // surface it to the user.
      //
      // Emission policy (VMCP-02.11):
      //   * Default: accumulate into `idleRepBatch`; the 5s timer below
      //     publishes a single `idle_rep_summary` per window.
      //   * Verbose (`session.start { verboseIdleReps: true }`): emit a
      //     per-occurrence `idle_rep` event as before AND suppress the
      //     summary path (the batch counter stays at 0 so the timer
      //     no-ops). Single source of truth: the session's
      //     `verboseIdleReps` flag read fresh on every rep so a future
      //     mid-session toggle would take effect immediately.
      if (live.set === undefined) {
        const idleRep = live.processIdleSample(sample);
        if (idleRep !== null) {
          // VW-856: a rep after a long pause must not arm into a session nobody ended.
          // The session leaves memory now; its end persists in the background.
          void endStaleLiveSession(state, slotId, new Date());
          noteLiveRep(state, slotId, new Date());
          // VW-164: with a session open, an idle rep means the lifter started
          // before `set.start` could land. Open the set here and adopt this
          // rep into it rather than reporting it as lost work. VW-181: reps
          // the set adopts retroactively leave the pending summary batch, so
          // the window never reports work that ended up inside the set.
          // VW-185: once their summary has been published, leaving the batch
          // is no longer possible and the correcting event carries the fix.
          const armed = autoArmSet(state, slotId);
          if (armed.armed) {
            reconcileIdleReclaim({
              reclaimed: armed.reclaimed,
              batch: idleRepBatch,
              channels: slotChannels,
              slotId,
              setId: armed.setId,
              idleRepCount: live.idleRepCount,
            });
            notifySlot(server, slotId, SET_URI, setUriForSlot);
            return;
          }
          const entry = live.recordIdleRep(idleRep, slotId);
          if (live.session?.verboseIdleReps === true) {
            slotChannels.publish(buildIdleRepPayload(entry, live.idleRepCount));
            live.markIdleRepsPublished();
          } else {
            if (idleRepBatch.count === 0) {
              idleRepBatch.sinceMs = Date.now();
            }
            idleRepBatch.count += 1;
          }
          // Durable capture, AFTER the live emission above so persistence can
          // never sit between a detected rep and the channel event it owes.
          persistIdleRep(state, slotId, client, live, idleRep);
        }
        return;
      }

      // VMCP-02.29 Phase 1: buffer the sample for the firmware-rep parity
      // scaffold. Bounded ring — oldest sample drops on overflow. Phase 2
      // will slice this between two `onPerRep` 'return' boundaries to
      // reconstruct per-phase metrics for firmware-anchored reps.
      pushSample(sample);

      const previousRepCount = live.snapshotSet()?.reps.length ?? 0;
      live.processSample(sample);
      const nextRepCount = live.snapshotSet()?.reps.length ?? 0;
      if (nextRepCount !== previousRepCount) {
        frameStep('notify', () => notifySlot(server, slotId, SET_URI, setUriForSlot));
        // Publish a `rep_finalized` channel event only when a rep has
        // actually closed. Per workout-analytics's `addSampleToSet`:
        //   - The first CONCENTRIC sample creates rep 1 in-progress
        //     (length 0 -> 1). Nothing has finalized yet, so do not
        //     publish.
        //   - Every subsequent ECCENTRIC -> CONCENTRIC transition
        //     appends a new in-progress rep AND leaves the previously-
        //     final rep untouched. That's the moment the prior rep is
        //     "done" — it sits at index `nextRepCount - 2` while the new
        //     in-progress rep is at `nextRepCount - 1`.
        //   - The terminal rep (rep N) never closes via a phase
        //     transition; `set.end` -> `completeSet` finalizes it, and
        //     `finalizeSet` in set-tools.ts now publishes rep N's own
        //     `rep_finalized` (VMCP-01.40) immediately before `set_ended`.
        // Net coverage: this bridge emits reps 1..N-1 (each fires when the
        // *next* rep begins — small lag the coaching surface should expect);
        // `finalizeSet` emits rep N once; `set_ended` follows.
        // VMCP-02.29 PR5: project onto the configured rep source before
        // reading the finalized rep. Default `'analytics'` returns the
        // snapshot unchanged, so the payload is byte-identical to pre-PR5;
        // `'firmware'` indexes the firmware-anchored enriched reps instead.
        const rawSet = live.snapshotSet();
        // `state.config?.repSource` tolerates the bridge's partial test
        // harnesses (which omit `config`); production state always carries it.
        // selectSetReps treats any non-`'firmware'` value — including this
        // undefined fallback — as the analytics default.
        const set =
          rawSet === undefined ? undefined : selectSetReps(rawSet, state.config?.repSource);
        if (set !== undefined && set.reps.length >= 2) {
          const finalizedIndex = set.reps.length - 2;
          const finalizedRep = set.reps[finalizedIndex];
          const device = live.snapshotDevice();
          // The summary + structured rep/set_context payload is built
          // by `buildRepFinalizedPayload` so the channel-content
          // contract lives in one place (see channel-payloads.ts). The
          // model can read the summary line for an at-a-glance update
          // or drill into the JSON body for per-phase peak/mean
          // velocities, ROM, peak force, and rep_count_so_far without a
          // follow-up `set.get`.
          const payload = buildRepFinalizedPayload(
            finalizedRep,
            finalizedIndex,
            set,
            device,
            set.reps.length,
          );
          slotChannels.publish(payload);
          // VMCP-01.59: echo the finalized rep onto the SSE stream as a lean,
          // fitness-units-only signal so the dashboard can update its live
          // per-rep readout without waiting for the next 2000 ms snapshot poll.
          if (liveSignals !== undefined) {
            frameStep('live_signal_rep', () =>
              liveSignals.rep({
                repIndex: finalizedIndex + 1,
                vCon: roundMps(getPhaseMeanVelocity(finalizedRep.concentric)),
                // WA 2.0.0: `getRepRangeOfMotion` already returns metres, because
                // `sample.position` is fed in as metres at the bridge above — no
                // post-hoc mm→m conversion needed any more. VW-160: velocity is
                // metres/second for the same reason, so these only round.
                rom: getRepRangeOfMotion(finalizedRep),
                peakVelocity: roundMps(finalizedRep.concentric.peakVelocity),
                peakForceSoFar: peakConcentricForceSoFar(set.reps, finalizedIndex),
              }),
            );
          }
          // Reset the idle watchdog — an active lifter must never trip
          // the abandonment alarm. Safe to call unconditionally; no-op
          // when the set has no idle_timeout_ms specs registered.
          const watch = set.watch;
          if (watch !== undefined) {
            frameStep('idle_watchdog', () => resetIdleWatchdog(state, set.setId, watch));
          }
          // Evaluate any registered trigger DSL specs against the
          // finalized rep. F14/F15 rewrite: triggers are advisory cues
          // only — they publish channel events so the model can voice-
          // coach the user, but they never force-close the set. The
          // canonical set close comes from the device's `onSetSummary`
          // disengage signal or the user's explicit `set.end` tool call.
          frameStep('setting_change', () =>
            markSettingChange(state, live, set.setId, finalizedRep.repNumber, device),
          );
          frameStep('cue', () => {
            if (state.config?.effortCue === 'on') {
              evaluateEffortCue(live, slotChannels, set, finalizedIndex, device);
            } else {
              evaluateRepTriggers(live, slotChannels, finalizedIndex, finalizedRep, device);
            }
          });
          frameStep('effort_gate', () => logEffortGateDisagreement(set, finalizedIndex, device));
        }
      }
    }),
  );

  pushUnsub(
    unsubs,
    listeners.onPerRep((payload: PerRepEvent) => {
      // Diagnostic capture: full device payload to debug ring for byte-level
      // analysis. The PerRepEvent fires twice per real rep (pull start +
      // return start, same repCount); both phases land in the debug buffer.
      debug.events.push({
        capturedAt: Date.now(),
        type: 'rep_boundary',
        payload: {
          phase: payload.phase,
          frameCounter: payload.frameCounter,
          setCounter: payload.setCounter,
          repCount: payload.repCount,
          targetWeightTenths: payload.targetWeightTenths,
          bridgeRepsSoFar: live.snapshotSet()?.reps.length ?? 0,
        },
      });

      // VMCP-02.29 parity scaffold. Record a firmware-anchored rep boundary
      // alongside the analytics-derived pipeline so `debug.compare_rep_streams`
      // can surface a count diff. Only act on 'return' events (eccentric start
      // = canonical end-of-concentric) and only when a set is armed — orphan
      // firmware boundaries with no active set fall through silently. De-dupe
      // by `(setCounter, repCount)`: the device fires 'return' once per real
      // rep but a duplicate or replay shouldn't inflate the parity count.
      //
      // PR2: enrich the rep with real VBT by slicing the per-slot sample
      // buffer between the prior boundary and this one (see the D3 correlation
      // note where `sampleRing` is declared) and replaying the slice through
      // workout-analytics. Still measurement-only: the firmware rep (now
      // carrying `enriched`) accrues in state + the debug ring; NO channel
      // event is published (that parallel live `rep_finalized` publish is why
      // #57 was reverted), and no consumer reads `enriched`.
      if (payload.phase !== 'return') return;
      const activeSet = live.snapshotSet();
      if (activeSet === undefined) return;
      // VW-1087: a late event from the unit's previous set must not count here.
      if (live.belongsToEarlierSet(payload.setCounter)) return;
      const key = `${payload.setCounter}:${payload.repCount}`;
      if (key === lastFirmwareKey) return;
      lastFirmwareKey = key;

      const boundaryTs = Date.now();
      const parsedStart = Date.parse(activeSet.startedAt);
      const setStartMs = Number.isFinite(parsedStart) ? parsedStart : 0;
      const enriched = sliceFrameBufferAndEnrich(
        sampleRing,
        Math.max(priorBoundaryTs, setStartMs),
        boundaryTs,
      );
      priorBoundaryTs = boundaryTs;

      const firmwareRep = {
        ts: boundaryTs,
        repNumber: payload.repCount,
        setCounter: payload.setCounter,
        frameCounter: payload.frameCounter,
        targetWeightTenths: payload.targetWeightTenths,
      };
      live.appendFirmwareRep({ ...firmwareRep, enriched });
      debug.events.push({
        capturedAt: firmwareRep.ts,
        type: 'firmware_rep',
        payload: {
          ...firmwareRep,
          firmwareRepsSoFar: live.snapshotSet()?.firmwareReps?.length ?? 0,
        },
      });
      // VW-1084: the unit's rep is the lifter's rep, so the rep target fires on it. The
      // effort cue keeps its own decision on the server's reps.
      if (state.config?.effortCue !== 'on') {
        guardStep('per_rep', slot, 'rep_target', () =>
          evaluateDeviceRepTarget(live, slotChannels, live.snapshotDevice()),
        );
      }
      guardStep('per_rep', slot, 'notify', () =>
        notifySlot(server, slotId, SET_URI, setUriForSlot),
      );
    }),
  );

  pushUnsub(
    unsubs,
    listeners.onSummary((payload: SummaryEvent) => {
      // End-of-set vendor frame. Capture on the active set so the
      // finalize path can read-and-clear it for the persisted payload
      // (the `set_ended*` payload's `device_summary` block — see
      // `finalizeSet` in set-tools.ts and `buildSetEndedPayload`'s
      // `deviceSummary` parameter). No channel publish here — the
      // summary rides out on the `set_ended` event via
      // `consumeLatestSummary` to avoid a race between two events for
      // the same set.
      debug.events.push({
        capturedAt: Date.now(),
        type: 'summary',
        payload: {
          schemaVersion: payload.schemaVersion,
          setCounter: payload.setCounter,
          repCount: payload.repCount,
          rawHex: Buffer.from(payload.raw).toString('hex'),
          rawLength: payload.raw.length,
        },
      });
      live.applySummary(payload);
    }),
  );

  pushUnsub(
    unsubs,
    listeners.onSetSummary((payload: SetSummaryEvent) => {
      // Vendor set-summary report — emitted by the device per-set
      // in WT/RB/Damper after all reps complete (renamed from `preSummary`
      // in SDK 0.9.0; the legacy "fires ~3s before final rep" docstring was
      // a misnomer). This is the canonical per-set close signal: it reconciles the
      // firmware rep pipeline and routes the close through `finalizeSet`, which
      // emits the single `set_ended` channel event (`closed_by='device'`).
      // Ghost setSummary after `set.end` already closed the set: silent
      // drop (the explicit tool finalize already cleared `live.set`).
      setSummaryStep('debug_capture', () =>
        debug.events.push({
          capturedAt: Date.now(),
          type: 'pre_summary',
          payload: {
            schemaVersion: payload.schemaVersion,
            targetWeightTenths: payload.targetWeightTenths,
            repCount: payload.repCount,
            totalPullMovingTimeMs: payload.totalPullMovingTimeMs,
            rawHex: Buffer.from(payload.raw).toString('hex'),
            rawLength: payload.raw.length,
          },
        }),
      );
      // VW-1001: the device closed its own set and released on its own.
      clearMotorRelease(slot, 'the device closed its set');
      const set = live.snapshotSet();
      if (set === undefined) {
        return;
      }
      // Capture the typed payload onto the active set + close immediately.
      // `onSetSummary` is the canonical per-set close marker in WT/RB/Damper —
      // it fires after all reps complete with the final rep count, not
      // before. `finalizeSet` reads `consumeLatestSetSummary()` and threads
      // the device's repCount/totalPullMovingTimeMs/targetWeightTenths into the
      // persisted `set_ended` event payload (with `meta.closed_by='device'`).
      //
      // Modes that don't emit a per-set close (rowing, iso, custom-curves)
      // fall through to the inactivity watchdog defined below
      // (`SET_INACTIVITY_TIMEOUT_MS`).
      setSummaryStep('apply_summary', () => live.applySetSummary(payload));
      // VMCP-02.29 PR4: finalize the parallel firmware-rep pipeline BEFORE
      // `finalizeSet` discards the set. The last rep never fires its own
      // `onPerRep` 'return' boundary (the device disengages after the final
      // concentric), so slice the trailing sample window and append it as the
      // terminal FirmwareRep plus record the device's authoritative repCount.
      // This also records the reconciled `firmwareTotalRepCount` on the set,
      // which `finalizeSet` reads into the `set_ended` payload's
      // `device_rep_count`.
      //
      // VMCP-02.73: the redundant `set_pre_summary` channel event was removed.
      // It derived from THIS same frame in the same tick as `set_ended`,
      // carried no unique data, and was a second reconciliation surface. No
      // consumer read it by name. `set_ended` (emitted by `finalizeSet` below)
      // is now the single per-set close event.
      setSummaryStep('firmware_reps', () =>
        finalizeFirmwareRepsOnClose(live, set, sampleRing, priorBoundaryTs, payload),
      );
      // VW-1084: a last rep the unit counted only in its set total still reaches the target.
      if (state.config?.effortCue !== 'on') {
        setSummaryStep('rep_target', () =>
          evaluateDeviceRepTarget(live, slotChannels, live.snapshotDevice()),
        );
      }
      // Poke the set resource so polling clients refresh on the device close
      // (independent of the channel event; `finalizeSet` does not notify).
      setSummaryStep('notify', () => notifySlot(server, slotId, SET_URI, setUriForSlot));
      void finalizeSet(state, slotId, { cause: 'device_signal', disengageMotor: false }).catch(
        (err) => {
          log.warn('event-bridge: set_ended_by_device finalize failed', err);
        },
      );
    }),
  );

  pushUnsub(
    unsubs,
    listeners.onInProgress((payload: InProgressEvent) => {
      // Device emits this continuously during workout mode (~1 Hz
      // heartbeat). The bridge no longer treats `onInProgress` as a
      // close signal — that heuristic (`SET_START_GRACE_MS = 500ms`)
      // terminated fast-tempo WT sets prematurely under noble (sets
      // ended at 1–3s capturing 0–2 of 8–12 actual reps). Per-set
      // close in WT/RB/Damper now flows through `onSetSummary`;
      // modes without a per-set close marker fall through to the
      // inactivity watchdog.
      //
      // Bug 24 — Isometric auto-telemetry stream policy (D1):
      // When the user sets Isometric mode without first calling
      // `session.start`, the device starts a 500ms-cadence keep-alive
      // burst (A4 confirms cadence). Without a
      // gate, every burst frame would push a `set_boundary` debug event
      // tagged `hadActiveSet: false` — orphan events that pollute the
      // diagnostic surface and could confuse downstream consumers. The
      // policy: when there is no active SESSION at all, treat the
      // inProgress firehose as silent — drop without logging. We still
      // log when a session is active but no set is, because that case
      // surfaces the explicit set.end race-condition guard.
      const activeSession = live.snapshotSession();
      if (activeSession === undefined) {
        return;
      }
      // Apply the payload to live state so `set.live_metrics` reflects
      // the freshest heartbeat (per-rep means, not live readings).
      const activeSet = live.snapshotSet();
      if (activeSet !== undefined) {
        live.applyInProgress(payload, Date.now());
        // Activity bump for the inactivity watchdog. Reset on every
        // tick during an active set so the 90s timer effectively
        // measures gap-since-last-frame, not gap-since-set-start.
        live.markActivity(Date.now());
      }
      debug.events.push({
        capturedAt: Date.now(),
        type: 'set_boundary',
        payload: {
          hadActiveSet: activeSet !== undefined,
          meanPullForceTenths: payload.meanPullForceTenths,
          meanReturnForceTenths: payload.meanReturnForceTenths,
          meanReturnSpeedMmPerSec: payload.meanReturnSpeedMmPerSec,
          pullVolumeRawTenths: payload.pullVolumeRawTenths,
          rawHex: Buffer.from(payload.raw).toString('hex'),
          rawLength: payload.raw.length,
        },
      });
    }),
  );

  // Inactivity watchdog: per-slot polling timer that finalizes the active
  // set as `partial` / `inactivity_timeout` if no SDK activity has landed
  // for `SET_INACTIVITY_TIMEOUT_MS`. Activity = onInProgress, onSetSummary,
  // or any WA rep boundary (each bumps `live.markActivity`). Fires on
  // every tick of `SET_INACTIVITY_POLL_MS`; the test layer can replace
  // `setInterval` via dependency injection if a deterministic clock is
  // needed. Cleanup goes through the slot's `unsubs` list.
  const inactivityTimer = setInterval(() => {
    const set = live.snapshotSet();
    if (set === undefined || set.lastActivityAt === undefined) {
      return;
    }
    if (Date.now() - set.lastActivityAt < inactivityThresholdFor(set)) {
      return;
    }
    void finalizeSet(state, slotId, {
      cause: 'tool',
      disengageMotor: true,
      releaseWhenStill: true,
      partialReason: 'inactivity_timeout',
    }).catch((err) => {
      log.warn('event-bridge: inactivity-timeout finalize failed', err);
    });
  }, SET_INACTIVITY_POLL_MS);
  unsubs.push(() => clearInterval(inactivityTimer));

  // Idle-rep summary timer (VMCP-02.11). Fires every
  // IDLE_REP_SUMMARY_WINDOW_MS; emits a single `idle_rep_summary` channel
  // event when `idleRepBatch.count > 0`, then resets the counter. Empty
  // windows are intentionally silent (no zero-count summaries) so a long
  // rest produces one summary per active 5s segment, not a steady stream
  // of empties. The verbose path never increments `count` so this timer
  // stays a quiet no-op when `verboseIdleReps` is on.
  const idleRepSummaryTimer = setInterval(() => {
    if (idleRepBatch.count === 0) {
      return;
    }
    const now = Date.now();
    const payload = buildIdleRepSummaryPayload({
      slot: slotId,
      count: idleRepBatch.count,
      idleRepCount: live.idleRepCount,
      sinceMs: idleRepBatch.sinceMs,
      untilMs: now,
      windowMs: IDLE_REP_SUMMARY_WINDOW_MS,
    });
    slotChannels.publish(payload);
    // VW-185: the ledger entries this summary counted are now on the wire, so
    // a later auto-arm reclaim has to correct them rather than un-count them.
    live.markIdleRepsPublished();
    idleRepBatch.count = 0;
    idleRepBatch.sinceMs = 0;
  }, IDLE_REP_SUMMARY_WINDOW_MS);
  unsubs.push(() => clearInterval(idleRepSummaryTimer));

  // Guided-load (Phase 1g, SDK 0.6.3+, @experimental). Fires whenever the
  // SDK's polling loop decodes a fresh guided-load status read. The bridge's
  // contract here is exclusively about session/set CONTEXT — when the
  // device transitions into the direct-load state machine ('armed' /
  // 'countdown' / 'engaging' / 'active'), any rep_boundary or set_boundary
  // frames that follow MUST land on a real LiveState session+set so they
  // are not orphaned (Bugs 28 + 29 from the on-device 2026-05-06T21-38-19
  // session). If no session exists we mint one tagged "Guided Load
  // (auto)"; if no set exists inside that session we mint one too.
  // `onGuidedLoadState` is a pre-0.6.3 no-op when the SDK doesn't expose
  // it, so the optional-chain guards against older builds.
  if (typeof client.onGuidedLoadState === 'function') {
    pushUnsub(
      unsubs,
      listeners.onGuidedLoadState((gls: GuidedLoadState) => {
        sampleLoad();
        debug.events.push({
          capturedAt: Date.now(),
          type: 'guided_load_state',
          payload: {
            phase: gls.phase,
            countdownRemainingMs: gls.countdownRemainingMs,
            fitnessModeRaw: gls.fitnessModeRaw,
          },
        });
        // Auto-create a session+set on the "device is in the direct-load
        // state machine" phases — `idle`/`exited`/`timeout` carry no
        // attribution requirement. We do not auto-tear-down on
        // `exited`/`timeout`: the explicit `session.end`/`set.end` tools
        // remain authoritative for ending the auto-created bookkeeping,
        // which keeps the bridge's tear-down policy uniform across
        // explicit and auto-created sessions. Runs before the channel
        // publish so the `armed` event already carries the new set_id.
        if (
          gls.phase === 'armed' ||
          gls.phase === 'countdown' ||
          gls.phase === 'engaging' ||
          gls.phase === 'active'
        ) {
          ensureGuidedLoadSessionAndSet(state, slot, slotId);
        }

        // VMCP-02.03: promote the phase machine to a first-class channel
        // event, published once per phase transition. `idle` is the baseline
        // resting state and carries no coaching signal, so it is not
        // published; every other phase (including the terminal `exited` /
        // `timeout`) emits so agents can branch on `outcome` in real time.
        // VW-998: the SDK stops reading guided-load status when its window
        // closes, so a unit that engages afterwards is invisible. Hold the
        // load state at `unknown` until the device reports a release.
        if (gls.phase === 'timeout' && lastGuidedLoadPhase !== 'timeout') {
          markGuidedLoadTimeout(slot);
        }
        if (gls.phase !== 'idle' && gls.phase !== lastGuidedLoadPhase) {
          const guidedSession = slot.live.snapshotSession();
          const guidedSet = slot.live.snapshotSet();
          slotChannels.publish(
            buildGuidedLoadStatePayload({
              phase: gls.phase,
              countdownRemainingMs: gls.countdownRemainingMs,
              requestedTargetLbs: slot.pendingGuidedLoadTargetLbs,
              setId: guidedSet?.setId,
              sessionId: guidedSession?.sessionId ?? guidedSet?.sessionId,
              motorState: slot.client.motorState,
            }),
          );
        }
        // VMCP-02.62: a guided-load that fails to engage transitions to
        // `timeout` (the silent ceremony-skip / poll-window expiry). Without
        // this, the session+set auto-created on `armed` sit ACTIVE until the
        // inactivity watchdog reaps them ~30-90s later, surfacing a phantom
        // 0-rep set. Reap the auto-created scaffold immediately on the failure
        // transition. `requireAutoCreated` guards against tearing down a
        // legitimately-active explicit set that was open when the flow timed
        // out. Gated on the phase CHANGE so the SDK's repeated terminal
        // emissions don't re-fire the reap. Fire-and-forget: the callback is
        // sync, and the `timeout` channel event above already carries the
        // failed set's id before the async close lands.
        if (gls.phase === 'timeout' && lastGuidedLoadPhase !== 'timeout') {
          void reapGuidedLoadScaffold(state, slotId, { requireAutoCreated: true }).catch((err) => {
            log.warn('event-bridge: guided-load timeout reap failed', err);
          });
        }
        lastGuidedLoadPhase = gls.phase;

        // VMCP-02.03: clear the requested-target stash on the terminal phases
        // so a stale target can't leak into a later guided-load flow on this
        // slot. (The exercise/inactivity stashes are single-shot-cleared on
        // consume; this one is read on every transition, so it clears here.)
        if (gls.phase === 'exited' || gls.phase === 'timeout') {
          delete slot.pendingGuidedLoadTargetLbs;
        }
      }),
    );
  }

  pushUnsub(
    unsubs,
    listeners.onSettingsUpdate((settings: SdkSettingsUpdate) => {
      sampleLoad();
      debug.events.push({
        capturedAt: Date.now(),
        type: 'settings_update',
        payload: {
          weight: settings.weight ?? settings.baseWeight ?? null,
          mode: settings.mode ?? settings.trainingMode ?? null,
          battery: settings.battery ?? null,
          damperLevel: settings.damperLevel ?? null,
          __all: Object.fromEntries(
            Object.entries(settings as Record<string, unknown>).filter(([, v]) => v !== undefined),
          ),
        },
      });
      const wasStale = live.isStale();
      live.applySettings(settingsToSnapshot(settings));
      notifySlot(server, slotId, DEVICE_URI, deviceUriForSlot);

      // Phase 0.5.1 soft-reset: the first device push after a reconnect
      // clears the staleness flag and emits a `connection_changed` event
      // with the freshly-confirmed device snapshot. Distinguishes "we have
      // a live cable" from "we cached pre-disconnect state".
      if (wasStale) {
        live.clearStaleness();
        const refreshedDevice = live.snapshotDevice();
        const payload = buildConnectionChangedPayload('connected', refreshedDevice, null);
        slotChannels.publish(payload);
      }

      // Feed the mode-revert guard. The guard ignores updates that don't
      // carry a trainingMode field; this call is safe to invoke
      // unconditionally regardless of which fields the echo actually
      // surfaced. `mode` and `trainingMode` are aliases at the wire layer
      // (different SDK versions used different field names); we collapse
      // them here for the guard.
      const incomingMode = settings.mode ?? settings.trainingMode;
      slot.modeRevertGuard.onSettingsUpdate(incomingMode);

      // Synthesize `settings_update` channel events when the settings-update
      // echo carries a new value for any of the user-set fields the
      // bridge surfaces. The `__all` block in the payload snapshots every
      // monitored field at emission time so consumers don't have to merge
      // against a prior settings_update.
      //
      // VMCP-02.40: chain + base-weight transitions publish from this
      // handler (not from `synthStateDumpTransitions`), so the channel
      // event reflects the user-set value as soon as the echo
      // lands. The state-dump's `chainTargetForceTenths` /
      // `weightLbsTenths` were the prior source but are firmware-internal
      // lazy values; sourcing here removes the false-positive class.
      const incomingWeight = settings.weight ?? settings.baseWeight;
      if (settings.damperLevel !== undefined && settings.damperLevel !== lastDamperLevel) {
        lastDamperLevel = settings.damperLevel;
        publishSettingsEchoUpdate('damperLevel', settings.damperLevel, live, slotChannels);
      }
      if (typeof settings.chains === 'number' && settings.chains !== lastChainSettingLbs) {
        lastChainSettingLbs = settings.chains;
        publishSettingsEchoUpdate('chainSettingLbs', settings.chains, live, slotChannels);
      }
      if (typeof incomingWeight === 'number' && incomingWeight !== lastBaseWeight) {
        lastBaseWeight = incomingWeight;
        publishSettingsEchoUpdate('weightLbs', incomingWeight, live, slotChannels);
        refreshPreFirstRepSnapshot(state, live);
      }

      // F2/F3 coercion correlation: walk every field the SDK surfaced and
      // ask the slot's CoercionWatch whether it matches a recently-fired
      // setter at a coerced value. VMCP-02.40 routes chain + weight
      // coercion-watch through this settings-update echo path (the only
      // report that reliably reflects the post-write user-set value); only
      // ecc and assistMode remain observed in `onStateDump` below.
      observeSettingsUpdateCoercions(
        settings,
        slot.coercionWatch,
        live,
        slotChannels,
        slotId,
        slot.client.guidedLoadState?.phase,
      );
    }),
  );

  // State dump — exposes assist mode, active training mode, weight,
  // effective chain target force, and eccentric overload. SDK 0.7.0+ routes
  // this through `onStateDump`. `onStateDump` is absent on older builds; the
  // optional-chain guard keeps backward compatibility with any pre-0.7.0
  // test fixtures.
  //
  // Mode-switch bursts emit ~4 state dumps in ~130ms; two carry the new
  // mode value, two are transitional (Idle) dumps with assistMode flicker.
  // Suppress the transitional dumps entirely (no LiveState mutation, no
  // channel events, no resource notify) so consumers never see the assistMode
  // oscillation.
  if (typeof client.onStateDump === 'function') {
    pushUnsub(
      unsubs,
      listeners.onStateDump((dump: SdkStateDump) => {
        debug.events.push({
          capturedAt: Date.now(),
          type: 'state_dump',
          payload: {
            assistMode: dump.assistMode,
            trainingMode: dump.trainingMode,
            weightLbsTenths: dump.weightLbsTenths,
            chainTargetForceTenths: dump.chainTargetForceTenths,
            eccentricPercentTenths: dump.eccentricPercentTenths,
          },
        });

        // Drop transitional / mid-mode-switch burst frames before any
        // observable side effect. The next ~130ms will carry the stable
        // post-switch frame; suppressing here keeps `device.get_state`
        // and the `voltra://device/current` resource showing the last
        // stable state instead of momentarily flipping to zeroes.
        if (dump.trainingMode === TrainingMode.Idle) {
          return;
        }

        live.applyStateDump({
          assistMode: dump.assistMode,
          trainingModeRaw: dump.trainingMode,
          weightLbsTenths: dump.weightLbsTenths,
          chainTargetForceTenths: dump.chainTargetForceTenths,
          eccentricPercentTenths: dump.eccentricPercentTenths,
        });
        notifySlot(server, slotId, DEVICE_URI, deviceUriForSlot);

        synthStateDumpTransitions(
          dump,
          {
            lastAssistMode,
            lastTrainingModeRaw,
            lastEccentricPercentTenths,
          },
          lastDamperLevel,
          live,
          slotChannels,
        );
        lastAssistMode = dump.assistMode;
        lastTrainingModeRaw = dump.trainingMode;
        lastEccentricPercentTenths = dump.eccentricPercentTenths;

        // F2/F3 coercion correlation for state-dump fields. Run after
        // applyStateDump so the device snapshot embedded in the published
        // payload reflects post-frame state.
        observeStateDumpCoercions(dump, slot.coercionWatch, live, slotChannels, slotId);
      }),
    );
  }

  pushUnsub(
    unsubs,
    listeners.onConnectionStateChange((connState) => {
      debug.events.push({
        capturedAt: Date.now(),
        type: 'connection_state_change',
        payload: { state: connState },
      });
      // Snapshot the active set BEFORE any cascade so a
      // disconnect-mid-set payload still carries the set context.
      // `markDisconnected` does not currently clear the set in
      // LiveState, but taking the snapshot up front future-proofs
      // against that ordering changing.
      const activeSetBefore = live.snapshotSet();
      // Capture the device id alongside `connected: true` so the resource
      // and `device.get_state` can surface which device was last bound to
      // this slot even after `resetPrimarySlot` swaps in a fresh client and
      // wipes `client.connectedDeviceId`. On 'disconnected' we leave the
      // last-known id in place — the snapshot is explicitly stale.
      const settingsDelta: Partial<DeviceSnapshot> = {
        connected: connState === 'connected',
      };
      if (connState === 'connected' && typeof client.connectedDeviceId === 'string') {
        settingsDelta.deviceId = client.connectedDeviceId;
      }
      live.applySettings(settingsDelta);
      live.setAwaitingAcceptance(connState === 'awaitingAcceptance');
      notifySlot(server, slotId, DEVICE_URI, deviceUriForSlot);
      if (connState === 'disconnected') {
        // VW-1012: read before the release record is cleared below.
        noteSlotDisconnect(slot, mayHoldLoadWhileLinked || mayBeLoadedBySlot(slot));
        // A bridge wired mid-flow (slot.swap) may have seen no phase yet; the client still has it.
        const phaseAtDrop = lastGuidedLoadPhase ?? client.guidedLoadState?.phase;
        if (isGuidedLoadPreEngaged(phaseAtDrop) || isGuidedLoadTriggerInFlight(client)) {
          markGuidedLoadCutOff(slot);
        }
        mayHoldLoadWhileLinked = false;
        cancelSetStart(slot);
        live.markDisconnected(new Date().toISOString());
        notifySlot(server, slotId, SESSION_URI, sessionUriForSlot);
        notifySlot(server, slotId, SET_URI, setUriForSlot);
        // VMCP-02.08: kill any in-flight rest_status timer for this slot —
        // the trainer is no longer in a rest period if the device is gone.
        // Idempotent no-op when no rest was active.
        state.restTimers.cancel(slotId, 'disconnect');
        clearMotorRelease(slot, 'the device disconnected');
      }
      // Build the channel payload AFTER the LiveState mutations so the
      // device snapshot reflects post-transition state (notably the
      // `disconnectedAt` timestamp set by `markDisconnected`). The
      // active-set snapshot, on the other hand, is the pre-cascade copy.
      const activeSetForPayload: ActiveSetAtDisconnect | null =
        connState === 'disconnected' && activeSetBefore !== undefined
          ? {
              set_id: activeSetBefore.setId,
              rep_count_so_far: activeSetBefore.reps.length,
              weight_lbs: live.snapshotDevice().weightLbs ?? null,
              training_mode: live.snapshotDevice().trainingMode ?? null,
            }
          : null;
      const payload = buildConnectionChangedPayload(
        connState,
        live.snapshotDevice(),
        activeSetForPayload,
      );
      // VMCP-02.32: stash a one-shot advisory for the tool-return path so the
      // agent still learns of a drop that lands while push channels are off —
      // drained onto the next device.get_state / bilateral.cascade. Advisory
      // only; the bridge never force-stops the set here.
      if (connState === 'disconnected') {
        live.recordPendingDisconnectNotice(
          buildPendingDisconnectNotice(live.snapshotDevice(), activeSetForPayload),
        );
      }
      slotChannels.publish(payload);
    }),
  );

  // SDK 0.7.1+ replays the cached settings cascade through `onSettingsUpdate`
  // at listener-attach time, so the bridge does not need an explicit
  // `client.settings` read here — every fresh wire-up receives the last-
  // known cascade through the standard event path.

  return () => {
    for (const u of unsubs) {
      u();
    }
  };
}

/**
 * Capture an SDK `on*` return value as an unsubscribe entry. The SDK
 * documents its `on*` listeners as returning a `() => void` unsubscribe
 * handle, but the runtime / mock shape varies — some fakes return
 * `undefined`, and a few older paths return a plain `void`. We narrow at
 * the push site rather than scattering the guard across each subscription.
 */
function pushUnsub(unsubs: Array<() => void>, handle: unknown): void {
  if (typeof handle === 'function') {
    unsubs.push(handle as () => void);
  }
}

function notify(server: McpServer | undefined, uri: string): void {
  // Fire-and-forget: the notification is a best-effort poll hint per R14.
  // `server` is optional to keep test wirings (which build a partial
  // ServerState) from having to construct an McpServer just to observe
  // channel publishes — a missing server skips the resource hint.
  if (server === undefined) return;
  void server.server.sendResourceUpdated({ uri });
}

/**
 * Fire a resource-updated hint for the slot's templated URI AND, when
 * `slotId === 'primary'`, also for the legacy static URI alias. This lets
 * pre-Phase-0.5.2 callers that subscribed to `voltra://device/current`
 * keep receiving pushes while bilateral consumers of
 * `voltra://device/{slot}/current` get a per-slot push.
 */
function notifySlot(
  server: McpServer | undefined,
  slotId: string,
  legacyUri: string,
  buildSlotUri: (slotId: string) => string,
): void {
  notify(server, buildSlotUri(slotId));
  if (slotId === 'primary') {
    notify(server, legacyUri);
  }
}

/**
 * Evaluate the active set's `watch.notifyOn` config against the just-
 * finalized rep. Publishes one channel event per matching spec (deduped
 * via the active set's `firedTriggers` ledger). Does NOT finalize the set.
 *
 * F14/F15 rewrite: in the prior design, `stopOn` specs auto-finalized the
 * set when matched. Hardware capture 2026-05-11 showed this racing with
 * user motion — a `rep_count_reached: 5` trigger fired after rep 5,
 * wrote `Workout.STOP` mid-rep-6, and ripped the cable mid-eccentric.
 * The user dropped the auto-stop semantics entirely; triggers are now
 * advisory cues. The model voice-coaches the user to "rack it — that's
 * your 5", the user finishes their cycle naturally, and the device's
 * `onSetSummary` disengage signal becomes the canonical set close.
 *
 * Synchronous trigger types only: `rep_count_reached` and
 * `velocity_loss_exceeded`. Inactivity timeout is handled via the
 * watchdog wired in `set-tools.ts:startSet` — that's still a force-close
 * because abandonment frees server resources.
 */
function evaluateRepTriggers(
  live: LiveState,
  channels: ChannelPublisher,
  finalizedIndex: number,
  finalizedRep: Rep,
  device: DeviceSnapshot,
): void {
  const set = live.snapshotSet();
  if (set === undefined || set.watch === undefined) {
    return;
  }
  const actualReps = finalizedIndex + 1;
  // Baseline = highest peak concentric velocity across the ELIGIBLE finalized
  // reps up to and INCLUDING the just-finalized rep. This intentionally folds
  // the new rep into the baseline candidate set: when it's the new max,
  // baseline equals current and loss = 0% so nothing fires. That's the
  // desired behavior — a stronger rep should not trigger a loss event for
  // any prior threshold.
  //
  // VW-168: the eligibility filter is what keeps a rope-positioning pull from
  // becoming the baseline and firing every threshold on rep 2.
  //
  // VW-268: on a set whose eccentric is loaded above the concentric, the window
  // also drops the opening reps — they are slowed by the overloaded eccentric,
  // not by fatigue.
  const finalizedReps = set.reps.slice(0, finalizedIndex + 1);
  const window = velocityLossWindow(finalizedReps, device);
  const { velocity: baseline, repNumber: baselineRepNumber } = velocityLossBaseline(window.reps);
  const current = finalizedRep.concentric.peakVelocity;

  for (const spec of set.watch.notifyOn) {
    const key = triggerDedupeKey(spec);

    if (spec.type === 'rep_count_reached') {
      // VW-1084: a set that counts on the unit fires its target from the unit's rep events.
      if (live.countsDeviceReps()) continue;
      // VW-1088: a fallback starts several reps in, so a target already passed fires late.
      const reached = live.deviceRepsOverdue()
        ? actualReps >= spec.value
        : actualReps === spec.value;
      if (!reached) continue;
      if (!live.tryFireTrigger(key)) continue;
      const payload = buildSetTargetReachedPayload(set, device, spec.value, actualReps, 'server');
      channels.publish(payload);
      continue;
    }

    if (spec.type === 'velocity_loss_exceeded') {
      // VMCP-02.63: on a ballistic pull the loss figure is not a fatigue signal,
      // so the trigger is not evaluated at all unless the caller opted back in.
      // The set announced this once at set start; firing nothing here is the
      // whole behaviour change, and no threshold moved to get it.
      if (velocityLossWatchSuppressed(set)) continue;
      // baseline must be a real positive velocity for loss% to be defined.
      // VW-268: this is also what keeps a lead-in rep out of the COMPARISON —
      // while the set is still inside the excluded reps its window is empty, so
      // the baseline is zero and nothing can fire.
      // current >= baseline ⇒ loss <= 0 ⇒ no fire (covers the just-set-a-
      // new-max case explicitly).
      if (baseline <= 0 || current >= baseline) continue;
      const lossPct = (100 * (baseline - current)) / baseline;
      if (lossPct < spec.pct) continue;
      if (!live.tryFireTrigger(key)) continue;
      const payload = buildVelocityLossExceededPayload(
        set,
        device,
        spec,
        lossPct,
        baseline,
        current,
        baselineRepNumber,
        actualReps,
        window.exclusion,
      );
      channels.publish(payload);
      continue;
    }
  }
}

/**
 * Fire `rep_count_reached` on the unit's own rep count (VW-1084). Called on each rep the
 * unit reports, so a target of N fires on the unit's rep N, including the last rep of a
 * set of exactly N. A skipped rep number that jumps past N still fires, once: the dedupe
 * ledger is shared with the server-count path, which stands down for such a set. A target
 * that path fired during a fallback (VW-1088) is in the ledger too, so it stays fired.
 */
function evaluateDeviceRepTarget(
  live: LiveState,
  channels: ChannelPublisher,
  device: DeviceSnapshot,
): void {
  const set = live.snapshotSet();
  const count = set === undefined ? undefined : deviceRepCount(set);
  if (set === undefined || set.watch === undefined || count === undefined) return;
  for (const spec of set.watch.notifyOn) {
    if (spec.type !== 'rep_count_reached' || count < spec.value) continue;
    if (!live.tryFireTrigger(triggerDedupeKey(spec))) continue;
    channels.publish(buildSetTargetReachedPayload(set, device, spec.value, count, 'device'));
  }
}

/**
 * VMCP-02.29 PR2: build a real VBT {@link Rep} for a firmware-anchored rep by
 * replaying the buffered sample slice through a fresh workout-analytics set.
 * Samples whose `capturedAt` falls in the half-open window
 * `(startBoundary, endBoundary]` are fed to `addSampleToSet`; `completeSet`
 * then trims the trailing IDLE exactly as the live pipeline does. Returns the
 * first (and, for a single-rep slice, only) completed rep, or an empty rep
 * when the slice held no samples (boundary fired before any frame buffered).
 * Pure + measurement-only — reads the ring, mutates nothing.
 */
function sliceFrameBufferAndEnrich(
  buffer: readonly BufferedSample[],
  startBoundary: number,
  endBoundary: number,
): Rep {
  // VMCP-02.55 (Phase 2): the slice IS one firmware-asserted rep, so assert the
  // boundary structurally via workout-analytics 1.4.0's `repBoundary` option
  // (PR #15) instead of re-deriving it from the phase stream. The first in-window
  // sample opens the rep (`repBoundary: true`); every later sample is pinned into
  // it (`repBoundary: false`), suppressing the internal eccentric→concentric
  // detector. Without this, a spurious phase flicker inside the window produces a
  // second rep that `completeSet(...).reps[0]` silently discards.
  let waSet = createSet();
  let isFirstInWindow = true;
  for (const { sample, capturedAt } of buffer) {
    if (capturedAt > startBoundary && capturedAt <= endBoundary) {
      waSet = addSampleToSet(waSet, sample, { repBoundary: isFirstInWindow });
      isFirstInWindow = false;
    }
  }
  return completeSet(waSet).reps[0] ?? createRep(0);
}

/**
 * VMCP-02.29 PR4: build the terminal firmware rep's enriched slice on the
 * device's set-close frame and hand it to `finalizeFirmwareReps` along with the
 * device's authoritative `repCount`. The last rep has no `onPerRep` 'return' of
 * its own, so its enriched slice runs from the last boundary (`priorBoundaryTs`,
 * floored at set start) to the buffer tip. The `SetSummaryEvent` carries no
 * set/frame counter, so both are recorded as 0 (traceability-only fields).
 *
 * VMCP-02.75 (firmware-canonical): `finalizeFirmwareReps` takes `repCount`
 * verbatim as the rep total and materializes this terminal slice ONLY when the
 * device counted a rep the captured boundaries don't cover — never as an
 * unconditional append that would re-inflate the count.
 */
function finalizeFirmwareRepsOnClose(
  live: LiveState,
  activeSet: ActiveSet,
  sampleRing: readonly BufferedSample[],
  priorBoundaryTs: number,
  payload: SetSummaryEvent,
): void {
  const boundaryTs = Date.now();
  const parsedStart = Date.parse(activeSet.startedAt);
  const setStartMs = Number.isFinite(parsedStart) ? parsedStart : 0;
  const enriched = sliceFrameBufferAndEnrich(
    sampleRing,
    Math.max(priorBoundaryTs, setStartMs),
    boundaryTs,
  );
  const finalRep: FirmwareRep = {
    ts: boundaryTs,
    repNumber: payload.repCount,
    setCounter: 0,
    frameCounter: 0,
    targetWeightTenths: payload.targetWeightTenths,
    enriched,
  };
  live.finalizeFirmwareReps(finalRep, payload.repCount);
}

/**
 * Map an SDK settings-update payload onto the `DeviceSnapshot` shape used by
 * `LiveState`. Coerces `battery: null → undefined` per critic FIX #6 (the
 * JSON output schema for `DeviceSnapshot` forbids null). The `weight` /
 * `baseWeight` and `mode` / `trainingMode` aliases reflect the dual naming
 * across `VoltraDeviceSettings` (high-level) and the protocol-layer
 * `DeviceSettings` notification payload.
 */
/**
 * Ensure a session and a set are open in `LiveState` for the supplied slot
 * so subsequent rep_boundary / set_boundary frames during a guided-load
 * flow have a real attribution target. Closes Bugs 28 + 29 (orphan rep
 * boundaries during direct-load) by giving the bridge an autonomous
 * session/set bootstrap path it can drive from the Phase 1g state machine.
 *
 * Persists a `StoredSession` row asynchronously (fire-and-forget) so the
 * sync mutator order — `live.startSession` → `live.startSet` — is not
 * gated on disk I/O. SQLite errors are logged but otherwise non-fatal:
 * the LiveState mutation already succeeded and the bridge's downstream
 * consumers (channels + resources) can keep running.
 *
 * Idempotent: a no-op when a session AND set are already active. When a
 * session is active but no set is, only the set is created (caller
 * already started a session via `session.start`). Mirrors the same
 * randomUUID + `state.setStartDeviceSnapshots` plumbing that the explicit
 * `set.start` tool uses so the finalize path's snapshot lookup behaves
 * identically.
 */
function ensureGuidedLoadSessionAndSet(state: ServerState, slot: SlotState, slotId: string): void {
  if (slot.live.session === undefined) {
    const sessionId = randomUUID();
    const startedAt = new Date().toISOString();
    // VMCP-02.13: inherit the exercise identity the `start_guided_load` tool
    // stashed (single-shot), so the auto-session is filterable by exercise.
    // Fall back to the generic label when the caller supplied no name.
    const exerciseName = slot.pendingGuidedLoadExerciseName ?? 'Guided Load (auto)';
    const exerciseId = slot.pendingGuidedLoadExerciseId;
    delete slot.pendingGuidedLoadExerciseName;
    delete slot.pendingGuidedLoadExerciseId;
    slot.live.startSession({
      sessionId,
      startedAt,
      setIds: [],
      status: 'active',
      exerciseName,
      ...(exerciseId !== undefined ? { exerciseId } : {}),
      autoCreatedBy: 'guided_load',
    });
    // Persist the row so a downstream `metrics.compute` / `session.list`
    // can find it. Errors are logged; the in-memory session is the
    // source of truth for live attribution.
    void state.store
      .putSession({
        id: sessionId,
        startedAt,
        exerciseName,
        ...(exerciseId !== undefined ? { exerciseId } : {}),
        // VW-489: the lifter really pulled, so this is training, not a bench
        // test — unless the device that produced the reps was synthetic.
        kind: state.config?.adapter === 'mock' ? 'test' : 'training',
      })
      .catch((err) => {
        log.warn('event-bridge: guided-load auto session persist failed', err);
      });
  }

  if (slot.live.set === undefined) {
    const session = slot.live.snapshotSession();
    if (session === undefined) return; // belt-and-braces; startSession just ran
    const setId = randomUUID();
    const startedAt = new Date().toISOString();
    // VW-168a: set-level intent the `start_guided_load` caller supplied. The
    // set is minted here, before any `set.start` could attach a warm-up flag
    // or a watch, so the tool's options ride through the same single-shot
    // stash the exercise identity uses.
    const isWarmup = slot.pendingGuidedLoadIsWarmup;
    const watch = slot.pendingGuidedLoadWatch;
    delete slot.pendingGuidedLoadIsWarmup;
    delete slot.pendingGuidedLoadWatch;
    slot.live.startSet({
      setId,
      sessionId: session.sessionId,
      startedAt,
      reps: [],
      status: 'active',
      autoCreatedBy: 'guided_load',
      ...setPurposeFields(isWarmup === true ? 'warmup' : undefined),
      ...purposeStatedFields(isWarmup === true ? 'warmup' : undefined),
      ...(watch !== undefined ? { watch } : {}),
      // VMCP-01.72b: snapshot the session's exercise pointer the same way
      // set-tools.ts's startSet does. buildSetCapture now reads the SET's
      // own snapshot rather than re-reading the live session at close, so
      // skipping this here left every guided-load set unattributed
      // (exercise_id NULL) — and, combined with the H1 fix that discovers
      // sessions by their sets' exerciseId, made guided-load sessions
      // invisible to progression.get_for_exercise entirely.
      ...(session.exerciseId !== undefined ? { exerciseId: session.exerciseId } : {}),
      // VMCP-02.63: stamped from the same pointer, in the same tick.
      movementClass: movementClassForExerciseId(session.exerciseId),
      ...(session.lifter !== undefined ? { lifter: session.lifter } : {}),
    });
    const armedSet = slot.live.snapshotSet();
    if (armedSet !== undefined) {
      publishVelocityLossSuppression(
        state.channels.forSlot(slotId),
        armedSet,
        slot.live.snapshotDevice(),
      );
    }
    // F4 (VMCP-01.19): the start-snapshot is captured here but the
    // device's `weightLbs` hasn't yet propagated from the guided-load
    // target write — settings_update lands a tick or two later. The
    // exit-reap path in `device.exit_guided_load` lazily re-snapshots
    // from `slot.live.snapshotDevice()` so the persisted row reflects
    // the target weight, not the pre-guided-load value. VMCP-02.57
    // extends that live re-snapshot to the natural device-signal close
    // too — keyed off the `autoCreatedBy: 'guided_load'` tag above — so a
    // guided-load set that runs to completion no longer persists the
    // stale armed-time header weight (bench 2026-07-05: header 30 for a
    // set performed entirely at 50).
    state.setStartDeviceSnapshots.set(setId, slot.live.snapshotDevice());
    void onSetStarted(state, { slotId, setId });
    // VMCP-02.15: arm a tight per-set inactivity watchdog so a failed
    // guided-load engagement reaps quickly instead of leaving a zombie
    // set sitting for ~90s (the bridge's default safety net) or 120s+
    // (legacy default). The threshold is the value the `start_guided_load`
    // tool stashed on `slot.pendingGuidedLoadInactivityMs` (defaults to
    // 30s, caller-overridable). Single-shot — clear after consumption so
    // a subsequent set.start on this slot uses its own watch config.
    // When the field is absent (rare path: armed-without-tool, e.g.
    // user triggered guided load directly on the unit), fall back to no
    // extra watchdog — the bridge's default `SET_INACTIVITY_TIMEOUT_MS`
    // safety net still applies.
    //
    // VW-168a: a `watch.inactivityTimeoutMs` on the tool call is the caller
    // stating the same threshold explicitly, so it wins over the guided-load
    // default. One watchdog per set either way — `armIdleWatchdog` registers
    // by setId, so arming twice would just overwrite.
    const guidedInactivityMs = watch?.inactivityTimeoutMs ?? slot.pendingGuidedLoadInactivityMs;
    if (typeof guidedInactivityMs === 'number') {
      armIdleWatchdog(
        state,
        setId,
        startedAt,
        { notifyOn: watch?.notifyOn ?? [], inactivityTimeoutMs: guidedInactivityMs },
        slotId,
      );
      delete slot.pendingGuidedLoadInactivityMs;
    }
  }
}

/**
 * Re-take the open set's start snapshot while no rep has closed under it yet
 * (VW-165, VW-182).
 *
 * The header weight is snapshotted at `set.start`, so pre-arming — arm, then
 * dial the weight in on the unit, then lift — logged the PREVIOUS weight on
 * every set (139 for a set lifted at 170) and fired `weight_implied_mismatch`
 * each time, even though the reps themselves carried the right load.
 *
 * The snapshot freezes at rep 1 and stays frozen: a weight written mid-set is
 * the firmware's own no-op — it does not apply while the cable is under
 * tension (dogfood item 10: peak force stayed at 31 lb for a full set after
 * setting 45) — so following it would make the header describe a load nobody
 * lifted. Everything after rep 1 keeps the existing snapshot-at-start rule.
 *
 * VW-182: eligibility is "no rep has CLOSED under this set", not "the set has
 * no reps". Those were the same thing until auto-arm (VW-164), which adopts the
 * reps the lifter performed before the set existed — so an auto-armed set began
 * life with reps already in it and this refresh never once ran for one, freezing
 * its header on the pre-lift weight. Adopted reps do not count as the lifter
 * having started under this set; the first rep to close after that does, and
 * from there the freeze is exactly as strict as it was.
 */
function refreshPreFirstRepSnapshot(state: ServerState, live: LiveState): void {
  const set = live.snapshotSet();
  if (set === undefined || set.reps.length > (set.adoptedRepCount ?? 0)) return;
  state.setStartDeviceSnapshots.set(set.setId, live.snapshotDevice());
  // The context describes the start snapshot, so it follows the snapshot until rep 1.
  void repinEffortContext(state, live, set.setId);
}

/**
 * Synthesize `settings_update` channel events for each state-dump field that
 * transitioned. Called once per `onStateDump` after `applyStateDump` so the
 * live snapshot is already current when the payload's `__all` block is built.
 *
 * The firmware reports a distinct idle sentinel for assistMode (no active
 * fitness mode); it is reported as-is in the payload so consumers can
 * distinguish "assist off" from "device idle" if needed.
 */
function synthStateDumpTransitions(
  dump: SdkStateDump,
  prev: {
    lastAssistMode: number | undefined;
    lastTrainingModeRaw: number | undefined;
    lastEccentricPercentTenths: number | undefined;
  },
  knownDamperLevel: number | undefined,
  live: LiveState,
  channels: ChannelPublisher,
): void {
  const device = live.snapshotDevice();
  // VMCP-02.40: state-dump-derived `chainTargetForceTenths` and
  // `weightLbsTenths` are kept in the `__all` block for diagnostic context
  // but no longer drive per-field `settings_update` channel events — those
  // transitions now publish from `onSettingsUpdate` (the settings-update echo)
  // under `chainSettingLbs` / `weightLbs`, where the values reflect the
  // user-set state per-write instead of the firmware's lazy effective
  // force.
  const all: SettingsUpdateAll = {
    assistMode: dump.assistMode,
    trainingModeRaw: dump.trainingMode,
    chainTargetForceTenths: dump.chainTargetForceTenths,
    weightLbsTenths: dump.weightLbsTenths,
    eccentricPercentTenths: dump.eccentricPercentTenths,
  };
  if (device.weightLbs !== undefined) all.weightLbs = device.weightLbs;
  if (device.trainingMode !== undefined) all.trainingMode = device.trainingMode;
  if (device.batteryPercent !== undefined) all.batteryPercent = device.batteryPercent;
  if (knownDamperLevel !== undefined) all.damperLevel = knownDamperLevel;
  if (device.chainSettingLbs !== undefined) all.chainSettingLbs = device.chainSettingLbs;
  if (device.inverseChainSettingLbs !== undefined) {
    all.inverseChainSettingLbs = device.inverseChainSettingLbs;
  }

  publishIfTransition('assistMode', dump.assistMode, prev.lastAssistMode, all, channels);
  publishIfTransition(
    'trainingModeRaw',
    dump.trainingMode,
    prev.lastTrainingModeRaw,
    all,
    channels,
  );
  publishIfTransition(
    'eccentricPercentTenths',
    dump.eccentricPercentTenths,
    prev.lastEccentricPercentTenths,
    all,
    channels,
  );
}

function publishIfTransition(
  field: SettingsUpdateField,
  current: number,
  prev: number | undefined,
  all: SettingsUpdateAll,
  channels: ChannelPublisher,
): void {
  if (current === prev) return;
  channels.publish(buildSettingsUpdatePayload(field, current, all));
}

/**
 * VMCP-02.40: publish a `settings_update` channel event for a field
 * transition sourced from the settings-update echo (damperLevel,
 * chainSettingLbs, weightLbs).
 * Composes the `__all` block from the just-updated LiveState snapshot so
 * consumers see the post-write value for the changed field alongside the
 * latest known values for the other tracked fields.
 */
function publishSettingsEchoUpdate(
  field: SettingsUpdateField,
  current: number,
  live: LiveState,
  channels: ChannelPublisher,
): void {
  const device = live.snapshotDevice();
  const all: SettingsUpdateAll = {};
  if (device.damperLevel !== undefined) all.damperLevel = device.damperLevel;
  if (device.chainSettingLbs !== undefined) all.chainSettingLbs = device.chainSettingLbs;
  if (device.inverseChainSettingLbs !== undefined) {
    all.inverseChainSettingLbs = device.inverseChainSettingLbs;
  }
  if (device.weightLbs !== undefined) all.weightLbs = device.weightLbs;
  if (device.trainingMode !== undefined) all.trainingMode = device.trainingMode;
  if (device.batteryPercent !== undefined) all.batteryPercent = device.batteryPercent;
  channels.publish(buildSettingsUpdatePayload(field, current, all));
}

/**
 * Walk an `onSettingsUpdate` payload's coercion-eligible fields and ask the
 * slot's CoercionWatch whether any of them matches a recently-fired setter
 * at a coerced value. Publishes one `setting_coerced` channel event per hit.
 *
 * VMCP-02.40: chain + base-weight coercion observation lives here (the
 * settings-update echo is the only report that reliably reflects the user-set
 * chain / weight per-write). The state-dump-derived `chainTargetForceTenths`
 * and `weightLbsTenths` are the firmware's lazily-computed effective force at
 * the cable — observed against requested user values they false-positive on
 * mode-bounce transients and stale across writes.
 *
 * Fields observed here (all from the settings-update echo, whole-pound units):
 *   * `damperLevel` — direct passthrough (no unit conversion).
 *   * `chains` — user-set chain force in lbs.
 *   * `baseWeight` — user-set base weight in lbs.
 *
 * State-dump-only fields (`assistMode`, `eccentricPercentTenths`) are still
 * observed in the `onStateDump` handler — they have no settings-update echo
 * today (eccentric may move here in a follow-up once an echo source is wired).
 */
/**
 * Guided-load phases that precede the settled `active` (engaged) state. Base
 * weight and chains are still ramping through the firmware safety sequence
 * during these phases, so a settings-update cascade can transiently echo the PRIOR
 * value before the target lands. `active` is excluded — by then the setting
 * has settled and a coerced echo is genuine. See `observeSettingsUpdateCoercions`.
 */
const GUIDED_LOAD_PRE_ENGAGED_PHASES: ReadonlySet<string> = new Set([
  'armed',
  'countdown',
  'engaging',
]);

function isGuidedLoadPreEngaged(phase: string | undefined): boolean {
  return phase !== undefined && GUIDED_LOAD_PRE_ENGAGED_PHASES.has(phase);
}

function observeSettingsUpdateCoercions(
  settings: SdkSettingsUpdate,
  watch: CoercionWatch,
  live: LiveState,
  channels: ChannelPublisher,
  slotId: string,
  guidedLoadPhase: string | undefined,
): void {
  if (typeof settings.damperLevel === 'number') {
    observeCoercion('damperLevel', settings.damperLevel, watch, live, channels, slotId);
  }
  // VMCP-02.60: while a guided-load flow is pre-engaged, suppress the
  // guided-load-tracked fields (baseWeight, chains). Both fire coercion on
  // the FIRST non-matching settings-update echo (threshold=1), so a transient
  // prior-value read during the ramp false-positives a `setting_coerced`
  // (observed 150→115 on a 150 lb guided-load). At `active` the settled
  // echo either clears the check (echo === target) or surfaces a genuine
  // coercion. Damper is never touched by guided-load, so it stays observed.
  const rampingGuidedLoad = isGuidedLoadPreEngaged(guidedLoadPhase);
  if (typeof settings.chains === 'number' && !rampingGuidedLoad) {
    observeCoercion('chains', settings.chains, watch, live, channels, slotId);
  }
  const weight = settings.weight ?? settings.baseWeight;
  if (typeof weight === 'number' && !rampingGuidedLoad) {
    observeCoercion('baseWeight', weight, watch, live, channels, slotId);
  }
}

/**
 * Walk an `onStateDump` payload's coercion-eligible fields. Publishes one
 * `setting_coerced` event per hit.
 *
 * VMCP-02.40: chain + weight observations moved to
 * `observeSettingsUpdateCoercions` (the settings-update echo path). Only
 * `assistMode` and `eccentricPercentTenths` remain here — they have no echo
 * today. Eccentric's `eccentricPercentTenths` has the documented 80→320→0
 * transient burst defused by the 2-of-2 stability counter; a follow-up may
 * route eccentric through the echo too.
 */
function observeStateDumpCoercions(
  dump: SdkStateDump,
  watch: CoercionWatch,
  live: LiveState,
  channels: ChannelPublisher,
  slotId: string,
): void {
  observeCoercion(
    'eccentricPercentTenths',
    dump.eccentricPercentTenths,
    watch,
    live,
    channels,
    slotId,
  );
  observeCoercion('assistMode', dump.assistMode, watch, live, channels, slotId);
}

/**
 * Single-field coercion observation step. Sweeps expired checks, asks the
 * watch whether `deviceValue` matches a pending setter at a coerced value,
 * and on a hit publishes the channel event with set/session context pulled
 * from the slot's LiveState.
 */
function observeCoercion(
  field: string,
  deviceValue: number,
  watch: CoercionWatch,
  live: LiveState,
  channels: ChannelPublisher,
  slotId: string,
): void {
  const now = Date.now();
  const hits = watch.observe(field, deviceValue, now);
  if (hits.length === 0) return;
  const set = live.snapshotSet();
  const session = live.snapshotSession();
  const context: CoercionSetContext = {
    slotId,
    setId: set?.setId ?? null,
    sessionId: session?.sessionId ?? null,
  };
  const device = live.snapshotDevice();
  for (const hit of hits) {
    channels.publish(buildSettingCoercedPayload(hit, deviceValue, now, device, context));
  }
}

export function settingsToSnapshot(s: SdkSettingsUpdate): Partial<DeviceSnapshot> {
  const out: Partial<DeviceSnapshot> = {};
  const weight = s.weight ?? s.baseWeight;
  if (typeof weight === 'number') {
    out.weightLbs = weight;
  }
  const mode = s.mode ?? s.trainingMode;
  if (typeof mode === 'number') {
    out.trainingMode = TrainingModeNames[mode] ?? String(mode);
  }
  if (s.battery !== null && s.battery !== undefined) {
    out.batteryPercent = s.battery;
  }
  if (typeof s.damperLevel === 'number') {
    out.damperLevel = s.damperLevel;
  }
  if (typeof s.chains === 'number') {
    out.chainSettingLbs = s.chains;
  }
  if (typeof s.inverseChains === 'number') {
    out.inverseChainSettingLbs = s.inverseChains;
  }
  return out;
}

/**
 * Whether this server's own bookkeeping says the slot may hold a load: an
 * open set, a set mid-start, or a between-sets release not yet confirmed.
 */
function mayBeLoadedBySlot(slot: SlotState): boolean {
  return (
    slot.live.snapshotSet() !== undefined ||
    slot.setStartInFlight === true ||
    slot.motorRelease !== undefined
  );
}
