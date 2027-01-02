// `device.*` tool registry — Wave 3A.
//
// Wires the eight tools enumerated in spec R11 onto the running `McpServer`
// by hot-swapping the `STARTING` placeholder callbacks created during
// `runServer` (see `src/server.ts`). The placeholder map is threaded in so
// each tool keeps its existing `RegisteredTool` reference; we only update
// the `callback` field via `RegisteredTool.update({ callback })`. This keeps
// the registration list stable across the bootstrap → live transition and
// avoids the `tools/list_changed` notification that fresh `server.tool()`
// calls would emit.
//
// All BLE interaction flows through `state.manager` and the slot's `client`
// — AC-14 forbids any direct BLE-adapter library references from this file.
//
// ── Connection model ──────────────────────────────────────────────────────
//
// `device.connect` uses `state.manager.connect(device)` (the SDK's idiomatic
// connection entry point). The manager creates an internal `VoltraClient`
// for each connected device — distinct from the parameter-less client
// allocated for the slot in `bootstrapState`. AC-26 specifies that
// `device.get_state` reads from the slot's `client.*` getters, and Wave 2's
// event-bridge subscribes to that same client. Reconciling the two clients
// (e.g., proxying manager events through the slot's client, or replacing
// the slot's client after connect with bridge re-wiring) is a Wave 4
// concern; this module satisfies the AC-26 contract by reading exactly the
// documented getters and lets Wave 4 decide how the slot's client becomes
// connected.
//
// ── `device.scan` options shape ───────────────────────────────────────────
//
// `manager.scan` accepts `ScanOptions` (`{ timeout?: number; ... }`). We
// accept `timeoutMs` on the input schema (per spec R11) and forward it as
// the SDK's `timeout` field.

import { mapSdkError, UserFacingError } from '../errors.js';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TrainingMode, TrainingModeNames } from '@voltras/node-sdk';
import type { DiscoveredDevice, GuidedLoadState, VoltraClient } from '@voltras/node-sdk';
import { activeMode } from '../state/active-mode.js';
import {
  flowMayRun,
  loadUnknownNote,
  noteMotorCommandResult,
  readSlotLoadState,
  trackGuidedLoadTrigger,
  type LoadState,
} from '../state/load-state.js';
import { z } from 'zod';

import {
  DeviceScanInput,
  DeviceSendRawInput,
  DeviceSetPassiveScanInput,
  DeviceSetWeightInput,
  DeviceSetModeInput,
  DeviceSetDamperLevelInput,
  DeviceSetAssistModeInput,
  DeviceSetBandMaxForceInput,
  DeviceSetIsokineticTargetSpeedInput,
  DeviceSetIsokineticEccModeInput,
  DeviceSetIsokineticEccSpeedLimitInput,
  DeviceSetIsokineticEccConstWeightInput,
  DeviceSetIsokineticEccOverloadWeightInput,
  DeviceConfigureIsokineticInput,
  DeviceStartGuidedLoadInput,
  // <Bug-22>
  DeviceEnterRowModeInput,
  DeviceStartRowInput,
  // </Bug-22>
  SELECTABLE_MODE_NAMES,
} from '../schemas/device.js';
import { SlotIdSchema } from '../schemas/common.js';
import type { ResolvedWatchConfig, WatchConfig } from '../schemas/set.js';
import {
  type ServerState,
  type SlotState,
  PRIMARY_SLOT,
  MAX_SLOTS,
  getSlot,
} from '../state/server-state.js';
import type { ActiveSet, DeviceSnapshot, PendingDisconnectNotice } from '../state/live-state.js';
import {
  isModeRevertStillActive,
  MODE_REVERT_WINDOW_MS,
  type ModeRevertAbort,
} from '../state/mode-revert-guard.js';
import type { SlotBinding } from '../state/slot-bindings.js';
import {
  createSlot,
  removeSlot,
  resetPrimarySlot,
  seedConnectedState,
  swapSlots,
} from '../state/slot-manager.js';
import { wireBridgeForSlot } from '../state/event-bridge.js';
import { getDebugBuffers } from '../state/debug-buffer.js';
import {
  cascadeAcrossSlots,
  type CascadePlan,
  type SlotResult,
} from '../state/bilateral-cascade.js';
import { CASCADE_READ_BACK_TIMEOUT_MS } from '../state/cascade-read-back.js';
import { forgetConfirmedLoad } from '../state/confirmed-load.js';
import { refusingWithBarNote, type LoadLimitRefusal } from './bar-limit-note.js';
import { cascadeBarLoad } from './bar-load-read.js';
import { noteCascade } from './note-cascade.js';
import {
  trackedSetterCall,
  COERCION_WINDOW_MS_GUIDED_LOAD,
  type TrackedFieldSpec,
} from '../state/coercion-watch.js';
import {
  makeManagerScan,
  startPassiveScan,
  stopPassiveScan,
  type PassiveScanContext,
} from '../state/passive-scanner.js';
import { buildVoltrasAvailablePayload } from '../state/channel-payloads.js';
import {
  resolveVelocityLossSpec,
  VELOCITY_LOSS_NO_THRESHOLD_MESSAGE,
} from '../state/velocity-loss-intent.js';
import { fence, type LeaseFence } from '../state/lease-fence.js';
import { isOnLoan } from '../state/loan-scope.js';
import { checkMountLoad, modeMountLoadWarning } from '../state/mount-load-gate.js';
import {
  assertEngagedLoadWithinLimit,
  assertLoadChangeWithinLimit,
  assertSettingWithinLimit,
  LOAD_LIMIT_ERROR_CODE,
  loadCeilingLbs,
  type LoadSettings,
} from '../state/load-ceiling.js';
import type { ClientId } from '../client-connection.js';
import { wrapHandler, type ToolResult } from './helpers.js';
import {
  shouldPreflightWeightTraining,
  buildGuidedLoadTrackedFields,
  teardownBleResources,
} from './device-handler-helpers.js';
import { waitForModeEcho } from '../state/mode-echo.js';
import { isReleaseHeld } from '../state/unload-hold.js';
import { bindUnit, handOverLoadMark, type BoundUnit } from '../state/device-load-marks.js';
import { watchCascade } from './cascade-stop.js';
import {
  isLoadStarting,
  releaseIfCalledOff,
  trackLoadStart,
  watchForRelease,
} from './motor-start.js';
import { trackUnitWork } from '../state/unit-work.js';
import {
  closeLink,
  disconnectOnce,
  isStillOnSlot,
  leaveIdle,
  noteLinkClosed,
} from './device-disconnect.js';
import { finalizeSet } from './set-tools.js';
import { storeGuidedLoadMark } from '../state/guided-load-marks.js';
import { recordLoadStarting, shownLoadNote, shownLoadState } from '../state/load-record.js';
import {
  GUIDED_LOAD_ACTIVE_PHASES,
  endGuidedLoadInTime,
  settleRelease,
  startBarUnload,
  stopGuidedLoadPoll,
  type BarUnload,
} from '../state/device-exit.js';
import { releasePartners } from '../state/release-reach.js';
import {
  BILATERAL_UNLOAD_DESCRIPTION,
  BOTH_RELEASED,
  BilateralUnloadInput,
  reportBar,
  resolveBarSlots,
  unloadBar,
  type BarUnloadReport,
} from './bar-unload.js';
import {
  BILATERAL_START_GUIDED_LOAD_DESCRIPTION,
  BilateralStartGuidedLoadInput,
  startPairedGuidedLoad,
} from './bilateral-guided-load.js';
import { describeMotorRelease, readMotorRelease } from '../state/motor-release.js';
import {
  readBackGuidedLoadExit,
  readBackGuidedLoadTrigger,
  readBackUnload,
  type UnloadReadBack,
} from './guided-load-readback.js';

import { isMaxTestMode } from '../analytics/re-entry-window.js';
import { log } from '../logger.js';
import { isDebugGatedTool } from '../tool-registry.js';
import {
  assertOutsideReEntryWindow,
  cableLifter,
  RE_ENTRY_GUARD_DESCRIPTION,
  type GuardedWork,
} from './re-entry-guard.js';
import { refuseUnclearedGuidedLoad } from './return-hold.js';

// Locally-scoped extra schemas — kept here rather than in `src/schemas/device.ts`
// to honor Task 10's file-ownership boundary (we may not modify Wave 1
// schemas). Each shape is small and tool-local; once Task 03 picks them up
// they can be moved.
//
// `slot` is dual-Voltras Step 2 plumbing — every tool whose handler resolves
// the slot accepts an optional slot id and falls back to PRIMARY_SLOT.
// `device.disconnect` and `device.get_state` were `.strict()` before Step 2;
// they remain strict so unknown fields still fail INVALID_INPUT, and `slot`
// is the only non-error addition.
// `slot: 'auto'` (VMCP-02.05) — resolve the target slot id from the persisted
// deviceId ↔ physical-side bindings. The handler maps `physicalSide: 'left'`
// → slot id `'left'` and `'right'` → `'right'`. When no binding exists for
// the deviceId, the handler surfaces NO_PERSISTED_BINDING so the caller can
// fall back to the explicit slot-id flow (and the side-ID ritual).
const DeviceConnectInput = z.object({
  deviceId: z.string().min(1),
  slot: SlotIdSchema,
});

const DEVICE_CONNECT_DESCRIPTION =
  'Connect to a device discovered by a prior device.scan. `slot` identifies ' +
  "which slot the device binds to (default: 'primary'). Pass slot: 'auto' to " +
  'resolve the slot from the persisted deviceId ↔ physical-side binding ' +
  '(written by slot.bind) — the device routes to slot `left` or `right` ' +
  'based on the saved side. Returns NO_PERSISTED_BINDING when the deviceId ' +
  "has no saved binding and slot is 'auto'; fall back to an explicit slot id " +
  'plus the side-ID ritual in that case. The device must accept the connection ' +
  '(a first pairing asks the lifter on the device), so the call can take up to ' +
  '30 s; a refusal or no answer returns CONNECTION_REFUSED and is never retried ' +
  'automatically. `stateConfirmed: false` on success means setters will refuse ' +
  'with DEVICE_STATE_UNKNOWN until the device reports its settings.';

const DeviceDisconnectInput = z
  .object({
    slot: SlotIdSchema,
  })
  .strict();

const DeviceSetChainsInput = z.object({
  lbs: z.number().int().min(0).max(100),
  slot: SlotIdSchema,
});

// `device.set_eccentric` — the underlying SDK call (`client.setEccentric`) takes
// a value in POUNDS, not percent. The historic param name `percent` was a
// misnomer carried over from the firmware doc; VMCP-02.04 renames to
// `overloadLbs` and keeps `percent` as a deprecated alias for one release so
// pre-rename callers continue to work with a logged warning.
const DeviceSetEccentricInput = z
  .object({
    overloadLbs: z.number().int().min(-195).max(195).optional(),
    percent: z.number().int().min(-195).max(195).optional(),
    slot: SlotIdSchema,
  })
  .refine((v) => v.overloadLbs !== undefined || v.percent !== undefined, {
    message: 'device.set_eccentric requires `overloadLbs` (preferred) or `percent` (deprecated).',
  });

const DeviceGetStateInput = z
  .object({
    slot: SlotIdSchema,
  })
  .strict();

/**
 * Default inactivity-watchdog threshold for guided-load AUTO-created sets
 * (VMCP-02.15). 30s is short enough to reap a failed engagement quickly
 * but accommodates the firmware's ~10-18s armed → active ceremony plus a
 * brief settle. Manual `set.start` callers control their own inactivity
 * via `watch.inactivityTimeoutMs` and remain unaffected.
 */
const GUIDED_LOAD_DEFAULT_INACTIVITY_MS = 30_000;

/**
 * Display name of the one mode the firmware's direct-load flow is confirmed to
 * enter from (VMCP-02.90). Read through `TrainingModeNames` — the same table
 * that puts the mode name into `DeviceSnapshot.trainingMode`, so the gate
 * compares like with like. A function, not a module-level const, so the lookup
 * happens on call rather than at import.
 */
function weightTrainingName(): string {
  return TrainingModeNames[TrainingMode.WeightTraining];
}

/**
 * Fallback concentric weight for the mount-load check when the slot's
 * current setting is unknown at the moment `device.set_eccentric` is called
 * (VW-274) — a conservative assumption, not a reading. The device's own
 * settable ceiling (`DeviceSetWeightInput` max) is the worst case that could
 * be true; understating it as 0 would let a real risk pass unchecked.
 */
const UNKNOWN_CONCENTRIC_WEIGHT_LBS = 200;

/**
 * Isokinetic work is effort at a set speed with no weight to cap it, so the return window holds
 * every isokinetic write back like a max test (VW-1002), and a change into Isometric with it
 * (VW-1024); a positive overload keeps its own wording.
 */
async function assertIsokineticAllowed(
  state: ServerState,
  slot: SlotState,
  overloadLbs = 0,
): Promise<void> {
  const work: GuardedWork = overloadLbs > 0 ? 'eccentric_overload' : 'max_test';
  await assertOutsideReEntryWindow(state.store, work, cableLifter(slot.live));
}

/** Every target slot is checked before any write, so a refusal leaves both sides untouched. */
async function assertCascadeOutsideWindow(
  state: ServerState,
  plan: CascadePlan,
  slotIds: readonly string[],
): Promise<void> {
  const work = cascadeGuardedWork(plan);
  if (work === null) return;
  for (const slotId of slotIds) {
    await assertOutsideReEntryWindow(state.store, work, cableLifter(getSlot(state, slotId).live));
  }
}

function cascadeGuardedWork(plan: CascadePlan): GuardedWork | null {
  if (plan.mode !== undefined && isMaxTestMode(TrainingModeNames[plan.mode])) return 'max_test';
  return (plan.eccentricPercent ?? 0) > 0 ? 'eccentric_overload' : null;
}

/** VW-1052: the load ceiling in force, or undefined when no limit is set. */
function loadCeiling(state: ServerState): number | undefined {
  return loadCeilingLbs({ lifterLimitLbs: state.config.loadLimitLbs });
}

/** VW-1112: what a refusal on a shared bar needs to say what the limit comes to on it. */
function limitRefusal(state: ServerState): LoadLimitRefusal {
  return { limitLbs: loadCeiling(state), code: LOAD_LIMIT_ERROR_CODE };
}

/**
 * VW-1052: refuse, before any write, a change that raises weight, chains or
 * eccentric and would put the slot's combined peak over the lifter's load
 * limit. A change that only lowers settings always goes through.
 */
function assertSlotLoadWithinLimit(
  state: ServerState,
  slot: SlotState,
  change: LoadSettings,
): void {
  assertLoadChangeWithinLimit(loadCeiling(state), slot.live.snapshotDevice(), change);
}

/** VW-1052: guided load engages the cable, so its resulting peak must be under the limit. */
function assertGuidedLoadWithinLimit(state: ServerState, slot: SlotState, targetLbs: number): void {
  assertEngagedLoadWithinLimit(loadCeiling(state), slot.live.snapshotDevice(), {
    weightLbs: targetLbs,
  });
}

/** Each isokinetic eccentric weight is checked on its own: the mode has no base weight. */
function assertIsokineticWeightsWithinLimit(
  state: ServerState,
  weights: { eccConstWeightLbs?: number | undefined; eccOverloadWeightLbs?: number | undefined },
): void {
  const limit = loadCeiling(state);
  if (weights.eccConstWeightLbs !== undefined) {
    assertSettingWithinLimit(limit, weights.eccConstWeightLbs, 'isokinetic eccentric weight');
  }
  if (weights.eccOverloadWeightLbs !== undefined) {
    assertSettingWithinLimit(limit, weights.eccOverloadWeightLbs, 'isokinetic eccentric overload');
  }
}

/** Every target slot is checked before any write, so a refusal leaves both sides untouched. */
function assertCascadeWithinLoadLimit(
  state: ServerState,
  plan: CascadePlan,
  slotIds: readonly string[],
): void {
  const change: LoadSettings = {
    weightLbs: plan.weightLbs,
    chainsLbs: plan.chainsLbs,
    eccentricLbs: plan.eccentricPercent,
  };
  for (const slotId of slotIds) {
    assertSlotLoadWithinLimit(state, getSlot(state, slotId), change);
  }
}

/**
 * Refuse or warn before writing an eccentric overload that adds load above
 * the concentric weight (VW-274). The vendor's own docs call the added
 * amount "configurable up to unlimited under Advanced User Mode", so the
 * anchor — not the firmware — is the limiting factor once overload is
 * requested. A non-positive overload (assisted eccentric, or none) never
 * raises the peak above the concentric weight and is not gated here.
 */
function enforceEccentricMountLoad(
  state: ServerState,
  slot: SlotState,
  overloadLbs: number,
): string | null {
  if (overloadLbs <= 0) return null;
  const concentricLbs = slot.live.snapshotDevice().weightLbs ?? UNKNOWN_CONCENTRIC_WEIGHT_LBS;
  const peakLbs = concentricLbs + overloadLbs;
  const verdict = checkMountLoad(
    state.config.mountRatingLbs,
    peakLbs,
    `eccentric overload peak (${concentricLbs} lb concentric + ${overloadLbs} lb overload)`,
  );
  if (verdict.refused) {
    throwSdkLike('INVALID_INPUT', verdict.refusalMessage as string);
  }
  return verdict.warning ?? null;
}

