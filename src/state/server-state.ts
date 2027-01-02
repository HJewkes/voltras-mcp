// Aggregate state container assembled by `bootstrapState()` and threaded into
// every tool/resource registration as a single argument.
//
// Wave 1 shipped this file as a typed STUB; Wave 2C (Task 09) finalizes
// `bootstrapState` with the real implementation: open the BLE adapter via
// `selectAdapter`, open the SQLite store, construct the long-lived
// collaborators, and return the wired `ServerState`.
//
// ── Partial-init cleanup (EC-02) ──────────────────────────────────────────
//
// Cleanup follows reverse-acquisition order. The adapter manager opens
// first (synchronous construction); the SQLite store opens next
// (synchronous, may throw on schema mismatch or lock contention). If
// store-open throws, manager is disposed before rethrow. If a later
// construction step throws, both store and manager are released. The
// pre-existing manager release is `dispose()` (synchronous, void) — not
// `close()`, which is not part of the SDK's surface.
//
// ── Why each slot's `client` is constructed parameter-less ───────────────
//
// Each `SlotState.client` is a `VoltraClient` allocated at bootstrap with no
// adapter. `manager.connect(device)` happens later, when the `device.connect`
// tool runs against the slot. Wave 3's `device.connect` assigns an adapter
// and calls `client.connect(device)` directly. Subscribing to events on a
// slot's client (via `wireEventBridge` in `runServer`) is safe because the
// listener slots persist across `setAdapter`. Step 1 of P0 dual-Voltras
// support seeds a single `PRIMARY_SLOT` so existing single-device flows are
// unchanged; later steps add slot allocation tools.
//
// Slot lifecycle helpers (`createSlot`, `removeSlot`, `resetPrimarySlot`)
// live in `slot-manager.ts` so this module can stay free of
// `event-bridge.ts` (which transitively depends on us via `set-tools.ts`).
//
// Do NOT remove or change the exported names/shapes; downstream wiring
// (event-bridge, tool registries) imports them by these exact identifiers.

import { closeIdleSessionsAtBoot } from './idle-session-close.js';
import { UserFacingError } from '../errors.js';
import { VoltraClient } from '@voltras/node-sdk';
import type { VoltraManager } from '@voltras/node-sdk';
import { setCatalog } from '@voltras/workout-analytics';
import type { ClientId, ClientConnection } from '../client-connection.js';
import { WriteLease } from './write-lease.js';
import { readEarlierMarks } from './guided-load-marks.js';
import { readSlotLoadState, type LoadUncertainty } from './load-state.js';
import { readLoadMemory, type LoadMemory, type RememberedLoad } from './load-record.js';
import type { StartLink } from './start-links.js';
import type { UnloadHold } from './unload-hold.js';

import type { Config } from '../config.js';
import type { CapturedTools } from '../actions/capture-handlers.js';
import { configureLogger, log } from '../logger.js';
import { LiveState, type DeviceSnapshot } from './live-state.js';
import type { ResolvedWatchConfig } from '../schemas/set.js';
import type { SessionStore } from '../store/types.js';
import { SqliteSessionStore } from '../store/sqlite-store.js';
import { ExerciseService } from '../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../exercises/seed-catalog.js';
import { selectAdapter } from '../adapter/select.js';
import { noopChannelPublisher, type ChannelPublisher } from './channel-publisher.js';
import { LiveSignalHub } from './live-signal.js';
import type { SessionJournal } from './session-journal.js';
import { ChannelDeliveryTracker } from './channel-delivery.js';
import { SetWatchdog } from './set-watchdog.js';
import { ModeRevertGuard } from './mode-revert-guard.js';
import { CoercionWatch } from './coercion-watch.js';
import { BilateralReconciler } from './bilateral-reconciler.js';
import { RestAdjustment } from './rest-adjustment.js';
import { RestTimerRegistry } from './rest-timer.js';
import type { DashboardControl } from '../control/release-load.js';
import type { ReplayRecord } from './replay-record.js';
import type { CableRestTracker } from './cable-rest.js';
import type { MotorReleaseRecord } from './motor-release.js';
import type { BarRelease, OwedRelease } from './bar-release.js';
import type { LiftJoinEntry } from './release-reach.js';
import type { StallWatch } from './stall-watch.js';
import type { ResourceNotifier } from './event-hub.js';
import { claimBeforeRadioUse, UnitOwner } from './unit-owner.js';
import { createPassiveScanState, type PassiveScanState } from './passive-scanner.js';
import { SlotBindingsStore } from './slot-bindings.js';
import type { ConnectProgress } from './connect-progress.js';
import type { PushTimer } from '../tools/timer-tools.js';
import { makeVoiceHolder, type VoiceListenerHolder } from './voice-holder.js';
import { makeCueSettings, type CueSettings } from '../voice/cue-settings.js';

