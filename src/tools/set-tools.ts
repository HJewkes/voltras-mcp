// `set.*` tool handlers (Wave 3B, Task 11).
//
// Owns the rep-recording set lifecycle exposed over MCP:
//   * `set.start` — begins a new set, snapshotting device settings at start
//     time so the persisted row reflects the configuration the user lifted
//     against (not whatever the device drifts to mid-set).
//   * `set.end` — finalizes the active set, persisting reps and the cached
//     device snapshot.
//   * `set.live_metrics` — polling fallback for `voltra://set/active`,
//     returning `{ active: false }` when no set is in flight (AC-12).
//
// `SetStartInput` is `z.object({})` by design (R18 / Task 03's handoff): all
// set metadata derives from the slot's `live.snapshotDevice()`. The "snapshot at
// start" choice is implemented via `state.setStartDeviceSnapshots`
// (Map<setId, DeviceSnapshot>) — the snapshot is held until `set.end` (or
// the bridge's `set_ended_by_device` autonomous handler) consumes it. The
// map lives on shared state rather than in this module's closure so both
// finalize paths reuse the same `finalizeSet` helper. Re-reading the device
// at finalize time would let mid-set `device.set_weight` calls
// retroactively rewrite the stored `weightLbs`, which is the wrong shape
// for analytics consumers.
//
// Error-channel convention matches `session-tools.ts`: a thrown `ToolError`
// with a `code` field is preserved by `mapSdkError` -> `errorResult`.

import { UserFacingError } from '../errors.js';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';
import { randomUUID } from '../host/ids.js';
import { type TrainingMode, TrainingModeNames } from '@voltras/node-sdk';
import { getPhaseMeanVelocity, getRepRangeOfMotion } from '@voltras/workout-analytics';

import { type ServerState, PRIMARY_SLOT, getSlot, type SlotState } from '../state/server-state.js';
import {
  SetEndInput,
  SetGetInput,
  SetLiveMetricsInput,
  SetStartInput,
  SetUpdateInput,
  type ReportedRir,
  type ResolvedWatchConfig,
  type WatchConfig,
} from '../schemas/set.js';
import {
  resolveVelocityLossSpec,
  VELOCITY_LOSS_NO_THRESHOLD_MESSAGE,
} from '../state/velocity-loss-intent.js';
import { planTrainingIntentFor } from './plan-tools.js';
import { resolvePlannedExercise } from './timer-tools.js';
import { checkLoadDrift, type LoadDriftFlag } from '../analytics/load-drift.js';
import { driftSetFor, type SetSpan } from '../plan/drift-set.js';
import { inferExerciseSetups } from '../store/exercise-setups.js';
import { purposeStatedFields, setPurposeFields, setPurposeOf } from '../store/set-purpose.js';
import { baselineSideOf, bodySideField, bodySideOf } from '../store/body-side.js';
import {
  LOCAL_USER_ID,
  type JsonObject,
  type SetPurpose,
  type StoredRep,
  type StoredSet,
  type StoredLimb,
  type StoredSide,
} from '../store/types.js';
import { assertLimbCorrectable, assertLimbOnOneUnit } from './set-limb.js';
import { assertRirReportable, assertSetNotOpen } from './reported-rir.js';
import { CURRENT_VELOCITY_UNITS } from '../store/velocity-units.js';

import { deviceRepCount } from '../state/device-rep-count.js';
import { countedReps } from '../store/rep-count.js';
import {
  selectSetReps,
  type ActiveSet,
  type DeviceSnapshot,
  type LiveState,
} from '../state/live-state.js';
import {
  CURRENT_POSITION_UNITS,
  hashSettingsContext,
  measureSampleRateHz,
  readSettingsContext,
} from '../state/set-capture.js';
import { roundMps } from '../state/live-signal.js';
import {
  buildIdleTimeoutPayload,
  buildRepFinalizedPayload,
  buildSetAbortedByModeRevertPayload,
  buildBilateralDivergencePayload,
  buildSetEndedPayload,
  buildSetStartedPayload,
  buildSetUpdatedPayload,
  buildWeightImpliedMismatchPayload,
  closedByFor,
  serializeRepForPayload,
  summarizePreviousSet,
  type SetClosedBy,
  type SetEndedCause,
} from '../state/channel-payloads.js';
import { finalizeReps } from '../state/rep-finalize.js';
import {
  countDeviceRepList,
  deriveRepCountDisagreement,
  type RepCountDisagreement,
} from '../state/rep-count-disagreement.js';
import { publishVelocityLossSuppression } from '../state/velocity-loss-gate.js';
import { movementClassForExerciseId } from '../exercises/movement-class.js';
import { describeStallCoverage } from '../state/stall-release.js';
import { type ArmPlan, planSetStart, startOnSlots, statedUnitsFor } from './set-start-units.js';
import { couplingAtClose, mislabelledBarNote, statedCouplingFor } from './set-coupling.js';
import { withRigAtClose } from './set-rig.js';
import { barCountOfStoredPair, isRigidPair, type BarCount } from '../state/bar-count.js';
import {
  barCountView,
  buildBarUnitsDisagreePayload,
  withBarCount,
  type BarCountView,
} from '../state/bar-count-payloads.js';
import { addSetNote, barCountForSet, notesForSets, type SetNote } from './bar-count-read.js';
import { barLoadField } from './bar-load-read.js';
import type { BarLoadView } from '../analytics/bar-load-text.js';
import { evaluateWeightImplied } from '../state/weight-implied-watch.js';
import type { ChannelPublisher } from '../state/channel-publisher.js';
import type { PhysicalSide } from '../state/slot-bindings.js';
import type { BilateralMatch, BilateralSetClose } from '../state/bilateral-reconciler.js';
import { log } from '../logger.js';
import { cueRecordFor } from '../state/effort-cue.js';
import { markSettingChange, repinEffortContext } from '../state/effort-pin.js';
import { onSetStarted } from '../state/set-start-seam.js';
import {
  isStoreBusy,
  markSaved,
  saveClosedSet,
  saveHeldSets,
  type UnsavedSet,
} from '../state/unsaved-sets.js';
import { isMaxTestMode } from '../analytics/re-entry-window.js';
import { assertOutsideReEntryWindow } from './re-entry-guard.js';
import { wrapHandler } from './helpers.js';
import { summarizeStoredSet, type StoredSetSummary } from './stored-set-summary.js';
import { isModeRevertStillActive } from '../state/mode-revert-guard.js';
import type { SetStopOutcome } from '../state/device-exit.js';
import { loadUnknownNote, readSlotLoadState } from '../state/load-state.js';
import { RELEASE_PENDING_NOTE, isReleaseHeld } from '../state/unload-hold.js';
import { beginSetStart, type SetStartLatch } from '../state/set-start-latch.js';
import { startMotor, trackLoadStart, watchForRelease } from './motor-start.js';
import {
  describeMotorRelease,
  isStreamStalledAfterSave,
  requestReleaseWhenStill,
  settleMotorRelease,
  stopSlotMotorForRest,
  type SetEndRelease,
} from '../state/motor-release.js';

/**
 * The v7 capture fields stamped onto a stored set at close. A subset of
 * `StoredSet`, so it cannot drift from what the store can actually persist.
 */
type SetCapture = Pick<
  StoredSet,
  | 'userId'
  | 'exerciseId'
  | 'restBeforeSec'
  | 'batteryPct'
  | 'source'
  | 'positionUnits'
  | 'velocityUnits'
  | 'sampleRateHz'
  | 'firmwareRepCount'
  | 'firmwareSummaryDurationMs'
  | 'firmwarePeakForceLbs'
  | 'firmwarePeakPower'
  | 'firmwareRepsJson'
  | 'chainsLbs'
  | 'damperLevel'
  | 'eccentricPct'
  | 'inverseChainsLbs'
  | 'assistMode'
  | 'settingsHash'
  | 'lifter'
  | 'effortContext'
  | 'cueRecord'
>;

class ToolError extends UserFacingError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ToolError';
  }
}

interface PlaceholderTools {
  get(name: string): RegisteredTool | undefined;
}

/**
 * Register `set.start`, `set.end`, `set.live_metrics`, `set.get`.
 *
 * The shared device-snapshot map (on `state.setStartDeviceSnapshots`)
 * persists between `set.start` and the matching finalize call so the
 * snapshot taken at start time survives any intervening `applySettings`
 * mutations. The map lives on `state` rather than in this module's closure
 * so the bridge's `set_ended_by_device` handler can finalize the same set
 * with the same recorded device config when the user presses Stop on the
 * unit (event-bridge.ts:onInProgress). `set.get` is read-only: it pulls a
 * completed set straight from the store and is unaffected by live state.
 */
const SET_START_DESCRIPTION =
  "RECORDING LIFECYCLE layer (see docs/vocabulary.md). Start recording a new set on the given slot's active session. " +
  'WHICH UNITS: a `slot` arms that unit. With no `slot`, the setup card decides: one unit ' +
  'arms only its `unitSlot`, two arms both (result `sets`, one per slot); `units: 2` arms both ' +
  'whatever the card says. With no count stated the default slot is used as before, except on a ' +
  'catalog bar lift (vts ids), which arms both units or, with one connected, neither (why: ' +
  "'catalog_bar_lift'). The result " +
  "carries `units` {armed, stated, why, note?}; `stated: 'not_stated'` means ask the lifter " +
  'and record it with `exercise.confirm_setup`. If one side of a two-unit start fails, every ' +
  'unit is unloaded and the result carries `warning`. If the lifter already ' +
  'started and the server auto-armed a set (you saw `set_started {auto_armed: true}`), this ' +
  'call UPGRADES that set in place instead of failing: your `setPurpose` and `watch` are ' +
  'applied to the set already running, its reps and start time are kept, the motor is not ' +
  're-engaged, and the result carries `upgraded: true` with `adoptedReps`. It works once per ' +
  'set — a second call is a request for a new set and is refused. Pass `setPurpose` BEFORE the ' +
  'lifter moves whenever you can: the auto-armed set is a working set until you say ' +
  'otherwise. A unit already in Isokinetic or Isometric is refused as RE_ENTRY_WINDOW, naming ' +
  'the end date, while a return window is open. The result carries `stall_release`: whether ' +
  'the server releases a lifter stuck under this bar on its own (bench, squat and overhead ' +
  'press, from rep 2), or why not; tell the lifter when it reads `off`. `stall_release_note` ' +
  'appears when the card puts both units on one bar but the lift is not a vts id: no stall ' +
  'release covers it, so offer to relabel it to the matching vts lift. `watch` (notifyOn[], ' +
  'optional inactivityTimeoutMs) subscribes the channel event stream to specific mid-set ' +
  'signals (e.g. velocity-loss thresholds) as they fire, rather than requiring you to poll ' +
  '`set.live_metrics`. On a `pull` exercise the velocity-loss watch is suppressed — peak ' +
  'velocity does not decay with fatigue on a ballistic pull, so you get one ' +
  '`velocity_loss_watch_suppressed` event instead and judge effort by load, ROM and RPE; pass ' +
  '`watch.velocityLoss.force` to re-enable it unchanged. A `velocity_loss_exceeded` spec takes ' +
  'EITHER an explicit `pct` OR an `intent` (`strength` 20%, `hypertrophy` 30%, `power` 10% — ' +
  'literature bands 10-20 / 25-40 / 10, see `coaching.explain {topic: ' +
  '"live.velocity_loss_threshold"}`), or neither, in which case the threshold comes from the ' +
  "planned exercise's `trainingIntent`. With none of the three the call is refused rather than " +
  'registering a watch that can never fire. The fired event reports which of the three its ' +
  'threshold came from, so a consumer can tell a goal-derived threshold from a number someone ' +
  'typed. `setPurpose` says WHY the set is being performed and decides how ' +
  'progression reads it: `working` (the default) is the only value scored against the planned ' +
  'rep band and the only one that sets the top load a progression step is measured from; ' +
  '`warmup` is excluded from progression and from baseline derivation, and is counted ' +
  'separately in the coach report; `probe` is a deliberate heavy low-rep feeler — excluded from ' +
  'scoring, so 3 reps at top load never reads as a missed 5-10 rep band and never drives a ' +
  'deload; `technique` is a light practice rung, likewise excluded. `isWarmup: true` is the ' +
  'deprecated alias for `setPurpose: "warmup"` — still accepted, but passing both with ' +
  'different meanings is refused as INVALID_INPUT. For one-arm or one-leg work pass `limb`, ' +
  'the arm or leg doing the set: per-side volume and asymmetry read it before the side of the ' +
  'unit, since both arms can work one unit. `limb: "both"` is one unit worked by both limbs ' +
  'together (a two-hand row): left/right comparisons leave it out and per-side volume counts ' +
  'half of it on each side. It is refused when two units are armed, where ' +
  'each unit is already its own side. Coaching around this specific set is ' +
  'budgeted: spend ' +
  'at most 1–2 cues per interval — one or two before the set, at most 1–2 reminders of THE SAME ' +
  'cue during it (never new information mid-set), and 1–2 points in the post-set debrief. ' +
  'Detecting more faults does not buy more cues; hold the extras for a later set. The budget is ' +
  "tier-qualified, so weight it by the lifter's experience tier (silence during the set for an " +
  'advanced lifter, more in-set cueing for a beginner). On a warm-up set, remember the ' +
  'warm-up ramp is individualized rather than templated: how many warm-up sets this lifter ' +
  'needs depends on the exercise and on what is already warm (a second exercise for an ' +
  'already-warmed muscle needs only one brief feel set), and each warm-up set carries its own ' +
  'focus rather than generic "warming up" copy.';

