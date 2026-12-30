// The start of a set, from the call until its set is open (VMCP-02.52, VW-1198).
//
// Starting the motor waits on Bluetooth with no time limit, and the SDK leaves a write that was
// on the wire at a link drop unsettled. So the latch can be cancelled from outside: a hung start
// must not keep the slot busy after a drop, or hold up a handover for ever. A start that was
// cancelled and then finishes opens no set.

import type { SlotState } from './server-state.js';

type LatchedSlot = Pick<SlotState, 'client' | 'setStartInFlight'>;

export interface SetStartLatch {
  /** Whether the start may go on: not cancelled, and the slot still has the client it began on. */
  stands(): boolean;
  /** Free the slot, unless a later start has it by now. */
  end(): void;
}

const latches = new WeakMap<object, object>();

export function beginSetStart(slot: LatchedSlot): SetStartLatch {
  const mine = {};
  const { client } = slot;
  latches.set(slot, mine);
  slot.setStartInFlight = true;
  const isMine = (): boolean => latches.get(slot) === mine;
  return {
    stands: () => isMine() && slot.client === client,
    end: () => {
      if (isMine()) cancelSetStart(slot);
    },
  };
}

export function cancelSetStart(slot: LatchedSlot): void {
  latches.delete(slot);
  slot.setStartInFlight = false;
}
