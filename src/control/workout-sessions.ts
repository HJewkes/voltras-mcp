// What the workout commands share (VW-1143).
//
// None of them ever switches a motor on: `set.start` is not among the handlers here,
// and the lifter's own reps open each set. The runner has already checked the screen and taken a loan.
//
// Everything that can refuse is read first, and a throw there is `refused`. From the first
// handler on, every bad ending is `failed`, and its result says which units have a session open.

import { mapSdkError, UserFacingError } from '../errors.js';
import { log } from '../logger.js';
import { endStaleLiveSession } from '../state/idle-session-close.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import type { LeftOutUnit } from '../state/set-aside.js';
import type { ControlHandlers } from './capture-device-handlers.js';
import type { CommandResult } from './run-command.js';

/** The `result` of a workout command, on `ok` and on `failed`. */
export interface WorkoutResult {
  /** `null` when the sessions that ended were not linked to a planned workout. */
  workoutId: string | null;
  units: { slot: string; sessionOpen: boolean }[];
  /** A warning on "End workout": the lifter went on without these, and they may hold a load. */
  mayStillBeLoaded?: LeftOutUnit[];
}

/** The units as one command has them: both parts belong to its own loan (`bindUnits`). */
export interface WorkoutDeps {
  state: ServerState;
  handlers: ControlHandlers;
}

export class Refusal extends UserFacingError {
  constructor(
    readonly code: string,
    message: string,
    /** What a screen can act on. Plain data, and never a load. */
    readonly result?: object,
  ) {
    super(message);
    this.name = 'Refusal';
  }
}

/** Run `check`, which may change nothing, and then `act`. */
export async function checkThen<P>(
  check: Promise<P>,
  act: (plan: P) => Promise<CommandResult>,
): Promise<CommandResult> {
  let plan: P;
  try {
    plan = await check;
  } catch (err) {
    const { code, message } = mapSdkError(err);
    const result = err instanceof Refusal ? err.result : undefined;
    return { outcome: 'refused', error: code, message, ...(result && { result }) };
  }
  return act(plan);
}

/**
 * End every session on `slots`, and name the slots where one is still open. One idle for hours is
 * ended at its last rep, not now.
 */
export async function endSessions(
  { state, handlers }: WorkoutDeps,
  slots: readonly SlotState[],
): Promise<string[]> {
  for (const { slotId, live } of slots) {
    if (state.lease.isLoanOver()) break;
    const { session } = live;
    if (session === undefined) continue;
    const isEnded =
      (await endStaleLiveSession(state, slotId, new Date())) ??
      succeeded('session.end', slotId, await handlers['session.end']({ slot: slotId }));
    // Either one forgets the session before it stores the end. Put it back, so that the
    // screen still shows it and the next "End workout" can finish.
    // Not once the loan is over: the coach may have ended it, or opened another.
    if (!isEnded && !state.lease.isLoanOver()) live.startSession(session);
  }
  return slots.filter(({ live }) => live.session !== undefined).map(({ slotId }) => slotId);
}

export function report(workoutId: string | null, slots: readonly SlotState[]): WorkoutResult {
  const units = slots.map(({ slotId, live }) => ({
    slot: slotId,
    sessionOpen: live.session !== undefined,
  }));
  return { workoutId, units };
}

/** The tool's own message goes to the log only, so no result can repeat a load from it. */
export function succeeded(tool: string, slotId: string, result: CommandResult): boolean {
  if (result.outcome === 'ok') return true;
  log.warn(`control: ${tool} failed on ${slotId}: ${result.error}. ${result.message}`);
  return false;
}