const SET_END_DESCRIPTION =
  "Finalize the active set on a slot. Returns `reps` (the device's count when it sent one, " +
  "else the server's), `server_reps` (the server's own count), `device_reps` (the " +
  "device's count, null when it sent none), `closed_by`, and `repCountDisagreement` when the " +
  'counts split, so no set.get is needed to compare them. The second unit to close on a shared bar ' +
  'also returns `bar_count`. On a shared bar the `text` of `bar_load` says the load on it (VW-1112): ' +
  '`≈ 94 lb on the bar` on a weighed bar, `(stated)` when nobody weighed it at the rack, and ' +
  '`bar weight not measured`, with no number, when the bar was never weighed. ' +
  'Also fires as an automatic finalize path when the user presses Stop on the ' +
  'physical device — an explicit call here and a device-initiated end converge on the same ' +
  'closed-set shape. The set is saved at once, but the motor release follows the lifter: it ' +
  'is sent only once live frames show the cable still for 2 s, never mid-rep. Until then the ' +
  'result reads `motor_stop: "pending_until_still"` with a note, `device.get_state` shows ' +
  '`motor_release`, and the cable stays loaded; a stalled frame stream never counts as still. ' +
  'Sides whose sets started together release together, once all are still. To drop the load ' +
  "now, call device.unload or use the unit's own controls; a spoken stop also unloads. After a " +
  'reconnect mid-set the server cannot release a set it is no longer recording: `motor_stop_note` ' +
  'says the cable may still be loaded until device.unload or the unit releases it.';

const SET_LIVE_METRICS_DESCRIPTION =
  'Poll rolling metrics for the in-progress set on a slot (reps so far, current velocity/ROM ' +
  "trend). `repCount` is the device's count when it has one; `serverRepCount` is ours. " +
  "Prefer subscribing via `set.start`'s `watch` option for threshold-triggered " +
  'events instead of polling this in a tight loop.';

const SET_UPDATE_DESCRIPTION =
  'Correct who or what did a stored set, or keep a note on it, and re-derive the ' +
  "owner's baseline for that exercise. The fix for a set that ran under the wrong label: " +
  "`{ setId, lifter: 'Jordan' }` moves a guest's set out of the owner's history; " +
  "`{ setId, lifter: null }` moves one back in. `{ setId, limb: 'left' }` says the left arm or " +
  "leg did it, so its volume moves to that side; `'both'` says both did it together; " +
  '`limb: null` clears it. `limb` is refused on ' +
  'one side of a two-unit pair. `note` adds a note to the set. `rir` records the reps in ' +
  'reserve the lifter reported for a closed working set, for `rir_velocity.fit`; a second one ' +
  "replaces the first, `null` clears it, and `'4+'` (four or more) is kept but not fitted. " +
  'Pass at least one of the four. Reps and load are never ' +
  'editable — nothing else about a closed set is a matter of intent.';

const SET_GET_DESCRIPTION =
  'Fetch one completed set by id: `rep_count`, `device_reps` (null when the device sent none) ' +
  'and a `rep_table` of plain numbers per rep, plus the reported `rir` if any. ' +
  "`include: 'samples'` adds every rep's raw " +
  'telemetry; it is large, so use it only to analyse the curves. When the counts disagree, ' +
  '`repCountDisagreement` names each count and its source but never which is right: report ' +
  'the split. On a shared bar, `bar_count` is its one count, with a `note` when the units ' +
  'differ (about the units, not the lifter), and `bar_load` the load on the bar as `set.end` gives it. `notes` lists set notes. Use `set.live_metrics` for an in-progress set.';

export function registerSetTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  install(
    placeholders,
    'set.start',
    SetStartInput,
    wrapHandler(SetStartInput, (input) => startSetTool(state, input)),
    SET_START_DESCRIPTION,
  );
  install(
    placeholders,
    'set.end',
    SetEndInput,
    wrapHandler(SetEndInput, (input) => endSetTool(state, input.slot)),
    SET_END_DESCRIPTION,
  );
  install(
    placeholders,
    'set.live_metrics',
    SetLiveMetricsInput,
    wrapHandler(SetLiveMetricsInput, (input) => liveMetrics(state, input.slot)),
    SET_LIVE_METRICS_DESCRIPTION,
  );
  install(
    placeholders,
    'set.update',
    SetUpdateInput,
    wrapHandler(SetUpdateInput, (input) => updateStoredSet(state, input)),
    SET_UPDATE_DESCRIPTION,
  );
  install(
    placeholders,
    'set.get',
    SetGetInput,
    wrapHandler(SetGetInput, (input) => getStoredSet(state, input.setId, input.include)),
    SET_GET_DESCRIPTION,
  );
}

/**
 * `set.start`: arm the units the request and the setup card name (VW-1054),
 * then report which were armed and why as `units`.
 */
async function startSetTool(
  state: ServerState,
  input: z.infer<typeof SetStartInput>,
): Promise<Record<string, unknown>> {
  const intent: SetIntent = {
    setPurpose: resolveSetPurpose(input),
    lifter: input.lifter,
    limb: input.limb,
  };
  const plan = await planSetStart(state, input);
  assertLimbOnOneUnit(input.limb, plan.armed.length);
  const startOne = (slotId: string): Promise<{ setId: string } | UpgradedSet> =>
    trackLoadStart([getSlot(state, slotId).client], () =>
      startSet(state, input.watch, slotId, intent),
    );
  const [only] = plan.armed;
  if (plan.armed.length === 1 && only !== undefined) {
    const started = await startOne(only).catch((err: unknown) => {
      throw withUnitsNote(err, plan);
    });
    return {
      ...started,
      units: plan,
      stall_release: stallCoverageFor(state, only),
      ...(await stallReleaseNote(state, only)),
    };
  }
  const pair = await startOnSlots(state, plan.armed, startOne);
  const armed = pair.sets.map((s) => s.slot);
  const started = { ...pair, units: { ...plan, armed } };
  // A half start waits on an unload, and the slot can be gone by then (VW-1217).
  const present = armed.find((slotId) => state.slots.has(slotId));
  if (present === undefined) return started;
  return {
    ...started,
    stall_release: stallCoverageFor(state, present),
    ...(await stallReleaseNote(state, present)),
  };
}

/**
 * VW-1106: a card that puts the units on one bar under a lift the stall release does not
 * know. Informs only: nothing is refused and no release path reads it.
 */
async function stallReleaseNote(
  state: ServerState,
  slotId: string,
): Promise<{ stall_release_note?: string }> {
  const exerciseId = getSlot(state, slotId).live.set?.exerciseId;
  const note = mislabelledBarNote(await statedCouplingFor(state, exerciseId), exerciseId);
  return note === undefined ? {} : { stall_release_note: note };
}

/** A refusal on the default slot also says the unit count was never stated, so the coach asks. */
function withUnitsNote(err: unknown, plan: ArmPlan): unknown {
  if (plan.why !== 'not_stated' || plan.note === undefined) return err;
  if (err instanceof UserFacingError) err.message = `${err.message} ${plan.note}`;
  return err;
}

/** VW-1004: never silently off. The coach reads this to tell the lifter. */
function stallCoverageFor(
  state: ServerState,
  slotId: string,
): ReturnType<typeof describeStallCoverage> {
  return describeStallCoverage(getSlot(state, slotId).live.set?.exerciseId);
}

/**
 * Collapse `setPurpose` and the deprecated `isWarmup` alias into one value
 * (VMCP-02.84).
 *
 * A caller that supplies both and means two different things is REFUSED, not
 * silently resolved in favour of either: `{ setPurpose: 'probe', isWarmup:
 * true }` is a caller that believes something untrue about the set it is about
 * to record, and picking a winner would persist that belief.
 */
function resolveSetPurpose(input: {
  setPurpose?: SetPurpose | undefined;
  isWarmup?: boolean | undefined;
}): SetPurpose | undefined {
  if (input.isWarmup === undefined) return input.setPurpose;
  const aliased: SetPurpose = input.isWarmup ? 'warmup' : 'working';
  if (input.setPurpose !== undefined && input.setPurpose !== aliased) {
    throw new ToolError(
      'INVALID_INPUT',
      `setPurpose "${input.setPurpose}" contradicts isWarmup ${String(input.isWarmup)}. ` +
        'isWarmup is the deprecated alias for setPurpose "warmup" — pass setPurpose alone.',
    );
  }
  return aliased;
}

function install<S extends z.ZodObject>(
  placeholders: PlaceholderTools,
  name: string,
  schema: S,
  callback: (args: unknown, extra?: unknown) => Promise<unknown>,
  description?: string,
): void {
  const tool = placeholders.get(name);
  if (tool === undefined) {
    throw new Error(`tool placeholder not registered: ${name}`);
  }
  const updates: Record<string, unknown> = {
    paramsSchema: schema.shape,
    callback: callback as never,
  };
  if (description !== undefined) {
    updates.description = description;
  }
  tool.update(updates as never);
}

/**
 * Re-arm the slot's mode-revert guard against the device's *current*
 * training mode. Called at `set.start` time so a mode change between
 * `session.start` and `set.start` (the user toggled modes on the unit
 * between two sets in the same session) is treated as the new
 * user-requested baseline rather than as a revert from the
 * session-start mode.
 *
 * A snapshot mode of `'Unknown'` (or any name the SDK doesn't recognise)
 * leaves the guard idle — fail-open is safer here than fail-closed,
 * because we'd otherwise refuse every set.start on devices that haven't
 * yet completed their initial settings cascade.
 */
function armModeRevertGuardForSet(slot: ReturnType<typeof getSlot>): void {
  const name = slot.live.snapshotDevice().trainingMode;
  if (name === undefined) return;
  for (const key of Object.keys(TrainingModeNames)) {
    const value = Number(key) as TrainingMode;
    if (TrainingModeNames[value] === name) {
      slot.modeRevertGuard.arm(value);
      return;
    }
  }
}

/**
 * VW-163: is the latched revert still live on the device?
 *
 * The settings-update echo (`DeviceSnapshot.trainingMode`) is the single reliable
 * mode signal (see `active-mode.ts`), so the revert is live only while the
 * device still echoes the mode it reverted TO. Once the echo moves — back to
 * the requested mode after a later `device.set_mode`, or on to some third
 * mode, which is what a stale `{requested: Weight Training, actual: Idle}`
 * latch from `device.unload`'s mode bounce looks like — the latch describes
 * a condition that no longer exists and must not block the next set.
 */
function isRevertStillLive(
  abort: { requested: TrainingMode; actual: TrainingMode },
  slot: ReturnType<typeof getSlot>,
): boolean {
  return isModeRevertStillActive(
    slot.modeRevertGuard.isStillReverted(),
    TrainingModeNames[abort.actual],
    slot.live.snapshotDevice().trainingMode,
  );
}

/**
 * Every safety condition that must hold before this slot takes on a set —
 * whether by engaging the motor (`set.start`) or by adopting the one the
 * lifter already began (the VW-180 upgrade). Throws a structured `ToolError`
 * and publishes the mode-revert channel event; returns silently when clear.
 */
function assertEngageAllowed(
  state: ServerState,
  slot: ReturnType<typeof getSlot>,
  slotId: string,
  sessionId: string,
): void {
  assertNotRowing(slot);
  assertNoLiveModeRevert(state, slot, slotId, sessionId);
}

