import { type MergeNote } from '../document/version.js';
import { type DocumentRules } from '../engine/rules.js';
import { compareByRank } from '../protocol.js';
import { mergeFields, type Merged, type MergeSide } from '../workout/merge.js';
import { MEASUREMENT, RIG_DOCUMENT, type RigBody } from './schema.js';

/**
 * Takes each change that one side made. Where both changed the name or the measurement, the version
 * that reached the server last counts, and the other value goes in a note. A measurement is never
 * mixed from two.
 */
export function mergeRigs(
  base: RigBody | null,
  a: MergeSide<RigBody>,
  b: MergeSide<RigBody>,
): Merged<RigBody> {
  const [low, high] = compareByRank(a, b) <= 0 ? [a, b] : [b, a];
  const notes: MergeNote[] = [];
  const sides = { base: base ?? undefined, low: low.body, high: high.body };
  const body = mergeFields<RigBody>({ low, notes }, ['rig'], [MEASUREMENT], sides);
  return { body, notes };
}

/** Rigs, for the sync engine. */
export const RIG_RULES: DocumentRules<RigBody> = {
  type: RIG_DOCUMENT,
  merge: mergeRigs,
  choose: null,
  // A rig is one row, so there is none that a version could forget, or that could move.
  keepForgotten: (_local, pulled) => pulled,
  ownedIds: () => new Set(),
  deletedIds: () => new Set(),
  moves: null,
};
