// "Release load" from a dashboard screen (VW-848): one tap drops the load on every unit.
//
// It is not a way to stop a unit. A tap crosses the network, this process and Bluetooth,
// and any of them can fail; the unit's own controls are the stop.
//
// No lease, no loan and no snapshot: a release must work while another client holds the
// device, during a handover and while a screen has it on loan.

import { randomUUID } from '../host/ids.js';

import { DASHBOARD_CONTROL_LEVELS, type Config, type DashboardControlLevel } from '../config.js';
import { log } from '../logger.js';
import { unloadBar, type SideVerdictName } from '../tools/bar-unload.js';
import { readSlotLoadState } from '../state/load-state.js';
import type { ConnectProgress } from '../state/connect-progress.js';
import { mayAnyUnitBeLoaded, type ServerState } from '../state/server-state.js';
import type { UnfinishedWorkout } from './continue-workout.js';
import type { NextExercise } from './next-exercise.js';
import type { RestNext } from './rest-next.js';
import type { WorkoutOffer } from './start-workout.js';
import type { OfferedLoad } from './offered-load.js';
import type { TodaysWorkout } from '../dashboard/read-models/todays-workout.js';
import { CommandRunner, type ControlCommand } from './run-command.js';

export interface ReleaseLoadReport {
  /** Every side reads `confirmed`, and there was at least one side. */
  ok: boolean;
  /** One entry per unit, any not `confirmed` first. */
  sides: { slot: string; verdict: SideVerdictName }[];
}

/** What a dashboard screen may do to the units, fixed at startup. */
export interface DashboardControl {
  readonly level: DashboardControlLevel;
  /** New on every server start, so a screen drawn before a restart can be told (VW-1143). */
  readonly bootId: string;
  /** Never goes through `commands`: it needs no loan, no fresh screen and no record first. */
  releaseLoad(): Promise<ReleaseLoadReport>;
  /** False only when every unit reads unloaded; `unknown` counts as loaded (VW-848). */
  mayBeLoaded(): boolean;
  /** How far a tapped Connect is (VW-1303), or null while none runs. */
  connecting(): ConnectProgress | null;
  readonly commands: CommandRunner;
  /** What a "Next exercise" tap would move to (VW-1162), or null when it would be refused. */
  nextExercise(): Promise<NextExercise | null>;
  /** What a "Start workout" tap would open (VW-1143), or null below level `workout`. */
  workoutOffer(): Promise<WorkoutOffer | null>;
  /** The load a tap could apply (VW-1143), or null below level `load`. */
  offeredLoad(): Promise<OfferedLoad | null>;
  /** Today's planned lifts, at every level: it is a read, and starts nothing. */
  todaysWorkout(): Promise<TodaysWorkout | null>;
  /** The next planned set, given the lift `nextExercise` names, or null when it is not certain. */
  restNext(offered: NextExercise | null): Promise<RestNext | null>;
  /** The workout a restart cut off (VW-1282), or null below level `workout`. */
  unfinishedWorkout(): Promise<UnfinishedWorkout | null>;
  /** What a "Skip it" tap would pass over, while `nextExercise` is null because of it (VW-1301). */
  skippableExercise(): Promise<NextExercise | null>;
}

