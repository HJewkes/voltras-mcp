// Every command a dashboard screen has, wired to the server's state (VW-1143). One place, so that
// a test drives the same set the server runs.

import { readTodaysWorkout } from '../dashboard/read-models/todays-workout.js';
import type { ServerState } from '../state/server-state.js';
import { applyLoadCommand, stepLoadCommand } from './apply-load.js';
import { captureDeviceHandlers } from './capture-device-handlers.js';
import { connectCommand } from './connect-units.js';
import { endWorkoutCommand } from './end-workout.js';
import { continueWorkoutCommand, readUnfinishedWorkout } from './continue-workout.js';
import { createNextExercise } from './next-exercise.js';
import { readOfferedLoad } from './read-offer.js';
import { createDashboardControl, type DashboardControl } from './release-load.js';
import { readRestNext } from './rest-next.js';
import { readWorkoutOffer, startWorkoutCommand } from './start-workout.js';

export function installDashboardControl(state: ServerState): DashboardControl {
  const deps = { state, handlers: captureDeviceHandlers(state) };
  const next = createNextExercise(deps);
  return createDashboardControl(
    state.config,
    state,
    [
      connectCommand(deps),
      startWorkoutCommand(deps),
      continueWorkoutCommand(deps),
      endWorkoutCommand(deps),
      next.command,
      applyLoadCommand(deps),
      stepLoadCommand(deps),
    ],
    next.read,
    () => readOfferedLoad(state),
    () => readWorkoutOffer(state),
    () => readTodaysWorkout(state),
    (offered) => readRestNext(state, offered),
    () => readUnfinishedWorkout(state),
  );
}
