// The `VoiceWeightContext` the local weight fast-path drives (VMCP-02.87).
//
// Split from `voice-weight.ts` on purpose: `server-state.ts` imports
// `voice-tools.ts` (for the listener holder), so anything reachable from the
// fast-path orchestration must stay clear of `device-tools.ts` or the module
// graph closes a cycle through the device schemas. Only `client-connection`
// builds this, and only it pays that import cost.

import { captureDeviceHandlers, type ControlHandlers } from '../control/capture-device-handlers.js';
import { changeLoadBySpeech } from '../control/spoken-load.js';
import { readSlotLoadState } from '../state/load-state.js';
import type { ServerState } from '../state/server-state.js';
import { makeSpeaker } from './voice-safety.js';
import type { VoiceWeightContext } from './voice-weight.js';

/**
 * Build the fast-path hooks over live server state. A spoken change does not
 * pass `lease-guard.ts`: it runs on a loan of the units, as a tap does, so it is
 * refused while a screen has them and no other command runs during it (VW-1163).
 */
export function makeVoiceWeight(
  state: ServerState,
  say: VoiceWeightContext['say'] = makeReplySpeaker(state),
): VoiceWeightContext {
  let handlers: ControlHandlers | undefined;
  const slots = () => [...state.slots.values()];
  return {
    slots: () => slots().flatMap(({ client, slotId }) => (client.isConnected ? [slotId] : [])),
    change: async (ask) => {
      handlers ??= captureDeviceHandlers(state);
      return changeLoadBySpeech({ state, handlers }, ask);
    },
    isLifting: () =>
      slots().some((slot) => slot.live.set !== undefined || readSlotLoadState(slot) === 'loaded'),
    say,
  };
}

/** Waits its turn, so it never cuts the answer to a spoken stop. */
function makeReplySpeaker(state: ServerState): VoiceWeightContext['say'] {
  const speak = makeSpeaker(state, false);
  return (text) => void speak(text).catch(() => undefined);
}