/**
 * Pin the velocity-loss thresholds on a guided-load watch (VW-266).
 *
 * The bridge mints the guided-load set inside a device event handler, which has
 * nowhere to report a refusal, so resolution happens here where the caller is
 * still listening. No plan intent is reachable: the session is auto-created on
 * `armed`, after this call, so a spec on this path must carry its own `pct` or
 * `intent`.
 */
function resolveGuidedLoadWatch(watch: WatchConfig): ResolvedWatchConfig {
  return {
    ...watch,
    notifyOn: watch.notifyOn.map((spec) => {
      if (spec.type !== 'velocity_loss_exceeded') return spec;
      const resolved = resolveVelocityLossSpec(spec, undefined);
      if (resolved === undefined) {
        throwSdkLike('INVALID_INPUT', VELOCITY_LOSS_NO_THRESHOLD_MESSAGE);
      }
      return resolved;
    }),
  };
}

const DeviceUnloadInput = z
  .object({
    slot: SlotIdSchema,
  })
  .strict();

// ── bilateral.cascade input ───────────────────────────────────────────────
//
// Bundles all four device setters across one-or-more slots. VMCP-02.27:
// the cascade enforces a FULL-SETTINGS contract — every call MUST supply
// `mode`, `weightLbs`, `eccentricOverloadLbs` (or the deprecated
// `eccentricPercent` alias), AND `chainsLbs`. Omitting a setter used to
// leave that setting at its prior firmware value, which silently carried
// stale state across cascades (e.g. chains lingering after a weight-only
// call). Requiring the complete set makes the cascade idempotent and its
// applied state fully specified. The handler enforces this at runtime
// (see `buildCascadePlan`) so the INVALID_INPUT message can name exactly
// which setters are missing rather than emitting a generic zod error.
//
// Field unit notes:
//   * `eccentricPercent` mirrors the underlying `client.setEccentric(percent)`
//     SDK shape (-195..+195, integer). The briefing called this `eccentricLbs`
//     but the SDK setter is a percent — renaming aligns the MCP surface
//     with the device's actual eccentric-overload control.
//   * `chainsLbs` is pounds (0..100), same range as `device.set_chains`.
//   * `weightLbs` is pounds (5..200), same range as `device.set_weight`.
//
// `slots` lacks the per-element `SlotIdSchema` regex (we use a permissive
// `z.string()`) so an unknown-but-syntactically-valid slot id surfaces from
// the handler as an INVALID_INPUT with the unbound slot listed by name —
// more diagnostic than zod's per-element regex error.
//
// `eccentricOverloadLbs` (preferred) and `eccentricPercent` (deprecated alias
// kept for one release per VMCP-02.04) both forward to the same SDK call;
// both cannot be present simultaneously.
const BilateralCascadeInput = z
  .object({
    slots: z.array(z.string().min(1)).optional(),
    mode: z.enum(SELECTABLE_MODE_NAMES).optional(),
    weightLbs: z.number().int().min(5).max(200).optional(),
    eccentricOverloadLbs: z.number().int().min(-195).max(195).optional(),
    eccentricPercent: z.number().int().min(-195).max(195).optional(),
    chainsLbs: z.number().int().min(0).max(100).optional(),
    abortOnFirstFailure: z.boolean().optional().default(false),
  })
  .strict()
  .refine((v) => !(v.eccentricOverloadLbs !== undefined && v.eccentricPercent !== undefined), {
    message:
      'bilateral.cascade accepts `eccentricOverloadLbs` (preferred) OR `eccentricPercent` (deprecated), not both.',
  });

// VW-1052: the lifter's load limit, from VMCP_LOAD_LIMIT_LBS at startup only; unset means none.
const COMBINED_LOAD_LIMIT_DESCRIPTION =
  ' LOAD LIMIT (VW-1052): per unit, only when `loadLimitLbs` is set (see `server.health`). A change that raises weight, chains or eccentric is refused as LOAD_LIMIT_EXCEEDED, before anything is written, when weight + chains + any positive eccentric overload would exceed it; a change that only lowers settings is never refused. Never clamped; no tool can raise it.';

const GUIDED_LOAD_LIMIT_DESCRIPTION =
  ' LOAD LIMIT (VW-1052): per unit, only when `loadLimitLbs` is set (see `server.health`). Refused as LOAD_LIMIT_EXCEEDED, before anything is written, when the target + held chains + any positive eccentric overload would exceed it, even if the unit already held more. Never clamped; no tool can raise it.';

const SETTING_LOAD_LIMIT_DESCRIPTION =
  ' LOAD LIMIT (VW-1052): per unit, only when `loadLimitLbs` is set (see `server.health`). Refused as LOAD_LIMIT_EXCEEDED, before anything is written, when the value exceeds it. Never clamped; no tool can raise it.';

const BILATERAL_CASCADE_DESCRIPTION =
  'Apply all four device setters (mode, weight, eccentric, chains) across one or more bound slots in a single call. ' +
  'Full-settings contract: every call MUST supply `mode`, `weightLbs`, `eccentricOverloadLbs`, and `chainsLbs` — omitting any is rejected with INVALID_INPUT naming the missing setters. This is deliberate: a partial cascade would leave the unset settings at their prior firmware value, silently carrying stale state (e.g. chains lingering after a weight-only call). Requiring the complete set makes each cascade idempotent and its applied state fully specified. ' +
  'Ordering within a slot (VW-162): the mode write goes FIRST and alone. When the requested mode differs from the one the device currently reports, the cascade waits for the device to echo it back before weight/eccentric/chains fire — those writes racing a mode change make the firmware fall back to the previous mode (observed twice on 2026-09-07: an Isokinetic cascade left one unit in Weight Training and the other in Idle). Weight, eccentric and chains then fire concurrently; slots run concurrently with each other so a failure on slot A does not block slot B. ' +
  'Each `results[i]` reports `modeEcho`: `confirmed` (with `echoedAfterMs`), `skipped` (mode unchanged, nothing to wait for), or `timeout`. On `timeout` the slot FAILS and its other setters are never issued — re-issue `device.set_mode` for that slot and read `device.get_state` before retrying. ' +
  `\`results[i].readBack\` (VW-1031) is what each unit reported after the writes, both units waited on in parallel for up to ${CASCADE_READ_BACK_TIMEOUT_MS} ms: \`mode\`, \`weightLbs\`, \`eccentricOverloadLbs\`, \`chainsLbs\`, any one \`unconfirmed\` if unreported, and \`timeout: true\` if a written field never came back. \`leftover\` lists load settings for the target mode that read non-zero though the request did not ask for them (eccentric, chains, inverse chains, damper); \`unconfirmed\` lists those unreported. Nothing clears a leftover: clear it before the lifter takes the handle. ` +
  'SHARED BAR (VW-1112): when the two units are on one bar, `barLoad` says the load from what each unit read back, the unit setting first: `40 lb each, ≈ 94 lb on the bar` on a weighed bar, `(stated)` when nobody weighed it at the rack, `40 lb each, bar weight not measured` with no bar number when the bar was never weighed, and no total when a unit read back nothing. Say the per-unit setting first and the total only with "on the bar". The load limit stays per unit; a refusal on a bar adds what the limit comes to on it. ' +
  '`stopped` means a release started, or a slot changed units, partway: `ok` is false, no unit got another write, and it lists per unit which settings were written and which were not, so the two sides may differ. ' +
  'When `abortOnFirstFailure: true`, setters within each slot run sequentially and the first rejection on any slot prevents subsequent setters from firing. ' +
  'Defaults `slots` to every currently-connected slot. Returns one `results[i]` entry per requested slot, with an `applied.<setter>` outcome for each of the four setters. ' +
  'Eccentric param: `eccentricOverloadLbs` is the preferred name (pounds added on the eccentric phase, -195..+195). The legacy alias `eccentricPercent` is accepted with a deprecation warning logged on use and will be removed in the next release. Isokinetic or Isometric adds `mountLoadWarning`. Isokinetic, Isometric and a positive eccentric overload are guarded, both sides checked before any write: ' +
  RE_ENTRY_GUARD_DESCRIPTION +
  COMBINED_LOAD_LIMIT_DESCRIPTION;

// `slot.swap` accepts no arguments — there are exactly two slot positions
// in the workspace today (PRIMARY_SLOT plus one user-allocated id), so the
// swap is unambiguous. `.strict()` rejects unknown fields so a typo like
// `{ slt: 'left' }` surfaces as INVALID_INPUT instead of being silently
// dropped.
const SlotSwapInput = z.object({}).strict();

/**
 * Default scan timeout when the input omits `timeoutMs`. Mirrors the schema
 * default (`DeviceScanInput.timeoutMs` defaults to 10000) but lives here as
 * a literal because zod's `.default()` only fires when the field is
 * omitted — `wrapHandler` calls `safeParse` which preserves explicit
 * `undefined` without coercion in some shapes. Centralising the constant
 * keeps the manager call site single-sourced.
 */
const DEFAULT_SCAN_TIMEOUT_MS = 10_000;

// ── Tool descriptions (SDK 0.6.0 mode-config setters) ────────────────────
//
// All 8 setters share two cross-cutting caveats from the on-device validation
// pass: (1) settings persist GLOBALLY across mode switches — flipping the
// device into a different training mode does not clear them — and (2) none of
// them draws a `modeConfirmation`, so the `await client.setX(...)` resolves on
// adapter.write completion, not on a device acknowledgement. The const-weight
// and overload-weight setters cause an audible device beep — possibly a
// firmware safety/range cue.

const DAMPER_LEVEL_DESCRIPTION =
  'Set the damper-mode resistance level (0-9). UI displays the value as N+1 (1-10). Settings persist globally across mode switches; no modeConfirmation is emitted by the device. Validated on-device 2026-05-06.';

const ASSIST_MODE_DESCRIPTION =
  'Toggle assist mode on/off. UI affordance lives in the Settings menu, not the idle screen. Settings persist globally across mode switches; no modeConfirmation is emitted by the device. Validated on-device 2026-05-06.';

const BAND_MAX_FORCE_DESCRIPTION =
  'Set the band-mode maximum-force ceiling (15-70 lbs). Pounds. Settings persist globally across mode switches; no modeConfirmation is emitted by the device. Validated on-device 2026-05-06.' +
  SETTING_LOAD_LIMIT_DESCRIPTION;

// VMCP-02.16: the five per-field isokinetic setters are @deprecated in favor
// of the single `device.configure_isokinetic` tool. They stay registered for
// one release so existing callers keep working; the deprecation prefix steers
// the model toward the combined tool (one description, one call per slot).
const ISOKINETIC_DEPRECATION =
  '@deprecated — prefer device.configure_isokinetic. Refused as RE_ENTRY_WINDOW in a return window, like it. ';

const ISOKINETIC_TARGET_SPEED_DESCRIPTION =
  ISOKINETIC_DEPRECATION +
  'Set the isokinetic target speed (0-2000 mm/s, step 10). Input is millimeters/second; the device UI displays the value in meters/second (input ÷ 1000). Settings persist globally across mode switches; no modeConfirmation is emitted by the device. Validated on-device 2026-05-06.';

const ISOKINETIC_ECC_MODE_DESCRIPTION =
  ISOKINETIC_DEPRECATION +
  'Set the isokinetic eccentric mode ("isokinetic" or "constant"). Settings persist globally across mode switches; no modeConfirmation is emitted by the device. Validated on-device 2026-05-06.';

const ISOKINETIC_ECC_SPEED_LIMIT_DESCRIPTION =
  ISOKINETIC_DEPRECATION +
  'Set the isokinetic eccentric speed limit (0-2000 mm/s, step 10). 0 = auto. Settings persist globally across mode switches; no modeConfirmation is emitted by the device. Validated on-device 2026-05-06.';

const ISOKINETIC_ECC_CONST_WEIGHT_DESCRIPTION =
  ISOKINETIC_DEPRECATION +
  'Set the isokinetic eccentric constant weight (0-200 lbs). Pounds. Note: the device emits an audible beep when this is set on a connected device — possibly a safety/range cue from the firmware; the command itself succeeds. Settings persist globally across mode switches. Validated on-device 2026-05-06.' +
  SETTING_LOAD_LIMIT_DESCRIPTION;

const ISOKINETIC_ECC_OVERLOAD_WEIGHT_DESCRIPTION =
  ISOKINETIC_DEPRECATION +
  'Set the isokinetic eccentric overload weight (0-200 lbs). Pounds. Note: the device emits an audible beep when this is set on a connected device — possibly a safety/range cue from the firmware; the command itself succeeds. Settings persist globally across mode switches. Validated on-device 2026-05-06.' +
  SETTING_LOAD_LIMIT_DESCRIPTION;

const CONFIGURE_ISOKINETIC_DESCRIPTION =
  'Configure isokinetic mode in one call (VMCP-02.16) — replaces the five per-field device.set_isokinetic_* setters. ' +
  '`targetSpeedMmPerSec` (0-2000, step 10) and `eccMode` ("isokinetic" | "constant") are required; ' +
  '`eccSpeedLimitMmPerSec` (0-2000, 0 = auto), `eccConstWeightLbs` (0-200), and `eccOverloadWeightLbs` (0-200) are optional and only written when supplied. ' +
  'Use `eccConstWeightLbs` with `eccMode: "constant"` and `eccOverloadWeightLbs` with the overload variant. Speeds are mm/s (UI shows m/s = input ÷ 1000); weights are pounds. ' +
  'Caveats (apply to every field): settings persist globally across mode switches and the firmware emits no modeConfirmation echo, so coercion checks expire silently. ' +
  'Setting either eccentric weight makes the device emit an audible beep — a firmware safety/range cue; the command still succeeds. Validated on-device 2026-05-06. ' +
  '`mountLoadWarning` names the anchor peak when no rating covers it; a warning, never a refusal. ' +
  'Isokinetic work counts as a max test (VW-1002). ' +
  RE_ENTRY_GUARD_DESCRIPTION +
  ' Each eccentric weight is checked on its own:' +
  SETTING_LOAD_LIMIT_DESCRIPTION;

const START_GUIDED_LOAD_DESCRIPTION =
  'ENGAGEMENT / LOAD STATE layer (see docs/vocabulary.md). @experimental — Trigger the firmware "direct-load" flow at the supplied target weight (5-200 lbs). The SDK sets the target weight, triggers the flow, then polls device status every 500ms for 18s post-trigger; transitions (armed → countdown → engaging → active) are surfaced via the bridge. The bridge also auto-creates a session+set on entry so subsequent rep_boundary / set_boundary events are properly attributed (closes Bugs 28/29). Polling intervals can be overridden for diagnostics but rarely need adjustment.\n\n**Auto-unload (VMCP-02.06):** Before the direct-load trigger fires, this tool invokes the unload primitive (mode-bounce: Damper → WeightTraining) on the target slot. The firmware\'s direct-load flow only emits the visible countdown ceremony when the cable is fully unloaded at trigger time; pre-unloading is idempotent and ensures the ceremony fires regardless of the slot\'s prior state. To skip auto-unload (e.g., for diagnostics), pass `skipUnload: true`.\n\n**Weight Training gate (VMCP-02.90):** this is the ENGAGEMENT / LOAD STATE layer\'s engagement ceremony, and it requires the Weight Training mode — guided load is confirmed to enter from Weight Training and NOT from Damper, where the ceremony holds at `armed` for the full 18s poll window, times out, and leaves a junk auto-created set behind. From any other selectable mode the tool refuses with `GUIDED_LOAD_MODE_MISMATCH` naming the current mode, before anything is written; no other mode has been tested, so the allowlist is exactly one mode wide. Pass `autoSwitchMode: true` to have the tool switch to Weight Training as part of engaging: it waits for the device to echo the new mode (a `MODE_ECHO_TIMEOUT` error and no trigger if the echo never lands) and still runs the pre-trigger unload, so the ceremony starts from a slack cable. Default is `false` on purpose — a lifter who selected Damper on the unit chose it.\n\n**Idle preflight (VMCP-02.45):** if the device is in `Idle` (e.g. fresh boot/wake), this tool first issues `set_mode(WeightTraining)` and skips the unload — the firmware suppresses telemetry in Idle and the Workout.STOP unload does not establish a mode, so without this the trigger lands on a device that falls back to Idle and never engages (silent inactivity_timeout). A failed mode-set surfaces as a structured error instead.\n\nFailure detection: if `guided_load_state` emits `phase: active` immediately (no prior `countdown` or `engaging` event), the device skipped the ceremony despite the unload — call `device.unload` explicitly and re-trigger.\n\n**Read-back (VMCP-02.88):** `ok: true` reports only that the write completed; `read_back` reports what was observed afterwards. The tool waits up to the mode-echo window for the device to report a phase, then returns `verdict` (`confirmed` / `unconfirmed`), `source` (`device` / `server`), `observed_phase` and `waited_ms`. Only `countdown`, `engaging` and `active` are device-sourced — `armed` is reported identically whether the device answered or the SDK synthesised it on the trigger write, so it confirms nothing and comes back as `unconfirmed` with the reason spelled out. `ceremony_skipped: true` marks the device reporting engagement with no countdown observed first. A phase outside the active set after the trigger is a `GUIDED_LOAD_NOT_ARMED` error, not a success. The window bounds "did the device answer", NOT "did the load engage" — engagement waits on a person pulling the cable and is confirmed by the `guided_load_state` channel event.\n\n**Exercise attribution (VMCP-02.13):** pass `exerciseName` (and optionally `exerciseId`) so the auto-created session is filterable by exercise post-hoc instead of the generic "Guided Load (auto)". Ignored when an explicit `session.start` is already active on the slot — that session is reused as-is.\n\n**Set-level intent (VW-168a):** the set is created for you on `armed`, before any `set.start` could run, so pass `isWarmup: true` for a guided-load warm-up and `watch` (the same shape `set.start` takes) for mid-set notifications. Without them the set records as a working set with no watch, and a warm-up ramp done this way pollutes progression scoring. A `watch.inactivityTimeoutMs` replaces `inactivityTimeoutSeconds` for this set. Both are ignored when a set is already recording on the slot.' +
  GUIDED_LOAD_LIMIT_DESCRIPTION;