/**
 * <Bug-22> Refuse to engage strength-mode GO when the device is in Rowing.
 * `client.startRecording()` writes the strength arm, which silently reverts an
 * active rowing session — HIGH safety severity. Rowing is committed via the
 * SDK's `enterRowMode + startRow` pair; once `client.isRowingActive` is true
 * (or the device has already settled into Rowing mode), the user must not
 * engage via `set.start`. </Bug-22>
 */
function assertNotRowing(slot: ReturnType<typeof getSlot>): void {
  const trainingMode = slot.live.snapshotDevice().trainingMode;
  if (trainingMode === 'Rowing' || slot.client.isRowingActive) {
    throw new ToolError(
      'ROWING_USE_TWO_STAGE',
      'Cannot start a set while the device is in Rowing mode. Rowing engages via ' +
        'device.enter_row_mode + device.start_row, not set.start. set.start would issue ' +
        'the strength-mode GO and silently revert the rowing session.',
    );
  }
}

/**
 * Bug 22 — consult the mode-revert guard BEFORE engaging the motor. If the
 * per-slot guard latched an abort (a settings_update inside the detection
 * window reported a trainingMode different from what the user requested at
 * session.start / a prior set.start), refuse the engage, emit a
 * `set_aborted_by_mode_revert` channel event, and surface a structured tool
 * error. The motor never engages — this is the HIGH-severity safety guarantee.
 *
 * VW-163: a latch whose requested mode is what the device now echoes is stale
 * — the revert resolved — so the recovered case falls through and starts the
 * set instead of refusing it. VW-178: the read no longer CLEARS the latch, so
 * an immediate retry refuses again instead of engaging in the wrong mode.
 * Recovery is the device echoing the requested mode back, not a second call.
 */
function assertNoLiveModeRevert(
  state: ServerState,
  slot: ReturnType<typeof getSlot>,
  slotId: string,
  sessionId: string,
): void {
  const pendingAbort = slot.modeRevertGuard.peekAbort();
  if (pendingAbort === null || !isRevertStillLive(pendingAbort, slot)) return;
  const requestedName = TrainingModeNames[pendingAbort.requested] ?? String(pendingAbort.requested);
  const actualName = TrainingModeNames[pendingAbort.actual] ?? String(pendingAbort.actual);
  state.channels
    .forSlot(slotId)
    .publish(
      buildSetAbortedByModeRevertPayload(
        requestedName,
        actualName,
        pendingAbort.timestampMs,
        sessionId,
      ),
    );
  throw new ToolError(
    'SET_ABORTED_BY_MODE_REVERT',
    `Set aborted: device reverted from ${requestedName} to ${actualName} after the user requested ${requestedName}. ` +
      `Motor not engaged. Recovery: (1) re-issue the setter cascade that targets ${requestedName} ` +
      `(e.g. device.set_mode); the latch clears as soon as the device stops echoing ${actualName}, ` +
      `however long that takes. (2) Or call session.end + session.start to drop the latched session ` +
      `state and start fresh. The current device mode is ${actualName} — use device.get_state to inspect ` +
      `the mode_revert_latched block before retrying.`,
  );
}

/**
 * A unit already in Isokinetic or Isometric, set on its own screen, would start that work, so the
 * return window refuses it before the motor engages (VW-1024). A mode not yet reported is not
 * refused: nothing says the start is guarded work.
 */
async function assertStartModeOutsideWindow(
  state: ServerState,
  slot: ReturnType<typeof getSlot>,
  lifter: string | undefined,
): Promise<void> {
  if (!isMaxTestMode(slot.live.snapshotDevice().trainingMode)) return;
  await assertOutsideReEntryWindow(state.store, 'max_test', lifter);
}

/** `set.start`'s answer when it upgraded an auto-armed set instead of opening one. */
interface UpgradedSet {
  setId: string;
  upgraded: true;
  /** Reps already recorded in the set at upgrade time. */
  adoptedReps: number;
}

/**
 * Apply this `set.start` call's options to the set auto-arm already opened
 * (VW-180).
 *
 * THE MOTOR IS NOT ENGAGED. The lifter is mid-set — that is what opened the
 * set — so there is nothing to engage, and a strength-mode GO between two reps
 * is a load change nobody asked for (see auto-arm.ts). No new start snapshot
 * is taken either: auto-arm took one at the rep it armed on, which is when the
 * lifting was actually happening.
 *
 * The idle watchdog's deadline is measured from the set's LAST ACTIVITY (its
 * `startedAt` when it has had none), so an `inactivityTimeoutMs` covers the
 * idle time already accrued rather than restarting at the upgrade call. A set
 * whose window has already elapsed closes promptly.
 */
function upgradeAutoArmedSet(
  state: ServerState,
  slotId: string,
  opts: SetIntent & { watch: ResolvedWatchConfig | undefined },
): UpgradedSet {
  const slot = getSlot(state, slotId);
  const sessionExerciseId = slot.live.session?.exerciseId;
  const existing = slot.live.set;
  const upgraded = slot.live.upgradeActiveSet({
    upgradedAt: new Date().toISOString(),
    ...(opts.setPurpose !== undefined ? { setPurpose: opts.setPurpose } : {}),
    ...(opts.watch !== undefined ? { watch: opts.watch } : {}),
    // VW-169: unlike the exercise pointer below, a lifter passed here WINS
    // over the one auto-arm inherited — the reps happened before anyone could
    // say whose they were, and this call is when the operator says it.
    ...(opts.lifter !== undefined ? { lifter: opts.lifter } : {}),
    ...(opts.limb !== undefined ? { limb: opts.limb } : {}),
    // The session may have gained an exercise pointer between the arm and this
    // call; a set that already carries one keeps it (VMCP-01.72b).
    ...(existing?.exerciseId === undefined && sessionExerciseId !== undefined
      ? {
          exerciseId: sessionExerciseId,
          // VMCP-02.63: the class follows whichever pointer the set ends up
          // with, so it never describes a different exercise than `exerciseId`.
          movementClass: movementClassForExerciseId(sessionExerciseId),
        }
      : {}),
  });
  if (upgraded === undefined) {
    throw new ToolError('NO_ACTIVE_SET', 'The auto-armed set closed before it could be upgraded.');
  }
  if (opts.watch !== undefined) {
    armIdleWatchdog(state, upgraded.setId, upgraded.startedAt, opts.watch, slotId);
  }
  const device = slot.live.snapshotDevice();
  state.channels.forSlot(slotId).publish(buildSetUpdatedPayload(upgraded, device));
  // VMCP-02.63: this call is where an auto-armed set first gains a watch, so
  // it is also where a suppressed velocity-loss trigger gets announced.
  publishVelocityLossSuppression(state.channels.forSlot(slotId), upgraded, device);
  return { setId: upgraded.setId, upgraded: true, adoptedReps: upgraded.reps.length };
}

/**
 * Pin every `velocity_loss_exceeded` threshold in a watch config (VW-266).
 *
 * The store is only consulted when some spec actually needs a plan intent —
 * the common case, a caller who states `pct` or `intent`, costs no read.
 * Errors from the lookup propagate: a threshold silently defaulted because a
 * query failed is exactly the kind of invented number this ticket removes.
 */
async function resolveWatchThresholds(
  state: ServerState,
  session: { sessionId: string; exerciseId?: string },
  watch: WatchConfig | undefined,
): Promise<ResolvedWatchConfig | undefined> {
  if (watch === undefined) return undefined;
  const needsPlan = watch.notifyOn.some(
    (spec) =>
      spec.type === 'velocity_loss_exceeded' && spec.pct === undefined && spec.intent === undefined,
  );
  const planIntent = needsPlan
    ? await planTrainingIntentFor(state, session.sessionId, session.exerciseId)
    : undefined;
  return {
    ...watch,
    notifyOn: watch.notifyOn.map((spec) => {
      if (spec.type !== 'velocity_loss_exceeded') return spec;
      const resolved = resolveVelocityLossSpec(spec, planIntent);
      if (resolved === undefined) {
        throw new ToolError('INVALID_INPUT', VELOCITY_LOSS_NO_THRESHOLD_MESSAGE);
      }
      return resolved;
    }),
  };
}

/** What a `set.start` caller says about the set, applied to each slot it arms. */
interface SetIntent {
  setPurpose: SetPurpose | undefined;
  lifter: string | undefined;
  limb: StoredLimb | undefined;
}

