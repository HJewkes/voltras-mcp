// Reads what an offered load is worked out from (VW-1143): the open workout, its plan row, the
// setup card, the return from a break, and the units. The rule itself is `offered-load.ts`.
//
// The snapshot and a tap both come through here, so a screen shows what a tap would do.

import { randomUUID } from '../host/ids.js';

import { getStatedUnits } from '../analytics/setup-cards.js';
import { log } from '../logger.js';
import { readLiftUnits } from '../plan/lift-units.js';
import { readTodaysRows } from '../plan/todays-plan.js';
import { loadCeilingLbs } from '../state/load-ceiling.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import { isSetAside } from '../state/set-aside.js';
import {
  LOCAL_USER_ID,
  type StoredExerciseSetup,
  type StoredPlannedExercise,
} from '../store/types.js';
import { readReturnCap } from '../tools/plan-tools.js';
import { exerciseIdOf, ownerSessions, sharedWorkouts } from './next-exercise.js';
import {
  targetUnits,
  workOutOffer,
  type LiftFacts,
  type OfferedLoad,
  type OfferFacts,
  type OfferUnit,
  type TargetUnits,
} from './offered-load.js';
import { Refusal } from './workout-sessions.js';

/** New on every server start, so an offer made before a restart is never matched after it. */
const SERVER_RUN = randomUUID();

export async function readOfferedLoad(state: ServerState): Promise<OfferedLoad> {
  const offer = await readOffer(state);
  if (offer.kind === 'offer') return offer;
  const target = await readTargetUnits(state).catch(() => null);
  return target !== null && 'slots' in target ? { ...offer, slots: target.slots } : offer;
}

/** The units a load for the lift in hand goes to. A step down asks this too, and needs no plan. */
export async function readTargetUnits(state: ServerState): Promise<TargetUnits> {
  return targetUnits(await readLiftFacts(state));
}

async function readOffer(state: ServerState): Promise<OfferedLoad> {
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
  const openIds = ownerSessions(state).map(({ live }) => live.session!.sessionId);
  const returnLimit = await readReturnCap(state, row, openIds);
  const limitLbs = loadCeilingLbs({ lifterLimitLbs: state.config.loadLimitLbs });
  const gear = (await state.store.getTrainingProfile(LOCAL_USER_ID))?.gear;
  // Last, with no wait after it, so the units are as they are now.
  const lift = await readLiftFacts(state);
  // One lift's number must never be offered with another lift's card.
  if (currentExercise(ownerSessions(state)) !== row.exerciseId) {
    throw new Refusal('exercise_changed', 'The exercise just changed. Read the snapshot again.');
  }
  const { firstLoadOn } = state;
  const own = { row, returnLimit, limitLbs, hasBar: gear?.bar === true, firstLoadOn };
  return { bootId: SERVER_RUN, ...own, ...lift };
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
  return { lift, stated, cards, units: readUnits(state) };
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
    (await sharedWorkouts(state, slots)).map((id) => readTodaysRows(state.store, id)),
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

function cardKey({ id, confirmedAt, card }: StoredExerciseSetup): unknown[] {
  return [id, confirmedAt, card?.units, card?.unitSlot, card?.coupling, card?.rigId];
}

/** A session idle for hours is not in the workout, so its unit reads as having none. */
function readUnits(state: ServerState): OfferUnit[] {
  const members = new Set(ownerSessions(state));
  return [...state.slots.values()].map((slot) => {
    const { slotId, client, live } = slot;
    const session = members.has(slot) ? live.snapshotSession() : undefined;
    return {
      slotId,
      connected: client.isConnected,
      isSetAside: isSetAside(state, slot),
      deviceId: live.snapshotDevice().deviceId,
      sessionId: session?.sessionId,
      exerciseId: session?.exerciseId,
      lastSetId: live.snapshotCompletedSets().at(-1)?.set.setId,
      openSetId: live.snapshotSet()?.setId,
    };
  });
}
