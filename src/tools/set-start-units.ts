// Which units `set.start` arms (VW-1054).
//
// Arming a unit nobody is holding is a safety problem, and on a one-unit lift
// the empty side's close also raised a left/right divergence. So a setup card
// can state how many units an exercise uses, and for one unit which slot, and
// `set.start` without a slot arms exactly that. An explicit slot, or an
// explicit request for two units, still wins. With no count stated nothing is
// guessed: the call behaves as it always has and says the count is unknown.
// The one exception is a catalog bar lift (VW-1097): the catalog says it is two
// units on one bar, so it arms both or, with one connected, neither.
//
// Only arming reads the card. Every release, unload and stop path ignores it,
// so a stop still reaches every unit whatever the card says.

import { getStatedUnits, type StatedUnits } from '../analytics/setup-cards.js';
import { barLiftKind } from '../exercises/bar-lift.js';
import { mapSdkError, UserFacingError } from '../errors.js';
import { log } from '../logger.js';
import { settleUnitUnload } from '../state/device-exit.js';
import { bindUnit, type BoundUnit } from '../state/device-load-marks.js';
import { PRIMARY_SLOT, getSlot, type ServerState } from '../state/server-state.js';
import { LOCAL_USER_ID } from '../store/types.js';
import { reportBar, type BarUnloadReport } from './bar-unload.js';

/** Why these units were armed. */
export type ArmReason =
  | 'explicit_slot'
  | 'caller_two_units'
  | 'setup_card'
  | 'catalog_bar_lift'
  | 'not_stated';

/** What `set.start` arms, and why; returned to the caller as `units`. */
export interface ArmPlan {
  armed: string[];
  stated: 1 | 2 | 'not_stated';
  why: ArmReason;
  note?: string;
}

export interface ArmRequest {
  slot?: string | undefined;
  units?: 2 | undefined;
}

export const UNITS_NOT_STATED_NOTE =
  'No setup card states whether this exercise uses one unit or two, so only the default ' +
  'slot was tried. Ask the lifter, then record it with exercise.confirm_setup ' +
  '(card.units, and card.unitSlot for one unit).';

/**
 * The units to arm. Pure: `stated` is the card's count, `connected` the slots
 * with a live unit, `exerciseId` the lift they are armed for. Throws when the
 * request cannot be met without arming a unit other than the one asked for.
 */
export function planArmedSlots(
  request: ArmRequest,
  stated: StatedUnits | undefined,
  connected: readonly string[],
  exerciseId?: string,
): ArmPlan {
  if (request.slot !== undefined && request.units === 2) {
    throw refusal('INVALID_INPUT', 'Pass a slot or units: 2, not both.');
  }
  if (request.slot !== undefined) return explicitSlotPlan(request.slot, stated);
  if (request.units === 2) return pairPlan('caller_two_units', connected);
  if (stated === undefined && barLiftKind(exerciseId) !== null) {
    return { ...pairPlan('catalog_bar_lift', connected), stated: 'not_stated' };
  }
  if (stated === undefined) return notStatedPlan(connected);
  if (stated.units === 2) return pairPlan('setup_card', connected);
  return { armed: [oneUnitSlot(stated.unitSlot, connected)], stated: 1, why: 'setup_card' };
}

function explicitSlotPlan(slot: string, stated: StatedUnits | undefined): ArmPlan {
  const plan: ArmPlan = {
    armed: [slot],
    stated: stated?.units ?? 'not_stated',
    why: 'explicit_slot',
  };
  const note = explicitSlotNote(slot, stated);
  return note === undefined ? plan : { ...plan, note };
}

function explicitSlotNote(slot: string, stated: StatedUnits | undefined): string | undefined {
  if (stated === undefined || slot === PRIMARY_SLOT) return undefined;
  if (stated.units === 2) {
    return `The setup card says this exercise uses two units; only ${slot} was armed.`;
  }
  return stated.unitSlot === slot
    ? undefined
    : `The setup card says this exercise uses only the ${stated.unitSlot} unit; ${slot} was armed as asked.`;
}

type PairReason = 'caller_two_units' | 'setup_card' | 'catalog_bar_lift';

const PAIR_ASK: Record<PairReason, string> = {
  caller_two_units: 'The call asks for two units',
  setup_card: 'The setup card asks for two units',
  catalog_bar_lift: 'This bar lift uses two units on one bar',
};

function pairPlan(why: PairReason, connected: readonly string[]): ArmPlan {
  if (connected.length !== 2) {
    throw refusal(
      'UNITS_NOT_CONNECTED',
      `${PAIR_ASK[why]} and ${String(connected.length)} is connected. Nothing was armed.`,
    );
  }
  return { armed: [...connected], stated: 2, why };
}

function notStatedPlan(connected: readonly string[]): ArmPlan {
  const plan: ArmPlan = { armed: [PRIMARY_SLOT], stated: 'not_stated', why: 'not_stated' };
  return connected.length > 1 ? { ...plan, note: UNITS_NOT_STATED_NOTE } : plan;
}

