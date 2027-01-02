// The `ui_action` push event (VW-1129): the coach hears a change made on the dashboard.
//
// The builder takes a name, a surface, a session id, the rest seconds and whether a control
// tap was confirmed, never the submitted body or a result, so no body value, health value or
// load can reach the event.

import { log } from '../logger.js';
import type { UiActionSurface } from '../store/types.js';
import type { ChannelEvent, ChannelPublisher } from './channel-publisher.js';

/**
 * What each dashboard write says it did, without the surface or any submitted value.
 * Every allowlisted action, plan route, rest route and control command needs a line here.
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
  'plan.exercise.answer_load_basis': 'Dumbbell weight read as each or pair',
  'plan.exercise.delete': 'Planned exercise removed',
  'set.report_effort': 'Reps in reserve recorded',
  'set.clear_effort': 'Reps in reserve answer removed',
  'rest.extend': 'Rest extended by 30 s',
  'rest.skip': 'Rest skipped',
  'control.release_load': 'Load released on every unit',
  'control.connect': 'Units connected',
  'control.start_workout': 'Workout started',
  'control.continue_workout': 'Workout continued after a restart',
  'control.end_workout': 'Workout ended',
  'control.next_exercise': 'Moved to the next exercise',
  'control.skip_exercise': 'Exercise skipped',
  'control.apply_offered_load': 'Planned load set on the units',
  'control.step_load': 'Load changed by one step',
  'control.set_units_joined': 'Lifter said how the two units are joined for the lift',
  'control.set_first_load': 'First load of the lift set on the units',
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
  /** Control commands only: false when it may have changed something and nobody can say what. */
  confirmed?: boolean | undefined;
  /** Slots whose release was not confirmed. */
  unconfirmedSlots?: readonly string[] | undefined;
}

/** No `slot`: a dashboard tap comes from a person, not from a unit. */
export function buildUiActionPayload(input: UiActionEventInput): ChannelEvent {
  const { action, surface, sessionId, restRemainingS, confirmed } = input;
  const line = UI_ACTION_SUMMARIES[action];
  if (line === undefined) throw new Error(`no ui_action summary line for ${action}`);
  const rest = restRemainingS === undefined ? '' : `; ${String(restRemainingS)} s of rest left`;
  const done = `${line}${SURFACE_PHRASES[surface] ?? ''}${rest}`;
  return {
    meta: {
      source: 'voltras',
      event_type: 'ui_action',
      action,
      surface,
      ...(sessionId === undefined ? {} : { session_id: sessionId }),
      ...(restRemainingS === undefined ? {} : { rest_remaining_s: String(restRemainingS) }),
      ...(confirmed === undefined ? {} : { confirmed: String(confirmed) }),
    },
    content: JSON.stringify({ summary: confirmed === false ? notConfirmedLine(input) : done }),
  };
}

/** Names the tap, never what it was meant to do, so it cannot be read as done. */
function notConfirmedLine({ action, surface, unconfirmedSlots = [] }: UiActionEventInput): string {
  const tapped = action.replace(/^control\./, '').replaceAll('_', ' ');
  const units =
    unconfirmedSlots.length === 0 ? '' : ` No confirmation from: ${unconfirmedSlots.join(', ')}.`;
  return (
    `Not confirmed: "${tapped}" was tapped${SURFACE_PHRASES[surface] ?? ''}, and it may have ` +
    `changed something.${units} Read the current state before you do anything.`
  );
}

export function publishUiAction(channels: ChannelPublisher, input: UiActionEventInput): void {
  channels.publish(buildUiActionPayload(input));
}

export type CommandEventInput = Omit<UiActionEventInput, 'restRemainingS'> & { confirmed: boolean };

/**
 * Tell the coach how a control command ended (VW-1143). Call it once the command has finished.
 * It never throws, because the units have already moved or not: a failure is only logged.
 */
export function publishCommandEvent(
  channels: ChannelPublisher | undefined,
  read: () => CommandEventInput,
): void {
  if (channels === undefined) return;
  try {
    publishUiAction(channels, read());
  } catch (err) {
    log.warn('control: a command finished, but its ui_action event failed', err);
  }
}