const EXIT_GUIDED_LOAD_DESCRIPTION =
  '@experimental — Exit the firmware "direct-load" flow. Writes the exit command and stops the SDK polling loop. The bridge will emit a `guided_load_state` event with `phase: "exited"`. Returns NOT_IN_GUIDED_LOAD if the slot is not in an active guided-load phase (armed/countdown/engaging/active) and has not timed out. After a timeout (VW-998) the unit may have engaged once the poll window closed, so the call unloads first, then writes the exit and reaps the auto-created set: `read_back` is then the unload read-back, `confirmed` only when the device reported the release. ' +
  '**Read-back (VMCP-02.88):** `ok: true` reports only that the write completed. `read_back.verdict` is always `unconfirmed` with `source: "server"`, because the SDK stops the status poll BEFORE writing the exit — no device-sourced observation of the exit exists to have. A phase still inside the active set afterwards is a `GUIDED_LOAD_EXIT_UNCONFIRMED` error rather than a success. The exit also releases the motor (SDK 0.15.0+), but nothing confirms that release; `device.unload` is the release the device confirms.';

const SET_ECCENTRIC_DESCRIPTION =
  'Set the eccentric overload weight on the device. `overloadLbs` is the additional pounds applied during the eccentric (return) phase of each rep, on top of the base `setWeight` value. Range -195..+195 in pound steps; positive values add load on the eccentric, negative values reduce it (assisted eccentric). ' +
  'The legacy `percent` param is accepted as a deprecated alias for one release and will be removed in the next major; the value semantics are identical (it was mis-named — the underlying SDK call has always taken pounds, not a percent of base weight). ' +
  "No `modeConfirmation` is emitted by the firmware; the call resolves on BLE-write completion. Field-level coercion is correlated against the device's `eccentricPercentTenths` echo within COERCION_WINDOW_MS. " +
  'MOUNT LOAD (VW-274): a positive `overloadLbs` adds to the concentric weight to produce the true anchor peak — "configurable up to unlimited" per the vendor, so the anchor is the limiting factor, not the displayed weight. The concentric weight is read from the slot\'s live device state; when that read is unavailable (no state dump yet), the check assumes the device\'s own 200 lb settable ceiling instead of 0 — a conservative stand-in, never a real reading, that makes the gate MORE likely to refuse rather than silently pass an unknown weight. Refused as INVALID_INPUT, BEFORE the write, when the resulting peak exceeds a configured `VMCP_MOUNT_RATING_LBS`; the refusal names the peak (concentric + overload), never the displayed weight alone. With no rating configured, `mountLoadWarning` in the result says the envelope is UNKNOWN — a warning, never a refusal. `null` when a non-positive `overloadLbs` is requested (it cannot raise the peak) or when a configured rating already covers it. ' +
  'COST FRAMING (VW-303): a positive `overloadLbs` is a stimulus-cost knob, not a growth multiplier — the largest available synthesis found chronic strength and hypertrophy adaptations statistically similar to constant-load training, while acutely raising lactate, growth hormone, RPE and eccentric-phase muscle activation for the same result (see `coaching.explain { topic: "live.eccentric_overload_cost" }` for the full citation and caveats). ' +
  RE_ENTRY_GUARD_DESCRIPTION +
  COMBINED_LOAD_LIMIT_DESCRIPTION;

const UNLOAD_DESCRIPTION =
  'Drive the device into a fully-unloaded mechanical state by issuing a mode-bounce (Damper → WeightTraining). ' +
  "This is the prerequisite for `device.start_guided_load`'s visible countdown ceremony — a cable still under tension at trigger time makes `start_guided_load` short-circuit to `phase: active` with no countdown and no assisted-eccentric ramp. " +
  'Mechanism: a Damper write slackens the cable, then a WeightTraining write returns the unit to the strength screen. ' +
  'SHARED BAR (VW-1005): when the other unit is on the same bar, or nothing says how the two units are joined, both are unloaded in the same call, written together, however far apart their sets began. The result then adds `sides`, one verdict per side with any side not confirmed first, and a `message` (Released both units) or a `warning` to read to the lifter at once. Only this unit is released when the setup card says each unit has its own handle or the lift uses one unit, or when each unit was given a different `lifter` name in this workout. ' +
  'Idempotent — safe to call on an already-unloaded device. Note: `device.start_guided_load` auto-invokes unload before triggering the direct-load flow, so explicit `device.unload` is only needed for callers driving custom flows that bypass `start_guided_load`. ' +
  'After a guided-load timeout, a reconnect from a drop while the cable may have been loaded, or a connect with no motor report, `load_state` reads `unknown` until the device reports a release; a confirmed unload here is that report (VW-998, VW-1012, VW-1026). ' +
  'It also ends a guided load that timed out or was cut off by a drop; after such a drop a reported release alone does not settle `load_state`, so call this (VW-1193). ' +
  'When called while a guided-load flow is active (phase armed/countdown/engaging/active), this also drives `exitGuidedLoad` and reaps the auto-created session/set, so `device.get_state` reports `load_state: unloaded` / `guided_load.phase: exited` and a terminal `guided_load_state` channel event (outcome: ended) is published — no separate `device.exit_guided_load` call is needed (VMCP-02.41). ' +
  '**Read-back (VMCP-02.88):** `read_back.verdict` is `confirmed` with `source: "device"` when the device reported the motor release, and `unconfirmed` when it did not. Unconfirmed means the cable is unverified: call again, and confirm by eye before loading a lifter; go by the verdict, not by `observed_load_state`. When the call tore down a live guided-load flow and the phase is still inside the active set afterwards, that is an `UNLOAD_UNCONFIRMED` error rather than a success.';

const DeviceExitGuidedLoadInput = z
  .object({
    slot: SlotIdSchema,
  })
  .strict();

const SEND_RAW_DESCRIPTION =
  'DIAGNOSTIC ONLY. Writes arbitrary bytes to the connected device via the lowest-level BLE write. No opcode validation, no semantic checks — the caller owns byte semantics. Can put the device in unexpected state, drain battery, or cause unintended motor movement. Use ONLY with explicit user request, typically to drive an on-device validation campaign that needs bytes the high-level SDK does not expose. Requires `confirm: true`. Disabled in mock-adapter mode (returns MOCK_NOT_SUPPORTED). Each invocation is logged to the debug ring buffer (visible via debug.recent_events) with the hex echo for audit.';

const SCAN_DESCRIPTION =
  'Discover Voltra devices over BLE and return them as `devices`. Nothing is connected — pass a returned `deviceId` to device.connect. `timeoutMs` (min 1000, default 10000) is the scan window and the call blocks for it. device.connect looks its `deviceId` up in the MOST RECENT scan result only, so a DEVICE_NOT_FOUND from connect means the device has fallen out of (or never entered) the last scan — re-scan and retry.';

const SET_PASSIVE_SCAN_DESCRIPTION =
  'Turn the background BLE scanner on or off (off at server start). While on, a newly-seen Voltra publishes a `voltras_available` channel event; `intervalSeconds` (5-600) sets the sweep period. The scanner skips its window entirely while any slot is connected, so it never fights device.scan or device.connect for the adapter — do not rely on it to notice a device while one is already up. Idempotent in both directions. Returns `{ ok, enabled, intervalSeconds }` when enabling and `{ ok, enabled: false }` when disabling.';

const DISCONNECT_DESCRIPTION =
  'Drop the BLE link for one slot. Best-effort returns the device to Idle and stops its motor first so it leaves any active workout and shows its home screen; when those writes fail or do not end within 2 seconds the link is dropped without them, and `load_state` reads `unknown` after a reconnect until the device reports a release (VW-1228). `slot` defaults to `primary`, which survives the disconnect with a fresh client and a fresh LiveState so the next device.connect works; any other slot is removed outright and frees its place against the slot cap. A disconnect against an already-idle primary slot is a true no-op and still returns `{ ok: true }`. An error from the underlying disconnect is rethrown only AFTER slot teardown, so the bookkeeping is clean either way. `DISCONNECT_TIMEOUT` means the link itself did not close: the unit is still connected and may be loaded. Does NOT close an open session; call set.end and session.end first. A set still open on a slot that is removed is saved as it stands; on `primary` it stays open, so call set.end.';

const SET_WEIGHT_DESCRIPTION =
  'SETTINGS layer (see docs/vocabulary.md): set the base training weight for one slot (5-200 lbs, integer). This is a SETTING, not a load engagement: the firmware holds the previously-engaged load until the cable goes slack, so a change made under tension does not apply to the rep in progress or to the remainder of the current set (VW-170). When the change is made under tension — a set is active, or `load_state` reads `loaded` or `unknown` — the result carries a `weightChangeWarning` sentence saying so; the write still goes through and this is never an error. `weightChangeWarning` is null otherwise. The value is snapshotted into the set header at set.start, so set the weight BEFORE set.start or the recorded set carries the old number (VW-165). A device-side coercion (the firmware landing somewhere other than the requested value) surfaces asynchronously as a `setting_coerced` channel event, never as an error here — confirm with device.get_state.' +
  COMBINED_LOAD_LIMIT_DESCRIPTION;

const SET_MODE_DESCRIPTION =
  'TRAINING MODE layer (see docs/vocabulary.md): set the training mode on ONE slot. `mode` is a TrainingMode name; `Idle` is not selectable and is rejected with INVALID_INPUT. For Isokinetic and every other non-WeightTraining mode, set the mode HERE per slot FIRST and then cascade the remaining settings — a bilateral.cascade carrying a non-WeightTraining mode silently reverts both units (VW-162). Rowing routes through the SDK rowing entry automatically; use device.enter_row_mode + device.start_row when a distance preset is needed. The call resolves on BLE-write completion, not on a device acknowledgement, so read device.get_state and compare `requested_mode` against `active_mode` before starting a set. ' +
  'Isokinetic or Isometric: `mountLoadWarning` names the anchor peak when no rating covers it, never a refusal. Isokinetic and Isometric count as a max test; leaving them is never held. ' +
  RE_ENTRY_GUARD_DESCRIPTION;

const SET_CHAINS_DESCRIPTION =
  'Set the chains contribution for one slot (0-100 lbs, integer). Chains are a MODIFIER layered on the base weight, not a mode of their own. The firmware caps chains at the current base weight, so a request above it comes back as a `setting_coerced` channel event at the capped value rather than as an error here. The ramp DIRECTION across the rep is contested (open in workout-analytics KNOWN-ISSUES) — do not tell the user which end of the range is heavier. Confirm the applied value with device.get_state (`chainSettingLbs`).' +
  COMBINED_LOAD_LIMIT_DESCRIPTION;

const GET_STATE_DESCRIPTION =
  "Read one slot's current device state. Call it after EVERY setter (a bilateral.cascade reports its own `readBack`): the setters resolve on BLE-write completion rather than on a device acknowledgement, so this is the only confirmation a single setter actually landed. Fields are FLAT, not nested — `weightLbs`, `chainSettingLbs`, `active_mode`, `requested_mode`, `load_state`, `mode_revert_latched`. VW-156 vocabulary: SETTINGS (`weightLbs`, `chainSettingLbs`) are what the device will apply next; MODE splits into what was asked for (`requested_mode`) and what the device reports (`active_mode`); `motor_state` is the unit's last report, so act on `load_state`, not on it; `load_state` is the mechanical state of the cable and is independent of both: `loaded` while the device reports the motor engaged (ordinary sets included) or a guided load or rowing is active, `unloaded` on a live connection only when the device reports it released, and `unknown` when it has not reported either, or since a guided-load timeout or a drop that may have left the cable loaded: treat `unknown` as loaded, and `load_note` says how to check and release it; the SET LIFECYCLE (session.start / set.start / set.end) is recording state this tool neither reads nor drives. `mode_revert_latched` means the device bounced back out of the requested mode. Values are the preserved last-known ones across a disconnect window rather than defaults, and a delayed drop advisory is drained into `disconnect_notice` exactly once. `connectionState: awaitingAcceptance` means a connect is waiting for the lifter to accept it on the device; `state_confirmed: false` means the device has not yet reported its settings on this connection, and setters refuse with DEVICE_STATE_UNKNOWN until it does. `listener_faults` appears only after a device event handler failed on this slot: a count per event name, where each failure may have dropped a rep or set event; the server log carries the error.";

type Placeholders = Map<string, RegisteredTool>;

/**
 * Swap the `STARTING` placeholder callback for `name` with `handler`. No-op
 * (with a warning that surfaces in tests) when the placeholder is absent —
 * Wave 4 may rearrange the bootstrap order, but the contract here is that a
 * missing placeholder is a bug, not a runtime crash.
 */
function install<S extends z.ZodObject>(
  placeholders: Placeholders,
  name: string,
  schema: S,
  handler: (args: unknown, extra?: unknown) => Promise<ToolResult>,
  description?: string,
): void {
  const reg = placeholders.get(name);
  if (reg === undefined) {
    // A debug-gated tool has no placeholder by design when VMCP_DEBUG_TOOLS is off.
    if (isDebugGatedTool(name)) return;
    // Logged at warn so the regression is surfaced in tests + production.
    // We intentionally do not throw — a missing placeholder for one tool
    // should not block registration of the rest. `no-console` permits
    // `console.warn` per `eslint.config.mjs`, so this is allowed.
    console.warn(`registerDeviceTools: no placeholder found for ${name}`);
    return;
  }
  // Pass the real `paramsSchema` alongside the callback. The bootstrap
  // placeholder schema (`z.object({}).passthrough().shape`) loses passthrough
  // semantics through `.shape`, so the SDK silently strips ANY input field
  // when the schema is left unchanged — every tool with a required arg
  // would fail with INVALID_INPUT until this swap runs.
  const updates: Record<string, unknown> = {
    paramsSchema: schema.shape,
    callback: handler as never,
  };
  if (description !== undefined) {
    updates.description = description;
  }
  reg.update(updates as never);
}

/**
 * Register the eight `device.*` tools by hot-swapping their startup
 * placeholders. Pass-through type erasure on `update`'s callback parameter is
 * intentional: `wrapHandler` guarantees a `ToolResult`-shaped return, but
 * the SDK's `update<InputArgs>` is generic over a `ZodRawShape` we don't
 * thread through. Casting the handler at the install seam keeps the
 * tool-side code typed without bleeding SDK internals into every callsite.
 */
