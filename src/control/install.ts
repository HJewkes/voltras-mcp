// Every command a dashboard screen has, wired to the server's state (VW-1143). One place, so that
// a test drives the same set the server runs. No command is given the state here: the runner hands
// each one the units of its own loan.

import { readTodaysWorkout } from '../dashboard/read-models/todays-workout.js';
import type { ServerState } from '../state/server-state.js';
import { applyLoadCommand, stepLoadCommand } from './apply-load.js';
import { connectCommand } from './connect-units.js';
import { endWorkoutCommand } from './end-workout.js';
import { firstLoadCommand, unitsJoinedCommand } from './first-load.js';
import { continueWorkoutCommand, readUnfinishedWorkout } from './continue-workout.js';
import { createNextExercise } from './next-exercise.js';
import { readOfferedLoad } from './read-offer.js';
import { createDashboardControl, type DashboardControl } from './release-load.js';
import { readRestNext } from './rest-next.js';
import { readSkippable, skipExerciseCommand } from './skip-exercise.js';
import { readWorkoutOffer, startWorkoutCommand } from './start-workout.js';

export function installDashboardControl(state: ServerState): DashboardControl {
  const next = createNextExercise();
  return createDashboardControl(
    state.config,
    state,
    [
      connectCommand(),
      startWorkoutCommand(),
      continueWorkoutCommand(),
      endWorkoutCommand(),
      next.command,
      skipExerciseCommand(),
      applyLoadCommand(),
      stepLoadCommand(),
      unitsJoinedCommand(),
      firstLoadCommand(),
    ],
    () => next.read(state),
    () => readOfferedLoad(state),
    () => readWorkoutOffer(state),
    () => readTodaysWorkout(state),
    (offered) => readRestNext(state, offered),
    () => readUnfinishedWorkout(state),
    () => readSkippable(state),
  );
}
