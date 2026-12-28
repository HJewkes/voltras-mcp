// What a replaying server says about the slots it rebuilt (VW-1060). Set on
// `ServerState.replay` at boot, and sent as part of every dashboard snapshot.

import type { LastKnown } from './replay-last-known.js';
import type { UnknownField } from './replay-unknown.js';

export interface ReplayRecord {
  /** The moment replayed, ISO 8601. */
  at: string;
  slots: Record<string, ReplaySlotRecord>;
}

export interface ReplaySlotRecord {
  /** What the store cannot answer. Such a field is missing or holds a default, never a fact. */
  unknown: readonly UnknownField[];
  /** Dated facts: true at their own time, and not a claim about `at`. */
  lastKnown: LastKnown;
}