export function registerDeviceTools(
  _server: McpServer,
  state: ServerState,
  placeholders: Placeholders,
  self?: ClientId,
): void {
  // device.scan — manager-level discovery. Wraps the user's `timeoutMs` in
  // a `ScanOptions` object so the SDK is never called with a bare number.
  // Returns the discovered devices straight through.
  install(
    placeholders,
    'device.scan',
    DeviceScanInput,
    wrapHandler(DeviceScanInput, async (input) => {
      const timeout = input.timeoutMs ?? DEFAULT_SCAN_TIMEOUT_MS;
      const devices = await state.manager.scan({ timeout });
      return { devices };
    }),
    SCAN_DESCRIPTION,
  );

  // device.set_passive_scan — toggle the background BLE scanner that
  // emits `voltras_available` channel events when newly-seen Voltras
  // appear (VMCP-02.19). Off-by-default at server start. Coexists with
  // the manual `device.scan` tool; the passive scanner skips its window
  // when any slot is currently connected (BLE-adapter conflict
  // avoidance — see passive-scanner.ts for rationale).
  install(
    placeholders,
    'device.set_passive_scan',
    DeviceSetPassiveScanInput,
    wrapHandler(DeviceSetPassiveScanInput, async (input) => {
      if (input.enabled) {
        // Each scan claims the units too, but a refusal there would reach nobody.
        state.unitOwner?.claim();
        const ctx: PassiveScanContext = {
          isAnyDeviceConnected: () => countConnectedSlots(state) > 0,
          scan: makeManagerScan(state.manager),
          onNewlySeen: (devices) => {
            state.channels.publish(buildVoltrasAvailablePayload(devices));
          },
        };
        const intervalMs =
          input.intervalSeconds !== undefined ? input.intervalSeconds * 1000 : undefined;
        startPassiveScan(state.passiveScan, ctx, intervalMs);
        return {
          ok: true,
          enabled: true,
          intervalSeconds: Math.round(state.passiveScan.intervalMs / 1000),
        };
      }
      stopPassiveScan(state.passiveScan);
      return { ok: true, enabled: false };
    }),
    SET_PASSIVE_SCAN_DESCRIPTION,
  );

  // device.connect — looks up the previously-discovered device by id and
  // hands it to `manager.connect`. Slot lifecycle (Step 3 of P0
  // dual-Voltras):
  //   * No `slot` arg: bind to PRIMARY_SLOT. ALREADY_CONNECTED if primary
  //     is live — the user must pass an explicit `slot` to bring up a
  //     second device.
  //   * Explicit `slot: 'primary'`: same rules as above.
  //   * Explicit `slot: <new-id>`: allocate the slot via `createSlot` so
  //     the new client gets its own LiveState (independent session/set/rep
  //     pipeline). Capped at MAX_SLOTS.
  //   * Explicit `slot: <existing-id>`: error — disconnect first or pick
  //     another slot.
  install(
    placeholders,
    'device.connect',
    DeviceConnectInput,
    wrapHandler(DeviceConnectInput, async (input) => {
      const slotId = resolveConnectSlotId(state, input.slot, input.deviceId);
      const isNewSlot = !state.slots.has(slotId);
      if (!isNewSlot) {
        const existing = getSlot(state, slotId);
        if (existing.client.isConnected) {
          if (slotId === PRIMARY_SLOT) {
            throwSdkLike(
              'ALREADY_CONNECTED',
              "Primary slot is already connected. Pass an explicit `slot` (e.g. 'left' or 'right') to connect a second device.",
            );
          }
          throwSdkLike(
            'ALREADY_CONNECTED',
            `Slot \`${slotId}\` is already connected. Use device.disconnect first or pick another slot.`,
          );
        }
      } else if (countConnectedSlots(state) >= MAX_SLOTS) {
        throwSdkLike(
          'SLOT_LIMIT_EXCEEDED',
          `Maximum of ${MAX_SLOTS} slots supported in this release.`,
        );
      }
      const device = state.manager.devices.find((d) => d.id === input.deviceId);
      if (device === undefined) {
        throwSdkLike(
          'DEVICE_NOT_FOUND',
          `No device with id ${JSON.stringify(input.deviceId)} in the last scan.`,
        );
      }
      // `manager.connect` returns the SDK's connected `VoltraClient`, which
      // is distinct from the parameter-less stub in the slot set at
      // bootstrap. For the primary slot we reassign and re-wire the event
      // bridge so onPerRep / onSettingsUpdate / onConnectionStateChange
      // land on the right object. For new slots we allocate via
      // `createSlot`, which self-wires the bridge against the new client
      // (see slot-manager.ts).
      const client = await connectAwaitingAcceptance(state, slotId, isNewSlot, device);
      // A disconnect that was still ending can have removed the slot meanwhile (VW-1232).
      if (isNewSlot || !state.slots.has(slotId)) {
        createSlot(state, slotId, client);
      } else {
        const slot = getSlot(state, slotId);
        // Unwire the existing bridge before swapping clients so listeners
        // on the stale handle can't fire mid-rebind, then re-wire against
        // the freshly-connected client.
        slot.unwireBridge?.();
        handOverLoadMark(state, slot, client);
        slot.client = client;
        // A stop still on the wire belongs to the old client and must not hold up this one.
        delete slot.releaseInFlight;
        slot.unwireBridge = wireBridgeForSlot(state, slot);
        // The bridge's onConnectionStateChange listener wires AFTER
        // `manager.connect` already fired the SDK's initial 'connected'
        // event, so LiveState never sees that transition and
        // `device.connected` stays false (dashboard header shows OFFLINE
        // while a set streams). `createSlot` compensates via
        // `seedConnectedState`; the primary-rebind path — the common
        // single-device case — missed it. Seed here too.
        seedConnectedState(slot);
      }
      // Refresh lastSeen on the persisted binding (if any) so a stale entry
      // surfaces in slot.bindings_list — VMCP-02.05.
      state.slotBindings.touch(input.deviceId);
      // For backwards compatibility we omit `slot` from the response when
      // the caller didn't pass `slot: 'auto'` — the existing single-device
      // contract was `{ ok: true, deviceId }`. The `auto` path surfaces the
      // resolved slot so the model can see which side the device routed to.
      const stateReport = connectStateReport(client.hasConfirmedState);
      if (input.slot === AUTO_SLOT) {
        return {
          ok: true,
          deviceId: input.deviceId,
          slot: slotId,
          resolvedFrom: 'persisted_binding',
          ...stateReport,
        };
      }
      return { ok: true, deviceId: input.deviceId, ...stateReport };
    }),
    DEVICE_CONNECT_DESCRIPTION,
  );

  // device.disconnect — graceful no-op when nothing is connected, otherwise
  // routes through `manager.disconnect(deviceId)` (the SDK manages adapter
  // teardown). Does not call `manager.dispose()` — that would tear down the
  // shared adapter for every connection (and for future scans).
  //
  // Slot lifecycle (Step 3 of P0 dual-Voltras):
  //   * No `slot` arg or `slot: 'primary'`: BLE-disconnect, then
  //     `resetPrimarySlot` so the slot persists with a fresh client + fresh
  //     LiveState (so the next single-device `device.connect` works).
  //   * `slot: <other>`: BLE-disconnect, then `removeSlot` — the slot
  //     ceases to exist, freeing the soft cap for a future allocation.
  //
  // Deliberately unfenced (VW-232): a half-torn-down BLE link is worse than finishing.
  install(
    placeholders,
    'device.disconnect',
    DeviceDisconnectInput,
    wrapHandler(DeviceDisconnectInput, async (input) => {
      const unit = bindUnit(getSlot(state, input.slot));
      return disconnectOnce(unit.client, () => disconnectUnit(state, unit));
    }),
    DISCONNECT_DESCRIPTION,
  );

  // device.set_weight — direct passthrough to the SDK; the schema clamps
  // input to the device-allowed range so the SDK never sees out-of-band lbs.
  // Wrapped in `trackedSetterCall` so the bridge can correlate a subsequent
  // settings-update echo at `baseWeight !== input.lbs` into a
  // `setting_coerced` channel event (F2/F3). VMCP-02.40: source from the
  // settings-update echo (`baseWeight`, whole lbs) rather than the state dump
  // (`weightLbsTenths`, ×10, a lazily-refreshed firmware-internal effective
  // weight) — the echo is the only signal that reliably reflects user-set
  // weight per-write.
  install(
    placeholders,
    'device.set_weight',
    DeviceSetWeightInput,
    wrapHandler(DeviceSetWeightInput, async (input) => {
      // Read the tension state BEFORE the write: it describes the moment the
      // change was requested, which is the moment the firmware decides whether
      // to hold the old load (VW-170).
      const warning = weightChangeWarning(state, input.slot);
      await refusingWithBarNote(state, [input.slot ?? PRIMARY_SLOT], limitRefusal(state), () =>
        setSlotWeight(state, input.slot, input.lbs),
      );
      return { ok: true, weightChangeWarning: warning };
    }),
    SET_WEIGHT_DESCRIPTION,
  );

  // device.set_mode — input is the enum NAME; map back to the SDK numeric
  // value before calling. `Idle` is excluded by the schema (EC-05), so by
  // the time we reach the body the lookup is guaranteed to land on a
  // valid `TrainingMode` member.
  //
  // <Bug-22> Per A10 mode-hierarchy research: the SDK encapsulates the
  // correct primitive for Rowing — `client.setMode(Rowing)` auto-routes
  // to enterRowMode + startRow (Just Row, no preset). MCP callers that
  // need a distance preset can still use `device.start_row` directly.
  // Either way, the strength-arm primitive is NEVER written for Rowing —
  // firmware would silently reinterpret it as a strength session, reverting
  // the rowing flow. HIGH safety.
  install(
    placeholders,
    'device.set_mode',
    DeviceSetModeInput,
    wrapHandler(DeviceSetModeInput, async (input) => {
      const value = (TrainingMode as unknown as Record<string, number>)[input.mode];
      const slot = getSlot(state, input.slot);
      if (isMaxTestMode(input.mode)) await assertIsokineticAllowed(state, slot);
      const mountLoadWarning = modeMountLoadWarning(state.config.mountRatingLbs, input.mode);
      await slot.client.setMode(value as TrainingMode);
      // VW-163: an explicit mode write is a user request, so the guard must
      // watch it. Without this the guard never learned about the recovery
      // cascade and a latched revert survived every `device.set_mode`,
      // blocking set.start until the session was cycled.
      slot.modeRevertGuard.arm(value as TrainingMode);
      return mountLoadWarning === null ? { ok: true } : { ok: true, mountLoadWarning };
    }),
    SET_MODE_DESCRIPTION,
  );

  // <Bug-22> Stage 1 of Rowing entry — opens the Just-Row / Distance
  // sub-menu without engaging resistance. The slot's client must be
  // connected; otherwise the SDK throws `NotConnectedError`, which
  // `wrapHandler` maps to a structured tool error.
  install(
    placeholders,
    'device.enter_row_mode',
    DeviceEnterRowModeInput,
    wrapHandler(DeviceEnterRowModeInput, async (input) => {
      await getSlot(state, input.slot).client.enterRowMode();
      return { ok: true };
    }),
    'Open the Voltra rowing sub-menu (stage 1 of 2). Must be followed by ' +
      'device.start_row to commit into a live rowing session. The cable will ' +
      'NOT engage between these two calls.',
  );

  // <Bug-22> Stage 2 of Rowing entry — commits the preset-screen selection and
  // schedules SDK-side reasserts at +750/+1750/+3000 ms. `distance`
  // defaults to `'JustRow'` (free row, no preset).
  install(
    placeholders,
    'device.start_row',
    DeviceStartRowInput,
    wrapHandler(DeviceStartRowInput, async (input) => {
      await getSlot(state, input.slot).client.startRow(input.distance);
      return { ok: true };
    }),
    'Commit into a live rowing session (stage 2 of 2). Requires a prior ' +
      'device.enter_row_mode. Distance presets are iPad-side stroke targets — ' +
      'the commit only selects the preset screen on the unit.',
  );
  // </Bug-22>

  // device.set_chains — passthrough; schema enforces 0–100 lbs. Wrapped in
  // `trackedSetterCall`: the firmware silently caps chains at weight, so a
  // request of 60 lbs against a 50-lb weight surfaces as `chains = 50` in the
  // settings-update echo (not 60) — that mismatch is exactly the F3 coercion
  // signal. VMCP-02.40: source from the echo (`chains`, whole lbs) rather than
  // the state dump (`chainTargetForceTenths`, ×10, a lazily-refreshed
  // firmware-internal effective chain force).
  install(
    placeholders,
    'device.set_chains',
    DeviceSetChainsInput,
    wrapHandler(DeviceSetChainsInput, async (input) => {
      const slot = getSlot(state, input.slot);
      assertSlotLoadWithinLimit(state, slot, { chainsLbs: input.lbs });
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_chains',
        [{ field: 'chains', requested: input.lbs }],
        () => slot.client.setChains(input.lbs),
      );
      return { ok: true };
    }),
    SET_CHAINS_DESCRIPTION,
  );

  // device.set_eccentric — passthrough; schema enforces -195..+195 in pound
  // steps. Wrapped in `trackedSetterCall` so a device-side coercion (firmware
  // safety ramp, etc.) surfaces as a `setting_coerced` channel event when
  // the post-write state dump disagrees with the requested value. The
  // earlier "assistMode=on enforces an ecc floor" hypothesis (F2 original
  // PM finding) was retracted 2026-05-11 after hardware re-validation —
  // see VMCP-01.35.
  //
  // VMCP-02.04 — preferred input is `overloadLbs`; `percent` is accepted as
  // a deprecated alias for one release and logs a warning on use.
  install(
    placeholders,
    'device.set_eccentric',
    DeviceSetEccentricInput,
    wrapHandler(DeviceSetEccentricInput, async (input) => {
      const slot = getSlot(state, input.slot);
      const value = input.overloadLbs ?? (input.percent as number);
      if (input.overloadLbs === undefined && input.percent !== undefined) {
        log.warn(
          'device.set_eccentric: `percent` param is deprecated, use `overloadLbs` instead. The legacy alias will be removed in the next release.',
        );
      }
      assertSlotLoadWithinLimit(state, slot, { eccentricLbs: value });
      if (value > 0) {
        await assertOutsideReEntryWindow(state.store, 'eccentric_overload', cableLifter(slot.live));
      }
      const mountLoadWarning = enforceEccentricMountLoad(state, slot, value);
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_eccentric',
        [{ field: 'eccentricPercentTenths', requested: value * 10 }],
        () => slot.client.setEccentric(value),
      );
      return { ok: true, mountLoadWarning };
    }),
    SET_ECCENTRIC_DESCRIPTION,
  );

  // ── SDK 0.6.0 mode-config setters ──────────────────────────────────────
  //
  // Each tool is a thin passthrough to the corresponding `client.setX`
  // method. SDK-side validation (range / step / mode-state) is the
  // authoritative gate: the MCP schema sanity-bounds the input, and any
  // rejection by the SDK surfaces through `wrapHandler`'s error mapping as
  // an `InvalidSettingError` (or `NotConnectedError` if disconnected).

  install(
    placeholders,
    'device.set_damper_level',
    DeviceSetDamperLevelInput,
    wrapHandler(DeviceSetDamperLevelInput, async (input) => {
      const slot = getSlot(state, input.slot);
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_damper_level',
        [{ field: 'damperLevel', requested: input.level }],
        () => slot.client.setDamperLevel(input.level),
      );
      return { ok: true };
    }),
    DAMPER_LEVEL_DESCRIPTION,
  );

  install(
    placeholders,
    'device.set_assist_mode',
    DeviceSetAssistModeInput,
    wrapHandler(DeviceSetAssistModeInput, async (input) => {
      // The device reports assist mode as a number, so translate the user
      // enum into the same representation before registering the coercion
      // check — otherwise the comparison is enum-against-number.
      const slot = getSlot(state, input.slot);
      const requested = input.mode === 'on' ? 2 : 0;
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_assist_mode',
        [{ field: 'assistMode', requested }],
        () => slot.client.setAssistMode(input.mode),
      );
      return { ok: true };
    }),
    ASSIST_MODE_DESCRIPTION,
  );

  // band-max-force / isokinetic setters: the SDK explicitly notes the
  // device echoes these back on neither its settings update nor its state
  // dump (see SDK voltra-client.d.ts comments on `setBandMaxForce`). The
  // tracked-setter call still registers a check so future protocol
  // versions that surface them would auto-light up; today the check
  // silently expires after `COERCION_WINDOW_MS`.
  install(
    placeholders,
    'device.set_band_max_force',
    DeviceSetBandMaxForceInput,
    wrapHandler(DeviceSetBandMaxForceInput, async (input) => {
      const slot = getSlot(state, input.slot);
      assertSettingWithinLimit(loadCeiling(state), input.lbs, 'band max force');
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_band_max_force',
        [{ field: 'bandMaxForceLbsTenths', requested: input.lbs * 10 }],
        () => slot.client.setBandMaxForce(input.lbs),
      );
      return { ok: true };
    }),
    BAND_MAX_FORCE_DESCRIPTION,
  );

  install(
    placeholders,
    'device.set_isokinetic_target_speed',
    DeviceSetIsokineticTargetSpeedInput,
    wrapHandler(DeviceSetIsokineticTargetSpeedInput, async (input) => {
      const slot = getSlot(state, input.slot);
      await assertIsokineticAllowed(state, slot);
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_isokinetic_target_speed',
        [{ field: 'isokineticTargetSpeedMmPerSec', requested: input.mmPerSec }],
        () => slot.client.setIsokineticTargetSpeed(input.mmPerSec),
      );
      return { ok: true };
    }),
    ISOKINETIC_TARGET_SPEED_DESCRIPTION,
  );

  install(
    placeholders,
    'device.set_isokinetic_ecc_mode',
    DeviceSetIsokineticEccModeInput,
    wrapHandler(DeviceSetIsokineticEccModeInput, async (input) => {
      // Mode is an enum string. The CoercionWatch compares numeric
      // device values, so we use a fingerprint: 0 = 'isokinetic',
      // 1 = 'constant'. Device doesn't echo this today; the check
      // silently expires.
      const slot = getSlot(state, input.slot);
      await assertIsokineticAllowed(state, slot);
      const requested = input.mode === 'constant' ? 1 : 0;
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_isokinetic_ecc_mode',
        [{ field: 'isokineticEccMode', requested }],
        () => slot.client.setIsokineticEccMode(input.mode),
      );
      return { ok: true };
    }),
    ISOKINETIC_ECC_MODE_DESCRIPTION,
  );

  install(
    placeholders,
    'device.set_isokinetic_ecc_speed_limit',
    DeviceSetIsokineticEccSpeedLimitInput,
    wrapHandler(DeviceSetIsokineticEccSpeedLimitInput, async (input) => {
      const slot = getSlot(state, input.slot);
      await assertIsokineticAllowed(state, slot);
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_isokinetic_ecc_speed_limit',
        [{ field: 'isokineticEccSpeedLimitMmPerSec', requested: input.mmPerSec }],
        () => slot.client.setIsokineticEccSpeedLimit(input.mmPerSec),
      );
      return { ok: true };
    }),
    ISOKINETIC_ECC_SPEED_LIMIT_DESCRIPTION,
  );

  install(
    placeholders,
    'device.set_isokinetic_ecc_const_weight',
    DeviceSetIsokineticEccConstWeightInput,
    wrapHandler(DeviceSetIsokineticEccConstWeightInput, async (input) => {
      const slot = getSlot(state, input.slot);
      assertIsokineticWeightsWithinLimit(state, { eccConstWeightLbs: input.lbs });
      await assertIsokineticAllowed(state, slot);
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_isokinetic_ecc_const_weight',
        [{ field: 'isokineticEccConstWeightLbsTenths', requested: input.lbs * 10 }],
        () => slot.client.setIsokineticEccConstWeight(input.lbs),
      );
      return { ok: true };
    }),
    ISOKINETIC_ECC_CONST_WEIGHT_DESCRIPTION,
  );

  install(
    placeholders,
    'device.set_isokinetic_ecc_overload_weight',
    DeviceSetIsokineticEccOverloadWeightInput,
    wrapHandler(DeviceSetIsokineticEccOverloadWeightInput, async (input) => {
      const slot = getSlot(state, input.slot);
      assertIsokineticWeightsWithinLimit(state, { eccOverloadWeightLbs: input.lbs });
      await assertIsokineticAllowed(state, slot, input.lbs);
      await trackedSetterCall(
        slot.coercionWatch,
        'device.set_isokinetic_ecc_overload_weight',
        [{ field: 'isokineticEccOverloadWeightLbsTenths', requested: input.lbs * 10 }],
        () => slot.client.setIsokineticEccOverloadWeight(input.lbs),
      );
      return { ok: true };
    }),
    ISOKINETIC_ECC_OVERLOAD_WEIGHT_DESCRIPTION,
  );

  // device.configure_isokinetic (VMCP-02.16) — one tool for the whole
  // isokinetic config. Registers every supplied field as a coercion check
  // under one setter name, then writes them in sequence inside a single
  // tracked call (mirrors start_guided_load's multi-field pattern). Required
  // fields first (target speed, ecc mode); optional ecc tuning fields only
  // when present.
  install(
    placeholders,
    'device.configure_isokinetic',
    DeviceConfigureIsokineticInput,
    wrapHandler(DeviceConfigureIsokineticInput, async (input) => {
      const slot = getSlot(state, input.slot);
      assertIsokineticWeightsWithinLimit(state, input);
      await assertIsokineticAllowed(state, slot, input.eccOverloadWeightLbs);
      const mountLoadWarning = modeMountLoadWarning(state.config.mountRatingLbs, 'Isokinetic');
      // Ecc mode is an enum string; the CoercionWatch compares numeric device
      // values, so fingerprint it (0 = 'isokinetic', 1 = 'constant') exactly
      // as device.set_isokinetic_ecc_mode does.
      const fields: TrackedFieldSpec[] = [
        { field: 'isokineticTargetSpeedMmPerSec', requested: input.targetSpeedMmPerSec },
        { field: 'isokineticEccMode', requested: input.eccMode === 'constant' ? 1 : 0 },
      ];
      if (typeof input.eccSpeedLimitMmPerSec === 'number') {
        fields.push({
          field: 'isokineticEccSpeedLimitMmPerSec',
          requested: input.eccSpeedLimitMmPerSec,
        });
      }
      if (typeof input.eccConstWeightLbs === 'number') {
        fields.push({
          field: 'isokineticEccConstWeightLbsTenths',
          requested: input.eccConstWeightLbs * 10,
        });
      }
      if (typeof input.eccOverloadWeightLbs === 'number') {
        fields.push({
          field: 'isokineticEccOverloadWeightLbsTenths',
          requested: input.eccOverloadWeightLbs * 10,
        });
      }
      // VMCP-01.65: up to five sequential BLE writes, each one an await the
      // next write resumes after. Re-check the lease between them so a steal
      // leaves the device partly configured rather than fully reconfigured by
      // a session that no longer holds it.
      const isoFence = fence(state, 'device.configure_isokinetic');
      const slotId = input.slot ?? PRIMARY_SLOT;
      await trackedSetterCall(
        slot.coercionWatch,
        'device.configure_isokinetic',
        fields,
        async () => {
          isoFence.check(slotId);
          await slot.client.setIsokineticTargetSpeed(input.targetSpeedMmPerSec);
          isoFence.check(slotId);
          await slot.client.setIsokineticEccMode(input.eccMode);
          if (typeof input.eccSpeedLimitMmPerSec === 'number') {
            isoFence.check(slotId);
            await slot.client.setIsokineticEccSpeedLimit(input.eccSpeedLimitMmPerSec);
          }
          if (typeof input.eccConstWeightLbs === 'number') {
            isoFence.check(slotId);
            await slot.client.setIsokineticEccConstWeight(input.eccConstWeightLbs);
          }
          if (typeof input.eccOverloadWeightLbs === 'number') {
            isoFence.check(slotId);
            await slot.client.setIsokineticEccOverloadWeight(input.eccOverloadWeightLbs);
          }
        },
      );
      return { ok: true, mountLoadWarning };
    }),
    CONFIGURE_ISOKINETIC_DESCRIPTION,
  );

  // device.unload (VMCP-02.06) — drives the device into a fully-unloaded
  // mechanical state via mode-bounce (Damper → WeightTraining). Required
  // before `device.start_guided_load` for the visible countdown ceremony to
  // fire; idempotent. `start_guided_load` auto-invokes this primitive by
  // default — explicit `device.unload` is for callers driving custom flows.
  install(
    placeholders,
    'device.unload',
    DeviceUnloadInput,
    wrapHandler(DeviceUnloadInput, async (input) => {
      const slotId = input.slot ?? PRIMARY_SLOT;
      const slot = getSlot(state, slotId);
      const guidedLoadWasActive = GUIDED_LOAD_ACTIVE_PHASES.has(slot.client.guidedLoadState.phase);
      // VW-232: the teardown is up to three sequential writes, and the verdict
      // below is drawn from state read after them. Re-check the lease first so
      // a steal mid-await surfaces as LEASE_LOST rather than an
      // UNLOAD_UNCONFIRMED that reads as a device fault and invites a retry
      // against a device another session now owns.
      const unloadFence = fenceHolderOnly(state, 'device.unload', self);
      const bar = startBarUnload(state, slotId);
      if (bar.partnerIds.length > 0) return reportPairedUnload(state, slotId, bar, unloadFence);
      const [release] = await Promise.all([bar.named, bar.partners]);
      unloadFence?.check(slotId);
      const held = isReleaseHeld(slot);
      return {
        ok: true,
        read_back: readBackUnload({
          slotId,
          phase: slot.client.guidedLoadState.phase,
          loadState: readSlotLoadState(slot),
          // A held teardown is still queued, so a phase that has not moved is not a failure yet.
          guidedLoadWasActive: guidedLoadWasActive && !held,
          release,
          unconfirmedReason: held || flowMayRun(slot) ? loadUnknownNote(slot) : undefined,
        }),
      };
    }),
    UNLOAD_DESCRIPTION,
  );

  // bilateral.unload (VW-1005) — both units on one bar, written together.
  // Load-reducing, so lease-exempt like device.unload.
  install(
    placeholders,
    'bilateral.unload',
    BilateralUnloadInput,
    wrapHandler(BilateralUnloadInput, async (input) => {
      const unloadFence = fenceHolderOnly(state, 'bilateral.unload', self);
      const slotIds = resolveBarSlots(state, input.slots);
      const report = await unloadBar(state, slotIds);
      for (const slotId of slotIds) unloadFence?.check(slotId);
      return report;
    }),
    BILATERAL_UNLOAD_DESCRIPTION,
  );

  // device.start_guided_load (Phase 1g, @experimental) — wraps the SDK's
  // `startGuidedLoad`. Resolves once the trigger frame has been written and
  // the SDK's polling loop is armed; downstream phase transitions surface
  // through the event-bridge's `guided_load_state` debug events plus the
  // auto-created session/set context (closes Bugs 28/29).
  //
  // VMCP-02.06 — auto-invokes the unload mode-bounce before the trigger
  // unless `skipUnload: true`. The firmware ceremony short-circuits to
  // `phase: active` if the cable is mechanically loaded at trigger time;
  // pre-unloading is idempotent and makes the tool reliable from any slot
  // state. The unload is NOT routed through `trackedSetterCall` because
  // the two mode writes intentionally pass through the device's mode-echo
  // path — a guided-load-attributed coercion check would false-positive on
  // the transient Damper observation.
  install(
    placeholders,
    'device.start_guided_load',
    DeviceStartGuidedLoadInput,
    wrapHandler(DeviceStartGuidedLoadInput, async (input) => {
      const slot = getSlot(state, input.slot);
      // Taken before this handler's first await, so a steal during any of them is seen.
      const guidedFence = fence(state, 'device.start_guided_load');
      const guidedSlotId = input.slot ?? PRIMARY_SLOT;
      const { client } = slot;
      // One piece of work from the first write to the last, so no swap lands in a gap (VW-1216).
      await trackUnitWork(client, () =>
        trackLoadStart([client], async () => {
          const trigger = await prepareGuidedLoad(state, input, guidedFence);
          guidedFence.check(guidedSlotId);
          await trigger();
        }),
      );
      await fenceGuidedLoadPoll(state, guidedSlotId, guidedFence).catch((err: unknown) => {
        throw flowMayRun(slot) ? withLoadNote(err, slot) : err;
      });
      // VMCP-02.88: the trigger is written; now look. `ok` alone only ever
      // said the write did not throw, which on a load-applying device is not
      // the same claim as "the flow started".
      return {
        ok: true,
        read_back: await readBackGuidedLoadTrigger({
          slotId: guidedSlotId,
          targetWeightLbs: input.targetWeightLbs,
          readPhase: () => client.guidedLoadState.phase,
          checkFence: () => guidedFence.check(guidedSlotId),
        }),
      };
    }),
    START_GUIDED_LOAD_DESCRIPTION,
  );

  // bilateral.start_guided_load (VW-1005) — both units of one bar, triggered together.
  install(
    placeholders,
    'bilateral.start_guided_load',
    BilateralStartGuidedLoadInput,
    wrapHandler(BilateralStartGuidedLoadInput, (input) =>
      refusingWithBarNote(state, [...state.slots.keys()], limitRefusal(state), () =>
        startPairedGuidedLoad(state, input, {
          prepare: (slotInput, guidedFence) => prepareGuidedLoad(state, slotInput, guidedFence),
          checkLoadLimit: (slotInput) =>
            assertGuidedLoadWithinLimit(
              state,
              getSlot(state, slotInput.slot),
              slotInput.targetWeightLbs,
            ),
          fencePoll: (slotId, guidedFence) => fenceGuidedLoadPoll(state, slotId, guidedFence),
        }),
      ),
    ),
    BILATERAL_START_GUIDED_LOAD_DESCRIPTION,
  );

  // device.exit_guided_load (Phase 1g, @experimental) — wraps the SDK's
  // `exitGuidedLoad`. Guards against calling exit when the device isn't in
  // an active guided-load phase so callers get a structured error rather than
  // a silent no-op write. The `onGuidedLoadState` bridge wiring already
  // surfaces the resulting `exited` phase transition as a `guided_load_state`
  // debug event, so no extra event emission is needed here.
  //
  // F4 (VMCP-01.19) — auto-reap the set the bridge minted on `armed`.
  // Without this, the set sits empty until the inactivity watchdog kills
  // it ~93s later. We finalize with `partialReason: 'guided_load_exited'`
  // and `disengageMotor: false` (the SDK's `exitGuidedLoad()` already
  // released the motor — re-firing the stop would be redundant).
  //
  // F8 (VMCP-01.24) — when the closed set leaves the auto-created
  // session empty, end it too. Without the reap, a stale "Guided Load
  // (auto)" session blocks the next `session.start` with
  // `SESSION_ALREADY_ACTIVE`. We only reap sessions tagged
  // `autoCreatedBy: 'guided_load'` so explicit sessions that happened
  // to be running during a guided-load demo are untouched.
  install(
    placeholders,
    'device.exit_guided_load',
    DeviceExitGuidedLoadInput,
    wrapHandler(DeviceExitGuidedLoadInput, async (input) => {
      const slotId = input.slot ?? PRIMARY_SLOT;
      const slot = getSlot(state, slotId);
      const { phase } = slot.client.guidedLoadState;
      // After a failed exit (VW-1188) the phase can read anything; it needs the same teardown.
      if (phase === 'timeout' || flowMayRun(slot)) {
        const timeoutFence = fenceHolderOnly(state, 'device.exit_guided_load', self);
        const exit = await exitTimedOutGuidedLoad(state, slotId);
        timeoutFence?.check(slotId);
        return { ok: true, ...exit };
      }
      if (!GUIDED_LOAD_ACTIVE_PHASES.has(phase)) {
        throwSdkLike(
          'NOT_IN_GUIDED_LOAD',
          `Slot \`${input.slot ?? PRIMARY_SLOT}\` is not in an active guided-load phase (current: "${phase}"). Call device.start_guided_load first.`,
        );
      }
      // VW-232: same gap as device.unload. Without this a steal mid-exit came
      // back GUIDED_LOAD_EXIT_UNCONFIRMED, which names the device as the
      // problem when the problem is that the lease moved.
      const exitFence = fenceHolderOnly(state, 'device.exit_guided_load', self);
      // It also closes the auto-created session and set, before the fence check: that is local
      // bookkeeping, not a device write, and skipping it would strand them.
      const exit = await endGuidedLoadInTime(state, slotId);
      exitFence?.check(slotId);
      if (exit === 'late') return { ok: true, read_back: heldReadBack(slot) };
      return {
        ok: true,
        read_back: readBackGuidedLoadExit(slotId, slot.client.guidedLoadState.phase),
      };
    }),
    EXIT_GUIDED_LOAD_DESCRIPTION,
  );

  // device.send_raw — DIAGNOSTIC byte-pipe. Reaches through `client.getAdapter()`
  // (a public SDK method) to the BLE adapter's `write(Uint8Array)`. No opcode
  // validation, no semantic checks — the caller owns byte semantics.
  //
  // Mock-mode gate: returns a structured `MOCK_NOT_SUPPORTED` error. We never
  // pretend to succeed in mock mode because the only reason to invoke this
  // tool is to probe real-hardware behavior; a silent mock success would
  // mislead the caller into thinking a campaign step verified something it
  // did not.
  //
  // Audit trail: every invocation appends a `send_raw` event to the debug
  // ring buffer (visible via `debug.recent_events`) with the hex echo of the
  // bytes written, the slot, byte count, expectResponse flag, and (on
  // completion) the count of frames captured during the response window.
  // The event is always recorded — INVALID_INPUT failures, mock-mode
  // rejections, and write errors all leave a trace.
  install(
    placeholders,
    'device.send_raw',
    DeviceSendRawInput,
    wrapHandler(DeviceSendRawInput, async (input) => {
      const startedAt = new Date();
      const slotId = input.slot ?? PRIMARY_SLOT;

      // Mock-adapter gate (constraint: do NOT pretend to succeed in mock mode).
      if (state.config.adapter === 'mock') {
        recordSendRawEvent(startedAt.getTime(), {
          slot: slotId,
          bytesWritten: 0,
          bytesHex: '',
          expectResponse: input.expectResponse,
          outcome: 'mock_not_supported',
        });
        throwSdkLike(
          'MOCK_NOT_SUPPORTED',
          'device.send_raw is a diagnostic tool that requires real hardware. Run with VOLTRA_ADAPTER=node against a connected device.',
        );
      }

      const data = bytesToUint8Array(input.bytes);
      const bytesHex = uint8ArrayToHex(data);

      const slot = getSlot(state, slotId);
      const adapter = slot.client.getAdapter();
      if (adapter === null) {
        recordSendRawEvent(startedAt.getTime(), {
          slot: slotId,
          bytesWritten: data.length,
          bytesHex,
          expectResponse: input.expectResponse,
          outcome: 'no_adapter',
        });
        throwSdkLike(
          'NOT_CONNECTED',
          `Slot \`${slotId}\` has no BLE adapter — connect a device first via device.connect.`,
        );
      }
      if (!slot.client.isConnected) {
        recordSendRawEvent(startedAt.getTime(), {
          slot: slotId,
          bytesWritten: data.length,
          bytesHex,
          expectResponse: input.expectResponse,
          outcome: 'not_connected',
        });
        throwSdkLike(
          'NOT_CONNECTED',
          `Slot \`${slotId}\` is not connected — connect a device first via device.connect.`,
        );
      }

      // Pre-arm the response listener BEFORE the write so a fast device
      // reply arriving during the write's microtask is not lost. The
      // promise resolves when the window expires; the listener detaches
      // unconditionally inside the `finally`-equivalent path.
      const responseCollector = input.expectResponse
        ? collectResponses(adapter, input.responseWindowMs)
        : null;

      try {
        await adapter.write(data);
      } catch (err) {
        responseCollector?.cancel();
        recordSendRawEvent(startedAt.getTime(), {
          slot: slotId,
          bytesWritten: data.length,
          bytesHex,
          expectResponse: input.expectResponse,
          outcome: 'write_failed',
        });
        throw err;
      }

      const responses = responseCollector ? await responseCollector.done : undefined;

      recordSendRawEvent(startedAt.getTime(), {
        slot: slotId,
        bytesWritten: data.length,
        bytesHex,
        expectResponse: input.expectResponse,
        outcome: 'ok',
        responsesCaptured: responses?.length ?? 0,
      });

      const out: Record<string, unknown> = {
        ok: true,
        bytesWritten: data.length,
        bytesHex,
        timestamp: startedAt.toISOString(),
      };
      if (responses !== undefined) {
        out.responses = responses;
      }
      return out;
    }),
    SEND_RAW_DESCRIPTION,
  );

  // device.get_state — composes the response from `live.snapshotDevice()`
  // (the same source `voltra://device/{slot}/current` reads from) so the two
  // surfaces stay in lockstep across the disconnect window. Pre-Phase-0.5.2
  // this read fields directly off `slot.client.settings`, which the SDK
  // resets to defaults on cleanup — leaving the tool returning weightLbs:0
  // / trainingMode:"Idle" while the resource still served the preserved
  // last-known values (Bug filed 2026-05-08 dual-Voltra test).
  install(
    placeholders,
    'device.get_state',
    DeviceGetStateInput,
    wrapHandler(DeviceGetStateInput, async (input) => {
      const slot = getSlot(state, input.slot);
      // `connected` and `connectionState` reflect the LIVE client state — they
      // must flip to false/`disconnected` immediately on a drop, so we do not
      // route them through the preserved snapshot.
      const device = slot.live.snapshotDevice();
      // Persisted-binding lookup uses the preserved deviceId so the binding
      // remains visible across the disconnect window (matches the rest of
      // the response, which prefers preserved values for routability).
      const slotBinding =
        typeof device.deviceId === 'string' ? state.slotBindings.get(device.deviceId) : null;
      const latched = slot.modeRevertGuard.peekAbort();
      const response = buildDeviceGetStateResponse(
        slot.client.isConnected,
        device.awaitingAcceptance === true ? 'awaitingAcceptance' : slot.client.connectionState,
        slot.client.isRowingActive,
        slot.client.isRecording,
        slot.client.guidedLoadState,
        device,
        latched,
        latched !== null &&
          isModeRevertStillActive(
            slot.modeRevertGuard.isStillReverted(),
            TrainingModeNames[latched.actual],
            device.trainingMode,
          ),
        slot.live.snapshotSet(),
        slotBinding,
      );
      // VMCP-02.32: drain any delayed disconnect advisory so the agent learns
      // of a drop that landed while push channels were off — before it acts on
      // the state. Drain-once: not re-delivered on the next get_state.
      response.state_confirmed = slot.client.hasConfirmedState;
      applyLoadState(response, state, slot);
      response.motor_state = slot.client.motorState ?? 'unknown';
      const disconnectNotice = slot.live.takePendingDisconnectNotice();
      if (disconnectNotice !== undefined) {
        response.disconnect_notice = disconnectNotice;
      }
      if (slot.listenerFaults !== undefined) {
        response.listener_faults = { ...slot.listenerFaults };
      }
      const motorRelease = describeMotorRelease(state, slot);
      if (motorRelease !== undefined) response.motor_release = motorRelease;
      return response;
    }),
    GET_STATE_DESCRIPTION,
  );

  // bilateral.cascade — bundle 1..4 device setters across 1..N slots into
  // one tool call. Replaces the 4-8 sequential setter calls a PT skill would
  // otherwise need to configure both Voltras at the start of a bilateral set.
  install(
    placeholders,
    'bilateral.cascade',
    BilateralCascadeInput,
    wrapHandler(BilateralCascadeInput, async (input) => {
      const targetSlotIds = resolveCascadeSlotIds(state, input.slots);
      // Before the first wait: a slot can lose its unit, or take another one, in any of them.
      const units = targetSlotIds.map((slotId) => bindUnit(getSlot(state, slotId)));
      const plan = buildCascadePlan(input);
      await refusingWithBarNote(state, targetSlotIds, limitRefusal(state), () =>
        assertCascadeWithinLoadLimit(state, plan, targetSlotIds),
      );
      await assertCascadeOutsideWindow(state, plan, targetSlotIds);
      const stop = await watchCascade(state, units);
      const targets = units.map((unit) => ({
        slotId: unit.slot.slotId,
        client: unit.client,
        coercionWatch: unit.slot.coercionWatch,
        modeRevertGuard: unit.slot.modeRevertGuard,
        isBound: () => stop.isBound(unit),
      }));
      // VMCP-01.65: one fence for the whole cascade, taken before the first
      // BLE write. Every slot re-checks it after the mode-echo wait and before
      // each setter, so a steal mid-cascade stops the writes that have not
      // fired instead of driving a device this session no longer owns.
      const held = fence(state, 'bilateral.cascade');
      units.forEach(forgetConfirmedLoad);
      const results = await cascadeAcrossSlots(targets, plan, input.abortOnFirstFailure, {
        fence: held,
        oneAtATime: isOnLoan(),
        mayWrite: stop.mayWrite,
      });
      const stopped = stop.report(plan, results);
      const ok = stopped === undefined && cascadeAllOk(results);
      const out: Record<string, unknown> = { ok, results };
      if (stopped !== undefined) out.stopped = stopped;
      noteCascade(state, units, held, out);
      const barLoad = await cascadeBarLoad(state, results);
      if (barLoad !== undefined) out.barLoad = barLoad;
      const mountLoadWarning = modeMountLoadWarning(state.config.mountRatingLbs, input.mode ?? '');
      if (mountLoadWarning !== null) out.mountLoadWarning = mountLoadWarning;
      // VMCP-02.32: drain any delayed disconnect advisory for each target slot
      // (a slot that dropped mid-lull and reconnected still carries an
      // un-delivered notice while channels are off). Keyed by slot id, present
      // only when at least one target has a pending notice. A currently-
      // disconnected slot never reaches here — resolveCascadeSlotIds rejects it
      // up front, surfacing the drop through that INVALID_INPUT path instead.
      const disconnectNotices = drainCascadeDisconnectNotices(state, targetSlotIds);
      if (disconnectNotices !== undefined) {
        out.disconnect_notices = disconnectNotices;
      }
      return out;
    }),
    BILATERAL_CASCADE_DESCRIPTION,
  );

  // slot.swap — exchanges the device bindings between the two slots without
  // any BLE work. Use case: the side-ID ritual reveals the slot↔side mapping
  // is reversed; swapping in-memory collapses the otherwise ~6-call
  // disconnect/scan/reconnect sequence into one. See `swapSlots` in
  // `state/slot-manager.ts` for the mutation semantics.
  install(
    placeholders,
    'slot.swap',
    SlotSwapInput,
    wrapHandler(SlotSwapInput, async () => {
      swapSlots(state);
      return { ok: true, bindings: snapshotSlotBindings(state) };
    }),
    'Swap the device bindings between the two connected slots in place. No BLE writes, no SDK calls — pure in-memory mutation. Requires exactly two slots whose client is currently connected (unconnected placeholder slots are ignored). Refused with `RELEASE_PENDING` while a release, a guided-load start or a disconnect on either unit has not ended. Returns the new binding map.',
  );
}

