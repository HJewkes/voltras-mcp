// `session.*` tool handlers (Wave 3B, Task 11).
//
// Owns the workout-session lifecycle exposed over MCP:
//   * `session.start` — begins a session, validating exercise context (R21).
//   * `session.end` — closes the session, force-ending any active set with
//     `partialReason: 'session_end'` (EC-06) before writing the final row, then
//     dropping the rendered coach results in the local outbox when
//     `VMCP_TRUECOACH_OUTBOX=on` (a by-product; it cannot fail the close).
//   * `session.list` — read-side query, default sort `startedAt:desc` (R19).
//   * `session.get` — composes a stored session with its sets.
//
// Registration uses the placeholder map from `runServer`: each tool name has
// a pre-registered `STARTING` callback installed in `registerStartingPlaceholders`,
// and we hot-swap the real handler via `placeholder.update({ callback })`. This
// preserves the bootstrap-window guard (EC-16) without requiring a separate
// dispatch table.
//
// Error-channel convention: handlers throw a `ToolError` (an `Error` subclass
// with a `code` field) for guard failures (`SESSION_ALREADY_ACTIVE`,
// `NO_ACTIVE_SESSION`, `EXERCISE_NOT_FOUND`, `NOT_FOUND`,
// `AMBIGUOUS_EXERCISE_SWITCH`). `wrapHandler`
// routes these through `mapSdkError`, which preserves the `code` as-is — the
// same wire shape `errorResult` would produce. This keeps the handlers
// expression-oriented without a manual try/catch around every call.
//
// R21 ("exerciseId XOR exerciseName") is split: the schema's `.refine()`
// enforces "at least one"; this file enforces "if both, id wins" by clearing
// `exerciseName` whenever `exerciseId` is present before persisting.

import { endStaleLiveSession } from '../state/idle-session-close.js';
import { LeaseLostError } from '../state/lease-fence.js';
import { isLoanRevoked } from '../state/loan-scope.js';
import { saveHeldSets } from '../state/unsaved-sets.js';
import { UserFacingError } from '../errors.js';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from '../host/ids.js';
import type { z } from 'zod';
import { type TrainingMode, TrainingModeNames } from '@voltras/node-sdk';

import { type ServerState, type SlotState, PRIMARY_SLOT, getSlot } from '../state/server-state.js';
import {
  CHECKIN_GATED_CODES,
  SessionCheckinInput,
  SessionEndInput,
  SessionGetInput,
  SessionListInput,
  SessionMarkKindInput,
  SessionReviewListInput,
  SessionSetExerciseInput,
  SessionSetLifterInput,
  SessionStartInput,
  type CheckinAnswerInput,
  type PreSessionCarbsInput,
} from '../schemas/session.js';
import {
  LOCAL_USER_ID,
  type StoredPlannedExercise,
  type StoredPreSessionCarbs,
  type StoredSession,
  type StoredSet,
} from '../store/types.js';
import {
  buildSessionPaceView,
  type SessionPaceView,
} from '../dashboard/read-models/session-pace.js';
import { listSessionReview, markSessionKind } from './session-kind-tools.js';
import type { ActiveSession } from '../state/live-state.js';
import {
  aggregateSession,
  aggregateSessionFull,
  type SessionListEntrySummary,
  type SessionListEntryFull,
} from '../state/session-list-aggregator.js';
import { hasTrainedBefore } from '../analytics/training-days.js';
import { feelOnTime } from './checkin-feel.js';
import { finalizeSet, motorStopReport } from './set-tools.js';
import type { SetEndRelease } from '../state/motor-release.js';
import { refuseUnclearedReturn, startingKind } from './return-hold.js';
import { wrapHandler } from './helpers.js';
import { buildSessionExerciseChangedPayload } from '../state/channel-payloads.js';
import { log } from '../logger.js';
import { writeSessionOutbox } from '../integrations/truecoach/outbox.js';
import { MUSCLE_MAP_VERSION } from '../exercises/muscle-map.js';

/**
 * Error type used by tool handlers to signal a known, mapped error code.
 * `wrapHandler` -> `mapSdkError` will preserve the `code` field on the wire.
 */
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
 * Register `session.start`, `session.end`, `session.list`, `session.get`.
 *
 * `placeholders` is the map produced by `registerStartingPlaceholders` in
 * `server.ts`; we replace each `STARTING` callback with the real handler via
 * `RegisteredTool.update({ callback })` so existing references stay valid.
 */
const SESSION_START_DESCRIPTION =
  'Start a workout session, optionally pinned to an exercise (`exerciseId` or `exerciseName`, ' +
  'at least one required if either is given). `slot` selects which device slot (default ' +
  "'primary'; use 'left'/'right' for a bilateral rig). A session with no exercise set at " +
  'start can have one attached later via `session.set_exercise`. Optional `preSessionCarbs` ' +
  "(`{ level: 'low'|'normal'|'high', hoursSinceLastMeal? }`) records a self-reported carb " +
  'context for the session — absent means never reported, never defaulted; correct or add it ' +
  'later via `session.checkin`. Nothing in `metrics.*` or `coaching.*` reads it yet; ' +
  '`report.weekly` lists it per session when present. `verboseIdleReps` controls ' +
  'whether idle-state rep noise is included in the channel event stream. Two coaching ' +
  'constraints govern the session you are about to run. (1) Cue budget: at most 1–2 coaching ' +
  'cues per interval (pre-set / intra-set / post-set), even when several faults are visible — ' +
  'presenting multiple corrections at once means none of them land, so queue the rest for a ' +
  'later interval rather than spending the budget up front. Cue density is itself tier-split ' +
  '(advanced lifters get silence during the set; beginners tolerate more in-set cueing), so ' +
  "attach the lifter's experience tier to any cue-count guidance you pass on. (2) Warm-up sets " +
  'are individualized, not templated: warm-up set COUNT varies by lifter and by exercise (2 for ' +
  'a small movement on an already-warm muscle, 4–5 for a large, technically demanding one), and ' +
  'a second exercise for a muscle the first exercise already warmed needs only one brief feel ' +
  'set. Do not emit a fixed warm-up block for every session. Refused while a return clearance of ' +
  'not_yet stands in a break; read the reason out.';