export function createDashboardControl(
  config: Pick<Config, 'dashboardControl'>,
  state: ServerState,
  commands: readonly ControlCommand[] = [],
  nextExercise: DashboardControl['nextExercise'] = () => Promise.resolve(null),
  readOffer: DashboardControl['offeredLoad'] = () => Promise.resolve(null),
  readWorkout: DashboardControl['workoutOffer'] = () => Promise.resolve(null),
  todaysWorkout: DashboardControl['todaysWorkout'] = () => Promise.resolve(null),
  restNext: DashboardControl['restNext'] = () => Promise.resolve(null),
  readUnfinished: DashboardControl['unfinishedWorkout'] = () => Promise.resolve(null),
  skippable: DashboardControl['skippableExercise'] = () => Promise.resolve(null),
): DashboardControl {
  const bootId = randomUUID();
  const isWorkoutOn = controlIncludes(config.dashboardControl, 'workout');
  const isLoadOn = controlIncludes(config.dashboardControl, 'load');
  return Object.freeze({
    level: config.dashboardControl,
    bootId,
    releaseLoad: () => releaseLoad(state),
    mayBeLoaded: () => mayAnyUnitBeLoaded(state),
    connecting: () => state.connecting ?? null,
    commands: new CommandRunner(state, bootId, commands),
    nextExercise,
    workoutOffer: () => (isWorkoutOn ? readWorkout() : Promise.resolve(null)),
    todaysWorkout,
    offeredLoad: () => (isLoadOn ? readOffer() : Promise.resolve(null)),
    restNext,
    unfinishedWorkout: () => (isWorkoutOn ? readUnfinished() : Promise.resolve(null)),
    skippableExercise: skippable,
  });
}

/** Whether `level` switches on what `needed` names. Each level includes the ones before it. */
export function controlIncludes(
  level: DashboardControlLevel,
  needed: Exclude<DashboardControlLevel, 'off'>,
): boolean {
  return DASHBOARD_CONTROL_LEVELS.indexOf(level) >= DASHBOARD_CONTROL_LEVELS.indexOf(needed);
}

/**
 * How long a unit has to report before it is answered as `unconfirmed`. With the wait for the
 * request body the route answers within 2.5 s, and a page gives up at 3 s.
 */
export const RELEASE_ANSWER_MS = 2300;

type ReleasedSide = ReleaseLoadReport['sides'][number];

/**
 * Release every unit. All the writes go out before this function first yields. Only the answer
 * has a deadline: a release still running then carries on, and the command gate counts it
 * until it ends.
 */
export async function releaseLoad(state: ServerState): Promise<ReleaseLoadReport> {
  const releases = slotsToRelease(state).map((slot) => ({
    slot,
    result: state.lease.commands.run(() => releaseSlot(state, slot)),
  }));
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, RELEASE_ANSWER_MS);
  });
  const sides = await Promise.all(
    releases.map(({ slot, result }) => answerWithin(deadline, slot, result)),
  );
  clearTimeout(timer);
  const open = sides.filter(({ verdict }) => verdict !== 'confirmed');
  const confirmed = sides.filter(({ verdict }) => verdict === 'confirmed');
  return { ok: sides.length > 0 && open.length === 0, sides: [...open, ...confirmed] };
}

/** One unit's own result, however long it takes. Never rejects: nobody may be waiting by then. */
async function releaseSlot(state: ServerState, slotId: string): Promise<SideVerdictName> {
  try {
    const [side] = (await unloadBar(state, [slotId])).sides;
    if (side.verdict !== 'confirmed') {
      log.warn(`release load: ${slotId} is ${side.verdict}. ${side.note ?? ''}`);
    }
    return side.verdict;
  } catch (err) {
    log.warn(`release load: the result for ${slotId} could not be read`, err);
    return 'unconfirmed';
  }
}

async function answerWithin(
  deadline: Promise<void>,
  slot: string,
  result: Promise<SideVerdictName>,
): Promise<ReleasedSide> {
  const inTime = await Promise.race([result, deadline]);
  if (inTime !== undefined) return { slot, verdict: inTime };
  log.warn(`release load: ${slot} has not reported yet, answered as unconfirmed`);
  void result.then((late) => {
    if (late !== 'unconfirmed') {
      log.warn(`release load: ${slot} was answered as unconfirmed and later read ${late}`);
    }
  });
  return { slot, verdict: 'unconfirmed' };
}

/**
 * Every connected unit, whatever its load reads, and an offline one that may still be
 * loaded. A slot no unit has used is left out: it would read `offline` and raise a false alarm.
 */
function slotsToRelease(state: ServerState): string[] {
  return [...state.slots.values()]
    .filter((slot) => slot.client.isConnected || readSlotLoadState(slot) !== 'unloaded')
    .map((slot) => slot.slotId);
}