/** The card's slot; on a rig with only the default slot connected, that one unit. */
function oneUnitSlot(unitSlot: string, connected: readonly string[]): string {
  if (connected.includes(unitSlot)) return unitSlot;
  if (connected.length === 1 && connected[0] === PRIMARY_SLOT) return PRIMARY_SLOT;
  throw refusal(
    'UNITS_NOT_CONNECTED',
    `The setup card says this exercise uses the ${unitSlot} unit, which is not connected. ` +
      'Nothing was armed. Connect it, or pass a slot to arm another unit.',
  );
}

function refusal(code: string, message: string): UserFacingError {
  const err = new UserFacingError(message) as UserFacingError & { code: string };
  err.code = code;
  return err;
}

/** Slots with a live unit, in the order they were bound. */
export function connectedSlots(state: ServerState): string[] {
  return [...state.slots.values()].filter((s) => s.client.isConnected).map((s) => s.slotId);
}

/**
 * The exercise the units are looked up for: the named slot's session exercise,
 * or, with no slot, the one exercise every open session agrees on.
 */
export function sessionExercise(state: ServerState, slot: string | undefined): string | undefined {
  const slots =
    slot === undefined ? [...state.slots.values()] : [state.slots.get(slot)].filter((s) => !!s);
  const ids = new Set<string>();
  for (const s of slots) {
    const exerciseId = s?.live.session?.exerciseId;
    if (exerciseId !== undefined) ids.add(exerciseId);
  }
  return ids.size === 1 ? [...ids][0] : undefined;
}

/**
 * The stated unit count for an exercise, or `undefined` when none is known.
 * A failed read is logged and reads as not stated: it must never stop a set
 * closing, and with no count every caller keeps its old behaviour.
 */
export async function statedUnitsFor(
  state: ServerState,
  exerciseId: string | undefined,
): Promise<StatedUnits | undefined> {
  if (exerciseId === undefined) return undefined;
  try {
    return await getStatedUnits(state.store, { userId: LOCAL_USER_ID, exerciseId });
  } catch (err) {
    log.warn('setup card unit count could not be read; treating it as not stated', err);
    return undefined;
  }
}

/** Plan a `set.start` from the request, the card and the connected units. */
export async function planSetStart(state: ServerState, request: ArmRequest): Promise<ArmPlan> {
  const exerciseId = sessionExercise(state, request.slot);
  const stated = await statedUnitsFor(state, exerciseId);
  return planArmedSlots(request, stated, connectedSlots(state), exerciseId);
}

export interface PairStartResult<T> {
  sets: (T & { slot: string })[];
  failed?: { slot: string; code: string; message: string }[];
  warning?: string;
  unload?: BarUnloadReport;
}

/**
 * Start a set on each slot together. Every slot must have an open session
 * before either engages. If one side fails after the other engaged, every
 * slot is unloaded at once, since one side loaded on a shared bar is worse
 * than both released.
 */
export async function startOnSlots<T>(
  state: ServerState,
  slots: readonly string[],
  start: (slotId: string) => Promise<T>,
): Promise<PairStartResult<T>> {
  const missing = slots.filter((id) => state.slots.get(id)?.live.session === undefined);
  if (missing.length > 0) {
    throw refusal(
      'NO_ACTIVE_SESSION',
      `No session is active on ${missing.join(', ')}. Nothing was armed. Call session.start there first.`,
    );
  }
  const units = slots.map((slotId) => bindUnit(getSlot(state, slotId)));
  const settled = await Promise.allSettled(slots.map((slotId) => start(slotId)));
  const sets: (T & { slot: string })[] = [];
  const failed: { slot: string; code: string; message: string }[] = [];
  settled.forEach((outcome, i) => {
    const slot = slots[i]!;
    if (outcome.status === 'fulfilled') sets.push({ ...outcome.value, slot });
    else failed.push({ slot, ...mapSdkError(outcome.reason) });
  });
  if (failed.length === 0) return { sets };
  if (sets.length === 0) throw (settled[0] as PromiseRejectedResult).reason;
  return { sets, failed, ...(await unloadAfterHalfStart(state, units, sets)) };
}

/** Works from the units bound before either start, so one that is gone cannot hold up the other. */
async function unloadAfterHalfStart<T>(
  state: ServerState,
  units: readonly BoundUnit[],
  sets: readonly (T & { slot: string })[],
): Promise<{ warning: string; unload: BarUnloadReport }> {
  const sides = await Promise.all(units.map((unit) => settleUnitUnload(state, unit)));
  const unload = reportBar(state, units, sides);
  const open = sets.map((s) => s.slot).join(', ');
  const released =
    unload.warning === undefined
      ? 'unloaded. Tell the lifter the cable is released.'
      : `told to unload. ${unload.warning}`;
  return {
    warning:
      `One unit did not start, so every unit was ${released} ` +
      `The set on ${open} is still open: end it with set.end.`,
    unload,
  };
}