async function startSet(
  state: ServerState,
  watch: WatchConfig | undefined,
  slotIdInput: string | undefined,
  intent: SetIntent,
): Promise<{ setId: string } | UpgradedSet> {
  const { setPurpose, lifter } = intent;
  const slotId = slotIdInput ?? PRIMARY_SLOT;
  const slot = getSlot(state, slotId);
  const assertNotReleased = watchForRelease(slot);
  const session = slot.live.session;
  if (session === undefined) {
    throw new ToolError('NO_ACTIVE_SESSION', 'No session is active. Call session.start first.');
  }
  const active = slot.live.set;
  if (active !== undefined) {
    // VW-180: the lifter started before the call landed and auto-arm opened
    // the set. Upgrade it in place rather than refusing — the caller wants
    // ITS watch and warm-up flag on the set in front of them, and there is no
    // other way to attach them. Only once: a second call is asking for a new
    // set, which this slot cannot give while one is recording.
    if (active.autoCreatedBy === 'idle_rep' && active.upgradedAt === undefined) {
      assertEngageAllowed(state, slot, slotId, session.sessionId);
      const upgraded = upgradeAutoArmedSet(state, slotId, {
        ...intent,
        watch: await resolveWatchThresholds(state, session, watch),
      });
      // The upgrade can change the watch, exercise or lifter the context was pinned from.
      await repinEffortContext(state, slot.live, upgraded.setId);
      return upgraded;
    }
    throw new ToolError('SET_ALREADY_ACTIVE', 'A set is already active.');
  }
  // VMCP-02.52: reject a second set.start that raced past the guard above
  // while a prior start is still mid-flight. The set isn't installed in
  // LiveState until after `await client.startRecording()` below, so without
  // this latch an interleaved call would mint a phantom setId and leak a
  // `setStartDeviceSnapshots` entry that no finalize path ever cleans up.
  if (slot.setStartInFlight === true) {
    throw new ToolError('SET_ALREADY_ACTIVE', 'A set is already being started on this slot.');
  }

  assertEngageAllowed(state, slot, slotId, session.sessionId);

  // VW-266: pin every velocity-loss threshold BEFORE the motor engages. A spec
  // with no resolvable threshold is refused here, while the cable is still
  // slack, rather than after the lifter is loaded.
  const resolvedWatch = await resolveWatchThresholds(state, session, watch);

  const setLifter = lifter ?? session.lifter;
  await assertStartModeOutsideWindow(state, slot, setLifter);

  // Re-arm the guard for the upcoming engagement window. The user's
  // intent at this exact moment is the device's current trainingMode (the
  // guard rearm BEFORE startRecording so any device-side autonomous
  // revert that lands during the BLE round-trip is observed and latched
  // for the *next* set.start, since this current call has already
  // committed past the abort check).
  armModeRevertGuardForSet(slot);

  // Mint the set identity up front so the re-entrancy latch can wrap the
  // engage-and-install window without threading a possibly-unassigned setId.
  const setId = randomUUID();
  const startedAt = new Date().toISOString();

  // VMCP-02.52: hold the per-slot latch across the engage round-trip. Cleared
  // in `finally` once the set is installed — after which `live.set` (the
  // SET_ALREADY_ACTIVE guard) takes over blocking concurrent starts. A throw
  // from `startRecording` clears the latch too, so a retry can proceed.
  const latch = beginSetStart(slot);
  try {
    // VW-1001: the previous set's release must not land on this one.
    await settleMotorRelease(slot);
    // Engage the device motor — firmware-side equivalent of the "tap to load"
    // prompt on the unit. Without this the cable is free-running and no force
    // is applied. SDK: VoltraClient.startRecording → Workout.GO.
    await startMotor(state, slot, () => {
      assertStartStands(slot, latch);
      assertNotReleased();
    });

    slot.live.startSet({
      setId,
      sessionId: session.sessionId,
      startedAt,
      reps: [],
      status: 'active',
      ...setPurposeFields(setPurpose),
      ...purposeStatedFields(setPurpose),
      ...(resolvedWatch !== undefined ? { watch: resolvedWatch } : {}),
      // VMCP-01.72b: snapshot the session's CURRENT exercise pointer now, not
      // at close. A `session.set_exercise` call after this point (mid-set)
      // must not retroactively relabel this set.
      ...(session.exerciseId !== undefined ? { exerciseId: session.exerciseId } : {}),
      // VMCP-02.63: stamped from the same pointer, in the same tick, so the
      // class always describes the reps the set actually recorded.
      movementClass: movementClassForExerciseId(session.exerciseId),
      // VW-169: this call's own lifter wins; otherwise the set inherits the
      // session default, which is normally absent (= the owner).
      ...(setLifter !== undefined ? { lifter: setLifter } : {}),
      ...(intent.limb !== undefined ? { limb: intent.limb } : {}),
    });
  } finally {
    latch.end();
  }
  const device = slot.live.snapshotDevice();
  state.setStartDeviceSnapshots.set(setId, device);
  await onSetStarted(state, { slotId, setId });
  // Push a lifecycle event so a channel-enabled host wakes the model on the
  // set boundary instead of forcing it to poll. Fire-and-forget when the
  // host didn't opt in to channels (see channel-publisher.ts).
  //
  // The channel payload carries the full set config (weight, mode, started_at)
  // plus a summary of the previous set in the session for fatigue baselining.
  // PT Claude can skip the device.get_state + session.get retrieval pair that
  // every set.start currently triggers.
  //
  // Ordinal counts the new set as part of the session — the live session's
  // setIds array doesn't include it yet (set-end is what appends), so add 1.
  const ordinal = (slot.live.snapshotSession()?.setIds.length ?? 0) + 1;
  // Fetch the previous set summary best-effort. If the store query fails for
  // any reason (transient SQLite contention, etc.), we fall back to a null
  // previous_set_summary rather than blowing up the channel emission — the
  // model can always call metrics.compute later if it wants the fatigue
  // context.
  const previousSummary = await fetchPreviousSetSummary(state, session.sessionId, setId);
  const activeSet: ActiveSet = {
    setId,
    sessionId: session.sessionId,
    startedAt,
    reps: [],
    status: 'active',
    movementClass: movementClassForExerciseId(session.exerciseId),
    ...(setLifter !== undefined ? { lifter: setLifter } : {}),
  };
  const payload = buildSetStartedPayload(activeSet, device, ordinal, previousSummary);
  // Slot-scoped publisher auto-injects `slot: slotId` into meta — every
  // channel event from this slot is tagged so bilateral coaching can
  // tell left-arm from right-arm at a glance. Single-device flows still
  // see meta.slot = 'primary' (a meta-key addition, not a behavior change).
  state.channels.forSlot(slotId).publish(payload);
  // VMCP-02.63: a `velocity_loss_exceeded` trigger the class gate will never
  // let fire says so once here, right after the set-start event, rather than
  // going quiet for the whole set. No-op on every other set.
  const installedSet = slot.live.snapshotSet();
  if (installedSet !== undefined) {
    publishVelocityLossSuppression(state.channels.forSlot(slotId), installedSet, device);
  }
  // VMCP-01.59: echo the set-start onto the dashboard SSE stream so the client
  // can reset its live tempo bar. Fitness-units lifecycle metadata only.
  state.liveSignals?.emit({
    type: 'set',
    data: { slot: slotId, kind: 'started', setId, sessionId: session.sessionId },
  });
  // VMCP-02.08: the next set has begun → cancel any in-flight rest_status
  // timer for this slot. No-op when no rest was active (cold start, or the
  // 5-minute cap already disposed it). Sits AFTER the set_started publish
  // so the lifecycle ordering on the channel is unambiguous: every
  // rest_status event for set-N lands before the set_started for set-N+1.
  state.restTimers.cancel(slotId, 'next_set');
  // Arm the idle-timeout watchdog when the watch config supplies an
  // `inactivityTimeoutMs`. Reset happens in the bridge on every
  // rep_finalized; cancel happens in finalizeSet. The watchdog fire path
  // ALWAYS finalizes the set as `partial` / `inactivity_timeout` and
  // disengages the motor — inactivity is the one remaining force-close
  // case (the user has truly walked away).
  if (watch !== undefined) {
    armIdleWatchdog(state, setId, startedAt, watch, slotId);
  }
  return { setId };
}

/** Refuse to go on with a start that was cancelled while it waited (VW-1198). */
function assertStartStands(slot: SlotState, latch: SetStartLatch): void {
  if (latch.stands()) return;
  if (!slot.client.isConnected) {
    throw new ToolError('NOT_CONNECTED', 'The unit disconnected before the set could open.');
  }
  throw new ToolError(
    'LEASE_LOST',
    'No set was opened: the device was handed over, or the unit changed, while the start was ' +
      'still waiting. Read load_state before starting again.',
  );
}

/**
 * Arm the inactivity watchdog for `setId` if the watch config supplies an
 * `inactivityTimeoutMs`. Returns silently when no inactivity threshold is
 * configured — the bridge's default `SET_INACTIVITY_TIMEOUT_MS` safety net
 * still applies via a separate per-slot timer in event-bridge.
 *
 * `onFire` reads the current LiveState snapshot at fire time so the
 * payload reflects whichever reps managed to land before the timeout
 * (or none, if the user pulled their hand back at startup). The watchdog
 * always finalizes as `partial` / `inactivity_timeout`; in the F14/F15
 * rewrite there is no longer a "notify-only" inactivity variant.
 */
export function armIdleWatchdog(
  state: ServerState,
  setId: string,
  setStartedAt: string,
  watch: WatchConfig,
  slotId: string = PRIMARY_SLOT,
): void {
  if (watch.inactivityTimeoutMs === undefined) {
    return;
  }
  const idleMs = watch.inactivityTimeoutMs;
  // The deadline is measured from the set's LAST ACTIVITY, not from this call
  // (VW-180). An upgrade arms the watchdog on a set the lifter began earlier,
  // and a fresh full-length timer there would hand a set that had already sat
  // idle for 40 s another 90 s. On the ordinary `set.start` path the anchor IS
  // now, so the first fire is a full `idleMs` exactly as before. Every later
  // re-arm goes through `resetIdleWatchdog`, which restarts the full window
  // because a rep just landed.
  state.setWatchdog.register(
    setId,
    remainingIdleMs(state, setId, setStartedAt, idleMs, slotId),
    () => {
      fireIdleTimeout(state, setId, setStartedAt, idleMs, slotId);
    },
  );
}

/**
 * Floor for a computed first-fire delay. A set whose idle window has ALREADY
 * expired still fires on a timer rather than synchronously inside the tool
 * call, so the caller gets its result before the set closes underneath it.
 */
const MIN_WATCHDOG_DELAY_MS = 1_000;

/**
 * Milliseconds until `setId`'s inactivity window expires, from the set's last
 * activity (`lastActivityAt`, bumped by the bridge on every SDK signal, and
 * initialized to `startedAt`). Falls back to `setStartedAt` when the set is no
 * longer the live one. Never longer than `idleMs` — an anchor in the future
 * would otherwise extend the window past what the caller asked for.
 */
function remainingIdleMs(
  state: ServerState,
  setId: string,
  setStartedAt: string,
  idleMs: number,
  slotId: string,
): number {
  const live = getSlot(state, slotId).live.snapshotSet();
  const anchor =
    live?.setId === setId
      ? (live.lastActivityAt ?? Date.parse(live.startedAt))
      : Date.parse(setStartedAt);
  if (!Number.isFinite(anchor)) return idleMs;
  return Math.min(idleMs, Math.max(MIN_WATCHDOG_DELAY_MS, anchor + idleMs - Date.now()));
}

/**
 * Reset the watchdog deadline for `setId`. Called by the bridge after
 * every rep_finalized boundary so an active lifter never trips the
 * idle alarm. No-op when the set didn't register an inactivity timeout.
 */
export function resetIdleWatchdog(state: ServerState, setId: string, watch?: WatchConfig): void {
  if (watch === undefined || watch.inactivityTimeoutMs === undefined) return;
  const idleMs = watch.inactivityTimeoutMs;
  // Re-arm with the same onFire — read-time snapshot still works because
  // the closure captures setId, not stale rep data. The watchdog is
  // registered per-set and setIds are unique across slots (LiveState mints
  // them) so the bridge can re-arm without threading a slot id;
  // fireIdleTimeout discovers the right slot from the setId.
  state.setWatchdog.reset(setId, idleMs, () => {
    fireIdleTimeout(state, setId, '', idleMs, slotForSetId(state, setId));
  });
}

/**
 * Reverse-lookup which slot owns the given `setId` by scanning live state
 * for a match. Each slot's `LiveState` mints UUIDs, so collisions are
 * astronomically unlikely; if the set is no longer active anywhere
 * (already finalized through some other path) we return `PRIMARY_SLOT`
 * defensively — the watchdog callback will then no-op once it finds
 * `live.snapshotSet()?.setId !== setId`.
 */
function slotForSetId(state: ServerState, setId: string): string {
  for (const slot of state.slots.values()) {
    if (slot.live.snapshotSet()?.setId === setId) {
      return slot.slotId;
    }
  }
  return PRIMARY_SLOT;
}

/**
 * Build + publish the `idle_timeout` channel event for the active set,
 * then force-close as `partial` / `inactivity_timeout`. Reads the current
 * LiveState snapshot so the payload reflects whichever reps closed before
 * the timeout. The dedupe key prevents double-fire if a stray reset
 * somehow re-arms the timer after expiry — defensive.
 *
 * F14/F15 rewrite: inactivity is the only retained force-close path. The
 * user has truly abandoned the set; freeing the slot is a server-side
 * resource-management responsibility, not a coaching decision.
 */
function fireIdleTimeout(
  state: ServerState,
  setId: string,
  _setStartedAt: string,
  thresholdMs: number,
  slotId: string,
): void {
  const slot = getSlot(state, slotId);
  const set = slot.live.snapshotSet();
  if (set === undefined || set.setId !== setId) {
    // Set already ended through some other path between the timer queue
    // and this callback — silent drop.
    return;
  }
  const dedupeKey = `inactivity_timeout:${thresholdMs}`;
  if (!slot.live.tryFireTrigger(dedupeKey)) {
    return;
  }
  const device = slot.live.snapshotDevice();
  // Compute "last rep at" — the timestamp anchoring the idle interval.
  // Without per-rep timestamps surfaced through the bridge we anchor on
  // set.startedAt for the zero-rep case; otherwise the most recent rep's
  // concentric.endTime gives us the moment the rep closed.
  const lastRepAt = (() => {
    if (set.reps.length === 0) {
      return set.startedAt;
    }
    const lastRep = set.reps[set.reps.length - 1];
    const t = lastRep.concentric.endTime;
    if (typeof t === 'number' && Number.isFinite(t) && t > 0) {
      return new Date(t).toISOString();
    }
    return set.startedAt;
  })();
  const payload = buildIdleTimeoutPayload(set, device, thresholdMs, thresholdMs, lastRepAt);
  state.channels.forSlot(slotId).publish(payload);
  void finalizeSet(state, slotId, {
    cause: 'tool',
    disengageMotor: true,
    releaseWhenStill: true,
    partialReason: 'inactivity_timeout',
  }).catch((err) => {
    log.warn('set-tools: inactivity-timeout finalize failed', err);
  });
}

async function fetchPreviousSetSummary(
  state: ServerState,
  sessionId: string,
  newSetId: string,
): Promise<ReturnType<typeof summarizePreviousSet> | null> {
  try {
    const sets = await state.store.getSetsForSession(sessionId);
    if (sets.length === 0) {
      return null;
    }
    // `getSetsForSession` returns oldest-first per the SessionStore contract;
    // walk from the end to find the most recent set that isn't the new
    // not-yet-persisted one (defensive — putSet hasn't run yet at this point,
    // but a re-run with the same id should still pick the prior set).
    for (let i = sets.length - 1; i >= 0; i--) {
      const candidate = sets[i];
      if (candidate.id !== newSetId) {
        return summarizePreviousSet(candidate);
      }
    }
    return null;
  } catch (err) {
    log.warn('set.start: failed to load previous-set summary, omitting from channel event', err);
    return null;
  }
}

interface SetEndResult extends StoredRepCounts {
  ok: true;
  reps: number;
  server_reps: number;
  closed_by: SetClosedBy;
  motor_stop?: SetEndRelease;
  motor_stop_note?: string;
}

