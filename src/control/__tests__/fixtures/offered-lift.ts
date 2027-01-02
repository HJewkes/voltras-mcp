// A planned press with a setup card and some training behind it, for the offered-load tests
// (VW-1143). Synthetic numbers.

import { LOCAL_USER_ID, type SetupCard, type StoredPlannedExercise } from '../../../store/types.js';
import { toppedOutSet } from '../../../tools/__tests__/fixtures/stale-basis.js';
import type { Bench } from './workout-bench.js';

export const PRESS = 'cable-chest-press';

export const BAR: SetupCard = { anchor: 'low', units: 2, coupling: 'rigid' };
export const HANDLES: SetupCard = { anchor: 'low', units: 2, coupling: 'independent' };

/** The press's own row in `day-a`, in place of the one with no weight. */
export const planPress = (
  { state }: Bench,
  changes: Partial<StoredPlannedExercise>,
  id = 'day-a-1',
) =>
  state.store.putPlannedExercise({
    id,
    workoutTemplateId: 'day-a',
    exerciseId: PRESS,
    orderIndex: 1,
    targetSets: 3,
    ...changes,
  });

export const confirmCard = (
  { state }: Bench,
  card: SetupCard,
  confirmedAt = '2026-01-01T00:00:00.000Z',
  exerciseId = PRESS,
) =>
  state.store.putExerciseSetup({
    id: 'synthetic-setup',
    userId: LOCAL_USER_ID,
    exerciseId,
    label: 'setup 1',
    detectedAt: '2026-01-01T00:00:00.000Z',
    confirmedAt,
    card,
  });

export const daysAgo = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

/** How a session's sets went: close to failure, or with the range of motion shrinking. */
export interface Technique {
  hard?: boolean;
  shrinking?: boolean;
}

/** One training session of the press, at `weightLbs` on the unit. */
export async function seedTraining(
  bench: Bench,
  days: number,
  weightLbs: number,
  exerciseId = PRESS,
  how: Technique = {},
): Promise<void> {
  const id = `trained-${String(days)}`;
  const startedAt = daysAgo(days);
  await bench.state.store.putSession({ kind: 'training', id, startedAt, endedAt: startedAt });
  await seedSet(bench, id, startedAt, weightLbs, exerciseId, how);
}

/** One working set, stored in the session `sessionId`. */
export async function seedSet(
  bench: Bench,
  sessionId: string,
  startedAt: string,
  weightLbs: number,
  exerciseId = PRESS,
  { hard = false, shrinking = false }: Technique = {},
): Promise<void> {
  const set = toppedOutSet(1, { startedAt, weightLbs, hard });
  const own = { id: `${sessionId}-set`, sessionId, exerciseId, userId: LOCAL_USER_ID };
  const reps = set.reps.map((rep, i) => {
    const row = { ...rep, id: `${sessionId}-${String(i)}`, setId: own.id };
    if (!shrinking) return row;
    const endPosition = 0.4 - (0.1 * i) / 11;
    const concentric = { ...rep.concentric, endPosition, _movementSampleCount: 4 };
    return { ...row, concentric, eccentric: { ...concentric } } as typeof row;
  });
  await bench.state.store.putSet({ ...set, ...own, reps });
}

/** Open the press on a unit as the coach does, linked to `day-a`. */
export async function openPress(bench: Bench, slot: string): Promise<void> {
  bench.connect(slot);
  await bench.deps.handlers['session.start']({ slot, exerciseId: PRESS });
  const { sessionId } = bench.live(slot).session!;
  await bench.deps.handlers['plan.attach_to_session']({ sessionId, workoutTemplateId: 'day-a' });
}