/**
 * Resolve the list of slot ids the cascade should fan out across. Throws a
 * structured INVALID_INPUT before any setter fires when:
 *   * the explicit list is empty (would make the tool a no-op);
 *   * any explicit slot id is not currently bound + connected.
 *
 * When `inputSlots` is omitted, returns every currently-connected slot in
 * natural map-iteration order (insertion order — primary first when bound,
 * then any explicit slots in the order they were allocated).
 */
/**
 * Drain the delayed disconnect advisory (VMCP-02.32) for each cascade target
 * slot, keyed by slot id. Returns `undefined` when no target had a pending
 * notice so the caller can omit the field entirely. Drain-once per slot.
 */
function drainCascadeDisconnectNotices(
  state: ServerState,
  slotIds: string[],
): Record<string, PendingDisconnectNotice> | undefined {
  const notices: Record<string, PendingDisconnectNotice> = {};
  for (const slotId of slotIds) {
    // A slot can be removed while the cascade runs.
    const notice = state.slots.get(slotId)?.live.takePendingDisconnectNotice();
    if (notice !== undefined) {
      notices[slotId] = notice;
    }
  }
  return Object.keys(notices).length > 0 ? notices : undefined;
}

function resolveCascadeSlotIds(state: ServerState, inputSlots: string[] | undefined): string[] {
  if (inputSlots === undefined) {
    const connected: string[] = [];
    for (const [slotId, slot] of state.slots) {
      if (slot.client.isConnected) connected.push(slotId);
    }
    if (connected.length === 0) {
      throwSdkLike(
        'INVALID_INPUT',
        'No slots are currently connected — connect at least one device via device.connect first, or pass an explicit `slots` list.',
      );
    }
    return connected;
  }
  if (inputSlots.length === 0) {
    throwSdkLike(
      'INVALID_INPUT',
      '`slots` cannot be empty — omit the field to fan out across every connected slot, or pass at least one slot id.',
    );
  }
  const unbound: string[] = [];
  for (const slotId of inputSlots) {
    const slot = state.slots.get(slotId);
    if (slot === undefined || !slot.client.isConnected) {
      unbound.push(slotId);
    }
  }
  if (unbound.length > 0) {
    throwSdkLike(
      'INVALID_INPUT',
      `Unbound or disconnected slot(s): ${unbound.map((s) => `\`${s}\``).join(', ')}. Connect each slot via device.connect before invoking bilateral.cascade.`,
    );
  }
  return inputSlots;
}

/**
 * Translate the validated tool input into a `CascadePlan` and enforce the
 * full-settings contract — every setter must be supplied (VMCP-02.27). The
 * mode-name → numeric-enum map mirrors `device.set_mode`'s handler so both
 * tools agree on the SDK-call shape.
 */
function buildCascadePlan(input: {
  mode?: string | undefined;
  weightLbs?: number | undefined;
  eccentricOverloadLbs?: number | undefined;
  eccentricPercent?: number | undefined;
  chainsLbs?: number | undefined;
}): CascadePlan {
  const plan: CascadePlan = {};
  if (input.mode !== undefined) {
    plan.mode = (TrainingMode as unknown as Record<string, number>)[input.mode] as TrainingMode;
  }
  if (input.weightLbs !== undefined) plan.weightLbs = input.weightLbs;
  // VMCP-02.04: prefer `eccentricOverloadLbs`; fall back to the deprecated
  // alias and log a warning. The CascadePlan's interior name remains
  // `eccentricPercent` for one release to avoid touching state/ + tests not
  // owned by this agent; the SDK call is the same regardless.
  if (input.eccentricOverloadLbs !== undefined) {
    plan.eccentricPercent = input.eccentricOverloadLbs;
  } else if (input.eccentricPercent !== undefined) {
    plan.eccentricPercent = input.eccentricPercent;
    log.warn(
      'bilateral.cascade: `eccentricPercent` param is deprecated, use `eccentricOverloadLbs` instead. The legacy alias will be removed in the next release.',
    );
  }
  if (input.chainsLbs !== undefined) plan.chainsLbs = input.chainsLbs;
  const missing = missingCascadeSetters(plan);
  if (missing.length > 0) {
    throwSdkLike(
      'INVALID_INPUT',
      `bilateral.cascade enforces a full-settings contract: every call must set all of \`mode\`, \`weightLbs\`, \`eccentricOverloadLbs\`, and \`chainsLbs\` so the applied device state is fully specified and no omitted setter carries a stale value from a prior cascade. Missing: ${missing.join(', ')}.`,
    );
  }
  return plan;
}