/**
 * Per-slot processing unit. A slot owns one BLE connection (`client`) and the
 * single processing pipeline (`live`) attached to it. Step 1 of P0 dual-Voltras
 * support introduces a single `'primary'` slot at bootstrap so all existing
 * single-device flows are unchanged; subsequent waves will allow allocating
 * additional slots and threading an optional `slot` argument through tool
 * schemas.
 */
export interface SlotState {
  slotId: string;
  client: VoltraClient;
  live: LiveState;
  /**
   * Per-slot mode-revert guard (Bug 22, HIGH safety). Watches
   * `onSettingsUpdate` for trainingMode drift after the user requested a
   * mode via `session.start` / `set.start`. A latched abort state blocks
   * the next motor engagement and surfaces a `set_aborted_by_mode_revert`
   * channel event so PT Claude can explain the safety abort.
   *
   * One guard per slot — bilateral lifts get independent detectors. See
   * `mode-revert-guard.ts` for the state machine.
   */
  modeRevertGuard: ModeRevertGuard;
  /**
   * Per-slot ledger of recently-fired setters awaiting a device echo. Powers
   * the F2/F3 `setting_coerced` channel event: setter tool handlers wrap
   * their SDK call in `trackedSetterCall`, which registers a pending check
   * with the user-requested device-unit value. The bridge's `onStateDump`
   * / `onSettingsUpdate` handlers walk reported fields, call
   * `coercionWatch.observe`, and on a hit publish `setting_coerced` so the
   * model can explain the firmware's silent rewrite to the user.
   *
   * Cleared on slot teardown / reset so a pending registration on the
   * outgoing client can't fire against a stale frame on the new one.
   */
  coercionWatch: CoercionWatch;
  /**
   * Tear-down hook returned by the per-slot event-bridge wirer. Set when the
   * bridge subscribes to this slot's `client`; calling it unsubscribes every
   * `on*` listener the bridge installed. `removeSlot` and `resetPrimarySlot`
   * (in `slot-manager.ts`) invoke it before swapping the underlying client
   * so the old subscription doesn't go on receiving events from a stale
   * handle. Optional because `bootstrapState` constructs the primary slot
   * before the bridge is wired; `wireEventBridge(state)` populates it during
   * server startup (or in test setup).
   */
  unwireBridge?: () => void;
  /**
   * Throws the bridge's guarded listeners caught on this slot, per event label
   * (VW-809). Absent until the first one; `device.get_state` reports it.
   */
  listenerFaults?: Record<string, number>;
  /**
   * Inactivity-watchdog threshold (in ms) for the next bridge-minted
   * guided-load auto-set. Set by `device.start_guided_load` before the
   * SDK trigger fires; read once and cleared by the bridge's
   * `onGuidedLoadState`-driven auto-create in `ensureGuidedLoadSessionAndSet`.
   * Defaults to 30s when the tool caller doesn't override (VMCP-02.15).
   * Optional because explicit `set.start` callers bring their own watch
   * config and the bridge has no auto-create path outside guided-load.
   */
  pendingGuidedLoadInactivityMs?: number;
  /**
   * Exercise identity for the next bridge-minted guided-load auto-session
   * (VMCP-02.13). Set by `device.start_guided_load` from its optional
   * `exerciseName` / `exerciseId` params; read once and cleared by
   * `ensureGuidedLoadSessionAndSet` when it mints the session. When absent,
   * the auto-session falls back to the generic `'Guided Load (auto)'` name.
   * Only consumed if the bridge actually creates a new session — a reused
   * explicit session keeps its own identity.
   */
  pendingGuidedLoadExerciseName?: string;
  pendingGuidedLoadExerciseId?: string;
  /**
   * Set-level intent for the next bridge-minted guided-load auto-set
   * (VW-168a), stashed by `device.start_guided_load` from its optional
   * `isWarmup` / `watch` params and consumed once by
   * `ensureGuidedLoadSessionAndSet`. The set is minted before any `set.start`
   * could run, so this is the only way a guided-load warm-up gets flagged as
   * one or a guided-load set gets a watch. Reset on every call so a stash
   * from a trigger that never armed can't leak into the next one.
   */
  pendingGuidedLoadIsWarmup?: boolean;
  pendingGuidedLoadWatch?: ResolvedWatchConfig;
  /**
   * Requested guided-load target weight (lbs) for the in-flight direct-load
   * flow (VMCP-02.03). Set by `device.start_guided_load` so the bridge can
   * surface `requested_target_lbs` on the first-class `guided_load_state`
   * channel event. Unlike the single-shot exercise/inactivity stashes, this
   * is read on EVERY phase transition through the flow, so the bridge clears
   * it on the terminal phases (`exited` / `timeout`) rather than on first
   * consume. Absent for unit-direct guided loads with no tool stash, in
   * which case the event omits the target.
   */
  pendingGuidedLoadTargetLbs?: number;
  /** Whether live frames show this slot's cable still; fed per frame (VW-1001). */
  cableRest?: CableRestTracker;
  /**
   * A between-sets release still outstanding (VW-1001): pending until the
   * cable is still, or sent and not confirmed. See `motor-release.ts`.
   */
  motorRelease?: MotorReleaseRecord;
  /** A release of its bar this unit missed while offline (VW-1326). See `bar-release.ts`. */
  releaseOwed?: OwedRelease;
  /** The set that was open when this unit was last unloaded (VW-1326). */
  releasedSetId?: string | undefined;
  /** The deferred release's stop write while it is on the wire. */
  releaseInFlight?: Promise<void>;
  /** The open set's watch for a lifter stuck under the bar (VW-1004). See `stall-release.ts`. */
  stallWatch?: StallWatch;
  /**
   * Re-entrancy latch for `set.start` (VMCP-02.52). The `SET_ALREADY_ACTIVE`
   * guard reads `live.set`, but the set isn't installed until AFTER the
   * `await client.startRecording()` round-trip. Two `set.start` calls that
   * interleave across that await would both pass the guard and the second
   * would mint a phantom setId + leak a `setStartDeviceSnapshots` entry.
   * `startSet` sets this synchronously before the await and clears it in a
   * `finally`, so a concurrent second call is rejected cleanly. Absent
   * except during the brief window a `set.start` is engaging the motor.
   */
  setStartInFlight?: boolean;
  /**
   * VW-998: present from a guided-load `timeout` until the device reports the
   * cable released. While present the load state reads `unknown`, never a
   * plain `unloaded`. See `readSlotLoadState`.
   */
  loadUncertainty?: LoadUncertainty;
  /** The unloads still running on this slot (VW-1198). See `unload-hold.ts`. */
  unloadHold?: UnloadHold;
}

