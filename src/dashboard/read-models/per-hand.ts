import type { StoredSet } from '../../store/types.js';

/** Marks a set whose recorded load is one dumbbell of a pair. Any other set gets no key. */
export function perHandOf(set: Pick<StoredSet, 'loadBasis'>): { isPerHand?: true } {
  return set.loadBasis === 'dumbbell_each' ? { isPerHand: true } : {};
}