/**
 * List the cascade setters absent from a built plan, reported by their
 * PUBLIC param names (the internal `eccentricPercent` field surfaces as the
 * preferred `eccentricOverloadLbs`). Drives the full-settings contract: a
 * cascade must specify every setter so it fully overwrites device state
 * rather than leaving an omitted setter at its prior firmware value —
 * the stale-carryover bug from VMCP-02.27.
 */
function missingCascadeSetters(plan: CascadePlan): string[] {
  const missing: string[] = [];
  if (plan.mode === undefined) missing.push('mode');
  if (plan.weightLbs === undefined) missing.push('weightLbs');
  if (plan.eccentricPercent === undefined) missing.push('eccentricOverloadLbs');
  if (plan.chainsLbs === undefined) missing.push('chainsLbs');
  return missing;
}

/**
 * `ok: true` iff every slot succeeded on every requested setter. Iterates
 * the dense `applied` map (no fixed setter list) so adding a new setter
 * field later does not require updating this aggregator.
 */
function cascadeAllOk(results: SlotResult[]): boolean {
  for (const result of results) {
    for (const outcome of Object.values(result.applied)) {
      if (outcome === undefined) continue;
      if (!outcome.ok) return false;
    }
  }
  return true;
}

/**
 * Build a `{ [slotId]: { deviceId } }` map of the current slot bindings.
 * Returned by `slot.swap` so the caller can confirm the post-swap mapping
 * without a follow-up `device.get_state` per slot. Keyed by `slotId` (not
 * by an ordered array) so the caller does not have to remember which slot
 * key was at index 0 vs 1.
 */
function snapshotSlotBindings(state: ServerState): Record<string, { deviceId: string | null }> {
  const out: Record<string, { deviceId: string | null }> = {};
  for (const slot of state.slots.values()) {
    out[slot.slotId] = { deviceId: slot.client.connectedDeviceId };
  }
  return out;
}

/**
 * Run `manager.connect`, flagging the slot as awaiting acceptance meanwhile.
 * The manager exposes no client until the connect resolves, so the flag spans
 * the whole attempt; the device's acceptance prompt is what dominates it. A
 * slot allocated by this connect has no snapshot to flag until it exists.
 */
async function connectAwaitingAcceptance(
  state: ServerState,
  slotId: string,
  isNewSlot: boolean,
  device: DiscoveredDevice,
): Promise<VoltraClient> {
  const live = isNewSlot ? undefined : getSlot(state, slotId).live;
  live?.setAwaitingAcceptance(true);
  try {
    return await state.manager.connect(device);
  } finally {
    live?.setAwaitingAcceptance(false);
  }
}

/** One disconnect. After each wait the slot can have a new connection, which is not touched. */
async function disconnectUnit(state: ServerState, unit: BoundUnit): Promise<object> {
  const { slot, client, deviceId } = unit;
  const { slotId } = slot;
  const wasConnected = client.isConnected && deviceId !== undefined;
  // Captured before the link closes: the SDK's disconnect clears it, and it is still needed to
  // force-close the adapter if that path fails part-way.
  const adapterRef = client.getAdapter();
  const leftIdle = wasConnected && (await leaveIdle(slot));
  const isHere = isStillOnSlot(state, unit);
  const setWasOpen = isHere && slot.live.set !== undefined;
  // Started once the writes are over and before the link closes: it reads the unit in this
  // same tick, and no frame can open another set on the slot after it.
  const saved = !isHere || slotId === PRIMARY_SLOT ? true : saveOpenSet(state, slotId);
  let sdkError: unknown = null;
  if (wasConnected) {
    // Rethrown after slot teardown, so the bookkeeping reaches a clean end state either way.
    sdkError = await closeLink(state, unit, deviceId, leftIdle);
    // A unit cut off mid-set, or one that never took its stop, may still hold the load.
    noteLinkClosed(state, unit, setWasOpen || !leftIdle);
  }
  // The SDK's disconnect can succeed on a link it closed only in part, so close the captured
  // adapter again and dispose the client. Best effort.
  await teardownBleResources(adapterRef, client);
  const setSaved = await saved;
  if (isStillOnSlot(state, unit)) {
    // An idle primary slot is left as it is; any other slot goes with its unit.
    if (slotId !== PRIMARY_SLOT) removeSlot(state, slotId);
    else if (wasConnected) resetPrimarySlot(state);
  }
  if (sdkError !== null) throw sdkError;
  return setSaved ? { ok: true } : { ok: true, warning: SET_NOT_SAVED };
}

const SET_NOT_SAVED =
  'The set that was open on this slot could not be saved, and it went with the slot.';

/**
 * Save the slot's open set before the slot is removed with it (VW-1228); the unit gets no write.
 * False when the save failed.
 */
async function saveOpenSet(state: ServerState, slotId: string): Promise<boolean> {
  try {
    const stored = await finalizeSet(state, slotId, { cause: 'tool', disengageMotor: false });
    // The save can start a rest timer, and the drop that would have ended it is over by now.
    if (stored !== undefined) state.restTimers.cancel(slotId, 'disconnect');
    return true;
  } catch (err) {
    log.error(`device.disconnect: could not save the open set on slot ${slotId}`, err);
    return false;
  }
}

const STATE_PENDING_NOTE =
  'Connected, but the device has not reported its current settings yet. Setters ' +
  'return DEVICE_STATE_UNKNOWN until it does; device.get_state shows `state_confirmed`.';

/** `device.connect`'s account of whether the device has reported its settings. */
function connectStateReport(confirmed: boolean): { stateConfirmed: boolean; note?: string } {
  return confirmed ? { stateConfirmed: true } : { stateConfirmed: false, note: STATE_PENDING_NOTE };
}

/**
 * Compose the `device.get_state` tool response from a preserved
 * `DeviceSnapshot` plus the client's live transient fields and server-side
 * context. Mirrors the field shape of `voltra://device/{slot}/current` for
 * the preserved-state portion so callers get identical values across both
 * surfaces during the disconnect window (deviceId, weightLbs, trainingMode,
 * damperLevel, chainSettingLbs, plus the state-dump fields).
 *
 * Tool-only additions (transient, not preserved):
 *   * `connectionState` — `awaitingAcceptance` while a connect waits on the
 *     device to accept it.
 *   * `state_confirmed` — the device has reported its settings on this
 *     connection; setters refuse with DEVICE_STATE_UNKNOWN until it has.
 *   * `isRowingActive`
 *   * `is_recording` — `client.isRecording`, true between Workout.GO and STOP.
 *   * `guided_load` — `{ phase, countdown_remaining_ms, fitness_mode_raw }`
 *     from `client.guidedLoadState`. The phase is the firmware direct-load
 *     state machine: idle → armed → countdown → engaging → active → exited.
 *   * `load_state` — derived 'loaded' | 'unloaded' | 'unknown' summary, loaded
 *     when the device reports the motor engaged, or a guided load ('engaging'/
 *     'active') or rowing is active; unloaded only on a reported release;
 *     unknown otherwise (VW-998, VW-1026). Set by the handler, not here.
 *     Designed so a coach surface can ask "is the cable hot?" in one read,
 *     without reasoning about motor state, guided-load phase and rowing flag
 *     separately. VMCP-01.39.
 *   * `active_set` — `{ set_id, session_id, started_at, rep_count, status }`
 *     for the slot's currently-active set (null when no set is open).
 *     Lets the agent see whether the device is mid-set without a follow-up
 *     `set.get` call.
 *   * `slot_binding` — persisted `{ physical_side, bound_at, last_seen }`
 *     for the connected deviceId (null when unbound). Lets the agent
 *     decide whether the side-ID ritual is needed.
 *   * `mode_revert_latched` — VMCP-02.14: present when the mode-revert
 *     guard is holding a safety abort. Absent ⇒ no abort latched. VW-178:
 *     the latch is no longer consumed by the set.start refusal, so
 *     `still_active` reports whether it will actually block the next
 *     set.start (false ⇒ the device has moved off the reverted-to mode and
 *     the latch is a spent record).
 */