export const PRIMARY_SLOT = 'primary' as const;

/**
 * Resolve a slot by id, defaulting to the primary slot. Throws when the id is
 * unknown so callers don't silently fall through to a partially-initialized
 * shape (a typo in `slotId` should be loud, not a runtime undefined).
 */
export function getSlot(state: ServerState, slotId: string = PRIMARY_SLOT): SlotState {
  const slot = state.slots.get(slotId);
  if (!slot) {
    throw new UserFacingError(`Unknown slot: ${slotId}`);
  }
  return slot;
}

/**
 * Soft cap on connected slots in the initial dual-Voltras release. Two is
 * the only shape we exercise (left / right for bilateral lifts); a third
 * slot has no UX or analytics story yet, so the limit lives at the state
 * layer rather than as a tool-schema enum to keep the surface flexible if
 * we lift the cap later.
 */
export const MAX_SLOTS = 2;

/**
 * Whether any slot is currently driving the device — a set in progress, a
 * set-start mid-flight, or a cable under load.
 *
 * This is what pins the write-lease against idle expiry, so it has to be wider
 * than "a set is active". Three cases an active-set-only check would miss, each
 * leaving a loaded cable unpinned:
 *
 *   1. `set.start` engages the motor via `startRecording()` and only installs
 *      the active set AFTER that BLE round-trip (`set-tools.ts`). The
 *      `setStartInFlight` latch marks exactly that window.
 *   2. The cable can be loaded with no active set at all: a guided load,
 *      rowing, or a motor the device reports engaged — `deriveLoadState` is
 *      what reports those. A guided load that timed out (VW-998) or a unit
 *      that has not reported its motor state (VW-1026) reads `unknown`, which
 *      pins like `loaded`.
 *   3. An isometric hold occupies the device for minutes without a set.
 *
 * Biased to over-report, deliberately: a false `true` costs a client an
 * unnecessary wait for an idle lease, while a false `false` can hand the device
 * to another session while someone is attached to a loaded cable.
 */