async function endSetTool(
  state: ServerState,
  slotIdInput: string | undefined,
): Promise<SetEndResult> {
  const slotId = slotIdInput ?? PRIMARY_SLOT;
  if (getSlot(state, slotId).live.set === undefined) {
    throw new ToolError('NO_ACTIVE_SET', 'No set is active. Call set.start first.');
  }
  // The explicit-tool path disengages the motor once the cable is still
  // (VW-1001) and emits a `set_ended` event with no `partialReason`. Step 4 of
  // P0 dual-Voltras threads the slot id all the way through `finalizeSet` so
  // bilateral flows close the right slot's set instead of always primary.
  let motorStop: SetEndRelease | undefined;
  const stored = await finalizeSet(state, slotId, {
    cause: 'tool',
    disengageMotor: true,
    releaseWhenStill: true,
    onMotorStop: (outcome) => {
      motorStop = outcome;
    },
  });
  if (stored === undefined) {
    throw new ToolError('NO_ACTIVE_SET', 'No set is active.');
  }
  return {
    ok: true,
    reps: countedReps(stored),
    server_reps: stored.reps.length,
    ...storedRepCounts(stored),
    ...(await barCountField(state, stored)),
    ...(await barLoadField(state.store, stored)),
    closed_by: closedByFor('tool', stored.partialReason),
    ...(await motorStopReport(state, slotId, motorStop)),
  };
}

const MOTOR_STOP_NOTES: Partial<Record<SetStopOutcome, string>> = {
  unconfirmed:
    'The set is saved, but the device did not confirm the motor released. Check the ' +
    'cable before the lifter lets go; device.unload retries the release.',
  failed:
    'The set is saved, but the stop could not be sent to the device, so the motor may ' +
    'still be engaged. Call device.unload before the lifter lets go.',
};

const ENGAGED_WITHOUT_RECORDING_NOTE =
  'The set is saved, but the device reports the motor engaged and this connection is not ' +
  "recording it, so set.end sent no release. Call device.unload or use the unit's own " +
  'controls to release it.';

/**
 * `set.end`'s account of the between-sets stop; silent only when the stop was
 * confirmed, or when nothing was sent and the cable reads unloaded.
 */
export async function motorStopReport(
  state: ServerState,
  slotId: string,
  outcome: SetEndRelease | undefined,
): Promise<{
  motor_stop?: SetEndRelease;
  motor_stop_note?: string;
}> {
  if (outcome === undefined) return {};
  const slot = getSlot(state, slotId);
  if (outcome === 'pending_until_still') {
    const stalled = await isStreamStalledAfterSave(slot);
    const release = describeMotorRelease(state, slot, Date.now(), stalled);
    return { motor_stop: outcome, motor_stop_note: String(release?.note ?? '') };
  }
  const note = isReleaseHeld(slot)
    ? `The set is saved. ${RELEASE_PENDING_NOTE}`
    : (MOTOR_STOP_NOTES[outcome] ?? heldLoadNote(slot, outcome));
  return note === undefined ? {} : { motor_stop: outcome, motor_stop_note: note };
}

/**
 * VW-1012: after a mid-set reconnect the SDK reads idle, so its stop sends
 * nothing while the unit may still hold the load. VW-1026: the same goes for a
 * set auto-armed on a unit that was already loaded. Report that rather than
 * release it here: an unexpected drop under a moving lifter is the hazard
 * VW-1001 guards against.
 */
function heldLoadNote(
  slot: ReturnType<typeof getSlot>,
  outcome: SetStopOutcome,
): string | undefined {
  if (outcome !== 'not_recording') return undefined;
  const load = readSlotLoadState(slot);
  if (load === 'unknown')
    return `The set is saved, but set.end sent no release. ${loadUnknownNote(slot)}`;
  return load === 'loaded' ? ENGAGED_WITHOUT_RECORDING_NOTE : undefined;
}

/** Why a set is stored as incomplete. The last two are the phone app's (VW-1301). */
export type IncompleteReason =
  | 'inactivity_timeout'
  | 'guided_load_exited'
  | 'session_end'
  | 'app_left'
  | 'unit_set_aside';

/**
 * Shared finalize sequence used by the explicit `set.end` tool, the bridge's
 * autonomous device-signal handler, the inactivity-watchdog force-close,
 * AND the `device.exit_guided_load` reap path. Returns the persisted set on
 * success, or `undefined` when no set was active (autonomous callers treat
 * this as a silent drop; the tool caller turns it into NO_ACTIVE_SET).
 *
 * F14/F15 rewrite: there is no longer a watch-trigger force-close path.
 * Watch triggers publish advisory channel events only; the canonical set
 * close comes from the device's own disengage signal or the user's
 * explicit `set.end` tool call. The only remaining force-close paths are
 * inactivity (the user walked away), disconnect, session_end cascade, and
 * the guided-load reap.
 *
 * `disengageMotor` should be `true` for the tool / inactivity paths (we
 * explicitly stop recording so the cable goes free for rest) and `false`
 * for the device-signal path — the device has already de-engaged on its
 * own, and an extra `Workout.STOP` would be a no-op at best and a
 * connection-state churn at worst.
 *
 * `cause` is `'tool'` for tool / auto-create reap / inactivity paths and
 * `'device_signal'` for the autonomous device-signal close. In the unified
 * payload (`event_type='set_ended'`) it flows through to `meta.closed_by`.
 *
 * `partialReason` flags the row as partial. `'device_signal'` is no longer
 * a partial reason — a device-driven close is the canonical natural close.
 * The tool path with no partialReason is a graceful close.
 */
export async function finalizeSet(
  state: ServerState,
  slotId: string,
  opts: {
    cause: SetEndedCause;
    disengageMotor: boolean;
    /**
     * Hold the disengage until live frames show the cable still (VW-1001), so a
     * bookkeeping close never drops the load mid-rep. The record and
     * `set_ended` are not delayed. Emergency paths leave this off.
     */
    releaseWhenStill?: boolean;
    partialReason?: IncompleteReason;
    /** Told how the `disengageMotor` stop went; not called when no stop was sent. */
    onMotorStop?: (outcome: SetEndRelease) => void;
  },
): Promise<StoredSet | undefined> {
  const slot = getSlot(state, slotId);
  if (slot.live.set === undefined) {
    return undefined;
  }
  const setId = slot.live.set.setId;
  // Cancel the idle watchdog as the very first step. Any termination
  // path (tool, device-signal, auto-stop, disconnect cascade) routes
  // through here, so this guarantees a stale timer never publishes
  // after the set has been considered finalized.
  state.setWatchdog.cancel(setId);
  // `live.endSet` is called without a `reason`: the explicit-tool path is a
  // graceful close, the device-signal path applies its
  // `partial=true / partialReason='device_signal'` stamp directly on the
  // finalized snapshot below, and the auto-stop path also stamps below
  // (so the partial-reason override lives in exactly one place).
  // Harvest the device-asserted summary BEFORE `endSet` — once `endSet`
  // discards the active set, the captured `latestSummary` goes with it.
  // Symmetric across both finalize paths (tool-driven `set_ended` and
  // bridge-driven `set_ended_by_device`): if an `onSummary` arrived during
  // the set's lifetime, the resulting payload carries the `device_summary`
  // block; if it never arrived (mid-set disconnect, abrupt close), the
  // block is omitted.
  const deviceSummary = slot.live.consumeLatestSummary();
  const deviceSetSummary = slot.live.consumeLatestSetSummary();
  // F14 (VMCP-01.28): inactivity-timeout force-close fires while a rep is
  // potentially in-progress; the trailing rep in the analytics-set may be
  // concentric-only with no eccentric phase (`addSampleToSet` opens a new
  // rep on the eccentric→concentric edge). Persisting it inflates the
  // rep count and pollutes vbt_summary.last_rep_v. Drop before persistence
  // only for the inactivity-timeout path. Device-signal close, graceful
  // tool close, and the guided-load reap all leave the trailing rep alone
  // — those are intentional close moments where the analytics output is
  // already the right shape.
  const dropTrailingInProgress = opts.partialReason === 'inactivity_timeout';
  // The bridge checks reps 1 to N-1 for a setting change; the last rep is checked here.
  const lastRep = slot.live.set.reps.at(-1);
  if (lastRep !== undefined) {
    markSettingChange(state, slot.live, setId, lastRep.repNumber, slot.live.snapshotDevice());
  }
  const finalized = slot.live.endSet(undefined, { dropTrailingInProgress });
  if (finalized === undefined) {
    return undefined;
  }

  let deferredRelease: Promise<SetEndRelease> | undefined;
  if (opts.disengageMotor && opts.releaseWhenStill === true) {
    deferredRelease = requestReleaseWhenStill(state, slot, finalized);
  } else if (opts.disengageMotor) {
    // Disengage the device motor between sets (Workout.STOP) so the cable
    // goes free while the user rests. SDK keeps the workout-mode session
    // open so a subsequent set.start can re-engage without re-arming. The
    // tool path and auto-stop path both run this; the device-signal path
    // skips it because the device already de-engaged on its own.
    const outcome = await stopSlotMotorForRest(state, slot);
    opts.onMotorStop?.(outcome);
  }

  // Use the snapshot captured at `set.start`; fall back to the current
  // snapshot if it was somehow missing (defensive — should not happen).
  //
  // F4 (VMCP-01.19) + VMCP-02.57: the guided-load auto-create path
  // snapshots at `armed` time, before the device's settings_update has
  // propagated the target weight, so the start snapshot holds a stale
  // pre-target `weightLbs`. Re-snapshot live for EVERY guided-load-
  // originated set — the natural device-signal close, not just the
  // `guided_load_exited` reap — so the persisted header reflects the
  // weight the reps were actually performed at (bench 2026-07-05: header
  // read 30 for a set done entirely at 50). Symmetric with how trigger
  // DSL / device-signal paths fall back when no start-snapshot exists.
  const startSnapshot = state.setStartDeviceSnapshots.get(setId);
  const isGuidedLoadSet =
    finalized.autoCreatedBy === 'guided_load' || opts.partialReason === 'guided_load_exited';
  const device = isGuidedLoadSet
    ? slot.live.snapshotDevice()
    : (startSnapshot ?? slot.live.snapshotDevice());
  state.setStartDeviceSnapshots.delete(setId);

  // Stamp partial only when an explicit reason was supplied. F14/F15
  // rewrite: device-signal close is no longer "partial" — it's the
  // canonical natural set close. The old logic stamped
  // `partialReason='device_signal'` on every onSetSummary close, which
  // mislabeled the intentional disengage as something went wrong.
  const finalizedWithCause: ActiveSet =
    opts.partialReason !== undefined
      ? { ...finalized, status: 'partial', partialReason: opts.partialReason }
      : finalized;
  // VMCP-02.29 PR5: route the persisted rep array through the configured rep
  // source. Default `'analytics'` returns the set unchanged (byte-identical
  // stored set + vbt_summary); `'firmware'` swaps in the firmware-anchored
  // enriched reps, which feeds toStoredSet -> stored.reps -> computeVbtSummary.
  const finalizedForStore = selectSetReps(finalizedWithCause, state.config?.repSource);
  // VMCP-02.66/02.65/02.69a: correct the rep array once, here, so the persisted
  // set and the `set_ended` payload (built from `stored` below) share the same
  // de-artifacted / idle-truncated / re-peaked reps. The 02.66 un-rack drop stays
  // dark behind VMCP_REP_UNRACK_DROP until the VW-16 bench parity run; the 02.65
  // truncation and the 02.69a peak recompute run by default.
  // Note this runs on the STORE path only — the live `rep_finalized` event
  // carries the raw analytics rep — so any correction here must preserve the
  // conventions the live payload already publishes (VMCP-05.14).
  const correctedForStore: ActiveSet = {
    ...finalizedForStore,
    reps: finalizeReps(finalizedForStore.reps, {
      dropUnrackArtifact: state.config?.repUnrackDrop === 'on',
      truncateFinalEccentric: state.config?.repEccentricTruncate !== 'off',
    }),
  };
  // VMCP-04.08: stamp device / side / slot identity onto the persisted row.
  // This is the single choke point every close path funnels through, so
  // recording it here covers the tool close, the device-signal close, the
  // inactivity force-close and the guided-load reap alike.
  //
  // `side` is resolved HERE, at write time, through the same
  // `state.slotBindings` lookup every other consumer uses — not re-derived on
  // read. Both the binding and the slot assignment are mutable after the fact
  // (`slot.bind`, `slot.swap`), so a read-time derivation would retroactively
  // change what a historical row means. Unresolvable ⇒ absent, never a
  // default; see `resolvePersistedSide`.
  const identified = toStoredSet(correctedForStore, device, {
    slotId,
    deviceId: slot.client.connectedDeviceId,
    side: resolvePersistedSide(state, slot.client.connectedDeviceId),
    capture: buildSetCapture(state, slotId, correctedForStore, device, deviceSetSummary),
  });
  // Record this close so the NEXT set on this slot can measure its achieved
  // rest. In-memory on purpose: after a restart the previous close time is
  // genuinely unknown, and an absent rest beats one computed across a gap of
  // unknown length.
  // Set before the save, so a set that stays unsaved (VW-1306) does not hide its rest.
  state.lastSetEndedAtMs.set(slotId, Date.parse(identified.endedAt));
  const { stored, match, bar } = await storeClosedSet(state, slot, identified);
  // Push a lifecycle event so a channel-enabled host wakes the model on set
  // close. The payload carries the full rep array plus a pre-computed VBT
  // summary (first/last rep velocity + velocity-loss %), so PT Claude can
  // skip the set.get + metrics.compute vbt.set retrieval calls that almost
  // every set close currently triggers. Slot-scoped publisher so meta
  // carries `slot: slotId` for bilateral consumers.
  const loadDrift = await resolveLoadDriftForClose(state, stored);
  const setEnded = buildSetEndedPayload(
    stored,
    opts.cause,
    deviceSummary,
    deviceSetSummary,
    finalized.firmwareTotalRepCount,
    loadDrift,
  );
  const payload = bar === undefined ? setEnded : withBarCount(setEnded, bar);
  const slotChannels = state.channels.forSlot(slotId);
  publishTerminalRepFinalized(finalizedForStore, device, slotChannels, dropTrailingInProgress);
  slotChannels.publish(payload);
  // VW-57: the terminal rep (rep N) never fires a phase-transition
  // `rep_finalized`, so event-bridge's `onFrame` SSE tap only ever streams reps
  // 1..N-1 (it emits rep k when rep k+1 *begins*; rep N has no successor). Echo
  // the final rep onto the SSE stream here — the ONE choke point both close
  // paths (tool `set.end` and device `onSetSummary`) funnel through — so the
  // dashboard live tiles get rep N's rom/vCon/peakVelocity/peakForce without
  // waiting for the next 2000 ms snapshot poll. Emitted BEFORE the `set ended`
  // signal below so the wire order is `rep(N)` -> `set(ended)`. Reuses the exact
  // WA derivations event-bridge uses for reps 1..N-1 (fitness units only — m/s,
  // m, lbs — no protocol bytes). No double-emit: the `onFrame` tap tops out at
  // rep N-1, so rep N is streamed exactly once, here.
  const terminalRep = correctedForStore.reps[correctedForStore.reps.length - 1];
  if (terminalRep !== undefined) {
    const peakConcentricForce = correctedForStore.reps.reduce(
      (max, rep) => Math.max(max, rep.concentric.peakForce),
      0,
    );
    state.liveSignals?.emit({
      type: 'rep',
      data: {
        slot: slotId,
        repIndex: correctedForStore.reps.length,
        vCon: roundMps(getPhaseMeanVelocity(terminalRep.concentric)),
        // The bridge now feeds `WorkoutSample.position` in metres (WA 2.0.0)
        // and `.velocity` in m/s (VW-160), so ROM and velocity arrive in
        // fitness units already and these calls only round.
        rom: getRepRangeOfMotion(terminalRep),
        peakVelocity: roundMps(terminalRep.concentric.peakVelocity),
        peakForceSoFar: peakConcentricForce,
      },
    });
  }
  // VMCP-01.59: echo the set-end onto the dashboard SSE stream so the client
  // clears its live tempo bar back to the non-live (per-rep-summary) mode.
  state.liveSignals?.emit({
    type: 'set',
    data: { slot: slotId, kind: 'ended', setId: stored.id, sessionId: stored.sessionId },
  });
  // VMCP-02.68: advisory flag when the force-implied weight disagrees with the
  // logged header weight (stale/mis-recorded header). VMCP-02.67: reconcile the
  // per-side rep count against the paired bilateral set. Both are advisory
  // channel events only — they never mutate the persisted set.
  publishWeightImpliedMismatch(stored, slotId, slotChannels);
  // VW-1102: on a bar the units' own counts are compared, as an instrument note.
  if (bar !== undefined) {
    if (bar.unitsDisagree) {
      slotChannels.publish(buildBarUnitsDisagreePayload(bar, stored.sessionId, slotId));
    }
  } else if (match?.divergent === true) {
    slotChannels.publish(buildBilateralDivergencePayload(match));
  }
  // VMCP-02.08 / VMCP-02.54: optionally kick off the passive rest_status
  // emission cycle. Starts AFTER the set_ended publish so a channel-consumer
  // receives both the set_ended and the initial (t=0) rest_status in
  // deterministic order. Gated on two conditions:
  //   - `config.restTimer === 'on'` — opt-in (default off). The automatic
  //     rest stream is noise for callers that don't consume it.
  //   - `partialReason !== 'session_end'` — a session.end cascade tears down
  //     the owning session (VMCP-02.50/#95 routes its open-set close through
  //     finalizeSet), so arming a rest timer here would emit rest_status
  //     pushes for a session that no longer exists (VMCP-02.54).
  // The disconnect handler still cancels its slot's rest timer explicitly, so
  // a force-close-during-disconnect never leaves a live timer.
  if (state.config?.restTimer === 'on' && opts.partialReason !== 'session_end') {
    state.restTimers.start(slotId, stored.id, slotChannels);
  }
  await saveHeldSets(state);
  if (deferredRelease !== undefined) opts.onMotorStop?.(await deferredRelease);
  return stored;
}