const SESSION_END_DESCRIPTION =
  'End the active session on a slot and return its summary. Idempotent-adjacent: ending an ' +
  'already-ended or nonexistent session is a normal, checkable outcome, not necessarily an ' +
  'error — check the response shape rather than assuming a throw. Optional `checkin` block ' +
  '(`{ answers, notes? }`, same shape as `session.checkin`) records a check-in atomically with ' +
  'the close — see that tool for the question set, scale and gating. Omitted changes nothing: ' +
  'no prompt, no block.';

const SESSION_CHECKIN_DESCRIPTION =
  'Record a check-in against a session (RP corpus, "Client Check Ins"): "How did it go?" ' +
  '(`went`), "How did you feel?" (`felt`), "Did anything feel off?" (`off`), "Any questions?" ' +
  '(`questions`) take free text. `next` ("How are you feeling about the next session/week?"), ' +
  '`soreness`, `joint` and `motivation` accept only `low`, `medium` or `high`; any other text ' +
  'is rejected, so put the detail in `notes`. Completion (loads, reps, sets) is already telemetry-derivable ' +
  '— show the lifter their own numbers back rather than asking `went` as a prompt; it exists ' +
  'only to store whatever they volunteer, and like every other code it is optional, never ' +
  'required. `soreness`, `joint` and `motivation` are withheld until the lifter has a training ' +
  'day before today: every session on their first training day withholds them (answers are ' +
  'uniformly positive and low-signal that early, and ' +
  'asking can seed unwarranted concern) — a withheld code you supplied anyway comes back in ' +
  "the response's `withheld` array. RP's cadence: after the very first session, then at the " +
  'end of every completed training week — never mandatory. `feel` (-5 to +5, how the session ' +
  'felt) is asked after each session back from a break, within 2 minutes of the last set, and ' +
  'withheld if later. On the climb-back ramp, two `feel` answers below 0 in a row, or a ' +
  '`soreness` of `medium` or `high`, hold the next step, and the feel hold drops a set too. ' +
  "`sessionId` omitted means the slot's active session. A guest session (a named `lifter`) " +
  "writes nothing: check-ins are the owner's only. Optional `preSessionCarbs` (same shape as " +
  "`session.start`) sets or corrects the target session's carb context from here — useful for " +
  'a lifter who forgot it at start.';

const SESSION_SET_EXERCISE_DESCRIPTION =
  'Attach or change the exercise (`exerciseId` or `exerciseName`) on the active session for a ' +
  'slot. Use this for a session that started without a pinned exercise, or a multi-exercise ' +
  'session moving to its next movement. Exercise-name resolution is exact-match; prefer ' +
  '`exerciseId` from `exercise.search`/`exercise.get` when you have it.';

const SESSION_SET_LIFTER_DESCRIPTION =
  'Name who is on the cable for the sets that follow, so a second person working in never ' +
  "pollutes the owner's baselines, anchors, progression or history. Call it with a label " +
  "(`{ lifter: 'Jordan' }`) before the guest lifts and with `{ lifter: null }` when the owner " +
  'takes the rig back. Affects sets started AFTER the call — a set already in progress keeps ' +
  'the label it started under; use `set.update` to relabel one that already ran. The label is ' +
  'free text, not an account: guests have no profile, no tier and no baselines of their own.';

const SESSION_LIST_DESCRIPTION =
  'List past sessions, optionally filtered by date range (`from`/`to`) and/or `exerciseId`, ' +
  'with `sort`/`limit`/`offset` pagination. `detail` controls whether each entry is a summary ' +
  'row or the full session payload — prefer summary (the default) for browsing; a session can ' +
  'be 100+ KB of set/rep data at `detail: full` scale, so fetch that per-session via ' +
  '`session.get` only for the one you actually need.';

const SESSION_GET_DESCRIPTION =
  'Fetch one full session by id, including its sets. Can be large for a long session — prefer ' +
  '`session.list` for browsing/filtering and only call this for a session you already intend ' +
  'to inspect in full. A session with a workout template attached also carries `sessionPace`: ' +
  'the plan-derived `plannedMinutes` / `elapsedMinutes` / `plannedSetsRemaining` / ' +
  '`projectedEndAt` estimate, costing every planned set at its rep target and tempo plus its ' +
  'rest (the goal default when the coach set none), plus `state` (ahead, on_pace, behind, or ' +
  'idle before the first working set), a signed `slipMinutes` (positive is behind) and, when ' +
  'there is one, a `suggestion` to trim or add sets. Time alone drives the state. For a ' +
  'finished session the clock is its end time, so the state is the final verdict. It is an ' +
  'estimate from the plan, never a measurement, and it is absent entirely for a session with ' +
  'no plan attached.';

