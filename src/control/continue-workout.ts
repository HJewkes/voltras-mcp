// "Continue" from a dashboard screen (VW-1282): after a restart, take up the open workout again,
// in its own sessions and on the units they were on.
//
// It sends nothing to a unit and stores nothing. So it needs no slack cable: the load from before
// the restart may still be on, and what is remembered of it stays as it is.

import { z } from 'zod';

import { composeSessionTitle } from '../dashboard/read-models/session-title.js';
import { findOpenWorkout } from '../dashboard/read-models/todays-workout.js';
import { log } from '../logger.js';
import { noteLiveRep } from '../state/idle-session-close.js';
import type { ActiveSession, CompletedSetRecord } from '../state/live-state.js';
import { finishedSets } from '../state/live-state-hydrate.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import { countEfforts } from '../store/effort-count.js';
import { countedReps } from '../store/rep-count.js';
import { armModeRevertGuard } from '../tools/session-tools.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';
import {
  findUnfinished,
  hasLiveSession,
  type Unfinished,
  type UnfinishedPart,
} from './unfinished-workout.js';
import { checkThen, Refusal, report, type WorkoutDeps } from './workout-sessions.js';

export function continueWorkoutCommand({ state }: WorkoutDeps): ControlCommand {
  return controlCommand({
    name: 'control.continue_workout',
    path: '/api/control/continue-workout',
    level: 'workout',
    withoutLoan: true,
    input: { id: z.string().min(1) },
    run: ({ id }) =>
      checkThen(planContinue(state, id), (plan) => Promise.resolve(continueWorkout(state, plan))),
  });
}

/** The workout a restart cut off, as the snapshot shows it. */
export interface UnfinishedWorkout {
  /** What `continue-workout` takes as `id`, and `end-workout` as `unfinishedId`. */
  id: string;
  /** Null when it was not a planned one. */
  workoutId: string | null;
  /** The planned workout's title, else the lift in hand. */
  name: string | null;
  startedAt: string;
  /** Finished sets with a rep in them. One done on two units counts once. */
  setsDone: number;
  isGuest: boolean;
  /**
   * A unit was still seen loaded after the last stored set, so a set may have been open when the
   * server stopped. Such a set was not stored. False does not prove that none was lost.
   */
  mayHaveLostSet: boolean;
  /** False once it has been idle for hours. It can then only be ended. */
  canContinue: boolean;
  /** Why a tap on Continue would be refused now, for example a unit that is not connected. */
  blocked: { error: string; message: string } | null;
}

export async function readUnfinishedWorkout(state: ServerState): Promise<UnfinishedWorkout | null> {
  try {
    const found = await findUnfinished(state);
    if (found === null) return null;
    const { id, workoutId, parts, canContinue } = found;
    return {
      id,
      workoutId,
      name: await nameOf(state, found),
      startedAt: parts[0]!.session.startedAt,
      setsDone: countEfforts(parts.flatMap(({ sets }) => sets.filter((s) => countedReps(s) > 0))),
      isGuest: parts.some(({ session }) => session.lifter !== undefined),
      mayHaveLostSet: mayHaveLostSet(state, found),
      canContinue,
      blocked: blockedBy(state, found),
    };
  } catch (err) {
    log.warn('snapshot: the unfinished workout could not be read', err);
    return null;
  }
}

async function nameOf(state: ServerState, { parts }: Unfinished): Promise<string | null> {
  const planned = await findOpenWorkout(
    state.store,
    parts.map(({ session }) => session.id),
  );
  if (planned !== null) {
    const { template, block } = planned;
    const title = { templateName: template.name, blockName: block.name, focus: block.focus };
    return composeSessionTitle(title) ?? template.name;
  }
  const { exerciseId, exerciseName } = parts[0]!.session;
  return exerciseName ?? (exerciseId && state.exercises.getById(exerciseId)?.name) ?? null;
}

/** A normal stop saves the set, and sees the load once more as it ends. */
const STOP_MS = 5_000;

function mayHaveLostSet({ loadMemory }: ServerState, { parts }: Unfinished): boolean {
  if (loadMemory === undefined || loadMemory.isUnread) return true;
  return parts.some(({ session, sets, deviceId, slotId }) => {
    const savedUntil = Date.parse(sets.at(-1)?.endedAt ?? session.startedAt);
    return loadMemory.atStart.some(
      (seen) =>
        Date.parse(seen.at) > savedUntil + STOP_MS &&
        (sets.length === 0 || seen.deviceId === deviceId || seen.slotId === slotId),
    );
  });
}

function blockedBy(state: ServerState, found: Unfinished): UnfinishedWorkout['blocked'] {
  try {
    refuseOld(found);
    placeParts(state, found.parts);
    return null;
  } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    return { error: err.code, message: err.message };
  }
}

function refuseOld({ canContinue }: Unfinished): void {
  if (canContinue) return;
  throw new Refusal('workout_too_old', 'This workout stopped hours ago. End it instead.');
}

/**
 * The connected unit each session goes on with. A session is known by the unit its last set ran on.
 * One with no set takes the only unit left, and is never guessed.
 */