interface ClosedSet {
  stored: StoredSet;
  match: BilateralMatch | undefined;
  bar: BarCount | undefined;
}

/**
 * Write a closed set's row and derive from it. Until the row is written the set is held in
 * `state.unsavedSets`, and a later try runs the same steps (VW-1306).
 */
async function storeClosedSet(
  state: ServerState,
  slot: SlotState,
  closed: StoredSet,
): Promise<ClosedSet> {
  let grouped: Pick<ClosedSet, 'stored' | 'match'> | undefined;
  let result: ClosedSet | undefined;
  const held: UnsavedSet = {
    setId: closed.id,
    sessionId: closed.sessionId,
    slotId: slot.slotId,
    save: async () => {
      // The reads below treat a refused store as "nothing stated", so find a refusal out first.
      await assertStoreFree(state, closed.sessionId);
      // Once only: the reconciler forgets a partner as soon as it has paired it.
      grouped ??= await groupAtClose(state, slot.slotId, closed);
      const { match } = grouped;
      const groupId = held.bilateralGroupId;
      const stored: StoredSet =
        groupId === undefined
          ? grouped.stored
          : { ...grouped.stored, bilateralGroupId: groupId, groupSource: 'live' };
      await state.store.putSet(stored);
      markSaved(state, stored.id);
      result = { stored, match, bar: await deriveFromClose(state, slot.live, stored, match) };
    },
  };
  await saveClosedSet(state, held);
  return result!;
}

async function assertStoreFree(state: ServerState, sessionId: string): Promise<void> {
  try {
    await state.store.getSession?.(sessionId);
  } catch (err) {
    if (isStoreBusy(err)) throw err;
  }
}

async function groupAtClose(
  state: ServerState,
  slotId: string,
  closed: StoredSet,
): Promise<Pick<ClosedSet, 'stored' | 'match'>> {
  // Schema v7 grouping: reconcile BEFORE the first write so this side's row
  // carries its `bilateralGroupId` from the outset. The partner's row was
  // written during its own close, so it takes a column patch.
  // VW-1054: a one-unit lift has no second side, so its close never pairs or diverges.
  // VW-1055: nor does a set whose one working limb was stated.
  const oneUnit =
    closed.limb !== undefined || (await statedUnitsFor(state, closed.exerciseId))?.units === 1;
  const unGrouped = await withRigAtClose(state, await withCouplingAtClose(state, closed, oneUnit));
  const match = oneUnit
    ? undefined
    : state.bilateralReconciler?.record(toBilateralClose(slotId, unGrouped));
  const stored: StoredSet =
    match !== undefined
      ? { ...unGrouped, bilateralGroupId: match.groupId, groupSource: 'live' }
      : unGrouped;
  return { stored, match };
}

/** What follows from a row that is written. Nothing here can fail the close. */
async function deriveFromClose(
  state: ServerState,
  live: LiveState,
  stored: StoredSet,
  match: BilateralMatch | undefined,
): Promise<BarCount | undefined> {
  if (match !== undefined) {
    await stampPartnerGroup(state, match.b.setId, match.groupId);
  }
  const bar = await barCountAtClose(state, stored, match);
  annotateLiveCompletedSets(state, live, stored, match, bar);
  // INFER THE SETUP FIRST (VW-204), so the harvest inside `recalcBaselineForSet`
  // stamps this set's anchor with the setup it was performed at rather than
  // leaving it unkeyed until someone runs a reharvest.
  await inferSetupForSet(state, stored);
  await recalcBaselineForSet(state, stored);
  return bar;
}

/**
 * VMCP-01.40: publish the terminal rep (rep N) on the per-rep channel.
 *
 * The bridge's `onFrame` tap emits rep k when rep k+1 BEGINS, so it tops out at
 * rep N-1 and a single-rep set gets nothing at all (its `>= 2` guard). This is
 * the one choke point both close paths — tool `set.end` and device
 * `onSetSummary` — funnel through, so rep N is published here exactly once. The
 * two ranges are disjoint by construction, not by a de-dup lookup.
 *
 * The exception is the inactivity-timeout force-close, which has already
 * dropped its trailing in-progress rep: the rep left at the end of that array
 * is one the bridge published when the dropped rep began, so publishing again
 * would be the only double-emit this path can produce.
 *
 * Rep N carries the RAW analytics rep, matching reps 1..N-1 on this same
 * channel. The persisted set and `set_ended` carry the corrected array
 * (`finalizeReps`), so rep N can differ between the two streams — a
 * pre-existing asymmetry this keeps on the channel's side rather than
 * introducing a third shape.
 */
function publishTerminalRepFinalized(
  set: ActiveSet,
  device: DeviceSnapshot,
  channels: ChannelPublisher,
  droppedTrailingInProgress: boolean,
): void {
  if (droppedTrailingInProgress) {
    return;
  }
  const index = set.reps.length - 1;
  const terminalRep = set.reps[index];
  if (terminalRep === undefined) {
    return;
  }
  // The builder's last parameter counts the in-progress rep its caller is about
  // to exclude; at set close there is none, so N reps means N + 1 here.
  channels.publish(buildRepFinalizedPayload(terminalRep, index, set, device, set.reps.length + 1));
}

/**
 * VMCP-02.68: publish a `weight_implied_mismatch` event when the set's
 * force-implied weight disagrees with the stored header weight past the
 * configured ratio. No-op when the set has no positive force telemetry, ran in
 * an effort-driven mode (Isokinetic, Isometric), or the disagreement is within
 * tolerance (`evaluateWeightImplied` returns null / an
 * unflagged result).
 */
function publishWeightImpliedMismatch(
  stored: StoredSet,
  slotId: string,
  channels: ChannelPublisher,
): void {
  // No header weight, nothing to disagree with: the whole check compares the
  // force-implied load against a logged one.
  if (stored.weightLbs === undefined) {
    return;
  }
  const result = evaluateWeightImplied(stored.weightLbs, stored.reps, stored.trainingMode);
  if (result === null || !result.flagged) {
    return;
  }
  channels.publish(buildWeightImpliedMismatchPayload(stored, result, slotId));
}

/**
 * VMCP-02.67: project a finalized row onto the reconciler's pairing input. The
 * reconciler pairs on opposite `slotId` + start proximity; `slot` never reaches
 * the durable grouping semantics, only this in-memory match decision.
 */
function toBilateralClose(slotId: string, stored: StoredSet): BilateralSetClose {
  return {
    slotId,
    setId: stored.id,
    sessionId: stored.sessionId,
    startedAtMs: Date.parse(stored.startedAt),
    endedAtMs: Date.parse(stored.endedAt),
    ...(stored.exerciseId !== undefined ? { exerciseId: stored.exerciseId } : {}),
    ...(stored.lifter !== undefined ? { lifter: stored.lifter } : {}),
    repCount: stored.reps.length,
    ...(stored.weightLbs !== undefined ? { weightLbs: stored.weightLbs } : {}),
  };
}

