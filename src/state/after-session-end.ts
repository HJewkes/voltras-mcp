// What runs once `session.end` has stored the session (VW-1301): the coach-results outbox on this
// server, a sync in the app.

import { log } from '../logger.js';
import type { ServerState } from './server-state.js';

export type AfterSessionEnd = (state: ServerState, sessionId: string) => Promise<void>;

/** In turn, and waited for. One that fails is logged: the session is already over and stored. */
export async function runAfterSessionEnd(state: ServerState, sessionId: string): Promise<void> {
  for (const step of state.afterSessionEnd ?? []) {
    try {
      await step(state, sessionId);
    } catch (err) {
      log.warn('a step after the end of a session failed; the session is stored', sessionId, err);
    }
  }
}
