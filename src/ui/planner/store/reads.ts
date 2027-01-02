// The store as one page read sees it (VW-1298): each row is fetched once however many lifts and
// weeks ask for it, and "now" does not move while the page is put together.

import { localDate, localMidnightIso } from '../../../analytics/training-days.js';
import type { Exercise } from '../../../exercises/exercise-service.js';
import { freeWeightOf } from '../../../coaching/pick-lifts.js';
import { isLoggedLift } from '../../../exercises/logged-lift.js';
import { titanMusclesFor } from '../../../dashboard/read-models/muscle-set-scope.js';
import { readLiftUnits, type LiftUnits } from '../../../plan/lift-units.js';
import { needsRepRows } from '../../../state/bar-count.js';
import { barPairsByGroup, statedCardCoupling } from '../../../store/bar-efforts.js';
import {
  LOCAL_USER_ID,
  type ExerciseSetsFilter,
  type SessionStore,
  type StoredSession,
  type SetHead,
  type UnitCoupling,
} from '../../../store/types.js';
import { addDays } from '../dates.js';
import type { Lift } from '../types.js';

export interface PlannerDeps {
  readonly store: SessionStore;
  readonly exercises: { getById(id: string): Exercise | undefined };
  readonly now: () => Date;
}

/** Ask once for each key, and hand the same answer to everyone who asks again. */
function once<T>(fetch: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const asked = new Map<string, Promise<T>>();
  return (key) => {
    const answer = asked.get(key) ?? fetch(key);
    asked.set(key, answer);
    return answer;
  };
}

/** More sessions than one lifter starts in a lifetime: `listSessions` gives 50 when not told. */
const EVERY_SESSION = 1_000_000;

export type Reads = ReturnType<typeof openReads>;

/** `isWholeLog`: the page looks at every workout, so every set is fetched at once. */
export function openReads({ store, exercises, now }: PlannerDeps, isWholeLog = false) {
  const nowIso = now().toISOString();
  const everySet = once(() => store.listSetHeads({ to: nowIso }));
  const grouped = once(async (key) => {
    const groups = new Map<string, SetHead[]>();
    for (const set of await everySet('')) {
      const id = set[key as 'sessionId' | 'exerciseId'];
      if (id === undefined) continue;
      const group = groups.get(id);
      if (group === undefined) groups.set(id, [set]);
      else group.push(set);
    }
    return groups;
  });
  const headsOf = async (key: 'sessionId' | 'exerciseId', id: string): Promise<SetHead[]> =>
    isWholeLog
      ? ((await grouped(key)).get(id) ?? [])
      : store.listSetHeads({ [key]: id, to: nowIso });
  const setups = once((exerciseId) =>
    store.listExerciseSetups({ userId: LOCAL_USER_ID, exerciseId }),
  );
  const coupling = once(
    (exerciseId): Promise<UnitCoupling | undefined> =>
      statedCardCoupling(
        { listExerciseSetups: () => setups(exerciseId) },
        { userId: LOCAL_USER_ID, exerciseId },
      ),
  );
  const sets = once(async (exerciseId) => {
    const heads = await headsOf('exerciseId', exerciseId);
    return withNeededReps({ store }, heads, await coupling(exerciseId));
  });
  /** One lift's own rows, for the readers that take a store. */
  const liftStore = {
    getSetsForExercise: ({ exerciseId }: ExerciseSetsFilter): Promise<SetHead[]> =>
      sets(exerciseId),
    listExerciseSetups: ({ exerciseId }: { exerciseId: string }) => setups(exerciseId),
    listExerciseChapters: once((exerciseId) =>
      store.listExerciseChapters(LOCAL_USER_ID, exerciseId),
    ),
  };
  const training = once(async () => {
    const sort = 'startedAt:asc' as const;
    const found = await store.listSessions({ sort, limit: EVERY_SESSION, to: nowIso });
    return new Map(found.map((session) => [session.id, session]));
  });
  return {
    store,
    exercises,
    nowIso,
    today: localDate(nowIso),
    liftStore: {
      ...liftStore,
      listExerciseChapters: (_userId: string, exerciseId = '') =>
        liftStore.listExerciseChapters(exerciseId),
    },
    liftSets: sets,
    setsOfSession: once((sessionId) => headsOf('sessionId', sessionId)),
    /** Both local days are in it. */
    setsBetween: (from: string, to: string): Promise<SetHead[]> =>
      store.listSetHeads({ from: localMidnightIso(from), to: localMidnightIso(addDays(to, 1)) }),
    /** Every lift ever done. */
    liftsDone: async (): Promise<string[]> => [...(await grouped('exerciseId')).keys()],
    /** The owner's training sessions, oldest first. */
    trainingSessions: (): Promise<Map<string, StoredSession>> => training(''),
    session: once((sessionId) => store.getSession(sessionId)),
    units: once(
      (exerciseId): Promise<LiftUnits> =>
        readLiftUnits({ store: liftStore, exercises }, exerciseId),
    ),
    coupling,
  };
}

/** Rep rows are read for one thing: a bar's set that its two units did not count alike. */
export async function withNeededReps(
  { store }: Pick<PlannerDeps, 'store'>,
  heads: readonly SetHead[],
  coupling: UnitCoupling | undefined,
): Promise<SetHead[]> {
  const pairs = [...barPairsByGroup(heads, coupling).values()];
  const wanted = new Set(pairs.filter(([a, b]) => needsRepRows(a, b)).flat());
  return Promise.all(
    heads.map(async (head) => (wanted.has(head) ? ((await store.getSet(head.id)) ?? head) : head)),
  );
}

/** A lift the catalog does not know keeps its id for a name, and no muscles. */
export function liftOf({ exercises }: Pick<Reads, 'exercises'>, exerciseId: string): Lift {
  const entry = exercises.getById(exerciseId);
  return {
    exerciseId,
    name: entry?.name ?? exerciseId,
    muscles: titanMusclesFor(exerciseId, (id) => exercises.getById(id)),
    freeWeight: entry !== undefined && isLoggedLift(entry) ? freeWeightOf(entry) : null,
  };
}