/**
 * Stamp the shared group id onto the partner side, whose row was already
 * persisted during its own close. A column patch, so a rep write or a relabel
 * that reached the partner row first survives the stamp (VW-583).
 *
 * Never rethrows: persisting the user's work is the store's primary job, and a
 * failed back-stamp must not fail the close that is happening now. A missing
 * group id is recoverable; a lost set is not.
 */
async function stampPartnerGroup(
  state: ServerState,
  partnerSetId: string,
  groupId: string,
): Promise<void> {
  const heldPartner = state.unsavedSets?.get(partnerSetId);
  if (heldPartner !== undefined) {
    heldPartner.bilateralGroupId = groupId;
    return;
  }
  try {
    const partner = await state.store.patchSetBilateralGroup(partnerSetId, groupId, 'live');
    if (partner === undefined) {
      log.warn(`bilateral grouping: partner set ${partnerSetId} not found, group left one-sided`);
    }
  } catch (err) {
    log.warn(`bilateral grouping: failed to stamp partner set ${partnerSetId}`, err);
  }
}

/**
 * The bar's one count when this close completes a rigid pair (VW-1102). Read from both
 * stored rows, after the release was already requested. Never throws: a failed read only
 * leaves the count out, and the close goes on.
 */
async function barCountAtClose(
  state: ServerState,
  stored: StoredSet,
  match: BilateralMatch | undefined,
): Promise<BarCount | undefined> {
  if (match === undefined) return undefined;
  try {
    const partner = await state.store.getSet(match.b.setId);
    if (partner === undefined || !isRigidPair(stored, partner)) return undefined;
    return barCountOfStoredPair(stored, partner);
  } catch (err) {
    log.warn(`bar count: could not read the other unit's set ${match.b.setId}`, err);
    return undefined;
  }
}

/**
 * Mirror the side and the pairing onto the live completed-set rings the
 * dashboard snapshot reads (VW-956), so the Live page ranks a bilateral pair as
 * one effort the way the stored rows already do. The partner's record sits on
 * the other slot's ring.
 */
function annotateLiveCompletedSets(
  state: ServerState,
  live: LiveState,
  stored: StoredSet,
  match: BilateralMatch | undefined,
  bar: BarCount | undefined,
): void {
  const side = bodySideOf(stored);
  const barCount = bar !== undefined ? { barCount: bar } : {};
  live.annotateCompletedSet(stored.id, {
    ...(side !== undefined ? { side } : {}),
    ...(match !== undefined ? { bilateralGroupId: match.groupId } : {}),
    ...barCount,
  });
  if (match === undefined) return;
  state.slots
    .get(match.b.slotId)
    ?.live.annotateCompletedSet(match.b.setId, { bilateralGroupId: match.groupId, ...barCount });
}

/**
 * Harvest a failure anchor from the set if it stalled (VW-174), then refresh
 * the `exercise_baselines` state row the set just contributed to (VW-116).
 * Hooked here, at `finalizeSet`, because it is the single choke
 * point every close path funnels through — the tool close, the device-signal
 * close, the inactivity force-close and the guided-load reap alike.
 *
 * Recalculates exactly ONE key: the set's own side when a side was resolved,
 * and the side-agnostic key otherwise. Never both — a per-side baseline and a
 * pooled one are different measurement streams, and collecting the pooled view
 * as a third stream alongside the two per-side ones is precisely what
 * `BaselineKey`'s contract warns against (merged variance is within-side PLUS
 * between-side, so asymmetry inflates it).
 *
 * BEST EFFORT. Baseline state is derived and fully re-derivable from the reps
 * that were just persisted (`baselines.recalc` re-runs it on demand), so a
 * failure here must never fail a set close — the durable record is already
 * written by the time this runs.
 */
async function recalcBaselineForSet(state: ServerState, stored: StoredSet): Promise<void> {
  if (stored.exerciseId === undefined || stored.userId === undefined) return;
  // VW-169: a guest's set derives nothing. Not "derives its own baseline" —
  // there is no per-lifter baseline, key or confidence state, and inventing
  // one from the handful of sets someone does while working in would be a
  // confident number built on nothing. The owner's baseline is untouched
  // because the harvest never runs and the recalc never fires.
  if (stored.lifter !== undefined) return;
  try {
    // HARVEST FIRST, then recalc, so the derivation sees this set's anchor in
    // the same close rather than one set late. Retrospective labelling only —
    // nothing here asks for a set to be taken to failure (B59 / VW-174).
    await state.store.harvestFailureAnchor(stored);
    await state.store.recalcBaseline({
      userId: stored.userId,
      exerciseId: stored.exerciseId,
      ...bodySideField(stored),
    });
  } catch (err) {
    log.warn(`baseline harvest/recalc failed for exercise ${stored.exerciseId}`, err);
  }
}

/**
 * VW-300: whether this just-closed WORKING set, performed at the exercise's
 * programmed absolute load, still sits at the %1RM it was prescribed as. See
 * `analytics/load-drift.ts` for the check itself.
 *
 * `null` — nothing to flag, not an error — when the set carries no exercise,
 * isn't a working set, nothing is prescribed for this exercise in the
 * attached plan, the set's own load doesn't match the planned setting for one
 * unit or that setting is not known (VW-1176), or the lifter's profile can't
 * anchor an e1RM yet.
 */
async function resolveLoadDriftForClose(
  state: ServerState,
  stored: StoredSet,
): Promise<LoadDriftFlag | null> {
  if (stored.exerciseId === undefined || setPurposeOf(stored) !== 'working') return null;
  const planned = await resolvePlannedExercise(state, stored.sessionId, stored.exerciseId);
  if (planned === undefined) return null;
  const drift = await driftSetFor(
    { units: state, history: state.store },
    planned,
    [stored],
    runningOnOtherSlots(state, stored),
  );
  if (drift === undefined) return null;
  return checkLoadDrift(state.store, { exerciseId: stored.exerciseId, ...drift });
}

/** This lift's sets still open on other slots: one unit of a pair closes before the other. */
function runningOnOtherSlots(state: ServerState, stored: StoredSet): SetSpan[] {
  return [...state.slots.values()].flatMap((slot) => {
    const open = slot.live.snapshotSet();
    if (open?.exerciseId !== stored.exerciseId || open?.status !== 'active') return [];
    return [{ sessionId: open.sessionId, startedAt: open.startedAt }];
  });
}

/**
 * Assign the just-closed set to a physical setup, or open a new one (VW-119).
 *
 * Runs AFTER the set is finalized, persisted and the motor released — nothing
 * here may delay or reorder either. The clustering pass is append-only, so
 * re-running it over the whole exercise is exactly "assign the newest set to
 * the nearest cluster or open a new one" and leaves every earlier assignment
 * untouched; one algorithm rather than two that have to be kept agreeing.
 *
 * BEST EFFORT, on the same reasoning as `recalcBaselineForSet`: a setup is
 * derived and fully re-derivable (`baselines.recalc { inferSetups: true }`),
 * the durable record is the set row, and a clustering failure must never
 * surface to `set.end`'s caller as a failed close.
 *
 * A guest's set is skipped for the same reason the baseline recalc skips it
 * (VW-169): the owner's setups are the owner's, and a guest's cable geometry
 * would open one that no owner set will ever join.
 */
async function inferSetupForSet(state: ServerState, stored: StoredSet): Promise<void> {
  if (stored.exerciseId === undefined || stored.userId === undefined) return;
  if (stored.lifter !== undefined) return;
  try {
    await inferExerciseSetups(state.store, {
      userId: stored.userId,
      exerciseId: stored.exerciseId,
    });
  } catch (err) {
    log.warn(`setup inference failed for exercise ${stored.exerciseId}`, err);
  }
}

type LiveMetrics = ActiveSet & { repCount: number; serverRepCount: number };

async function liveMetrics(
  state: ServerState,
  slotIdInput: string | undefined,
): Promise<{ active: false } | LiveMetrics> {
  const slotId = slotIdInput ?? PRIMARY_SLOT;
  const live = getSlot(state, slotId).live;
  const snapshot = live.snapshotSet();
  if (snapshot === undefined) {
    return Promise.resolve({ active: false });
  }
  // VMCP-02.29 PR5: project the live rep buffer onto the configured rep
  // source. Default `'analytics'` returns the snapshot unchanged.
  const projected = selectSetReps(snapshot, state.config?.repSource);
  return Promise.resolve({
    ...projected,
    // VW-1084: the unit's count heads the result; the server's stays beside it.
    repCount: live.liveRepCount() ?? projected.reps.length,
    serverRepCount: snapshot.reps.length,
  });
}

/**
 * Fetch a completed set's full payload (set metadata + every persisted rep
 * with per-phase telemetry). Throws `SET_NOT_FOUND` when no row matches; the
 * `errorResult` mapping in `wrapHandler` surfaces that as a structured tool
 * error to the MCP client.
 */
/**
 * Correct a stored set's lifter (VW-169) or limb (VW-1055) and put the owner's derived
 * state back in agreement with the corrected history.
 *
 * The relabel alone is not enough. A set harvested as the owner's already has
 * a `failure_anchors` row carrying the old label and side, and `selectAnchors` would keep
 * counting it where it was — so the anchor is re-harvested (an upsert on the same set +
 * filter version) to carry the new ones, and every baseline the set left or joined is
 * then re-derived.
 */
async function updateStoredSet(
  state: ServerState,
  input: z.infer<typeof SetUpdateInput>,
): Promise<{
  setId: string;
  lifter: string | null;
  limb: StoredLimb | null;
  exerciseId: string | null;
  notes: SetNote[];
  rir?: ReportedRir | null;
}> {
  const { lifter, limb, note, rir } = input;
  if ([lifter, limb, note, rir].every((field) => field === undefined)) {
    throw new ToolError(
      'INVALID_INPUT',
      'Pass lifter, limb, note or rir: there is nothing to change.',
    );
  }
  if (rir != null) assertSetNotOpen(state, input.setId);
  const before = await state.store.getSet(input.setId);
  if (before === undefined) {
    throw new ToolError('SET_NOT_FOUND', `No set found with id ${JSON.stringify(input.setId)}.`);
  }
  if (input.limb !== undefined && input.limb !== null) assertLimbCorrectable(before);
  if (rir != null) assertRirReportable(before);
  let updated: StoredSet | undefined = before;
  if (input.limb !== undefined) updated = await state.store.patchSetLimb(before.id, input.limb);
  if (input.lifter !== undefined)
    updated = await state.store.patchSetLifter(before.id, input.lifter);
  if (updated === undefined) {
    throw new ToolError('SET_NOT_FOUND', `No set found with id ${JSON.stringify(input.setId)}.`);
  }
  if (input.note !== undefined) await addSetNote(state.store, updated, input.note);
  if (input.lifter !== undefined || input.limb !== undefined) {
    await resyncOwnerBaseline(state, updated, baselineSideOf(before));
  }
  if (rir !== undefined) await state.store.putReportedRir(updated, rir);
  return {
    setId: updated.id,
    lifter: updated.lifter ?? null,
    limb: updated.limb ?? null,
    exerciseId: updated.exerciseId ?? null,
    notes: await notesForSets(state.store, [updated]),
    ...(rir !== undefined ? { rir } : {}),
  };
}

/**
 * Re-derive the OWNER's baseline for a corrected set's exercise, on the side it now
 * reads as and, when a limb correction moved it, the side it left.
 *
 * Runs whichever direction the set moved, because both change what the owner's
 * key contains: a set leaving takes its evidence with it, and a set arriving
 * brings evidence the baseline never saw. Best-effort for the same reason
 * `recalcBaselineForSet` is — the durable record is the set row, and every
 * derived value here is re-derivable via `baselines.recalc`.
 */
async function resyncOwnerBaseline(
  state: ServerState,
  updated: StoredSet,
  sideBefore: StoredSide | undefined,
): Promise<void> {
  const { exerciseId, userId } = updated;
  if (exerciseId === undefined || userId === undefined) return;
  const sideNow = baselineSideOf(updated);
  const sides = sideBefore === sideNow ? [sideNow] : [sideBefore, sideNow];
  try {
    await state.store.harvestFailureAnchor(updated);
    for (const side of sides) {
      await state.store.recalcBaseline({
        userId,
        exerciseId,
        ...(side !== undefined ? { side } : {}),
      });
    }
  } catch (err) {
    log.warn(`baseline resync failed after correcting set ${updated.id}`, err);
  }
}