export function isDeviceEngaged(state: ServerState): boolean {
  return [...state.slots.values()].some(isSlotEngaged);
}

/** {@link isDeviceEngaged} for one slot. */
export function isSlotEngaged(slot: SlotState): boolean {
  if (slot.setStartInFlight === true) return true;
  if (slot.live.snapshotSet() !== undefined) return true;
  // A release still waiting on the lifter leaves the cable loaded (VW-1001).
  if (slot.motorRelease !== undefined) return true;
  return slot.client.isConnected && readSlotLoadState(slot) !== 'unloaded';
}

/**
 * Whether any unit is engaged or may hold a load. Unlike {@link isDeviceEngaged}
 * this counts an offline unit whose link dropped while it may have been loaded.
 */
export function mayAnyUnitBeLoaded(state: ServerState): boolean {
  if (isDeviceEngaged(state)) return true;
  return [...state.slots.values()].some((slot) => readSlotLoadState(slot) !== 'unloaded');
}

/** Whether paired devices can reach the dashboard, and why not when they cannot (VW-854). */
export interface RemoteAccessStatus {
  listening: boolean;
  port: number | null;
  reason:
    | 'not_configured'
    | 'dashboard_off'
    | 'invalid_host'
    | 'invalid_port'
    | 'port_in_use'
    | 'bind_failed'
    | null;
}