const SESSION_MARK_KIND_DESCRIPTION =
  'Say whether recorded work was real training or a bench test, for one session ' +
  '(`sessionId`), one local day (`day`) or an inclusive range of days (`from`/`to`) — exactly ' +
  'one selector. Every history read (training days, tier evidence, attendance goals, reports, ' +
  'trends, baselines, the RIR-velocity fit) counts ONLY sessions marked `training`, so a ' +
  'session nobody has marked is left out of all of them. Days are the same local days ' +
  '`session.review_list` lists and the reports file work under. Pass `dryRun: true` first: it ' +
  'returns the identical report and writes nothing. A REAL `from`/`to` call must also pass ' +
  '`expectSessions` equal to the count the dry run reported, or it is refused with the real ' +
  'count — a mistyped year would otherwise mark a whole history in one call. A `day` or range ' +
  'call classifies only sessions nobody has marked; one already marked the other kind is ' +
  'reported under `skippedAlreadyMarked` and left alone unless you pass `reclassify: true`. ' +
  'Naming a `sessionId` may always reclassify. The result splits `newlyClassified`, ' +
  '`reclassified`, `skippedAlreadyMarked` and `alreadyThisKind` as session-id lists, and names ' +
  'under `rederiveFailed` any exercise whose baseline and RIR fit could not be re-derived — the ' +
  'mark still landed, so re-run `baselines.recalc` and `rir_velocity.fit` for those. Idempotent ' +
  'and reversible — marking back re-derives again. NEVER GUESS A KIND: ask the lifter, because ' +
  'a light day of real training and a bench test look the same in the data.';

const SESSION_REVIEW_LIST_DESCRIPTION =
  'The past local days of recorded work, newest first, with what each holds: the exercises, ' +
  'set and working-set counts, top load per exercise, the span in minutes, whether every ' +
  'session was ended, whether a plan was attached, and the current kind (`mixed` when one ' +
  "day's sessions disagree). A day is dated the way the reports date it: by when the work " +
  'ended, or by the last working set when the session was never ended — so an evening session ' +
  'that ran past midnight is listed, marked and counted under one date. Defaults to the days ' +
  'nobody has classified — those are the ones being left out of every history read. Feed a ' +
  "row's `day` straight to `session.mark_kind` to mark the whole day in one call.";

export function registerSessionTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  install(
    placeholders,
    'session.start',
    SessionStartInput,
    wrapHandler(SessionStartInput, (input) => startSession(state, input)),
    SESSION_START_DESCRIPTION,
  );
  install(
    placeholders,
    'session.end',
    SessionEndInput,
    wrapHandler(SessionEndInput, (input) => endSession(state, input.slot, input.checkin)),
    SESSION_END_DESCRIPTION,
  );
  install(
    placeholders,
    'session.checkin',
    SessionCheckinInput,
    wrapHandler(SessionCheckinInput, (input) => checkinSession(state, input)),
    SESSION_CHECKIN_DESCRIPTION,
  );
  install(
    placeholders,
    'session.set_exercise',
    SessionSetExerciseInput,
    wrapHandler(SessionSetExerciseInput, (input) => setSessionExercise(state, input)),
    SESSION_SET_EXERCISE_DESCRIPTION,
  );
  install(
    placeholders,
    'session.set_lifter',
    SessionSetLifterInput,
    wrapHandler(SessionSetLifterInput, (input) => setSessionLifter(state, input)),
    SESSION_SET_LIFTER_DESCRIPTION,
  );
  install(
    placeholders,
    'session.list',
    SessionListInput,
    wrapHandler(SessionListInput, (input) => listSessions(state, input)),
    SESSION_LIST_DESCRIPTION,
  );
  install(
    placeholders,
    'session.get',
    SessionGetInput,
    wrapHandler(SessionGetInput, (input) => getSession(state, input)),
    SESSION_GET_DESCRIPTION,
  );
  install(
    placeholders,
    'session.mark_kind',
    SessionMarkKindInput,
    wrapHandler(SessionMarkKindInput, (input) => markSessionKind(state, input)),
    SESSION_MARK_KIND_DESCRIPTION,
  );
  install(
    placeholders,
    'session.review_list',
    SessionReviewListInput,
    wrapHandler(SessionReviewListInput, (input) => listSessionReview(state, input)),
    SESSION_REVIEW_LIST_DESCRIPTION,
  );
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
  // Pair the real `paramsSchema` with the callback. The bootstrap placeholder
  // schema (`z.object({}).passthrough().shape`) loses passthrough through
  // `.shape`, so without this every required input would be stripped before
  // the callback's wrapHandler sees it.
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
 * `PreSessionCarbsInput` parses `hoursSinceLastMeal` as `number | undefined`
 * (an always-present key), which `exactOptionalPropertyTypes` rejects against
 * `StoredPreSessionCarbs`'s always-absent-when-unset shape. Strips the key
 * rather than the value.
 */
function toStoredPreSessionCarbs(
  input: z.infer<typeof PreSessionCarbsInput>,
): StoredPreSessionCarbs {
  return {
    level: input.level,
    ...(input.hoursSinceLastMeal !== undefined
      ? { hoursSinceLastMeal: input.hoursSinceLastMeal }
      : {}),
  };
}