/**
 * The stored row plus the read-time additions `set.get` enriches it with.
 * Nothing here is persisted, and nothing here rewrites a stored value.
 */
type ReadStoredSet = StoredSet & StoredRepCounts;

/**
 * VMCP-02.59: the two counts a persisted set carries — the derived rep array
 * and the device's own total — compared at READ time, so a reader can see that
 * they split without querying two places and doing the subtraction.
 *
 * Recomputed on every read rather than stamped at close: a stored verdict
 * would keep asserting a gap after either count was corrected. The counts the
 * device only ever reported on a frame (`device_set_summary`, `device_summary`)
 * are not persisted, so they are absent here and present on `set_ended`; an
 * absent count is omitted from the report, never filled in with a zero.
 */
async function getStoredSet(
  state: ServerState,
  setId: string,
  include: 'samples' | undefined,
): Promise<ReadStoredSet | (StoredSetSummary & StoredRepCounts)> {
  const stored = await state.store.getSet(setId);
  if (stored === undefined) {
    throw new ToolError('SET_NOT_FOUND', `No set found with id ${JSON.stringify(setId)}.`);
  }
  const counts = {
    ...storedRepCounts(stored),
    ...(await barCountFields(state, stored)),
    ...(await barLoadField(state.store, stored)),
    ...(await reportedRirField(state, stored.id)),
  };
  if (include === 'samples') return { ...stored, ...counts };
  return { ...summarizeStoredSet(stored), ...counts };
}

/** The reps in reserve the lifter reported on this set (VW-499). Absent with no report. */
async function reportedRirField(state: ServerState, setId: string): Promise<{ rir?: ReportedRir }> {
  const rir = await state.store.getReportedRir(setId);
  return rir === undefined ? {} : { rir };
}

/** VW-1102: for one unit of a rigid pair, the bar's one count with each unit's own count. */
async function barCountField(
  state: ServerState,
  stored: StoredSet,
): Promise<{ bar_count?: BarCountView }> {
  const pair = await barCountForSet(state.store, stored);
  return pair !== undefined ? { bar_count: barCountView(pair.bar) } : {};
}

/** The bar count, and every note kept on this set or, on a bar, on either unit's set. */
async function barCountFields(
  state: ServerState,
  stored: StoredSet,
): Promise<{ bar_count?: BarCountView; notes?: SetNote[] }> {
  const pair = await barCountForSet(state.store, stored);
  const notes = await notesForSets(state.store, pair?.rows ?? [stored]);
  return {
    ...(pair !== undefined ? { bar_count: barCountView(pair.bar) } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };
}

interface StoredRepCounts {
  /** The device's own count for the set, or `null` when it reported none — never 0, never ours. */
  device_reps: number | null;
  repCountDisagreement?: RepCountDisagreement;
  bar_count?: BarCountView;
  notes?: SetNote[];
  bar_load?: BarLoadView;
  rir?: ReportedRir;
}

/**
 * The device's count and the disagreement report for a persisted set, from the
 * stored fields alone. `device_reps` prefers the device's running total and
 * falls back to the length of its per-rep list; the report lists both.
 */
function storedRepCounts(stored: StoredSet): StoredRepCounts {
  const deviceRepList = countDeviceRepList(stored.firmwareRepsJson);
  const repCountDisagreement = deriveRepCountDisagreement({
    analytics_reps: stored.reps.length,
    device_total: stored.firmwareRepCount,
    device_rep_list: deviceRepList,
  });
  return {
    device_reps: stored.firmwareRepCount ?? deviceRepList ?? null,
    ...(repCountDisagreement !== undefined ? { repCountDisagreement } : {}),
  };
}

/**
 * Resolve the physical limb to persist on a set (VMCP-04.08), from the
 * `deviceId → physicalSide` binding as it stands at write time. Reuses
 * `state.slotBindings` — the one binding-resolution path in the server — rather
 * than introducing a second notion of sidedness.
 *
 * Returns `null` whenever the side is genuinely unknown: no connected device id
 * (mock adapter, close after the device dropped) or a device that has never
 * been bound to a side. Deliberately does NOT fall back to `'left'`, to the
 * slot id, or to anything else plausible — a null reads downstream as "we don't
 * know", which is recoverable, while a guessed side is indistinguishable from a
 * measured one.
 */
/** VW-1097: freeze how the units were joined, so a later card edit cannot change the past. */
async function withCouplingAtClose(
  state: ServerState,
  set: StoredSet,
  oneUnit: boolean,
): Promise<StoredSet> {
  const stated = oneUnit ? undefined : await statedCouplingFor(state, set.exerciseId);
  const coupling = couplingAtClose(stated, set.exerciseId, oneUnit);
  return coupling === undefined ? set : { ...set, coupling };
}

function resolvePersistedSide(state: ServerState, deviceId: string | null): PhysicalSide | null {
  if (deviceId === null) return null;
  return state.slotBindings.get(deviceId)?.physicalSide ?? null;
}

/**
 * `identity` stamps which Voltra performed the set (VMCP-04.08). `deviceId` is
 * the ground truth (`null` under the mock adapter or when the set is closed
 * after the device already dropped) and `side` is resolved from its binding;
 * `slotId` is always known at the call site but is recorded for diagnostics
 * only — it names a position at a moment in time, not a limb, and `slot.swap`
 * can reassign it. Never join on it.
 */
function toStoredSet(
  active: ActiveSet,
  device: DeviceSnapshot,
  identity: {
    slotId: string;
    deviceId: string | null;
    side: PhysicalSide | null;
    capture?: SetCapture;
  },
): StoredSet {
  const reps: StoredRep[] = active.reps.map((rep, index) => ({
    ...rep,
    id: randomUUID(),
    setId: active.setId,
    index,
    // VMCP-02.64: persist the per-rep derived VBT block so cross-session
    // trending reads the finalized values without recomputing from samples.
    derived: serializeRepForPayload(rep),
  }));
  return {
    id: active.setId,
    sessionId: active.sessionId,
    startedAt: active.startedAt,
    endedAt: active.endedAt ?? new Date().toISOString(),
    partial: active.status === 'partial',
    ...(active.partialReason !== undefined ? { partialReason: active.partialReason } : {}),
    // v6: absent, never sentinel. `'Unknown'` and `0` both read downstream as
    // measurements — a rendered "0 lb" could be a missing snapshot or a real
    // unloaded set, and nothing could tell them apart. Omitting the field makes
    // the gap detectable instead of plausible.
    ...(device.trainingMode !== undefined ? { trainingMode: device.trainingMode } : {}),
    ...(device.weightLbs !== undefined ? { weightLbs: device.weightLbs } : {}),
    ...setPurposeFields(setPurposeOf(active)),
    ...(active.purposeStated === true ? { purposeStated: true } : {}),
    // VW-180: how the set came to exist, and whether a `set.start` later
    // claimed it. Both change how the row's stated intent should be read.
    ...(active.autoCreatedBy !== undefined ? { autoCreatedBy: active.autoCreatedBy } : {}),
    ...(active.upgradedAt !== undefined ? { upgraded: true } : {}),
    slot: identity.slotId,
    ...(typeof identity.deviceId === 'string' ? { deviceId: identity.deviceId } : {}),
    ...(identity.side !== null ? { side: identity.side } : {}),
    ...(active.limb !== undefined ? { limb: active.limb } : {}),
    ...(identity.capture ?? {}),
    reps,
  };
}

/**
 * The v7 capture block: everything observable at close that used to be dropped.
 *
 * Spread onto the stored set rather than assembled inline so that "what we
 * capture" is one readable list rather than twenty conditionals buried in a
 * literal. Every field is omitted when unknown — none of these has a
 * meaningful default, and a plausible wrong value is worse than a gap because
 * it is undetectable downstream.
 */
function buildSetCapture(
  state: ServerState,
  slotId: string,
  active: ActiveSet,
  device: DeviceSnapshot,
  deviceSetSummary:
    | { totalPullMovingTimeMs: number; peakForceTenths?: number; peakPowerRaw?: number }
    | undefined,
): SetCapture {
  const settings = readSettingsContext(device);
  const settingsHash = hashSettingsContext(settings);
  const sampleRateHz = measureSampleRateHz(active.reps);
  // VMCP-01.72b: the exercise is stamped from the SET's own snapshot, taken
  // at set.start (see startSet / ActiveSet.exerciseId), not re-read from the
  // live session here. A session's exercise pointer can now move mid-session
  // via `session.set_exercise`; re-reading it at close would let that call
  // retroactively rewrite an already-in-flight set's attribution.
  const exerciseId = active.exerciseId;
  // VW-169: stamped from the SET's own snapshot for the same reason
  // `exerciseId` is — a `session.set_lifter` call mid-set must not
  // retroactively reattribute reps that have already happened.
  const lifter = active.lifter;

  // Achieved rest: the gap since this slot's previous close. Absent for the
  // first set of a run and across a restart.
  const previousEndMs = state.lastSetEndedAtMs.get(slotId);
  const startedAtMs = Date.parse(active.startedAt);
  const restBeforeSec =
    previousEndMs !== undefined && Number.isFinite(startedAtMs) && startedAtMs > previousEndMs
      ? Math.round(((startedAtMs - previousEndMs) / 1000) * 10) / 10
      : undefined;

  return {
    userId: LOCAL_USER_ID,
    // Mock-adapter rows are marked as such. Without this, any corpus fit
    // silently ingests synthetic sets alongside real hardware.
    source: state.config?.adapter === 'mock' ? 'mock' : 'local',
    positionUnits: CURRENT_POSITION_UNITS,
    velocityUnits: CURRENT_VELOCITY_UNITS,
    ...(exerciseId !== undefined ? { exerciseId } : {}),
    ...(lifter !== undefined ? { lifter } : {}),
    ...(restBeforeSec !== undefined ? { restBeforeSec } : {}),
    ...(device.batteryPercent !== undefined ? { batteryPct: device.batteryPercent } : {}),
    ...(sampleRateHz !== undefined ? { sampleRateHz } : {}),
    // VERBATIM, never max()'d against the derived array length. The device
    // counts reps; our side only enriches them. VW-1084: when the set closed
    // before the unit's set total arrived, its count is the highest rep number
    // it reported, so every reader of the device count sees it. Rows stored
    // before this change keep what they hold.
    ...optionalCount(deviceRepCount(active)),
    ...(active.firmwareReps !== undefined && active.firmwareReps.length > 0
      ? { firmwareRepsJson: JSON.stringify(active.firmwareReps) }
      : {}),
    // Firmware ground truth off the set-summary frame: the set's total pull
    // moving time (SDK 0.15.0 renamed it from a per-rep label the captures
    // refuted). See StoredSet.firmwareSummaryDurationMs.
    ...(deviceSetSummary !== undefined
      ? { firmwareSummaryDurationMs: deviceSetSummary.totalPullMovingTimeMs }
      : {}),
    // The device's own per-set peaks, for cross-checking the ones we derive
    // from telemetry. Force is converted tenths → lb; power is stored raw
    // because its unit is unverified — see StoredSet.firmwarePeakPower.
    ...(deviceSetSummary?.peakForceTenths !== undefined
      ? { firmwarePeakForceLbs: deviceSetSummary.peakForceTenths / 10 }
      : {}),
    ...(deviceSetSummary?.peakPowerRaw !== undefined
      ? { firmwarePeakPower: deviceSetSummary.peakPowerRaw }
      : {}),
    ...settings,
    ...(settingsHash !== undefined ? { settingsHash } : {}),
    ...(active.effortContext !== undefined
      ? { effortContext: persistedEffortContext(active.effortContext, active.settingChangedAtRep) }
      : {}),
    // VW-544: only the effort cue writes a record; with the flag off the stored set is unchanged.
    ...(state.config?.effortCue === 'on' ? { cueRecord: cueRecordFor(active, device) } : {}),
  };
}

function optionalCount(count: number | undefined): { firmwareRepCount?: number } {
  return count === undefined ? {} : { firmwareRepCount: count };
}

/** The pinned context as stored: the set's first changed-setting rep rides inside it. */
function persistedEffortContext(
  context: JsonObject,
  settingChangedAtRep: number | undefined,
): JsonObject {
  return settingChangedAtRep === undefined ? context : { ...context, settingChangedAtRep };
}
