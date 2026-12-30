// Which started workouts recorded nothing, so that "End workout" leaves them in the plan (VW-1174).

import { startLinksTo, type StartLink } from '../state/start-links.js';
import type { ActiveSession } from '../state/live-state.js';
import type { ServerState } from '../state/server-state.js';

/** An open session, and the workout it counts for. */
export interface OpenSession {
  session: ActiveSession;
  workoutTemplateId: string | null;
  /** Its stored link to that workout, or `undefined` when "End workout" has yet to make one. */
  assignmentId: string | undefined;
}

/**
 * The links to take back. A workout is all or nothing: one set on one unit keeps every link. The
 * store has the last word, because it also knows the sets of a session that has already ended.
 */
export async function findUnusedStartLinks(
  state: ServerState,
  open: readonly OpenSession[],
): Promise<StartLink[]> {
  const unused: StartLink[] = [];
  for (const workoutId of new Set(open.map(({ workoutTemplateId }) => workoutTemplateId))) {
    if (workoutId === null) continue;
    const links = startLinksTo(state, workoutId);
    const sessions = open.filter(({ workoutTemplateId }) => workoutTemplateId === workoutId);
    if (links.length === 0 || sessions.some((one) => isKept(one, links))) continue;
    if (await hasLoggedSet(state, links)) continue;
    unused.push(...links);
  }
  return unused;
}

/** The coach linked it, or a set has closed on it. A closed set may still be on its way to the store. */
function isKept({ session, assignmentId }: OpenSession, links: readonly StartLink[]): boolean {
  const isCoachLink =
    assignmentId !== undefined && !links.some((link) => link.assignmentId === assignmentId);
  return isCoachLink || session.setIds.length > 0;
}

/** A free-weight set is stored on a session of its own, so any logged since the start counts. */
async function hasLoggedSet({ store }: ServerState, links: readonly StartLink[]): Promise<boolean> {
  const from = links.map(({ startedAt }) => startedAt).sort()[0];
  const to = new Date(Date.now() + 1).toISOString();
  return (await store.findLastLoggedSet({ from, to })) !== undefined;
}
