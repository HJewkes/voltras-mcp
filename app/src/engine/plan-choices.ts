import { sha256Hex } from '../../host/hash';
import { readLiftUnits, type LiftUnits } from '../../../src/plan/lift-units';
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
  const units = new Map<string, LiftUnits>();
  const source = createStorePlanChoices({
    plans: new PlanSyncStore({
      store,
      isWorkoutOpen: (db) => isWorkoutOpen(state, db, new Date()),
    }),
    sha256: sha256Hex,
    facts: {
      // A plan from another device can name a lift that this version does not have.
      liftOf: (id) => {
        if (!units.has(id)) units.set(id, 'unreadable');
        return { name: exercises.getById(id)?.name ?? id, units: units.get(id)! };
      },
      fromOf: (id) => ({ kind: id === sync.deviceId ? 'this_device' : 'other_device' }),
      localTime,
    },
    now: () => new Date().toISOString(),
    afterSync: (onChange) => sync.subscribe(onChange),
    onSaved: () => sync.syncNow(),
  });
  return {
    ...source,
    // The words are made without waiting, and setup cards are read by waiting: the first read finds
    // which lifts are named, and the second has their cards.
    async read() {
      units.clear();
      const questions = await source.read();
      if (units.size === 0) return questions;
      for (const id of units.keys()) units.set(id, await readLiftUnits({ store, exercises }, id));
      return source.read();
    },
  };
}
