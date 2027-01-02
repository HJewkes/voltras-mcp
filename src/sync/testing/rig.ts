// The rigs of a made-up device, in memory (VW-1304).

import { RIG_KIND } from '../rig/columns.js';
import { type RigBody } from '../rig/schema.js';
import { type DeviceParkedList, type KindStore } from './device-store.js';
import { MemoryStore } from './memory-store.js';

export interface RigStore extends KindStore<RigBody> {
  /** Records a rig made here. */
  add(docId: string, body: RigBody): void;
}

export const rigStore = (parked: DeviceParkedList): RigStore =>
  new MemoryStore<RigBody>(
    {
      kind: RIG_KIND,
      isSent: () => true,
      ownedIds: () => new Set(),
      without: (body) => body,
    },
    parked,
  );
