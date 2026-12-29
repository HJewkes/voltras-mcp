// Reads what an offered load is worked out from (VW-1143): the open workout, its plan row, the
// setup card, the return from a break, and the units. The rule itself is `offered-load.ts`.
//
// The snapshot and a tap both come through here, so a screen shows what a tap would do.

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
  type OfferedLoad,
  type OfferFacts,
  type OfferUnit,
  type ReturnLimit,
} from './offered-load.js';
import { Refusal } from './workout-sessions.js';

export async function readOfferedLoad(state: ServerState, bootId: string): Promise<OfferedLoad> {
  try {
    return workOutOffer(await readOfferFacts(state, bootId));
  } catch (err) {
    if (err instanceof Refusal) return { kind: 'none', reason: err.code, message: err.message };
    log.warn('the offered load could not be worked out', err);
    const message = 'The planned load could not be read. Ask the coach.';
    return { kind: 'none', reason: 'offer_unreadable', message };
  }
}

/** Throws a `Refusal` when no plan row belongs to the lift in hand. */
export async function readOfferFacts(state: ServerState, bootId: string): Promise<OfferFacts> {
  const row = await currentRow(state, ownerSessions(state));
  const { exerciseId } = row;
  const key = { userId: LOCAL_USER_ID, exerciseId };
  const setups = await state.store.listExerciseSetups(key);
  // One read of the cards, so the count, the coupling and the id cannot come from two of them.
  const store = { listExerciseSetups: () => Promise.resolve(setups) };
  const lift = await readLiftUnits({ store, exercises: state.exercises }, exerciseId);
  const stated = await getStatedUnits(store, key);
  const returnLimit = await readReturnLimit(state, exerciseId);
  return {
    bootId,
    row,
    lift,
    stated,
    cards: setups.filter(({ confirmedAt }) => confirmedAt !== undefined).map(cardKey),
    // Last, with no wait after it, so the units are as they are now.
    units: [...state.slots.values()].map(readUnit),
    returnLimit,
    limitLbs: loadCeilingLbs({ lifterLimitLbs: state.config.loadLimitLbs }),
  };
}

/** The one plan row for the exercise every open session is on. */
async function currentRow(
  state: ServerState,
  slots: readonly SlotState[],
): Promise<StoredPlannedExercise> {
  const [exerciseId, ...others] = new Set(slots.map(exerciseIdOf));
  if (others.length > 0) {
    throw new Refusal('units_differ', 'The units are on different exercises. Ask the coach.');
  }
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
