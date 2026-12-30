// The links to a planned workout that "Start workout" made on the lifter's behalf (VW-1174).
//
// A stored link does not say who made it, and any link marks its workout done. These are kept in
// memory for as long as the sessions they belong to, so that "End workout" can take back a
// start that recorded nothing without ever taking back a link the coach made.

import type { ServerState } from './server-state.js';

export interface StartLink {
  assignmentId: string;
  sessionId: string;
  workoutTemplateId: string;
  /** When the session started. */
  startedAt: string;
}

export function noteStartLink(state: ServerState, link: StartLink): void {
  state.startLinks ??= new Map();
  state.startLinks.set(link.assignmentId, link);
}

/**
 * The coach asks for this link too, so "End workout" may not take it back. Call it in the same tick
 * as the store call that finds the link: a wait between the two would let the link go in between.
 */
export function forgetStartLink(
  state: ServerState,
  link: { sessionId: string; workoutTemplateId?: string | undefined },
): void {
  for (const { assignmentId, sessionId, workoutTemplateId } of state.startLinks?.values() ?? []) {
    if (sessionId !== link.sessionId || workoutTemplateId !== link.workoutTemplateId) continue;
    state.startLinks?.delete(assignmentId);
  }
}

export function startLinksTo(state: ServerState, workoutTemplateId: string): StartLink[] {
  const links = [...(state.startLinks?.values() ?? [])];
  return links.filter((link) => link.workoutTemplateId === workoutTemplateId);
}
