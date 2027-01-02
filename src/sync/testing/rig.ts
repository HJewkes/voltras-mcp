// A made-up rig document (VW-1304): the small kind that a workout names by its id. It stands in for
// the real one, so that tests can sync several kinds at once.

import { type DocumentRules } from '../engine/rules.js';
import { compareByRank } from '../protocol.js';
import { type DeviceParkedList } from './device-store.js';
import { MemoryStore } from './memory-store.js';

export interface RigBody {
  readonly name: string;
}

export const RIG_RULES: DocumentRules<RigBody> = {
  type: {
    kind: 'rig',
    schema: 1,
    upgrades: [],
    arrange: ({ name }) => ({ name }),
    problems: (body) =>
      typeof (body as RigBody | null)?.name === 'string' ? [] : ['body.name is not text'],
  },
  merge: (_base, a, b) => ({ body: (compareByRank(a, b) <= 0 ? b : a).body, notes: [] }),
  choose: null,
  keepForgotten: (_local, pulled) => pulled,
  ownedIds: () => new Set(),
  deletedIds: () => new Set(),
  moves: null,
};

export const rigStore = (parked: DeviceParkedList): MemoryStore<RigBody> =>
  new MemoryStore<RigBody>(
    {
      kind: RIG_RULES.type.kind,
      isSent: () => true,
      ownedIds: () => new Set(),
      without: (body) => body,
    },
    parked,
  );