async function startSession(
  state: ServerState,
  input: z.infer<typeof SessionStartInput>,
): Promise<{ sessionId: string }> {
  const slot = getSlot(state, input.slot);
  // VW-856: a session with no rep for the idle window is ended at its last rep, not refused.
  await endStaleLiveSession(state, input.slot ?? PRIMARY_SLOT, new Date());
  if (slot.live.session !== undefined) {
    throw new ToolError('SESSION_ALREADY_ACTIVE', 'A session is already active.');
  }
  const kind = startingKind(state, input.kind);
  await refuseUnclearedReturn(state, kind, input.lifter);

  // R21: id wins over name. Drop name whenever id is present.
  const useId = input.exerciseId !== undefined;
  if (useId) {
    const found = state.exercises.getById(input.exerciseId!);
    if (found === undefined) {
      throw new ToolError(
        'EXERCISE_NOT_FOUND',
        `No exercise with id "${input.exerciseId!}" exists in the catalog.`,
      );
    }
  }

  const sessionId = randomUUID();
  const startedAt = new Date().toISOString();
  const exerciseId = useId ? input.exerciseId : undefined;
  const exerciseName = useId ? undefined : input.exerciseName;

  const active: ActiveSession = {
    sessionId,
    startedAt,
    setIds: [],
    status: 'active',
    ...(exerciseId !== undefined ? { exerciseId } : {}),
    ...(exerciseName !== undefined ? { exerciseName } : {}),
    ...(input.verboseIdleReps === true ? { verboseIdleReps: true } : {}),
    ...(input.lifter !== undefined ? { lifter: input.lifter } : {}),
    ...(input.preSessionCarbs !== undefined
      ? { preSessionCarbs: toStoredPreSessionCarbs(input.preSessionCarbs) }
      : {}),
  };
  slot.live.startSession(active);
  // Clear idle-rep accumulators so the PT skill starts each session from a
  // clean slate. Reps lifted before this session.start won't carry over
  // into the new session's `idleRepCount` / `idleReps` on the session resource.
  slot.live.clearIdleReps();

  const stored: StoredSession = {
    id: sessionId,
    startedAt,
    catalogVersion: MUSCLE_MAP_VERSION,
    kind,
    ...(exerciseId !== undefined ? { exerciseId } : {}),
    ...(exerciseName !== undefined ? { exerciseName } : {}),
    ...(input.lifter !== undefined ? { lifter: input.lifter } : {}),
    ...(input.preSessionCarbs !== undefined
      ? { preSessionCarbs: toStoredPreSessionCarbs(input.preSessionCarbs) }
      : {}),
  };
  await state.store.putSession(stored);

  // Bug 22 — arm the per-slot mode-revert guard with the current device
  // training mode. Subsequent `onSettingsUpdate` events inside the
  // detection window that report a different trainingMode latch a safety
  // abort that blocks the next `set.start` from engaging the motor. We
  // arm against the device's *current* mode (the user-facing intent at
  // session.start time) rather than a tool argument because session.start
  // does not yet take a trainingMode parameter — the mode is set
  // implicitly via prior `device.set_mode` calls.
  // VMCP-02.72: reset before arming so a latched abort from a PRIOR session
  // (session.start requires no active session, so any latch is stale) cannot
  // block this session's first set.start. `arm` alone does not clear the
  // latch.
  armModeRevertGuard(slot);

  return { sessionId };
}

/** Forget any earlier latch, and watch for a change from the mode the unit is in now. */
export function armModeRevertGuard(slot: SlotState): void {
  slot.modeRevertGuard.reset();
  const mode = trainingModeFromSnapshot(slot.live.snapshotDevice().trainingMode);
  if (mode !== undefined) slot.modeRevertGuard.arm(mode);
}

/**
 * Comparison key for exercise-name matching: case- and
 * punctuation-insensitive, so "Cable Chest Press" and "cable-chest-press"
 * collapse to the same key. Mirrors
 * `dashboard/read-models/exercise-history.ts`'s `normalizeExerciseLabel` —
 * duplicated locally rather than imported so the tool layer doesn't reach
 * into dashboard read-models for a five-line pure function.
 */
