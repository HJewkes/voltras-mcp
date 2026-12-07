// The coach's notice for a set the return window could not refuse (VW-1024).
//
// `set.start` refuses Isokinetic and Isometric work inside a return window. A set the server did
// not start (auto-arm on the lifter's own reps, the guided-load bootstrap) is already under way
// when the server learns of it, so it is recorded as usual and never blocked or dropped. This
// subscriber tells the coach once, through the slot's channel, so the next set can be steered.

import { isMaxTestMode, openReEntryWindowEnd } from '../analytics/re-entry-window.js';
import { buildReturnWindowSetPayload } from './channel-payloads.js';
import { getSlot } from './server-state.js';
import type { SetStartSubscriber } from './set-start-seam.js';

export const noteReturnWindowSet: SetStartSubscriber = async (state, event) => {
  const live = getSlot(state, event.slotId).live;
  const set = live.snapshotSet();
  if (set?.setId !== event.setId || set.autoCreatedBy === undefined) return;
  const mode = live.snapshotDevice().trainingMode;
  if (mode === undefined || !isMaxTestMode(mode)) return;
  const windowEndsOn = await openReEntryWindowEnd(state.store, set.lifter);
  if (windowEndsOn === null) return;
  state.channels
    .forSlot(event.slotId)
    .publish(buildReturnWindowSetPayload({ setId: event.setId, mode, windowEndsOn }));
};