export interface ServerState {
  config: Config;
  manager: VoltraManager;
  /**
   * Per-slot connection + processing state, keyed by `slotId`. Bootstrap
   * always seeds a single `PRIMARY_SLOT` entry so existing single-device
   * flows resolve via `getSlot(state)` with no argument. Multi-slot
   * allocation is a later wave.
   */
  slots: Map<string, SlotState>;
  /**
   * Load marks of units that are on no slot now, by device id (VW-1200). See
   * `device-load-marks.ts`. Absent until the first one is stowed.
   */
  stowedLoadMarks?: Map<string, LoadUncertainty>;
  /** How each lift's units are joined, by exercise id. See `release-reach.ts` (VW-1326). */
  liftJoins?: Map<string, LiftJoinEntry>;
  /** The latest release that reached a second unit. See `bar-release.ts` (VW-1326). */
  barRelease?: BarRelease;
  /** The plan links "Start workout" made, by assignment id. See `start-links.ts` (VW-1174). */
  startLinks?: Map<string, StartLink>;
  /** See `guided-load-marks.ts`: units seen since the stored marks could not be read (VW-1201). */
  unreadLoadMarks?: Set<string>;
  /** The load each unit was last seen with. See `load-record.ts` (VW-1281). */
  loadMemory?: LoadMemory;
  /** Set while a tapped Connect runs (VW-1303). */
  connecting?: ConnectProgress;
  /** The units that are away and may hold a load, for the dashboard. Set once at boot. */
  rememberedLoads?: () => RememberedLoad[];
  /** Set once `voltras-mcp serve` has begun to stop, so every screen can say so (VW-1281). */
  isStopping?: boolean;
  /** Decided once, as the stop begins: a unit may hold a load that this leaves on (VW-1281). */
  mayLeaveLoadOn?: boolean;
  /**
   * Connected MCP clients, keyed by `clientId` (VMCP-01.60). Today `runServer`
   * registers exactly one — the stdio client — but every tool registration
   * already takes this state by reference, so the daemon (VMCP-01.62) can hold
   * several here without the tool layer changing.
   *
   * This is the first caller-identity anywhere in `src/`: before it, state was
   * scoped to `slotId` only, with no way to attribute a tool call to whoever
   * made it. The write-lease (VMCP-01.61) is what consumes it.
   */
  clients: Map<ClientId, ClientConnection>;
  /**
   * Device write-lease (VMCP-01.61). Exactly one client may drive the device;
   * everyone else keeps every READ tool. Enforced per connection by
   * `lease-guard.ts`, which wraps each WRITE-classified tool.
   *
   * With one client — today's only shape — the first WRITE call acquires and
   * nothing ever contends, so this is invisible.
   */
  lease: WriteLease;
  store: SessionStore;
  exercises: ExerciseService;
  /**
   * Publisher for `claude/channel` push events. One per process, wired by
   * `bootProcess` in `server.ts` before any client; what is published reaches
   * every client registered at the time (`state/event-hub.ts`). Tool handlers can call
   * `state.channels.publish(...)` to wake the model on lifecycle events
   * without requiring a polling tool. Fire-and-forget: when the host wasn't
   * launched with `--channels`, deliveries are silently dropped.
   */
  channels: ChannelPublisher;
  /**
   * Round-trip ledger for `claude/channel` delivery confirmation (VMCP-01.42
   * follow-up). Channel pushes are fire-and-forget, so the server can't observe
   * delivery directly; `debug.push_test_channel` records a probe nonce here and
   * `debug.confirm_channel` records the model's echo. `server.health` reads
   * `lastConfirmedAt` off this tracker to give operators a persistent, in-band
   * "channels are actually delivering" signal. Process-local — reset on restart.
   */
  channelDelivery: ChannelDeliveryTracker;
  /**
   * In-flight non-blocking timers started via `timer.start`. Keyed by
   * `timer_id`. Each entry tracks the underlying `setTimeout` handle plus
   * the metadata needed to publish the `timer_complete` channel event when
   * the timer fires. Cancelling a timer via `timer.cancel` clears the
   * handle and removes the entry. The blocking `timer.wait` timer keeps
   * its module-scoped singleton in `timer-tools.ts` and is NOT in this
   * map.
   */
  timers: Map<string, PushTimer>;
  /**
   * Device snapshot captured at `set.start` time, keyed by setId. Persists
   * until the matching set is finalized so the stored row reflects the
   * configuration the user lifted against (not whatever the device drifts
   * to mid-set). Lives on the shared state container so two finalize paths
   * — the explicit `set.end` tool and the bridge's autonomous
   * `set_ended_by_device` handler — can both consume it.
   */
  setStartDeviceSnapshots: Map<string, DeviceSnapshot>;
  /**
   * Per-slot epoch-ms of the most recent set close, used to measure the
   * ACHIEVED rest before the next set on that slot (v7 `rest_before_sec`).
   *
   * In-memory on purpose. After a restart the previous close time is genuinely
   * unknown, and the next set records an absent rest rather than one computed
   * across a gap of unknown length — a gap is detectable downstream, an
   * invented interval is not.
   */
  lastSetEndedAtMs: Map<string, number>;
  /**
   * Per-slot wall-clock ms of the newest idle rep (VW-856). With `lastSetEndedAtMs` it tells a
   * live session that is still being trained from one nobody ended. Optional so the bridge's
   * partial test states need not carry it.
   */
  lastIdleRepAtMs?: Map<string, number>;
  /**
   * Per-set idle-timeout watchdog backing the trigger DSL's
   * `idle_timeout_ms` spec. Armed at `set.start` when the watch config
   * registers any idle thresholds (smallest threshold wins, one watchdog
   * per set), reset on every rep_finalized boundary, and cancelled in
   * `finalizeSet` so any termination path clears the timer.
   */
  setWatchdog: SetWatchdog;
  /**
   * Per-slot passive rest-timer registry (VMCP-02.08). Started at
   * `finalizeSet` time so the PT skill receives a periodic `rest_status`
   * channel event while the trainer rests between sets; cancelled when the
   * next `set_started` fires for the slot, on disconnect, or at the 5-minute
   * cap. Tests inject a fake scheduler via the constructor.
   */
  restTimers: RestTimerRegistry;
  /** The lifter's +30 s and skip taps on the running rest (VW-1128). */
  restAdjustment: RestAdjustment;
  /**
   * Where the event bridge sends its `notifications/resource_updated` hints:
   * the process's event hub, which passes them to every client. Set right after
   * bootstrap, with `channels`. Tests that don't observe resource updates can
   * leave it undefined, and the bridge then skips the hints.
   */
  server?: ResourceNotifier;
  /**
   * Singleton holder for the voice listener — created at bootstrap with a
   * null inner listener; `system.listen_start` allocates the real
   * `VoiceListener` and parks it here so subsequent `listen_start` calls
   * are idempotent and `listen_stop` can find the right instance to tear
   * down. Off-by-default: the listener is null until the user explicitly
   * arms it. See `tools/voice-tools.ts` for the start/stop wiring.
   */
  voice: VoiceListenerHolder;
  /**
   * Speaks one safety line, interrupting whatever is playing (VW-1004). Wired by
   * `runServer` from the tools layer, so state never imports the speech path;
   * unset in partial test states, where a safety action simply says nothing.
   */
  safetySpeak?: (text: string) => Promise<unknown>;
  /**
   * Live on/off switches for the deterministic cue emitter (VMCP-02.85).
   * Seeded from `VMCP_CUES` / `VMCP_CUES_MIDSET` at bootstrap, then mutated in
   * place by `system.set_cues`. The emitter holds this same object by
   * reference and reads it per event, so a toggle takes effect on the next
   * channel event — no restart, which the plugin child-process shape makes
   * impossible anyway. `server.health` reports it so the setting is
   * observable without inspecting the process env.
   */
  cueSettings: CueSettings;
  /**
   * Persistent deviceId ↔ physical-side bindings (VMCP-02.05). Loaded at
   * bootstrap from `config.slotBindingsPath` and written through on every
   * `slot.bind` call. When a known deviceId reconnects, `device.connect`
   * with `slot: 'auto'` resolves the target slot from this store instead
   * of running the side-ID ritual on every session.
   */
  slotBindings: SlotBindingsStore;
  /**
   * Background BLE scanner state (VMCP-02.19). Off-by-default at server
   * start; toggled by `device.set_passive_scan`. The scanner emits a
   * `voltras_available` channel event when newly-seen Voltras appear in
   * the BLE scan results. Scan windows are auto-skipped when any slot
   * is currently connected (BLE conflict avoidance with noble's write
   * mutex). See `state/passive-scanner.ts`.
   */
  passiveScan: PassiveScanState;
  /** This process's claim on the real units (VW-1279). Absent with practice units. */
  unitOwner?: UnitOwner;
  /**
   * Cross-slot bilateral rep-count reconciler (VMCP-02.67). `finalizeSet`
   * records every set close here; when two opposite-slot closes pair by
   * set-start proximity and their rep counts differ, it returns a divergence
   * that finalize publishes as a `bilateral_divergence` channel event.
   * Optional so test states that pre-date this feature (and single-device
   * flows that never construct it) skip the reconciliation cleanly. See
   * `state/bilateral-reconciler.ts`.
   */
  bilateralReconciler?: BilateralReconciler;
  /**
   * Fan-out hub for the derived per-sample live signal (VMCP-01.59). The event
   * bridge derives `{ phase, phaseElapsedMs, position, velocity, force,
   * repInProgress }` at the `onFrame` choke point and publishes it here; the
   * dashboard SSE endpoint (`GET /api/stream`) subscribes and streams it to the
   * browser. Optional so partial test states (which never open the dashboard)
   * can omit it — the bridge tap and the SSE route both no-op when it's absent.
   * Fitness-units only; no protocol data crosses this hub (NF-07).
   */
  liveSignals?: LiveSignalHub;
  /**
   * The session journal (VW-1059), set by `runServer` when the journal is on and
   * its directory was accepted. Absent in tests and whenever the journal is off;
   * every tee reads it at call time and does nothing without it.
   */
  journal?: SessionJournal;
  /**
   * Result of the dashboard sidecar's one bind attempt (VW-127/VW-128).
   * `undefined` until `runServer`'s bootstrap resolves it — which happens
   * AFTER the client already received the MCP `initialize` response, so this
   * cannot be baked into `SERVER_INSTRUCTIONS` (client-connection.ts): that
   * text is fixed at `McpServer` construction time, before the dashboard has
   * even attempted to bind. `server.health` reads this live at call time
   * instead, which is always after bootstrap has settled it. Never
   * re-attempted — a fixed VMCP_DASHBOARD_PORT config is the escape hatch.
   * `disabledReason` is `'disabled'` when `VMCP_DASHBOARD_PORT` explicitly
   * turned the sidecar off (`off`/`0`), and `null` for every other
   * unavailable case (bind failure, or bootstrap hasn't resolved yet) so a
   * transient port conflict doesn't read the same as an intentional opt-out.
   */
  dashboard?: { available: boolean; url: string | null; disabledReason: 'disabled' | null };
  /** The remote listener's one bind attempt (VW-854). Set beside `dashboard`. */
  remoteAccess?: RemoteAccessStatus;
  /** What a dashboard screen may do to the units (VW-848). Set once at boot. */
  control?: DashboardControl;
  /** Set only while replaying a stored moment (VW-1060): the moment, and what is unknown. */
  replay?: ReplayRecord;
  /**
   * Tool schemas and handlers the dashboard action layer runs (VW-502), taken
   * once at boot by `captureActionHandlers`. Set by `runServer`, so a bootstrap
   * used by a test fixture leaves it absent and the action route answers 501.
   * Deliberately NOT the per-connection registrations: those are lease-wrapped
   * under a connection's client id, and the wall runs with no client attached.
   */
  actionTools?: CapturedTools;
}

