// Which slots a load command would act on, a shared bar included (VW-1198).
//
// Two units on one bar must not be loaded one-sided, so a release still outstanding on one of
// them counts for the other. Two separate handles stay independent.

import { barLiftKind } from '../exercises/bar-lift.js';
import { log } from '../logger.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import { barPartners } from '../state/slot-pair.js';
import { sharedBarFor } from './bar-load-read.js';

/**
 * The named slots, plus every other slot with an unload outstanding that is on one bar with
 * them. `exerciseId` is the lift the call itself names, if any.
 */
export async function slotsWithTheirBar(
  state: ServerState,
  named: readonly SlotState[],
  exerciseId?: string,
): Promise<SlotState[]> {
  const others = [...state.slots.values()].filter(
    (slot) => slot.unloadHold !== undefined && !named.includes(slot),
  );
  if (others.length === 0 || named.length === 0) return [...named];
  return [...named, ...(await slotsSharingABar(state, named, others, exerciseId))];
}

/** Those of `others` that are on one bar with the named slots, or may be. */
export async function slotsSharingABar(
  state: ServerState,
  named: readonly SlotState[],
  others: readonly SlotState[],
  exerciseId?: string,
): Promise<SlotState[]> {
  const sharing = await Promise.all(
    others.map((other) => sharesBar(state, named, other, exerciseId)),
  );
  return others.filter((_, i) => sharing[i]);
}

/** The open or just-ended pair of sets says so, or else the lift: its setup card, or the catalog. */
async function sharesBar(
  state: ServerState,
  named: readonly SlotState[],
  other: SlotState,
  exerciseId: string | undefined,
): Promise<boolean> {
  if (barPartners(state, other.slotId).some((id) => named.some((slot) => slot.slotId === id))) {
    return true;
  }
  if (barLiftKind(exerciseId) !== null) return true;
  const slotIds = [...named, other].map((slot) => slot.slotId);
  try {
    return (await sharedBarFor(state, slotIds)) !== undefined;
  } catch (err) {
    log.warn('held release: the bar could not be read; treating the units as sharing one', err);
    return true;
  }
}
