// What the engine must know about one kind of document (VW-1304).

import { type DocumentType } from '../document/version.js';
import { carrySets, mergeWorkouts, type Merged, type MergeSide } from '../workout/merge.js';
import { WORKOUT_DOCUMENT, type WorkoutBody } from '../workout/schema.js';
import { goneSets, keepForgottenSets, liveSets, releaseSet } from '../workout/tombstones.js';

/** Every function is pure and gives every device the same answer. */
export interface DocumentRules<Body> {
  readonly type: DocumentType<Body>;
  /**
   * Merges two open versions. `base` is `null` when no shared version can be read. Answers `null`
   * when only the lifter can settle it.
   */
  readonly merge: (
    base: Body | null,
    a: MergeSide<Body>,
    b: MergeSide<Body>,
  ) => Merged<Body> | null;
  /**
   * The body that settles such a question: the one chosen, given those passed over. `null` for a
   * kind that always merges.
   */
  readonly choose:
    | ((chosen: Body, others: readonly { body: Body; receivedAt: string }[]) => Body)
    | null;
  /** `pulled` with the rows it forgot, or `pulled` itself when it forgot none. */
  readonly keepForgotten: (local: Body | null, pulled: Body) => Body;
  /** Ids of rows that may belong to one document only. For a workout, its sets. */
  readonly ownedIds: (body: Body) => ReadonlySet<string>;
  /** Ids of such rows that the body marks deleted. */
  readonly deletedIds: (body: Body) => ReadonlySet<string>;
  /** What to do when rows go from one document to another. `null` for a kind where none may. */
  readonly moves: RowMoves<Body> | null;
}

export interface RowMoves<Body> {
  /** The body without one of its rows, which another document now owns. */
  readonly release: (body: Body, id: string, at: string) => Body;
  /** `winner` with the edits that `loser`, another document, made to rows that are now `winner`'s. */
  readonly carry: (
    base: Body | null,
    winner: MergeSide<Body>,
    loser: MergeSide<Body>,
    ids: readonly string[],
  ) => Merged<Body>;
}

export const WORKOUT_RULES: DocumentRules<WorkoutBody> = {
  type: WORKOUT_DOCUMENT,
  merge: mergeWorkouts,
  choose: null,
  keepForgotten: keepForgottenSets,
  ownedIds: (body) => new Set(liveSets(body).keys()),
  deletedIds: (body) => new Set(goneSets(body).keys()),
  moves: {
    release: (body, id, at) => (body.deleted ? body : releaseSet(body, id, at)),
    carry: carrySets,
  },
};
