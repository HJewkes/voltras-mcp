// The `ui_action` push event (VW-1129): the coach hears a change made on the dashboard.
//
// The builder takes a name, a surface, a session id and the rest seconds, never the
// submitted body, so no body or health value can reach the event.

import type { UiActionSurface } from '../store/types.js';
import type { ChannelEvent, ChannelPublisher } from './channel-publisher.js';

/**
 * What each dashboard write says it did, without the surface or any submitted value.
 * Every allowlisted action, plan route and rest route needs a line here.
 */
export const UI_ACTION_SUMMARIES: Readonly<Record<string, string>> = {
  'profile.log_bodyweight': 'Bodyweight logged',
  'profile.log_weekly_checkin': 'Weekly check-in logged',
  'session.checkin': 'Session check-in logged',
  'goal.accept_target': 'Goal target accepted',
  'goal.weekly_review': 'Weekly goal review answered',
  'plan.week.skip': 'Plan week skipped',
  'profile.respond_recomp_advisory': 'Recomposition advisory answered',
  'plan.respond_deload_advisory': 'Deload advisory answered',
  'session.mark_kind': 'Session kind marked',
  'profile.set_diet_phase': 'Diet phase set',
  'plan.program.create': 'Program created',
  'plan.workout.create': 'Workout added to the plan',
  'plan.exercise.create': 'Exercise added to the plan',
  'plan.exercise.reorder': 'Planned exercises reordered',
  'plan.exercise.update': 'Planned exercise changed',
  'plan.exercise.delete': 'Planned exercise removed',
  'set.report_effort': 'Reps in reserve recorded',
  'set.clear_effort': 'Reps in reserve answer removed',
  'rest.extend': 'Rest extended by 30 s',
  'rest.skip': 'Rest skipped',
  'control.next_exercise': 'Moved to the next exercise',
};

/**
 * The surface is the client's own label. `wall` is also the default and what an iPad
 * records, so it says no more than "the dashboard".
 */
const SURFACE_PHRASES: Partial<Record<UiActionSurface, string>> = {
  phone: ' from the phone',
  wall: ' from the dashboard',
};

export interface UiActionEventInput {
  action: string;
  surface: UiActionSurface;
  sessionId?: string | undefined;
  /** Rest actions only: seconds left on the ring after the tap. */
  restRemainingS?: number | undefined;
}

/** No `slot`: a dashboard tap comes from a person, not from a unit. */
export function buildUiActionPayload(input: UiActionEventInput): ChannelEvent {
  const { action, surface, sessionId, restRemainingS } = input;
  const line = UI_ACTION_SUMMARIES[action];
  if (line === undefined) throw new Error(`no ui_action summary line for ${action}`);
  const rest = restRemainingS === undefined ? '' : `; ${String(restRemainingS)} s of rest left`;
  return {
    meta: {
      source: 'voltras',
      event_type: 'ui_action',
      action,
      surface,
      ...(sessionId === undefined ? {} : { session_id: sessionId }),
      ...(restRemainingS === undefined ? {} : { rest_remaining_s: String(restRemainingS) }),
    },
    content: JSON.stringify({ summary: `${line}${SURFACE_PHRASES[surface] ?? ''}${rest}` }),
  };
}

export function publishUiAction(channels: ChannelPublisher, input: UiActionEventInput): void {
  channels.publish(buildUiActionPayload(input));
}
