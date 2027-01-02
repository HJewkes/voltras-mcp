// `set.log` and `set.log_undo` (VW-1039): a free-weight set the lifter reports, stored with no
// device.
//
// A logged set goes into one session row per local day and lifter, named "Free weights", kind
// training, with no slot. Its end moves forward with each set, so the day is a training day by the
// same rule as any other. Nothing here touches a slot's live state, so an open Voltra session, the
// wall's live view and auto-arm never see a logged set.
//
// Only a free-weight or machine lift is accepted. A typed number never enters a series the device
// measures, so a cable or VTS id is refused. The return window never refuses a log: logging
// records what happened, and the result names the window's end so the coach can say so.

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Exercise } from '../exercises/exercise-service.js';
import { randomUUID } from '../host/ids.js';
import type { z } from 'zod';

import { openReEntryWindowEnd } from '../analytics/re-entry-window.js';
import { localDate, localMidnightIso } from '../analytics/training-days.js';
import { UserFacingError } from '../errors.js';
import { defaultLoadBasis, loadBasisConflict } from '../exercises/load-basis.js';
import { isLoggedLift } from '../exercises/logged-lift.js';
import { MUSCLE_MAP_VERSION } from '../exercises/muscle-map.js';
import { SetLogInput, SetLogUndoInput } from '../schemas/set.js';
import type { ServerState } from '../state/server-state.js';
import { purposeStatedFields } from '../store/set-purpose.js';
import {
  LOCAL_USER_ID,
  LOGGED_DAY_SESSION_NAME,
  type LoadBasis,
  type LoggedDayRange,
  type StoredSet,
} from '../store/types.js';
import { cableLifter } from './re-entry-guard.js';
import { wrapHandler } from './helpers.js';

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

/** A set can be told without its load, as in the app. The tool asks for one. */
type SetLogArgs = Omit<z.infer<typeof SetLogInput>, 'weightLbs'> & { weightLbs?: number };

/** What the coach reads back after a log, and what the window says about it. */
export interface SetLogResult {
  setId: string;
  sessionId: string;
  exerciseId: string;
  exerciseName: string;
  weightLbs: number | null;
  loadBasis: LoadBasis | null;
  reps: number;
  rir: number | null;
  setPurpose: string;
  lifter: string | null;
  readBack: string;
  /** The last day of an open return window, or `null`. The set is stored either way. */
  returnWindowEndsOn: string | null;
  /** Present on the day's first log only: the safety line to say before the first set. */
  safety?: string;
}

export interface SetLogUndoResult {
  removedSetId: string;
  readBack: string;
  /** True when that was the day's last logged set, so the day is no longer a training day. */
  dayRemoved: boolean;
}

export const NO_RELEASE_SAFETY =
  'Nothing can release a free-weight bar: the stop phrase and the stall release do nothing ' +
  'here. Set the rack safeties just below the lowest point of the rep, or use a spotter.';

const SET_LOG_DESCRIPTION =
  'Store a free-weight or machine set the lifter reports, with no device: "bench, 135 for 8, 3 ' +
  'in the tank". Read `readBack` to the lifter. Refuses a cable or VTS lift. A dumbbell load ' +
  'is per hand (`loadBasis` defaults from the equipment). Never refused by the return window: ' +
  'the result names the last day of an open window. Never arms a slot.';

const SET_LOG_UNDO_DESCRIPTION =
  "Remove today's last logged set for the lifter. Never removes a device set.";

export function registerSetLogTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  install(
    placeholders,
    'set.log',
    SetLogInput,
    wrapHandler(SetLogInput, (input) => logSet(state, input)),
    SET_LOG_DESCRIPTION,
  );
  install(
    placeholders,
    'set.log_undo',
    SetLogUndoInput,
    wrapHandler(SetLogUndoInput, (input) => undoLoggedSet(state, input.lifter)),
    SET_LOG_UNDO_DESCRIPTION,
  );
}

/** Store one reported set in today's free-weight session, creating the session on first use. */
export async function logSet(state: ServerState, input: SetLogArgs): Promise<SetLogResult> {
  const exercise = loggableExercise(state, input.exerciseId);
  const loadBasis = resolveLoadBasis(exercise, input.loadBasis);
  const lifter = resolveLifter(state, input.lifter);
  const now = new Date().toISOString();
  const day = await dayFor(state, now, lifter);
  const set = loggedSet(input, { sessionId: day.sessionId, now, loadBasis, lifter });
  set.setIndexInSession = day.setCount + 1;
  await state.store.putSet(set);
  await state.store.moveSessionEnd(day.sessionId, now);
  const returnWindowEndsOn = await openReEntryWindowEnd(state.store, lifter);
  return {
    setId: set.id,
    sessionId: day.sessionId,
    exerciseId: exercise.id,
    exerciseName: exercise.name,
    weightLbs: input.weightLbs ?? null,
    loadBasis: loadBasis ?? null,
    reps: input.reps,
    rir: input.rir ?? null,
    setPurpose: input.setPurpose ?? 'working',
    lifter: lifter ?? null,
    readBack: `Logged: ${describeLoggedSet(exercise.name, set)}.`,
    returnWindowEndsOn,
    ...(day.created ? { safety: NO_RELEASE_SAFETY } : {}),
  };
}