function normalizeExerciseName(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Resolve a free-text exercise name to a catalog id, but ONLY on an exact
 * (normalized) match — `state.exercises.search()` is relevance-ranked and
 * may return several candidates for an ambiguous query, and silently
 * picking its first result would attribute the switch to a possibly-wrong
 * exercise. Returns `undefined` when there is no exact match (zero results,
 * or more than one exercise normalizing to the same key).
 */
function resolveExactExerciseName(state: ServerState, name: string): string | undefined {
  const target = normalizeExerciseName(name);
  const matches = state.exercises
    .search(name)
    .filter((e) => normalizeExerciseName(e.name) === target);
  return matches.length === 1 ? matches[0]!.id : undefined;
}

/**
 * True when the slot's current session already has at least one SET
 * attributed to a real catalog exercise — the currently-open set (if any)
 * plus every completed set retained for this session
 * (`snapshotCompletedSets` is already session-scoped). Used to decide
 * whether a name-only `session.set_exercise` call can be trusted: a session
 * that has recorded nothing but unattributed/name-only sets so far is
 * exactly the "session is still single-exercise" case the H2 leniency
 * exists to protect, so a further name-only switch is safe. One that
 * already has a real exerciseId on record is not — see S3 in the
 * VMCP-01.72b review.
 */
function sessionHasAttributedSet(slot: SlotState): boolean {
  if (slot.live.set?.exerciseId !== undefined) return true;
  return slot.live.snapshotCompletedSets().some((record) => record.set.exerciseId !== undefined);
}

/**
 * Repoint the active session's current exercise (VMCP-01.72b) so one
 * workout can hold several exercises without ending and restarting the
 * session. Sets already open when this is called are unaffected — they
 * snapshotted the pointer at `set.start` (see `startSet` /
 * `ActiveSet.exerciseId`); only sets started AFTER this call inherit the
 * new pointer. Deliberately allowed mid-set for exactly that reason: it's
 * what makes switching exercises between sets, without ending the session,
 * the feature's point.
 *
 * The stored row follows at once, so that a workout continued after a crash is
 * on the lift it was on (VW-1282). A failed write is only logged: the live
 * pointer has moved, and `session.end` writes the row again.
 */
async function setSessionExercise(
  state: ServerState,
  input: z.infer<typeof SessionSetExerciseInput>,
): Promise<{ sessionId: string; exerciseId?: string; exerciseName?: string }> {
  const slot = getSlot(state, input.slot);
  const active = slot.live.session;
  if (active === undefined) {
    throw new ToolError('NO_ACTIVE_SESSION', 'No session is active.');
  }

  // R21: id wins over name. Drop name whenever id is present.
  const useId = input.exerciseId !== undefined;
  if (useId) {
    const found = state.exercises.getById(input.exerciseId!);
    if (found === undefined) {
      throw new ToolError(
        'EXERCISE_NOT_FOUND',
        `No exercise with id "${input.exerciseId!}" exists in the catalog.`,
      );
    }
  }
  let exerciseId = useId ? input.exerciseId : undefined;
  let exerciseName = useId ? undefined : input.exerciseName;

  // VMCP-01.72b (S3): a name-only switch leaves the pointer with NO
  // exerciseId, and `scopeSessionSetsToExercise`'s multi-exercise detection
  // (`isSingleExerciseSession`) only inspects sets that HAVE one — it can't
  // see a second exercise recorded purely by name, so it wrongly stays
  // "single" and re-applies the unattributed-set leniency across exercises
  // that are, in fact, different. Two ways this call can proceed safely:
  //
  //   1. The name matches the catalog exactly (case/punctuation-insensitive)
  //      — silently promote it to that id, same as if the caller had passed
  //      the id directly. Closes the common case for free.
  //   2. It doesn't match the catalog, but this session has recorded NO
  //      attributed set yet — a session that has only ever held one (as-yet
  //      unidentified) exercise is exactly the case the unattributed
  //      leniency exists to protect, so this is safe.
  //
  // Anything else — an unresolvable name switched into a session that
  // already holds a real, catalog-identified exercise — is rejected. The
  // guard can't be honored without an id, so refusing beats silently
  // mis-attributing.
  if (!useId && exerciseName !== undefined) {
    const resolvedId = resolveExactExerciseName(state, exerciseName);
    if (resolvedId !== undefined) {
      exerciseId = resolvedId;
      exerciseName = undefined;
    } else if (sessionHasAttributedSet(slot)) {
      throw new ToolError(
        'AMBIGUOUS_EXERCISE_SWITCH',
        `"${exerciseName}" does not match a catalog exercise, and this session already holds ` +
          'sets attributed to a different exercise. A free-text name cannot be safely ' +
          'disambiguated from the ones already recorded — call session.set_exercise with ' +
          `exerciseId instead, or add "${exerciseName}" to the exercise catalog.`,
      );
    }
  }

  const previous = {
    ...(active.exerciseId !== undefined ? { exerciseId: active.exerciseId } : {}),
    ...(active.exerciseName !== undefined ? { exerciseName: active.exerciseName } : {}),
  };
  slot.live.setSessionExercise(exerciseId, exerciseName);

  const payload = buildSessionExerciseChangedPayload(
    active.sessionId,
    {
      ...(exerciseId !== undefined ? { exerciseId } : {}),
      ...(exerciseName !== undefined ? { exerciseName } : {}),
    },
    previous,
  );
  state.channels.forSlot(input.slot ?? PRIMARY_SLOT).publish(payload);
  await storeExercise(state, active.sessionId, exerciseId, exerciseName);

  return {
    sessionId: active.sessionId,
    ...(exerciseId !== undefined ? { exerciseId } : {}),
    ...(exerciseName !== undefined ? { exerciseName } : {}),
  };
}

async function storeExercise(
  { store }: ServerState,
  sessionId: string,
  id: string | undefined,
  name: string | undefined,
): Promise<void> {
  const exercise = { ...(id === undefined ? {} : { id }), ...(name === undefined ? {} : { name }) };
  try {
    await store.patchSession(sessionId, { exercise });
  } catch (err) {
    log.warn('session.set_exercise: the stored session still names the old exercise', err);
  }
}

/**
 * Set or clear the active session's default lifter (VW-169) so a second
 * person can work in without a session of their own.
 *
 * A set already open is deliberately left alone: it snapshotted the label at
 * start, exactly as it snapshots `exerciseId`, so relabelling never rewrites
 * reps that have already been performed. `set.update` is the tool for a set
 * that ran under the wrong label.
 *
 * Persisted immediately, unlike `session.set_exercise`'s deferred write: the
 * session row's own label is what `session.list` filters on, so leaving it
 * until `session.end` would show a guest's in-progress session in the owner's
 * history for the length of the workout.
 */
async function setSessionLifter(
  state: ServerState,
  input: z.infer<typeof SessionSetLifterInput>,
): Promise<{ sessionId: string; lifter: string | null }> {
  const slot = getSlot(state, input.slot);
  const active = slot.live.session;
  if (active === undefined) {
    throw new ToolError('NO_ACTIVE_SESSION', 'No session is active.');
  }
  slot.live.setSessionLifter(input.lifter ?? undefined);
  await state.store.patchSession(active.sessionId, { lifter: input.lifter });
  return { sessionId: active.sessionId, lifter: input.lifter };
}

/**
 * Reverse-lookup a `TrainingMode` enum value from a `TrainingModeName`
 * string (the form `DeviceSnapshot.trainingMode` carries). Returns
 * `undefined` when the snapshot has no recognised mode (`'Unknown'` or
 * the device hasn't pushed a settings_update yet) — the guard treats that
 * as "nothing to watch for", which is the correct fail-open shape for
 * sessions started with a mode the bridge doesn't recognise.
 *
 * Implementation note: there's no public reverse-map exported from the
 * SDK, so we walk `TrainingModeNames` once. The set is fixed at 8
 * entries; the lookup is O(1) amortised because we iterate once.
 */
function trainingModeFromSnapshot(name: string | undefined): TrainingMode | undefined {
  if (name === undefined) return undefined;
  for (const key of Object.keys(TrainingModeNames)) {
    const value = Number(key) as TrainingMode;
    if (TrainingModeNames[value] === name) {
      return value;
    }
  }
  return undefined;
}

interface SessionEndResult {
  ok: true;
  checkin?: CheckinWriteResult;
  /** Finished sets still held in memory (VW-1306). */
  unsaved_sets?: number;
  unsaved_note?: string;
}

const UNSAVED_NOTE =
  'The session ended, but a finished set could not be saved yet. It is kept in memory. Keep ' +
  'Voltras running: it is saved with the next set, or when Voltras stops.';

async function endSession(
  state: ServerState,
  slotId: string | undefined,
  checkin: z.infer<typeof SessionEndInput>['checkin'],
): Promise<SessionEndResult & Awaited<ReturnType<typeof motorStopReport>>> {
  const resolvedSlotId = slotId ?? PRIMARY_SLOT;
  const slot = getSlot(state, resolvedSlotId);
  const active = slot.live.session;
  if (active === undefined) {
    throw new ToolError('NO_ACTIVE_SESSION', 'No session is active.');
  }

  // EC-06: if a set is open, force-close it through the shared finalize path
  // (VMCP-02.50) so a session-triggered close does everything an explicit
  // set.end does — disengage the motor (safety: never leave the cable loaded),
  // cancel the idle watchdog, clear the set-start device snapshot, use that
  // start snapshot for the persisted row, and emit the `set_ended` event.
  // The prior hand-rolled `endSet` + `putSet` skipped all of those and
  // persisted the CURRENT (possibly mid-set-changed) device snapshot.
  // `partialReason: 'session_end'` keeps the row flagged partial with the
  // session-end cause. The disengage waits for the cable to be still (VW-1001).
  let motorStop: SetEndRelease | undefined;
  if (slot.live.set !== undefined) {
    await finalizeSet(state, resolvedSlotId, {
      cause: 'tool',
      disengageMotor: true,
      releaseWhenStill: true,
      partialReason: 'session_end',
      onMotorStop: (outcome) => {
        motorStop = outcome;
      },
    });
  }

  // VW-1166: the close above can outlast a loan. The slot may hold the coach's next session now.
  if (isLoanRevoked()) throw new LeaseLostError('session.end', resolvedSlotId);

  // VMCP-02.72: clear the mode-revert guard on the session boundary. A latched
  // safety abort must not outlive the session that produced it — the
  // set_aborted_by_mode_revert error text tells the user to end + restart the
  // session to recover, so the latch has to actually reset here (and on
  // session.start). Without this, the latch survived a full session cycle and
  // spuriously aborted every subsequent set.start.
  slot.modeRevertGuard.reset();

  const finalizedSession = slot.live.endSession();
  // `endSession` returns undefined only when there was no active session; we
  // checked that above, so `finalizedSession` is non-undefined here.
  const now = new Date();
  const endedAt = now.toISOString();
  const stored: StoredSession = {
    id: active.sessionId,
    startedAt: active.startedAt,
    endedAt,
    closedBy: 'manual',
    ...(active.exerciseId !== undefined ? { exerciseId: active.exerciseId } : {}),
    ...(active.exerciseName !== undefined ? { exerciseName: active.exerciseName } : {}),
    ...(active.lifter !== undefined ? { lifter: active.lifter } : {}),
    ...(active.preSessionCarbs !== undefined ? { preSessionCarbs: active.preSessionCarbs } : {}),
  };
  // VMCP-06.12 / B41: write the check-in BEFORE putSession marks this session
  // ended, the order the gate was built around; the day rule in writeCheckin
  // would exclude it anyway, since it ends today.
  let checkinResult: CheckinWriteResult | undefined;
  if (checkin !== undefined) {
    checkinResult = await writeCheckin(
      state,
      {
        sessionId: active.sessionId,
        ...(active.lifter !== undefined ? { lifter: active.lifter } : {}),
      },
      checkin.answers,
      checkin.notes,
      now,
    );
  }
  await state.store.putSession(stored);
  const unsavedSets = await saveHeldSets(state);
  // Strictly after the session row lands: the outbox renders from the store,
  // so it has to read the ended session, and it must never be able to fail a
  // close that already succeeded (it swallows its own errors).
  await writeSessionOutbox(state, active.sessionId);
  void finalizedSession; // referenced via `active` snapshot for upsert payload
  const release = await motorStopReport(state, resolvedSlotId, motorStop);
  return {
    ok: true,
    ...(checkinResult === undefined ? {} : { checkin: checkinResult }),
    ...(unsavedSets === 0 ? {} : { unsaved_sets: unsavedSets, unsaved_note: UNSAVED_NOTE }),
    ...release,
  };
}

interface CheckinTarget {
  sessionId: string;
  lifter?: string;
}

interface CheckinWriteResult {
  sessionId: string;
  written: number;
  withheld: string[];
}

const CHECKIN_GATED_CODE_SET: ReadonlySet<string> = new Set(CHECKIN_GATED_CODES);

/**
 * The one writer of `self_reports` (VMCP-06.12 / B41), shared by
 * `session.checkin` and `session.end`'s `checkin` block.
 *
 * Guest sessions write NOTHING (VW-169): rows are keyed by the owner only, so
 * a second person's subjective ratings never land in the owner's history.
 *
 * Week-1 gating consults the owner's training days (VW-462): with none on a
 * local date before today's, no training week has completed yet, so the
 * fatigue/joint/motivation codes are withheld (backlog idea 15 — answers are
 * uniformly positive and low-signal that early, and asking can seed
 * unwarranted concern). Today is excluded so a first visit that logs one
 * session per exercise stays gated for every one of them.
 */
async function writeCheckin(
  state: ServerState,
  target: CheckinTarget,
  answers: z.infer<typeof CheckinAnswerInput>[],
  notes: string | undefined,
  now: Date,
): Promise<CheckinWriteResult> {
  if (target.lifter !== undefined) {
    return { sessionId: target.sessionId, written: 0, withheld: [] };
  }

  const { toWrite, withheld } = await partitionAnswers(state, target.sessionId, answers, now);

  const recordedAt = now.toISOString();
  for (const answer of toWrite) {
    await state.store.putSelfReport({
      id: randomUUID(),
      userId: LOCAL_USER_ID,
      sessionId: target.sessionId,
      kind: 'checkin',
      questionCode: answer.code,
      valueText: answer.value,
      ...(answer.code === 'feel' ? { valueNum: Number(answer.value) } : {}),
      recordedAt,
    });
  }
  if (notes !== undefined) {
    await state.store.putSelfReport({
      id: randomUUID(),
      userId: LOCAL_USER_ID,
      sessionId: target.sessionId,
      kind: 'checkin',
      questionCode: 'notes',
      valueText: notes,
      recordedAt,
    });
  }

  return {
    sessionId: target.sessionId,
    written: toWrite.length + (notes !== undefined ? 1 : 0),
    withheld,
  };
}

/**
 * The answers to store and the codes withheld: the week-1 codes before a first training day, and
 * a `feel` answer given outside its capture window (VW-993).
 */
async function partitionAnswers(
  state: ServerState,
  sessionId: string,
  answers: z.infer<typeof CheckinAnswerInput>[],
  now: Date,
): Promise<{ toWrite: z.infer<typeof CheckinAnswerInput>[]; withheld: string[] }> {
  const weekOne = !(await hasTrainedBefore(state.store, now.toISOString()));
  const feelLate =
    answers.some((answer) => answer.code === 'feel') &&
    !(await feelOnTime(state.store, sessionId, now));
  const withheld: string[] = [];
  const toWrite = answers.filter((answer) => {
    const held =
      (weekOne && CHECKIN_GATED_CODE_SET.has(answer.code)) || (feelLate && answer.code === 'feel');
    if (held) withheld.push(answer.code);
    return !held;
  });
  return { toWrite, withheld };
}

/**
 * Resolve which session a `session.checkin` call targets: the given
 * `sessionId`, looked up in the store, or the slot's active session when
 * omitted.
 */
async function resolveCheckinTarget(
  state: ServerState,
  slotId: string | undefined,
  sessionId: string | undefined,
): Promise<CheckinTarget> {
  if (sessionId !== undefined) {
    const stored = await state.store.getSession(sessionId);
    if (stored === undefined) {
      throw new ToolError('NOT_FOUND', `No session with id "${sessionId}" exists.`);
    }
    return {
      sessionId: stored.id,
      ...(stored.lifter !== undefined ? { lifter: stored.lifter } : {}),
    };
  }
  const slot = getSlot(state, slotId);
  const active = slot.live.session;
  if (active === undefined) {
    throw new ToolError('NO_ACTIVE_SESSION', 'No session is active.');
  }
  return {
    sessionId: active.sessionId,
    ...(active.lifter !== undefined ? { lifter: active.lifter } : {}),
  };
}

async function checkinSession(
  state: ServerState,
  input: z.infer<typeof SessionCheckinInput>,
): Promise<CheckinWriteResult> {
  const target = await resolveCheckinTarget(state, input.slot, input.sessionId);
  if (input.preSessionCarbs !== undefined) {
    await updatePreSessionCarbs(state, target.sessionId, input.preSessionCarbs);
  }
  return writeCheckin(state, target, input.answers, input.notes, new Date());
}

/**
 * Set or correct a session's pre-session carb context from `session.checkin`
 * (VW-307), after `session.start` — a lifter who forgot it at start, or wants
 * to correct it. Writes the store row directly (it works on an already-ended
 * session too), and ALSO syncs any slot whose in-memory `live.session` is
 * this same session — without that, `session.end`'s re-put (which snapshots
 * from `live.session`, never re-reading the DB) would null this back out.
 */
async function updatePreSessionCarbs(
  state: ServerState,
  sessionId: string,
  preSessionCarbs: z.infer<typeof PreSessionCarbsInput>,
): Promise<void> {
  const normalized = toStoredPreSessionCarbs(preSessionCarbs);
  const patched = await state.store.patchSession(sessionId, { preSessionCarbs: normalized });
  if (patched === undefined) return;
  for (const slot of state.slots.values()) {
    if (slot.live.session?.sessionId === sessionId) {
      slot.live.setSessionPreSessionCarbs(normalized);
    }
  }
}

async function listSessions(
  state: ServerState,
  input: z.infer<typeof SessionListInput>,
): Promise<SessionListEntrySummary[] | SessionListEntryFull[]> {
  // R19: default sort is `startedAt:desc`. The schema declares the default
  // but marks the field optional, so an undefined value still reaches us
  // when the caller omits it.
  const filter = {
    ...(input.from !== undefined ? { from: input.from } : {}),
    ...(input.to !== undefined ? { to: input.to } : {}),
    ...(input.exerciseId !== undefined ? { exerciseId: input.exerciseId } : {}),
    // VW-169: omitted ⇒ owner-only, applied in the store. Passed through
    // rather than defaulted here so there is one place that decides what
    // "no lifter named" means.
    ...(input.lifter !== undefined ? { lifter: input.lifter } : {}),
    // VW-489: `'any'` by default, unlike every analytic read. This is the tool
    // the history under review is looked at with, and hiding the unreviewed
    // rows here would hide the thing being reviewed.
    kind: input.kind ?? 'any',
    sort: (input.sort ?? 'startedAt:desc') as 'startedAt:desc' | 'startedAt:asc',
    limit: input.limit ?? 50,
    offset: input.offset ?? 0,
  };
  const sessions = await state.store.listSessions(filter);

  // N+1: one getSetsForSession per session. Acceptable for v1 (N ≤ 200,
  // in-process SQLite). Future optimisation: add listSessionAggregates() to
  // the store interface for a single SQL aggregate query.
  const detail = input.detail ?? 'summary';
  const results = await Promise.all(
    sessions.map(async (session) => {
      const sets = await state.store.getSetsForSession(session.id);
      return detail === 'full'
        ? aggregateSessionFull(session, sets)
        : aggregateSession(session, sets);
    }),
  );

  return results as SessionListEntrySummary[] | SessionListEntryFull[];
}

interface CheckinReadModel {
  answers: { code: string; value: string }[];
  notes?: string;
}

async function getSession(
  state: ServerState,
  input: z.infer<typeof SessionGetInput>,
): Promise<{
  session: StoredSession;
  sets: StoredSet[];
  checkin?: CheckinReadModel;
  sessionPace?: SessionPaceView;
}> {
  const session = await state.store.getSession(input.id);
  if (session === undefined) {
    throw new ToolError('NOT_FOUND', `No session with id "${input.id}" exists.`);
  }
  const sets = await state.store.getSetsForSession(input.id);
  const pace = await resolveSessionPace(state, session, sets);
  const paceField = pace !== null ? { sessionPace: pace } : {};
  const reports = await state.store.getSelfReportsForSession(input.id, 'checkin');
  if (reports.length === 0) {
    return { session, sets, ...paceField };
  }
  const notesRow = reports.find((r) => r.questionCode === 'notes');
  const answers = reports
    .filter((r) => r.questionCode !== undefined && r.questionCode !== 'notes')
    .map((r) => ({ code: r.questionCode!, value: r.valueText ?? '' }));
  return {
    session,
    sets,
    checkin: {
      answers,
      ...(notesRow !== undefined ? { notes: notesRow.valueText ?? '' } : {}),
    },
    ...paceField,
  };
}

/** True when a slot running this session has a set open, the same read the dashboard snapshot uses. */
function hasStreamingSet(state: ServerState, sessionId: string): boolean {
  for (const slot of state.slots.values()) {
    if (slot.live.session?.sessionId === sessionId && slot.live.snapshotSet() !== undefined) {
      return true;
    }
  }
  return false;
}

/**
 * The session's pace against its attached plan (VW-290), or null when no
 * workout template is attached — there is then no plan to estimate a length,
 * a remaining set count, or an end time from.
 *
 * The clock is the session's own `endedAt` for a finished session, so reading
 * an old session back reports the pace it ran at rather than one that keeps
 * growing with today's wall clock.
 */
async function resolveSessionPace(
  state: ServerState,
  session: StoredSession,
  sets: readonly StoredSet[],
): Promise<SessionPaceView | null> {
  const assignments = await state.store.getAssignmentsForSession(session.id);
  const planned: StoredPlannedExercise[] = [];
  for (const assignment of assignments) {
    if (assignment.workoutTemplateId === undefined) continue;
    planned.push(
      ...(await state.store.getPlannedExercisesForTemplate(assignment.workoutTemplateId)),
    );
  }
  const endedMs = session.endedAt !== undefined ? Date.parse(session.endedAt) : NaN;
  return buildSessionPaceView(
    {
      startedAt: session.startedAt,
      nowMs: Number.isFinite(endedMs) ? endedMs : Date.now(),
      planned,
      // Warm-up / probe / technique rungs are real and stored but do not advance
      // the plan (VW-260), and neither does a 0-rep set the watchdog force-closed.
      completedWorkingSets: sets
        .filter(
          (set) =>
            set.reps.length > 0 && (set.setPurpose === undefined || set.setPurpose === 'working'),
        )
        .map((set) => ({ exerciseId: set.exerciseId, endedAtMs: Date.parse(set.endedAt) })),
      liveSetActive: session.endedAt === undefined && hasStreamingSet(state, session.id),
    },
    state.exercises,
  );
}
