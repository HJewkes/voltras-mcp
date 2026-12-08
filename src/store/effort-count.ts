// One set as the lifter did it, however many rows it was stored as (VW-1091).
//
// A set done on two units at once is stored as one row per unit, joined by
// `bilateralGroupId`. Every SET COUNT (weekly sets per muscle, `session.volume`'s
// set reads) counts that group once. Tonnage and reps stay per row: each row is
// one cable's real work.
//
// A one-unit set is its own effort whatever its limb says, so a left set and a
// right set done one after the other stay two sets, and a both-hands set stays one.

interface EffortBearing {
  id: string;
  bilateralGroupId?: string | null | undefined;
}

/** The key every row of one effort shares; rows outside a group are keyed by their own id. */
export function effortKeyOf(set: EffortBearing): string {
  const groupId = set.bilateralGroupId ?? undefined;
  return groupId === undefined ? `set:${set.id}` : `group:${groupId}`;
}

/** How many efforts these rows hold. */
export function countEfforts(sets: readonly EffortBearing[]): number {
  return new Set(sets.map(effortKeyOf)).size;
}