/**
 * Bring up every long-lived collaborator the server needs. On any failure,
 * roll back resources opened so far in reverse order before rethrowing
 * (EC-02). Returns a fully wired `ServerState`; subscribing the SDK event
 * bridge is the responsibility of `bootProcess` in `server.ts`.
 *
 * The primary slot is created with no `unwireBridge` set — `wireEventBridge`
 * (called by `runServer` after bootstrap) populates it. Test fixtures that
 * skip `runServer` must call `wireEventBridge(state)` themselves to get the
 * same wiring.
 */
export async function bootstrapState(
  config: Config,
  unitOwner: UnitOwner = new UnitOwner(config.unitLockPath, 'session'),
): Promise<ServerState> {
  configureLogger(config);
  const manager = selectAdapter(config);
  // A practice unit is not on the radio, so using one owns nothing.
  const usesRadio = config.adapter === 'node';
  if (usesRadio) claimBeforeRadioUse(manager, unitOwner);

  let store: SqliteSessionStore;
  try {
    store = SqliteSessionStore.open(config.dbPath);
  } catch (err) {
    log.debug('bootstrapState: SQLite open failed — disposing adapter manager');
    safeDisposeManager(manager);
    throw err;
  }

  try {
    // Seed the analytics exercise catalog before constructing the service so
    // the first `exercise.search` call has data to return. The shipped
    // `@voltras/workout-analytics` catalog.json is empty (its collection
    // pipeline hasn't been run + published), so without this injection
    // every search returns []. `setCatalog` is global module-state inside
    // the analytics package; calling once at boot is sufficient. When the
    // upstream catalog ships, swap to `loadCatalog()` and drop the seed.
    setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
    await refitStaleRirVelocityModels(store);
    await closeIdleSessionsAtBoot(store);
    const client = new VoltraClient();
    const live = new LiveState();
    const exercises = new ExerciseService();
    // Default to a no-op publisher; `bootProcess` overwrites this with
    // the process's event hub. Tests
    // that don't care about channel pushes can leave the no-op in place.
    const channels: ChannelPublisher = noopChannelPublisher;
    const channelDelivery = new ChannelDeliveryTracker();
    const timers = new Map<string, PushTimer>();
    const setStartDeviceSnapshots = new Map<string, DeviceSnapshot>();
    const lastSetEndedAtMs = new Map<string, number>();
    const setWatchdog = new SetWatchdog();
    const restTimers = new RestTimerRegistry();
    const slots = new Map<string, SlotState>();
    slots.set(PRIMARY_SLOT, {
      slotId: PRIMARY_SLOT,
      client,
      live,
      modeRevertGuard: new ModeRevertGuard(),
      coercionWatch: new CoercionWatch(),
    });
    const slotBindings = SlotBindingsStore.open(config.slotBindingsPath);
    // The lease ASKS whether a set is in progress rather than being told at
    // set.start / set.end (see write-lease.ts), which needs a reference to the
    // state we are about to build — hence the box. Asking means a set that ends
    // by device, not by `set.end`, unpins the lease with no extra wiring.
    const stateRef: { value?: ServerState } = {};
    const lease = new WriteLease({
      isPinned: () => (stateRef.value === undefined ? false : isDeviceEngaged(stateRef.value)),
      mayBeLoaded: () => stateRef.value === undefined || mayAnyUnitBeLoaded(stateRef.value),
    });
    const state: ServerState = {
      config,
      manager,
      slots,
      clients: new Map<ClientId, ClientConnection>(),
      lease,
      store,
      exercises,
      channels,
      channelDelivery,
      timers,
      setStartDeviceSnapshots,
      lastSetEndedAtMs,
      lastIdleRepAtMs: new Map<string, number>(),
      setWatchdog,
      restTimers,
      restAdjustment: new RestAdjustment(),
      voice: makeVoiceHolder(),
      cueSettings: makeCueSettings(config),
      slotBindings,
      passiveScan: createPassiveScanState(),
      bilateralReconciler: new BilateralReconciler(),
      liveSignals: new LiveSignalHub(),
      ...(usesRadio ? { unitOwner } : {}),
      ...(await readEarlierMarks(store)),
      loadMemory: await readLoadMemory(store, config.adapter),
    };
    stateRef.value = state;
    return state;
  } catch (err) {
    log.debug('bootstrapState: post-store init failed — closing store + disposing manager');
    await safeCloseStore(store);
    safeDisposeManager(manager);
    throw err;
  }
}

/**
 * A curve fitted under an older rule reads as untrusted until it is refitted, so
 * refit them here, once. A failure leaves them untrusted rather than failing the boot.
 */
async function refitStaleRirVelocityModels(store: SessionStore): Promise<void> {
  try {
    const counts = await store.refitStaleRirVelocityModels();
    if (counts.refitted + counts.removed === 0) return;
    log.info(
      `refitted ${String(counts.refitted)} and removed ${String(counts.removed)} of ` +
        `${String(counts.stored)} stored RIR-velocity curves under the current rules`,
    );
  } catch (err) {
    log.warn('bootstrapState: refitting stale RIR-velocity curves failed', err);
  }
}

function safeDisposeManager(manager: VoltraManager): void {
  try {
    manager.dispose();
  } catch (err) {
    log.warn('bootstrapState cleanup: manager.dispose() failed', err);
  }
}

async function safeCloseStore(store: SqliteSessionStore): Promise<void> {
  try {
    await store.close();
  } catch (err) {
    log.warn('bootstrapState cleanup: store.close() failed', err);
  }
}