function buildDeviceGetStateResponse(
  isConnected: boolean,
  connectionState: string,
  isRowingActive: boolean,
  isRecording: boolean,
  guidedLoadState: GuidedLoadState,
  device: DeviceSnapshot,
  modeRevertLatched: ModeRevertAbort | null,
  modeRevertStillActive: boolean,
  activeSet: ActiveSet | undefined,
  slotBinding: SlotBinding | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    connected: isConnected,
    connectionState,
  };
  copyDefinedFields(out, device, [
    'deviceId',
    'weightLbs',
    'trainingMode',
    'batteryPercent',
    'damperLevel',
    'chainSettingLbs',
    'assistMode',
    'trainingModeRaw',
    'chainTargetForceTenths',
    'weightLbsTenths',
    'eccentricPercentTenths',
    'staleSinceDisconnect',
    'isStale',
    'disconnectedAt',
  ] as const);
  // VMCP-02.70: `active_mode` keys on the settings-update echo (the single
  // reliable mode signal) and so equals `requested_mode`. `trainingModeRaw`
  // (the engagement value off the state dump) stays on the snapshot for
  // diagnostics only.
  // `trainingMode` / `trainingModeRaw` remain deprecated aliases for one release.
  out.requested_mode = device.trainingMode ?? null;
  out.active_mode = activeMode(device);
  out.isRowingActive = isRowingActive;
  out.is_recording = isRecording;
  out.guided_load = {
    phase: guidedLoadState.phase,
    countdown_remaining_ms: guidedLoadState.countdownRemainingMs,
    fitness_mode_raw: guidedLoadState.fitnessModeRaw,
  };
  out.active_set =
    activeSet === undefined
      ? null
      : {
          set_id: activeSet.setId,
          session_id: activeSet.sessionId,
          started_at: activeSet.startedAt,
          rep_count: activeSet.reps.length,
          status: activeSet.status,
        };
  out.slot_binding =
    slotBinding === null
      ? null
      : {
          physical_side: slotBinding.physicalSide,
          bound_at: slotBinding.boundAt,
          last_seen: slotBinding.lastSeen ?? null,
        };
  if (modeRevertLatched !== null) {
    out.mode_revert_latched = {
      requested_mode:
        TrainingModeNames[modeRevertLatched.requested] ?? String(modeRevertLatched.requested),
      actual_mode: TrainingModeNames[modeRevertLatched.actual] ?? String(modeRevertLatched.actual),
      timestamp_ms: modeRevertLatched.timestampMs,
      still_active: modeRevertStillActive,
    };
  }
  return out;
}

/**
 * Reusable weight write for a slot — single source of truth shared by the
 * `device.set_weight` tool and the VMCP-02.87 voice weight fast-path, which
 * applies a spoken command without an MCP/LLM round-trip and so cannot go
 * through the tool. Callers own the range check (the tool's schema, the
 * fast-path's clamp): the SDK must never see out-of-band lbs. The lifter's
 * load limit is checked here, so both callers refuse over it (VW-1052).
 *
 * There is deliberately no "not while a set is active" guard — `device.set_weight`
 * has never had one, and mid-set adjustment is a normal drop-set move.
 */
export async function setSlotWeight(
  state: ServerState,
  slotId: string | undefined,
  lbs: number,
): Promise<void> {
  const slot = getSlot(state, slotId);
  assertSlotLoadWithinLimit(state, slot, { weightLbs: lbs });
  await trackedSetterCall(
    slot.coercionWatch,
    'device.set_weight',
    [{ field: 'baseWeight', requested: lbs }],
    () => slot.client.setWeight(lbs),
  );
}

/**
 * VW-170 — the under-tension caveat on a weight change, as one sentence or
 * null. The write still goes through; this is a warning, never an error,
 * because mid-set adjustment is a normal drop-set move and refusing it would
 * be worse than mis-timing it.
 *
 * Observed 2026-09-07: 45 lb was requested mid-set and 31 lb was delivered for
 * the whole remaining set, because the firmware keeps the engaged load until
 * the cable next goes slack. Nothing reported the mismatch — the tool said
 * `ok`, `device.get_state` read back the new number, and the lifter trained a
 * set at a weight nobody asked for.
 *
 * Both triggers are needed, and neither subsumes the other. An active set can
 * be open while the device's last report still says released, so the active-set
 * check covers every set; the load verdict covers a cable under load with no
 * set open: guided load, rowing, or a motor the device reports engaged or has
 * not reported at all (VW-1026).
 */
export function weightChangeWarning(state: ServerState, slotId: string | undefined): string | null {
  const slot = getSlot(state, slotId);
  if (!slot.client.isConnected) return null;
  const set = slot.live.snapshotSet();
  const underActiveSet = set !== undefined && set.status === 'active';
  const load = readSlotLoadState(slot);
  // VW-1001: a release still waiting on the lifter leaves the cable loaded.
  const releasePending = !underActiveSet && readMotorRelease(slot) !== undefined;
  if (!underActiveSet && !releasePending && load === 'unloaded') return null;
  const trigger = underActiveSet
    ? 'a set is active'
    : releasePending
      ? "the last set's motor release is still pending"
      : weightWarningTrigger(load);
  return (
    `Weight changed while ${trigger}: the firmware holds the previously-engaged load ` +
    'until the cable goes slack, so this rep and possibly the rest of the set run at the ' +
    'OLD weight however the setting reads back. The change was applied. To have it take ' +
    'effect, let the cable go slack before the next rep.'
  );
}

/**
 * VMCP-02.90 — the guided-load mode gate.
 *
 * Guided load is confirmed to enter from Weight Training and NOT from Damper:
 * with the unit in physically-selected Damper the phase holds at `armed` until
 * the SDK's 18s poll window expires, then reports a timeout, and the bridge
 * closes the junk set it auto-created (2/2 hardware runs, 2026-08-11). No other
 * mode has been tested, so the allowlist is exactly one mode wide.
 *
 * Default is a refusal, not a switch: a lifter who selected Damper on the unit
 * chose it, and changing the mode out from under them is a surprise. With
 * `autoSwitchMode` the switch is made here and the trigger waits on the
 * device's echo — writing the trigger against an unconfirmed mode is the same
 * race VW-162 found on the cascade. An echo that never lands fails closed.
 */
async function enterWeightTrainingForGuidedLoad(
  slot: SlotState,
  client: VoltraClient,
  ctx: { requestedMode: string; autoSwitch: boolean; fence: LeaseFence; slotId: string },
): Promise<void> {
  if (!ctx.autoSwitch) {
    throwSdkLike(
      'GUIDED_LOAD_MODE_MISMATCH',
      `Guided load only engages from ${weightTrainingName()}; slot \`${ctx.slotId}\` is in ` +
        `${ctx.requestedMode}. Nothing was written. Switch the unit yourself (or call ` +
        `device.set_mode with mode "WeightTraining"), or re-issue this call with ` +
        `autoSwitchMode: true to have it switched for you.`,
    );
  }
  await client.setMode(TrainingMode.WeightTraining);
  ctx.fence.check(ctx.slotId);
  slot.modeRevertGuard.arm(TrainingMode.WeightTraining);
  const echoedAfterMs = await waitForModeEcho(slot.modeRevertGuard, TrainingMode.WeightTraining);
  ctx.fence.check(ctx.slotId);
  if (echoedAfterMs === null) {
    throwSdkLike(
      'MODE_ECHO_TIMEOUT',
      `Slot \`${ctx.slotId}\` did not echo ${weightTrainingName()} within ` +
        `${MODE_REVERT_WINDOW_MS}ms of the auto-switch, so guided load was not triggered ` +
        `(the trigger would have raced an unconfirmed mode write). Check device.get_state ` +
        `and retry.`,
    );
  }
}

/**
 * A fence for the two lease-EXEMPT teardown tools (VW-232).
 *
 * `device.unload` and `device.exit_guided_load` are callable by a client that
 * holds no lease, on purpose: stopping the machine must never wait on
 * arbitration (see `LEASE_EXEMPT_TOOLS`). Fencing those calls unconditionally
 * would fail a non-holder's emergency stop the moment the lease moved under it,
 * which is the opposite of what the exemption is for. So only the HOLDER gets a
 * fence: it is the only caller whose post-write read-back describes a device it
 * still owns, and the only one for whom `LEASE_LOST` is the honest answer.
 */
function fenceHolderOnly(
  state: ServerState,
  tool: string,
  self: ClientId | undefined,
): LeaseFence | undefined {
  if (self === undefined || !state.lease.isHeldBy(self)) return undefined;
  return fence(state, tool);
}

/**
 * Everything `device.start_guided_load` does before the trigger write: the
 * return hold, the stashes the bridge reads when the flow arms, the mode
 * preflight and the pre-unload. Resolves with the trigger itself, which issues
 * its write before it first yields, so `bilateral.start_guided_load` can fire
 * two of them in the same tick (VW-1005).
 *
 * Every write goes to the client the slot had at the call. When that link is gone
 * the SDK refuses the write, so a unit that connects on the slot meanwhile gets
 * none of them (VW-1216).
 *
 * Held as unit work here as well as by the callers: a paired start ends as soon as
 * one side is refused, while the other side can still be writing.
 */
export async function prepareGuidedLoad(
  state: ServerState,
  input: z.infer<typeof DeviceStartGuidedLoadInput>,
  guidedFence: LeaseFence,
): Promise<() => Promise<void>> {
  const slot = getSlot(state, input.slot);
  return trackUnitWork(slot.client, () => prepareOnSlot(state, slot, input, guidedFence));
}

async function prepareOnSlot(
  state: ServerState,
  slot: SlotState,
  input: z.infer<typeof DeviceStartGuidedLoadInput>,
  guidedFence: LeaseFence,
): Promise<() => Promise<void>> {
  const unit = bindUnit(slot);
  const { client } = unit;
  const assertNotReleased = watchForRelease(slot);
  assertGuidedLoadWithinLimit(state, slot, input.targetWeightLbs);
  const guidedSlotId = input.slot ?? PRIMARY_SLOT;
  const opts: {
    targetWeightLbs: number;
    pollIntervalMs?: number;
    pollDurationMs?: number;
  } = { targetWeightLbs: input.targetWeightLbs };
  if (typeof input.pollIntervalMs === 'number') {
    opts.pollIntervalMs = input.pollIntervalMs;
  }
  if (typeof input.pollDurationMs === 'number') {
    opts.pollDurationMs = input.pollDurationMs;
  }
  // VW-984, VW-989: the return hold covers the session this load joins or the one the
  // bridge opens when the flow arms, so it applies before any stash or device write.
  await refuseUnclearedGuidedLoad(state, slot.live.session);
  // VMCP-02.15: stash the requested inactivity timeout on the slot so
  // the bridge's auto-create path can pick it up when it mints the
  // guided-load set on the `armed` phase. Defaults to 30s — short
  // enough to reap a failed engagement quickly, long enough to cover
  // the firmware's 10-15s armed → countdown → engaging → active
  // ceremony. Cleared by the bridge once consumed (single-shot).
  slot.pendingGuidedLoadInactivityMs =
    typeof input.inactivityTimeoutSeconds === 'number'
      ? input.inactivityTimeoutSeconds * 1000
      : GUIDED_LOAD_DEFAULT_INACTIVITY_MS;
  // VMCP-02.13: stash the exercise identity so the bridge's auto-create
  // path names the session something filterable instead of the generic
  // "Guided Load (auto)". Single-shot — the bridge clears these once
  // consumed. Only takes effect when the bridge mints a NEW session; a
  // reused explicit session keeps its own name. Reset on every call
  // (deleting when absent) so a stale stash from a prior trigger that
  // never armed doesn't leak into this one.
  if (input.exerciseName !== undefined) {
    slot.pendingGuidedLoadExerciseName = input.exerciseName;
  } else {
    delete slot.pendingGuidedLoadExerciseName;
  }
  if (input.exerciseId !== undefined) {
    slot.pendingGuidedLoadExerciseId = input.exerciseId;
  } else {
    delete slot.pendingGuidedLoadExerciseId;
  }
  // VW-168a: same single-shot stash for the set-level intent. The bridge
  // mints the set on `armed`, before any `set.start` could attach these.
  if (input.isWarmup === true) {
    slot.pendingGuidedLoadIsWarmup = true;
  } else {
    delete slot.pendingGuidedLoadIsWarmup;
  }
  // VW-266: pin the velocity-loss thresholds here, at the tool boundary,
  // rather than in the bridge that mints the set — the bridge runs inside a
  // device event handler with no place to report a refusal. No plan intent
  // is available on this path: the session is auto-created on `armed`, after
  // this call, so a spec here must carry its own `pct` or `intent`.
  if (input.watch !== undefined) {
    slot.pendingGuidedLoadWatch = resolveGuidedLoadWatch(input.watch);
  } else {
    delete slot.pendingGuidedLoadWatch;
  }
  // VMCP-02.03: stash the requested target so the bridge can surface
  // `requested_target_lbs` on the first-class guided_load_state channel
  // event. NOT single-shot — the bridge reads it on every phase
  // transition and clears it on the terminal phase (exited/timeout).
  slot.pendingGuidedLoadTargetLbs = input.targetWeightLbs;
  // VMCP-02.45: from a cold Idle/no-mode start the firmware suppresses its
  // state dump AND the auto-unload (Workout.STOP) does not
  // establish a training mode — so the target weight and the trigger land
  // on a device that falls straight back to Idle and never engages (the
  // user sees inactivity_timeout, 0 reps, and a silent channel). When the
  // device is in Idle, drive it into WeightTraining first so telemetry
  // resumes and the trigger sticks, and skip the Workout.STOP unload (the
  // cable is already slack in Idle, and STOP can knock the freshly-set
  // mode back to Idle). Mirrors the hardware-validated
  // set_mode(WeightTraining) → start_guided_load(skipUnload) recovery. A
  // failed setMode propagates as a structured error rather than the
  // silent inactivity_timeout the bug produced.
  //
  // `trainingMode` is the REQUESTED mode carried on the settings-update
  // echo, and is `undefined` until the first echo fires. On a fresh boot/wake
  // — the exact cold-start this preflight targets — no requested mode has
  // been observed yet, so treat that unknown/absent requested mode the same
  // as explicit Idle: drive WeightTraining and skip the unload. (Requested
  // intent only; do NOT consult the applied-mode `trainingModeRaw` here.)
  // VMCP-01.65: the preflight below is a full BLE round-trip, and the
  // trigger that follows it starts the firmware's engagement ceremony —
  // the worst write to issue on a device another session just took. Fence
  // before the preflight and again before the trigger. The SDK's own
  // guided-load poll runs past this handler and is fenced separately —
  // see `fenceGuidedLoadPoll` (VW-200).
  guidedFence.check(guidedSlotId);
  const requestedMode = slot.live.snapshotDevice().trainingMode;
  if (shouldPreflightWeightTraining(requestedMode)) {
    await client.setMode(TrainingMode.WeightTraining);
  } else {
    // VMCP-02.90: every other non-WeightTraining mode is a refusal (or an
    // opted-in switch) before anything is written — see the helper.
    if (requestedMode !== undefined && requestedMode !== weightTrainingName()) {
      await enterWeightTrainingForGuidedLoad(slot, client, {
        requestedMode,
        autoSwitch: input.autoSwitchMode === true,
        fence: guidedFence,
        slotId: guidedSlotId,
      });
    }
    if (input.skipUnload !== true) {
      // VMCP-02.06: drive the cable to a mechanically-unloaded state before
      // the trigger so the firmware emits the countdown ceremony. Caller
      // can opt out via `skipUnload` for diagnostic flows. Still runs after
      // an auto-switch: the memory rule is Damper → WeightTraining → guided
      // load FROM AN UNLOADED STATE, and the mode write alone leaves any
      // residual cable tension in place.
      await client.unloadDevice();
      if (slot.client === client) noteMotorCommandResult(slot);
    }
  }
  // F3 coercion correlation: guided-load runs a firmware safety
  // sequence that can silently floor chains + eccentric to safe
  // minimums on a low target weight (e.g. 5 lb target → chains
  // capped at 2 lb, ecc capped at 8%). The setter writes the target
  // weight directly, so the chains/ecc "requested" values are
  // whatever the user had previously configured — read from the
  // live snapshot at call time. Fields with no prior configured
  // value are skipped (the bridge has no requested-baseline to
  // compare against).
  const preDevice = slot.live.snapshotDevice();
  // baseWeight uses 'exact' mode: the user's explicit target is the new
  // value the firmware should converge on. chains uses 'guard' mode: the
  // user's PRIOR setting is the baseline they expect to persist across
  // the guided-load entry, and the firmware ramping it to a safe minimum
  // (chains 100→20 at low targets — hardware capture 2026-05-11) is the
  // coercion we want to surface. The longer GUIDED_LOAD window
  // accommodates the firmware's ~10s internal safety-ramp settle.
  //
  // VMCP-02.40: baseWeight + chains source from the settings-update echo
  // (whole lbs, refreshed per-write). The earlier fields taken off the
  // state dump (`weightLbsTenths` / `chainTargetForceTenths`) are
  // lazily-updated firmware-internal effective-force values and
  // false-positive on the Damper→WeightTraining mode-bounce transient.
  // Eccentric still reads off the state dump, with its existing 2-of-2
  // stability defense against the documented transient burst, until a
  // separate pass moves it onto the echo too.
  const fields = buildGuidedLoadTrackedFields(input.targetWeightLbs, preDevice);
  return async () => {
    assertNotReleased();
    await trackedSetterCall(
      slot.coercionWatch,
      'device.start_guided_load',
      fields,
      () => {
        storeGuidedLoadMark(state, client);
        if (slot.client === client) recordLoadStarting(state, slot, input.targetWeightLbs);
        return trackGuidedLoadTrigger(client, () => client.startGuidedLoad(opts));
      },
      { windowMs: COERCION_WINDOW_MS_GUIDED_LOAD },
    );
    // The SDK writes the weight first, so a release can have gone out before the trigger.
    releaseIfCalledOff(state, unit, assertNotReleased);
  };
}

