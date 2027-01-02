// A lifter in a scratch store, for the coaching-rule tools. Every row is made up.

import { ExerciseService } from '../../exercises/exercise-service.js';
import type { ServerState } from '../../state/server-state.js';
import type { SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type SetupCard, type StoredSet } from '../../store/types.js';

/** Holds the store and the catalog. Reading anything else throws: no unit is within reach. */
export function storeOnlyState(store: SessionStore): ServerState {
  const has = { store, exercises: new ExerciseService() };
  return new Proxy(has, {
    get: (target, key) => {
      if (key in target) return Reflect.get(target, key) as unknown;
      throw new Error(`the coach tools reached for state.${String(key)}`);
    },
  }) as unknown as ServerState;
}

export async function confirmCard(
  store: SessionStore,
  exerciseId: string,
  card: Partial<SetupCard>,
): Promise<void> {
  await store.putExerciseSetup({
    id: `setup-${exerciseId}`,
    userId: LOCAL_USER_ID,
    exerciseId,
    label: 'synthetic',
    detectedAt: '2026-01-01T12:00:00.000Z',
    confirmedAt: '2026-01-01T12:00:00.000Z',
    clusterVersion: 'setup@1.0.0',
    card: { anchor: 'mid', ...card },
  });
}

export interface Lifted extends Partial<StoredSet> {
  readonly exerciseId: string;
  /** One number for one unit, two for the two units of one bar. */
  readonly lbs: readonly [number] | readonly [number, number];
}

/** One training session on `day` with one working set of each lift. */
export async function liftedOn(
  store: SessionStore,
  day: string,
  lifts: readonly Lifted[],
  kind: 'training' | 'test' = 'training',
): Promise<void> {
  const sessionId = `${kind}-${day}`;
  const startedAt = `${day}T15:00:00.000Z`;
  const endedAt = `${day}T16:00:00.000Z`;
  await store.putSession({ id: sessionId, startedAt, endedAt, kind });
  for (const { exerciseId, lbs, ...fields } of lifts) {
    const group = `${sessionId}-${exerciseId}`;
    const pair = lbs.length === 2 ? { coupling: 'rigid' as const, bilateralGroupId: group } : {};
    for (const [at, weightLbs] of lbs.entries()) {
      await store.putSet({
        id: `${group}-${at}`,
        userId: LOCAL_USER_ID,
        sessionId,
        exerciseId,
        startedAt,
        endedAt,
        partial: false,
        setPurpose: 'working',
        trainingMode: 'Weight Training',
        firmwareRepCount: 8,
        weightLbs,
        reps: [],
        ...pair,
        ...fields,
      });
    }
  }
}
