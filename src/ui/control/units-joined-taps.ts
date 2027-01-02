// The answer to "how are the two units joined?" on the load card (VW-1298). It changes no unit, so
// one tap is enough, and it can be changed later on the lift.

import { createStore } from 'zustand/vanilla';

import { refreshSnapshot } from '../../dashboard/spa/refresh-snapshot';
import { dashboardStore } from '../../dashboard/spa/store';
import type { UnitsJoined } from '../../plan/units-joined.js';
import { isLocked, lockStore } from './control-lock';
import { READ_TIMEOUT_MS, sendCommand, within } from './send-command';

interface JoinedTaps {
  sending: UnitsJoined | null;
  /** Why the last answer was not saved: a refusal's code, or `not_saved`. */
  error: string | null;
}

export const joinedStore = createStore<JoinedTaps>()(() => ({ sending: null, error: null }));

export async function tellUnitsJoined(exerciseId: string, joined: UnitsJoined): Promise<void> {
  if (joinedStore.getState().sending !== null || isLocked(lockStore.getState())) return;
  joinedStore.setState({ sending: joined, error: null });
  const answer = await sendCommand('set-units-joined', { exerciseId, joined });
  await within(READ_TIMEOUT_MS, refreshSnapshot);
  // One that got no reply may be saved all the same: the card then no longer asks.
  const error = answer.outcome === 'refused' ? answer.error : 'not_saved';
  joinedStore.setState({ sending: null, error: answer.outcome === 'ok' ? null : error });
}

// What was said of one lift's question says nothing of the next.
dashboardStore.subscribe(({ snapshot }, { snapshot: before }) => {
  if (snapshot?.freshness?.exercise !== before?.freshness?.exercise) {
    joinedStore.setState({ error: null });
  }
});