/**
 * Keep the fence alive for as long as the SDK's guided-load poll is (VW-200).
 *
 * `startGuidedLoad` resolves once the trigger is written and the poll is armed
 * — the poll itself then runs for the whole 18s window, reading status and
 * driving the phase machine, well after this handler returned. A steal in that
 * window used to be invisible to us: the victim's poll kept talking to a device
 * another session owned.
 *
 * Two cases. If the steal already landed while the trigger was in flight, stop
 * the poll and fail the call with `LEASE_LOST` — the trigger cannot be un-sent,
 * but the ceremony it started can be ended. If the fence is still intact, arm a
 * watcher for the rest of the flow: on a trip it publishes `lease_lost` and
 * exits guided load, and it detaches on the terminal phase so nothing outlives
 * the poll.
 *
 * A pre-0.6.3 SDK has no `onGuidedLoadState`, so there is no terminal edge to
 * detach on and no watcher is armed — the same degradation the event-bridge
 * accepts, rather than a timer needing a poll-window constant of its own.
 */
async function fenceGuidedLoadPoll(
  state: ServerState,
  slotId: string,
  guidedFence: LeaseFence,
): Promise<void> {
  const { client } = getSlot(state, slotId);
  if (!guidedFence.intact()) {
    // The lease loss is what the caller must hear; a failed exit leaves its mark on the slot.
    await stopGuidedLoadPoll(state, client).catch((err: unknown) => {
      log.warn(`device.start_guided_load: could not stop the poll on slot ${slotId}`, err);
    });
    guidedFence.dispose();
    guidedFence.check(slotId);
    return;
  }
  if (typeof client.onGuidedLoadState !== 'function') {
    guidedFence.dispose();
    return;
  }
  let unsubscribe: (() => void) | null = null;
  const stopWatching = (): void => {
    unsubscribe?.();
    unsubscribe = null;
    guidedFence.dispose();
  };
  guidedFence.signal().addEventListener(
    'abort',
    () => {
      guidedFence.report(slotId);
      stopWatching();
      void stopGuidedLoadPoll(state, client).catch((err) => {
        log.warn(`device.start_guided_load: could not stop the poll on slot ${slotId}`, err);
      });
    },
    { once: true },
  );
  unsubscribe = client.onGuidedLoadState((gls) => {
    if (!GUIDED_LOAD_ACTIVE_PHASES.has(gls.phase)) stopWatching();
  });
}

/**
 * `device.unload` on one slot of a live pair (VW-1005): both sides were written
 * together; report each, the named side's verdict doubling as `read_back`.
 */
async function reportPairedUnload(
  state: ServerState,
  slotId: string,
  bar: BarUnload,
  unloadFence: LeaseFence | undefined,
): Promise<BarUnloadReport & { read_back?: unknown }> {
  const units = [slotId, ...bar.partnerIds].map((id) => bindUnit(getSlot(state, id)));
  const sides = [await settleRelease(slotId, bar.named), ...(await bar.partners)];
  for (const side of sides) unloadFence?.check(side.slotId);
  const report = reportBar(state, units, sides);
  return { ...report, read_back: report.sides.find((side) => side.slot === slotId) };
}

/**
 * `device.exit_guided_load` after the poll window closed (VW-998). The unit may
 * have engaged after the window, so this is a teardown of a possibly-loaded
 * cable: unload first, because only the unload waits for the device to report
 * the release, then write the exit so the firmware leaves direct load too. The
 * unload does both on such a slot; an exit that failed fails this call.
 */
async function exitTimedOutGuidedLoad(
  state: ServerState,
  slotId: string,
): Promise<{ read_back: UnloadReadBack; message?: string; warning?: string }> {
  const slot = getSlot(state, slotId);
  const others = releasePartners(state, slotId).map((id) => bindUnit(getSlot(state, id)));
  const { named, partners } = startBarUnload(state, slotId);
  const release = await named;
  const otherUnit =
    others.length === 0 ? {} : otherUnitWords(reportBar(state, others, await partners));
  if (isReleaseHeld(slot)) return { read_back: heldReadBack(slot), ...otherUnit };
  if (flowMayRun(slot)) throwSdkLike('GUIDED_LOAD_EXIT_UNCONFIRMED', loadUnknownNote(slot));
  const readBack = readBackUnload({
    slotId,
    phase: slot.client.guidedLoadState.phase,
    loadState: readSlotLoadState(slot),
    guidedLoadWasActive: false,
    release,
  });
  const bothConfirmed = release === 'confirmed' && otherUnit.warning === undefined;
  return {
    read_back: readBack,
    ...(others.length > 0 && bothConfirmed ? { message: BOTH_RELEASED } : otherUnit),
  };
}

function otherUnitWords({ warning }: BarUnloadReport): { warning?: string } {
  return warning === undefined ? {} : { warning };
}

/** The read-back while the teardown is still queued behind a hung write (VW-1202). */
function heldReadBack(slot: SlotState): UnloadReadBack {
  return {
    verdict: 'unconfirmed',
    source: 'server',
    observed_phase: slot.client.guidedLoadState.phase,
    observed_load_state: readSlotLoadState(slot),
    unconfirmed_reason: loadUnknownNote(slot),
  };
}

/** `err` with its own code, led by what the lifter must hear about the load. */
function withLoadNote(err: unknown, slot: SlotState): UserFacingError {
  const { code, message } = mapSdkError(err);
  return Object.assign(new UserFacingError(`${loadUnknownNote(slot)} ${message}`), { code });
}

/** `device.get_state`'s load fields; `load_note` appears only while the state is `unknown`. */
function applyLoadState(
  response: Record<string, unknown>,
  state: ServerState,
  slot: SlotState,
): void {
  const loadState = shownLoadState(state, slot);
  response.load_state = loadState;
  if (loadState === 'unknown') response.load_note = shownLoadNote(state, slot);
}

function weightWarningTrigger(load: LoadState): string {
  return load === 'loaded' ? 'the cable reads loaded' : 'the cable may be loaded';
}

/**
 * Whether an emergency unload is warranted for this slot right now. Biases to
 * act: warranted when the device is connected AND (a set is active OR the cable
 * reads loaded).
 *
 * The active-set check does not wait on any motor report; the `loaded` branch
 * covers a cable under load with no set open, such as a unit that was already
 * loaded when this process connected (VW-1026). An unload is idempotent, so
 * a false-positive is safe — better an unnecessary unload than a missed one.
 * That is why `unknown` (a timed-out guided load, VW-998, or no motor report)
 * is warranted too.
 */
export function isSafetyUnloadWarranted(
  state: ServerState,
  slotId: string,
): {
  warranted: boolean;
  reason: 'active_set' | 'loaded' | 'load_unknown' | 'release_pending' | 'none';
} {
  const slot = getSlot(state, slotId);
  if (!slot.client.isConnected) return { warranted: false, reason: 'none' };
  if (readMotorRelease(slot) !== undefined) return { warranted: true, reason: 'release_pending' };
  const set = slot.live.snapshotSet();
  if (set !== undefined && set.status === 'active')
    return { warranted: true, reason: 'active_set' };
  const load = readSlotLoadState(slot);
  if (load === 'loaded') return { warranted: true, reason: 'loaded' };
  if (load === 'unknown') return { warranted: true, reason: 'load_unknown' };
  // The motor is about to start, though nothing is loaded and no set is open yet (VW-1198).
  if (
    isLoadStarting(slot.client) ||
    GUIDED_LOAD_ACTIVE_PHASES.has(slot.client.guidedLoadState.phase)
  )
    return { warranted: true, reason: 'active_set' };
  return { warranted: false, reason: 'none' };
}

/**
 * Copy each named field from `src` into `dst` only when the value is defined
 * (not null, not undefined). Keeps the response shape free of explicit
 * nulls — the tool's documented contract is "field absent when unknown",
 * matching the resource's `JSON.stringify(snapshot)` behavior which drops
 * undefined keys but would emit any null verbatim.
 */
function copyDefinedFields<K extends keyof DeviceSnapshot>(
  dst: Record<string, unknown>,
  src: DeviceSnapshot,
  keys: readonly K[],
): void {
  for (const key of keys) {
    const value = src[key];
    if (value !== undefined && value !== null) {
      dst[key as string] = value;
    }
  }
}

/**
 * Synthesize an `Error` with a `code` field that `mapSdkError` will pass
 * through unchanged. Used for VMCP-internal preconditions (DEVICE_NOT_FOUND,
 * ALREADY_CONNECTED) that need to surface as structured tool errors without
 * importing the SDK's error class hierarchy directly here.
 */
function throwSdkLike(code: string, message: string): never {
  const err = new UserFacingError(message) as UserFacingError & { code: string };
  err.code = code;
  throw err;
}

/**
 * Sentinel `slot` value (`'auto'`) accepted by `device.connect` — resolves
 * the actual slot id from the persisted deviceId ↔ physical-side binding
 * (VMCP-02.05). Kept as a const so the comparison in
 * `resolveConnectSlotId` stays in lockstep with the description text.
 */
const AUTO_SLOT = 'auto' as const;

/**
 * Map a `device.connect` `slot` argument to the concrete slot id the
 * handler should bind into:
 *   * `undefined`            → `PRIMARY_SLOT` (single-device default).
 *   * any literal slot id    → that id verbatim.
 *   * `'auto'`               → resolved from the persisted binding for
 *                              `deviceId`. NO_PERSISTED_BINDING surfaces
 *                              when no binding exists, telling the caller
 *                              to fall back to an explicit slot + ritual.
 *
 * The physical-side → slot-id mapping is the natural identity (`'left'` →
 * slot `'left'`, `'right'` → slot `'right'`). The PT-session skill drives
 * bilateral sessions with those exact slot ids; if a future surface adopts
 * different slot keys it should set bindings against the same physicalSide
 * names and let this mapping convert.
 */
function resolveConnectSlotId(
  state: ServerState,
  inputSlot: string | undefined,
  deviceId: string,
): string {
  if (inputSlot === undefined) return PRIMARY_SLOT;
  if (inputSlot !== AUTO_SLOT) return inputSlot;
  const binding = state.slotBindings.get(deviceId);
  if (binding === null) {
    throwSdkLike(
      'NO_PERSISTED_BINDING',
      `Device ${JSON.stringify(deviceId)} has no persisted side binding. Connect with an explicit slot (e.g. \`slot: 'left'\`), run the side-ID ritual, then slot.bind to save it for next time.`,
    );
  }
  return binding.physicalSide;
}

/**
 * Count slots whose client is actively connected. Mirrors the helper in
 * `state/server-state.ts` but lives at the device-tools layer too so the
 * `device.connect` precondition reads the same policy without crossing
 * the abstraction boundary into state internals.
 */
function countConnectedSlots(state: ServerState): number {
  let count = 0;
  for (const slot of state.slots.values()) {
    if (slot.client.isConnected) {
      count += 1;
    }
  }
  return count;
}

// ── device.send_raw helpers ──────────────────────────────────────────────

/**
 * Convert the dual-form `bytes` input (hex string OR integer array) to a
 * `Uint8Array`. The schema has already enforced range and pattern, so this
 * is a pure structural conversion — but we re-check the hex length parity
 * because the schema's regex allows any positive even or odd length.
 */
function bytesToUint8Array(input: string | number[]): Uint8Array {
  if (typeof input === 'string') {
    if (input.length % 2 !== 0) {
      throwSdkLike(
        'INVALID_INPUT',
        'bytes hex string must have an even number of characters (each byte is two hex chars).',
      );
    }
    const out = new Uint8Array(input.length / 2);
    for (let i = 0; i < input.length; i += 2) {
      const byte = Number.parseInt(input.slice(i, i + 2), 16);
      // The regex on the schema guarantees `byte` is a valid 0..255 number,
      // but a defensive check costs nothing and makes the conversion total.
      if (!Number.isFinite(byte) || byte < 0 || byte > 255) {
        throwSdkLike(
          'INVALID_INPUT',
          `Invalid hex byte at offset ${i}: "${input.slice(i, i + 2)}"`,
        );
      }
      out[i / 2] = byte;
    }
    return out;
  }
  // Array form — schema already bounds each element to 0..255.
  return Uint8Array.from(input);
}

// eslint-disable-next-line voltras/no-protocol-detail -- the hex alphabet, not a device value (VW-213)
const HEX_DIGITS = '0123456789abcdef';

/**
 * Encode a `Uint8Array` as a lowercase hex string. Implemented inline so we
 * never reach for `Buffer.toString('hex')` — keeps `device-tools.ts` free of
 * a Node-specific `Buffer` reference and gives the function a stable shape
 * across runtimes.
 */
function uint8ArrayToHex(data: Uint8Array): string {
  let out = '';
  for (let i = 0; i < data.length; i += 1) {
    const b = data[i];
    // eslint-disable-next-line voltras/no-protocol-detail -- a nibble mask, not a device value (VW-213)
    out += HEX_DIGITS[(b >> 4) & 0x0f];
    // eslint-disable-next-line voltras/no-protocol-detail -- a nibble mask, not a device value (VW-213)
    out += HEX_DIGITS[b & 0x0f];
  }
  return out;
}

/**
 * Adapter-agnostic shape we need for `device.send_raw` response collection.
 * Mirrors the public BLEAdapter surface but typed locally so this file does
 * not need to import the SDK's adapter types directly.
 */
interface RawWriteAdapter {
  write(data: Uint8Array): Promise<void>;
  onNotification(callback: (data: Uint8Array) => void): () => void;
}

/**
 * Subscribe to BLE notifications for `windowMs`, capture every frame as
 * hex, and resolve with the collected list when the window expires (or
 * immediately if the caller invokes `cancel()`). The subscription is
 * detached unconditionally inside the resolution path — even on cancel —
 * so a stale listener cannot outlive the window.
 *
 * `windowMs === 0` resolves on the next microtask with an empty list. We
 * still arm the listener briefly to give the BLE layer a chance to flush a
 * synchronous reply, but in practice 0ms is "don't wait".
 */
function collectResponses(
  adapter: RawWriteAdapter,
  windowMs: number,
): { done: Promise<Array<{ bytesHex: string; capturedAt: string }>>; cancel: () => void } {
  const captured: Array<{ bytesHex: string; capturedAt: string }> = [];
  const unsubscribe = adapter.onNotification((data) => {
    captured.push({
      bytesHex: uint8ArrayToHex(data),
      capturedAt: new Date().toISOString(),
    });
  });
  let settled = false;
  let resolveFn: (v: typeof captured) => void = () => {};
  const done = new Promise<typeof captured>((resolve) => {
    resolveFn = resolve;
  });
  const finalize = (): void => {
    if (settled) return;
    settled = true;
    unsubscribe();
    resolveFn(captured);
  };
  const timer = setTimeout(finalize, windowMs);
  // Allow process exit / test teardown to proceed without blocking on this
  // timer when the host doesn't wait for the response (defensive — the
  // tool always awaits `done`, but unref keeps shutdowns clean).
  if (typeof timer === 'object' && timer !== null && typeof timer.unref === 'function') {
    timer.unref();
  }
  return {
    done,
    cancel: () => {
      clearTimeout(timer);
      finalize();
    },
  };
}

/**
 * Append a `send_raw` event to the diagnostic ring buffer. Centralised so
 * every exit path through the handler — success, mock rejection, write
 * failure — leaves the same shape of audit record.
 */
function recordSendRawEvent(
  capturedAt: number,
  payload: {
    slot: string;
    bytesWritten: number;
    bytesHex: string;
    expectResponse: boolean;
    outcome: 'ok' | 'mock_not_supported' | 'no_adapter' | 'not_connected' | 'write_failed';
    responsesCaptured?: number;
  },
): void {
  getDebugBuffers().events.push({
    capturedAt,
    type: 'send_raw',
    payload: { ...payload },
  });
}
