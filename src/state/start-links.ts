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

/** The coach has asked for this link too, or it is gone: "End workout" may not take it back. */
export function forgetStartLink(state: ServerState, assignmentId: string): void {
  state.startLinks?.delete(assignmentId);
}

export function startLinksTo(state: ServerState, workoutTemplateId: string): StartLink[] {
  const links = [...(state.startLinks?.values() ?? [])];
  return links.filter((link) => link.workoutTemplateId === workoutTemplateId);
}