function placeParts(
  state: ServerState,
  parts: readonly UnfinishedPart[],
): Map<UnfinishedPart, SlotState> {
  const free = new Set([...state.slots.values()].filter(({ client }) => client.isConnected));
  const placed = new Map<UnfinishedPart, SlotState>();
  const place = (
    part: UnfinishedPart,
    isItsUnit: (slot: SlotState, part: UnfinishedPart) => boolean,
  ): void => {
    const slot = [...free].find((one) => isItsUnit(one, part));
    if (slot === undefined || placed.has(part)) return;
    placed.set(part, slot);
    free.delete(slot);
  };
  const withSet = parts.filter(({ sets }) => sets.length > 0);
  withSet.forEach((part) =>
    place(part, ({ client }, { deviceId }) => client.connectedDeviceId === deviceId),
  );
  withSet.forEach((part) => place(part, ({ slotId }, { slotId: last }) => slotId === last));
  const [missing, other] = withSet.filter((part) => !placed.has(part));
  if (missing !== undefined) throw unitMissing(other === undefined ? missing.slotId : undefined);
  const unknown = parts.filter((part) => !placed.has(part));
  refuseUnclear(unknown, free.size);
  unknown.forEach((part) => place(part, () => true));
  return placed;
}

function refuseUnclear(unknown: readonly UnfinishedPart[], freeUnits: number): void {
  if (unknown.length === 0) return;
  if (freeUnits < unknown.length) throw unitMissing(undefined);
  if (freeUnits > unknown.length) {
    const message = 'It is not known which unit this workout was on. Connect only that unit.';
    throw new Refusal('unit_unclear', message);
  }
  const kinds = new Set(
    unknown.map(({ session: { exerciseId, exerciseName, lifter } }) =>
      JSON.stringify([exerciseId, exerciseName, lifter]),
    ),
  );
  if (kinds.size === 1) return;
  const message = 'It is not known which session was on which unit. End this workout.';
  throw new Refusal('unit_unclear', message);
}

function unitMissing(slotId: string | undefined): Refusal {
  const unit =
    slotId === 'left' || slotId === 'right' ? `the ${slotId} unit` : 'every unit it used';
  return new Refusal('unit_missing', `Connect ${unit}, then continue.`);
}

interface Resumed {
  slot: SlotState;
  part: UnfinishedPart;
  records: CompletedSetRecord[];
}

interface ContinuePlan {
  found: Unfinished;
  resumed: Resumed[];
}

/** The id from the screen is compared, and never used to choose. */
async function planContinue(state: ServerState, shownId: string): Promise<ContinuePlan> {
  const found = await findUnfinished(state);
  if (found === null) {
    if (hasLiveSession(state)) throw new Refusal('session_open', 'A session is already open.');
    throw new Refusal('no_unfinished_workout', 'There is no workout to continue.');
  }
  if (found.id !== shownId) {
    throw new Refusal('workout_changed', 'The workout changed. Read the snapshot again.');
  }
  refuseOld(found);
  const resumed = await Promise.all(
    [...placeParts(state, found.parts)].map(async ([part, slot]) => ({
      slot,
      part,
      records: await finishedSets(state.store, part.sets, new Date()),
    })),
  );
  return { found, resumed };
}

/** No wait in here, so either every unit has its session again or none has. */
function continueWorkout(state: ServerState, { found, resumed }: ContinuePlan): CommandResult {
  const isMoved = resumed.some(
    ({ slot }) => state.slots.get(slot.slotId) !== slot || !slot.client.isConnected,
  );
  if (isMoved || hasLiveSession(state) || state.lease.isTransferring()) {
    const message = 'The units changed meanwhile. Read the snapshot again.';
    return { outcome: 'refused', error: 'units_changed', message };
  }
  for (const one of resumed) resume(state, one);
  const slots = resumed.map(({ slot }) => slot);
  const result = {
    ...report(found.workoutId, slots),
    mayHaveLostSet: mayHaveLostSet(state, found),
  };
  return { outcome: 'ok', result };
}

function resume(state: ServerState, { slot, part, records }: Resumed): void {
  const { live, slotId } = slot;
  live.resumeSession(sessionOf(part), records);
  live.clearIdleReps();
  armModeRevertGuard(slot);
  // So that the idle rule and the rest count from the last rep, not from the restart.
  const lastSet = part.sets.at(-1);
  if (lastSet !== undefined) state.lastSetEndedAtMs.set(slotId, Date.parse(lastSet.endedAt));
  noteLiveRep(state, slotId, new Date(part.lastRepAt));
}

function sessionOf({ session, sets }: UnfinishedPart): ActiveSession {
  const { id, startedAt, exerciseId, exerciseName, lifter, preSessionCarbs } = session;
  return {
    sessionId: id,
    startedAt,
    setIds: sets.map((set) => set.id),
    status: 'active',
    ...(exerciseId === undefined ? {} : { exerciseId }),
    ...(exerciseName === undefined ? {} : { exerciseName }),
    ...(lifter === undefined ? {} : { lifter }),
    ...(preSessionCarbs === undefined ? {} : { preSessionCarbs }),
  };
}
