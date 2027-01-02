// The summary of one finished workout, with its check-in (VW-120, VW-1131).

import {
  catalogNameLookup,
  hasCheckinStore,
  hasNextLoadStore,
  hasPlanStore,
  hasSessionStore,
  liftUnitsSource,
  type DashboardServerState,
} from './dashboard-state.js';
import {
  buildSessionSummary,
  resolveSummarySessionId,
  type SessionSummaryView,
} from './read-models/index.js';
import { readSessionCheckin } from './read-models/session-checkin.js';

/** `latest` names the last workout. Null when there is none, undefined when the store cannot say. */
export async function fetchSessionSummary(
  state: DashboardServerState,
  requestedId: string,
): Promise<SessionSummaryView | null | undefined> {
  const { store } = state;
  if (!hasPlanStore(store) || !hasSessionStore(store) || !hasNextLoadStore(store)) return undefined;
  const sessionId = await resolveSummarySessionId(store, requestedId);
  if (sessionId === undefined) return null;
  const summary = await buildSessionSummary(
    { store, nameOf: catalogNameLookup(state), units: liftUnitsSource(state) },
    sessionId,
  );
  if (summary === undefined) return null;
  const checkin = hasCheckinStore(store)
    ? await readSessionCheckin(store, sessionId, new Date())
    : undefined;
  return checkin === undefined ? summary : { ...summary, checkin };
}
