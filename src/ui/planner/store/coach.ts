// The coaching tools' functions take the server's whole state, and read two things of it: the store
// and the exercise list (VW-1298). The phone has no units to give them, so anything else throws.

import type { ServerState } from '../../../state/server-state.js';
import type { SessionStore } from '../../../store/types.js';
import type { PlannerDeps } from './reads.js';

export function coachState(
  { exercises }: Pick<PlannerDeps, 'exercises'>,
  store: SessionStore,
): ServerState {
  return new Proxy(
    { store, exercises },
    {
      get: (target, key) => {
        if (key in target) return Reflect.get(target, key) as unknown;
        throw new Error(
          `a coaching function asked for ${String(key)}, which the app does not have`,
        );
      },
    },
  ) as unknown as ServerState;
}
