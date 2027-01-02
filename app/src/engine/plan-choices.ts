import { sha256Hex } from '../../host/hash';
import { barLiftKind } from '../../../src/exercises/bar-lift';
import type { ServerState } from '../../../src/state/server-state';
import { SqliteSessionStore } from '../../../src/store/sqlite-store';
import type { DeviceSync } from '../../../src/sync/host/device-sync';
import { isWorkoutOpen } from '../../../src/sync/host/open-workout';
import { PlanSyncStore } from '../../../src/sync/store/plan-store';
import { createStorePlanChoices } from '../../../src/ui/plan-choice/store-source';
import type { PlanChoiceSource } from '../../../src/ui/plan-choice/types';

const two = (n: number): string => String(n).padStart(2, '0');

/** An instant in the lifter's own day and time. */
function localTime(instant: string): { day: string; time: string } {
  const at = new Date(instant);
  return {
    day: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`,
    time: `${two(at.getHours())}:${two(at.getMinutes())}`,
  };
}

/** The questions which plan counts, from this phone's store. */
export function openPlanChoices(state: ServerState, sync: DeviceSync): PlanChoiceSource {
  const { store, exercises } = state;
  if (!(store instanceof SqliteSessionStore)) throw new Error('The app has another store.');
  return createStorePlanChoices({
    plans: new PlanSyncStore({
      store,
      isWorkoutOpen: (db) => isWorkoutOpen(state, db, new Date()),
    }),
    sha256: sha256Hex,
    facts: {
      // A plan from another device can name a lift that this version does not have.
      liftOf: (id) => ({
        name: exercises.getById(id)?.name ?? id,
        isSharedBar: barLiftKind(id) !== null,
      }),
      fromOf: (id) => ({ kind: id === sync.deviceId ? 'this_device' : 'other_device' }),
      localTime,
    },
    now: () => new Date().toISOString(),
    afterSync: (onChange) => sync.subscribe(onChange),
    onSaved: () => sync.syncNow(),
  });
}
