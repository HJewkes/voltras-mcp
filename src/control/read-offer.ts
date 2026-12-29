// Reads what an offered load is worked out from (VW-1143): the open workout, its plan row, the
// setup card, the return from a break, and the units. The rule itself is `offered-load.ts`.
//
// The snapshot and a tap both come through here, so a screen shows what a tap would do.

import { randomUUID } from 'node:crypto';

import { getStatedUnits } from '../analytics/setup-cards.js';
import { todayLocal } from '../analytics/training-days.js';
import { log } from '../logger.js';
import { readLiftUnits } from '../plan/lift-units.js';
import { loadCeilingLbs } from '../state/load-ceiling.js';
import { readSlotLoadState } from '../state/load-state.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import {
  LOCAL_USER_ID,
  type StoredExerciseSetup,
  type StoredPlannedExercise,
} from '../store/types.js';
import { readReturnState } from '../tools/return-load.js';
import { exerciseIdOf, ownerSessions, sharedWorkouts } from './next-exercise.js';
import {
  workOutOffer,
  type LiftFacts,
  type OfferedLoad,
  type OfferFacts,
  type OfferUnit,
  type ReturnLimit,
} from './offered-load.js';
import { Refusal } from './workout-sessions.js';

/** New on every server start, so an offer made before a restart is never matched after it. */
const SERVER_RUN = randomUUID();

export async function readOfferedLoad(state: ServerState): Promise<OfferedLoad> {
  try {
    return workOutOffer(await readOfferFacts(state));
  } catch (err) {
    if (err instanceof Refusal) return { kind: 'none', reason: err.code, message: err.message };
    log.warn('the offered load could not be worked out', err);
    const message = 'The planned load could not be read. Ask the coach.';
    return { kind: 'none', reason: 'offer_unreadable', message };
  }
}

/** Throws a `Refusal` when no one plan row belongs to the lift in hand. */
export async function readOfferFacts(state: ServerState): Promise<OfferFacts> {
  const row = await currentRow(state);
  const returnLimit = await readReturnLimit(state, row.exerciseId);
  const limitLbs = loadCeilingLbs({ lifterLimitLbs: state.config.loadLimitLbs });
  // Last, with no wait after it, so the units are as they are now.
  const lift = await readLiftFacts(state);
  // One lift's number must never be offered with another lift's card.
  if (currentExercise(ownerSessions(state)) !== row.exerciseId) {
    throw new Refusal('exercise_changed', 'The exercise just changed. Read the snapshot again.');
  }
  return { bootId: SERVER_RUN, row, returnLimit, limitLbs, ...lift };
}

/** The lift in hand and its units, without the plan. */
export async function readLiftFacts(state: ServerState): Promise<LiftFacts> {
  const exerciseId = currentExercise(ownerSessions(state));
  const key = { userId: LOCAL_USER_ID, exerciseId };
  const setups = await state.store.listExerciseSetups(key);
  // One read of the cards, so the count, the coupling and the id cannot come from two of them.
  const store = { listExerciseSetups: () => Promise.resolve(setups) };
  const lift = await readLiftUnits({ store, exercises: state.exercises }, exerciseId);
  const stated = await getStatedUnits(store, key);
  const cards = setups.filter(({ confirmedAt }) => confirmedAt !== undefined).map(cardKey);
  return { lift, stated, cards, units: [...state.slots.values()].map(readUnit) };
}

/** The exercise every open session is on. */
function currentExercise(slots: readonly SlotState[]): string {
  const [exerciseId, ...others] = new Set(slots.map(exerciseIdOf));
  if (others.length > 0) {
    throw new Refusal('units_differ', 'The units are on different exercises. Ask the coach.');
  }
  if (exerciseId === undefined) {
    throw new Refusal('unknown_exercise', 'This exercise is not in the catalog. Ask the coach.');
  }
  return exerciseId;
}

/** The one plan row for the lift in hand. */
async function currentRow(state: ServerState): Promise<StoredPlannedExercise> {
  const slots = ownerSessions(state);
  const exerciseId = currentExercise(slots);
  const workouts = await Promise.all(
    (await sharedWorkouts(state, slots)).map((id) =>
      state.store.getPlannedExercisesForTemplate(id),
    ),
  );
  const [row, ...repeats] = workouts.flat().filter((planned) => planned.exerciseId === exerciseId);
  if (row === undefined) {
    throw new Refusal('not_in_plan', 'This exercise is not in the planned workout. Ask the coach.');
  }
  // A session holds a lift and not a plan row, so it cannot say which weight is meant.
  if (repeats.length > 0) {
    throw new Refusal('repeated_exercise', 'This exercise is planned twice. Ask the coach.');
  }
  return row;
}

async function readReturnLimit(state: ServerState, exerciseId: string): Promise<ReturnLimit> {
  const now = new Date().toISOString();
  const read = await readReturnState(state.store, exerciseId, todayLocal(), now);
  if (read.kind === 'none') return { kind: 'none' };
  if (read.kind === 'no_load') return { kind: 'unknown' };
  if (read.kind === 'window') return { kind: 'load', loadLbs: read.reEntry.loadLbs };
  if (read.stepGate.kind === 'hold') return { kind: 'held' };
  return { kind: 'load', loadLbs: read.ramp.loadLbs };
}

function cardKey({ id, confirmedAt, card }: StoredExerciseSetup): unknown[] {
  return [id, confirmedAt, card?.units, card?.unitSlot, card?.coupling, card?.rigId];
}

function readUnit(slot: SlotState): OfferUnit {
  const { slotId, client, live } = slot;
  const { deviceId } = live.snapshotDevice();
  const session = live.snapshotSession();
  const connected = client.isConnected;
  const mayBeInUse =
    deviceId !== undefined || session !== undefined || readSlotLoadState(slot) !== 'unloaded';
  return {
    slotId,
    connected,
    known: connected || mayBeInUse,
    deviceId,
    sessionId: session?.sessionId,
    exerciseId: session?.exerciseId,
    lastSetId: live.snapshotCompletedSets().at(-1)?.set.setId,
    openSetId: live.snapshotSet()?.setId,
  };
}