/** Remove today's last logged set for the lifter; never a device set. */
export async function undoLoggedSet(
  state: ServerState,
  lifterInput: string | null | undefined,
): Promise<SetLogUndoResult> {
  const lifter = resolveLifter(state, lifterInput);
  const range = todayRange(new Date().toISOString(), lifter);
  const last = await state.store.findLastLoggedSet(range);
  const removed = last === undefined ? undefined : await state.store.deleteLoggedSet(last.id);
  if (last === undefined || removed === undefined) {
    throw new ToolError('NOTHING_TO_UNDO', 'No set was logged today for this lifter.');
  }
  const name = state.exercises.getById(last.exerciseId ?? '')?.name ?? last.exerciseId ?? 'set';
  return {
    removedSetId: last.id,
    readBack: `Removed: ${describeLoggedSet(name, last)}.`,
    dayRemoved: removed.sessionRemoved,
  };
}

/** The catalog entry for `exerciseId`, refused unless it is a lift the device never measures. */
function loggableExercise(state: ServerState, exerciseId: string): Exercise {
  const exercise = state.exercises.getById(exerciseId);
  if (exercise === undefined) {
    throw new ToolError(
      'EXERCISE_NOT_FOUND',
      `No lift '${exerciseId}'. Find it with exercise.search equipment 'free_weight'.`,
    );
  }
  if (!isLoggedLift(exercise)) {
    throw new ToolError(
      'DEVICE_EXERCISE',
      `${exercise.name} is a Voltra lift: record it with set.start, never by logging a number.`,
    );
  }
  return exercise;
}

function resolveLoadBasis(
  exercise: Exercise,
  stated: LoadBasis | undefined,
): LoadBasis | undefined {
  if (stated === undefined) return defaultLoadBasis(exercise);
  const conflict = loadBasisConflict(exercise.id, stated);
  if (conflict !== undefined) throw new ToolError('INVALID_INPUT', conflict);
  return stated;
}

/**
 * Who the set lands on: a stated label, `null` for the owner, else whoever an open Voltra session
 * is recording, as a device set would. `undefined` is the owner.
 */
function resolveLifter(state: ServerState, stated: string | null | undefined): string | undefined {
  if (stated !== undefined) return stated ?? undefined;
  for (const slot of state.slots.values()) {
    if (slot.live.session !== undefined) return cableLifter(slot.live);
  }
  return undefined;
}

/** Today's local day as a half-open instant range, for one lifter. */
export function todayRange(nowIso: string, lifter: string | undefined): LoggedDayRange {
  const today = new Date(localMidnightIso(localDate(nowIso)));
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  return {
    from: today.toISOString(),
    to: tomorrow.toISOString(),
    ...(lifter !== undefined ? { lifter } : {}),
  };
}

interface LoggedDay {
  sessionId: string;
  setCount: number;
  created: boolean;
}

/** Today's free-weight session for `lifter`, created as an ended training session if missing. */
async function dayFor(
  state: ServerState,
  now: string,
  lifter: string | undefined,
): Promise<LoggedDay> {
  const existing = await state.store.findLoggedDaySession(todayRange(now, lifter));
  if (existing !== undefined) {
    const sets = await state.store.getSetsForSession(existing.id);
    return { sessionId: existing.id, setCount: sets.length, created: false };
  }
  const sessionId = randomUUID();
  await state.store.putSession({
    id: sessionId,
    startedAt: now,
    endedAt: now,
    exerciseName: LOGGED_DAY_SESSION_NAME,
    catalogVersion: MUSCLE_MAP_VERSION,
    kind: 'training',
    ...(lifter !== undefined ? { lifter } : {}),
  });
  return { sessionId, setCount: 0, created: true };
}

function loggedSet(
  input: SetLogArgs,
  at: {
    sessionId: string;
    now: string;
    loadBasis: LoadBasis | undefined;
    lifter: string | undefined;
  },
): StoredSet {
  return {
    id: randomUUID(),
    sessionId: at.sessionId,
    startedAt: at.now,
    endedAt: at.now,
    partial: false,
    ...(input.weightLbs === undefined ? {} : { weightLbs: input.weightLbs }),
    setPurpose: input.setPurpose ?? 'working',
    ...purposeStatedFields(input.setPurpose),
    userId: LOCAL_USER_ID,
    exerciseId: input.exerciseId,
    source: 'local',
    capture: 'logged',
    loggedReps: input.reps,
    ...(input.rir !== undefined ? { statedRir: input.rir } : {}),
    ...(at.loadBasis !== undefined ? { loadBasis: at.loadBasis } : {}),
    ...(at.lifter !== undefined ? { lifter: at.lifter } : {}),
    reps: [],
  };
}

/** "Incline Bench Press, 135 for 8, 3 in reserve": the words the coach reads back. */
export function describeLoggedSet(
  name: string,
  set: Pick<StoredSet, 'weightLbs' | 'loadBasis' | 'loggedReps' | 'statedRir' | 'setPurpose'>,
): string {
  const lbs = set.weightLbs === undefined ? 'no weight given' : `${set.weightLbs}`;
  const isEach = set.loadBasis === 'dumbbell_each' && set.weightLbs !== undefined;
  const load = isEach ? `${lbs} each hand` : lbs;
  const rir = set.statedRir === undefined ? '' : `, ${set.statedRir} in reserve`;
  const purpose =
    set.setPurpose === undefined || set.setPurpose === 'working' ? '' : ` (${set.setPurpose})`;
  return `${name}, ${load} for ${set.loggedReps}${rir}${purpose}`;
}

function install<S extends z.ZodObject>(
  placeholders: PlaceholderTools,
  name: string,
  schema: S,
  callback: (args: unknown, extra?: unknown) => Promise<unknown>,
  description: string,
): void {
  const tool = placeholders.get(name);
  if (tool === undefined) {
    throw new Error(`tool placeholder not registered: ${name}`);
  }
  tool.update({ paramsSchema: schema.shape, callback: callback as never, description } as never);
}
