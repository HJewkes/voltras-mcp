// Which slots share one bar right now (VW-1005).
//
// Two units on one bar must start, abort and release together: one side loaded
// and the other slack on a rigid bar is worse than either both loaded or both
// released. This module only answers "who is the partner"; it writes nothing.
//
// There is one pairing rule, the bilateral reconciler's: two live sets whose
// start times fall inside its window are one effort. A between-sets release
// still pending carries the partner it found at set end, so a pair stays a
// pair until both cables are released, even after both set records closed.

import { BILATERAL_PAIR_WINDOW_MS } from './bilateral-reconciler.js';

/** The slice of a slot the pairing reads. */
export interface PairSlot {
  readonly slotId: string;
  readonly live: {
    readonly set?: { readonly setId: string; readonly startedAt: string } | undefined;
  };
  readonly motorRelease?:
    | { readonly partner?: { readonly slotId: string } | undefined }
    | undefined;
}

export interface PairState {
  readonly slots: ReadonlyMap<string, PairSlot>;
}

/** Another slot's live set that started inside the reconciler's window of `startedAt`. */
export function findPartnerSet(
  state: PairState,
  slotId: string,
  startedAt: string,
): { slotId: string; setId: string } | undefined {
  const startedAtMs = Date.parse(startedAt);
  for (const other of state.slots.values()) {
    const set = other.live.set;
    if (other.slotId === slotId || set === undefined) continue;
    if (Math.abs(Date.parse(set.startedAt) - startedAtMs) <= BILATERAL_PAIR_WINDOW_MS) {
      return { slotId: other.slotId, setId: set.setId };
    }
  }
  return undefined;
}

/**
 * The other slots on the named slot's bar: a live partner set, or a pending
 * release that names one side as the other's partner. Empty for an unpaired slot.
 */
export function barPartners(state: PairState, slotId: string): string[] {
  const slot = state.slots.get(slotId);
  if (slot === undefined) return [];
  const partners = new Set<string>();
  const set = slot.live.set;
  const livePartner = set === undefined ? undefined : findPartnerSet(state, slotId, set.startedAt);
  if (livePartner !== undefined) partners.add(livePartner.slotId);
  const releasePartner = slot.motorRelease?.partner?.slotId;
  if (releasePartner !== undefined) partners.add(releasePartner);
  for (const other of state.slots.values()) {
    if (other.motorRelease?.partner?.slotId === slotId) partners.add(other.slotId);
  }
  partners.delete(slotId);
  return [...partners].filter((id) => state.slots.has(id));
}
