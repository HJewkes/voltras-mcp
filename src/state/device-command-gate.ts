// Which device commands are running right now (VW-1143).
//
// A loan of the device (`WriteLease.borrow`) is refused while one runs, so a
// tap on a paired screen never lands in the middle of the coach's own change.

import type { WriteToolName } from '../actions/command-summary.js';

/**
 * Whether each write tool counts as a device command. `Record<WriteToolName, …>`
 * makes a new write tool a tsc error here until somebody chooses.
 *
 * `timer.wait` and the speech tools must stay `false`: they run through the
 * rest, and a rest is when a loan is wanted.
 */
export const DEVICE_COMMANDS: Readonly<Record<WriteToolName, boolean>> = {
  'device.scan': true,
  'device.set_passive_scan': true,
  'device.connect': true,
  'device.disconnect': true,
  'device.set_weight': true,
  'device.set_mode': true,
  'device.set_chains': true,
  'device.set_eccentric': true,
  'device.set_damper_level': true,
  'device.set_assist_mode': true,
  'device.set_band_max_force': true,
  'device.set_isokinetic_target_speed': true,
  'device.set_isokinetic_ecc_mode': true,
  'device.set_isokinetic_ecc_speed_limit': true,
  'device.set_isokinetic_ecc_const_weight': true,
  'device.set_isokinetic_ecc_overload_weight': true,
  'device.configure_isokinetic': true,
  'device.unload': true,
  'device.start_guided_load': true,
  'device.exit_guided_load': true,
  'device.enter_row_mode': true,
  'device.start_row': true,
  'device.send_raw': true,
  'bilateral.cascade': true,
  'bilateral.unload': true,
  'bilateral.start_guided_load': true,
  'slot.swap': true,
  'session.start': true,
  'session.end': true,
  'session.checkin': true,
  'session.set_exercise': true,
  'session.set_lifter': true,
  'session.mark_kind': true,
  'set.start': true,
  'set.end': true,
  'set.update': false,
  'set.log': false,
  'set.log_undo': false,
  'exercise.confirm_setup': false,
  'exercise.mark_new_chapter': false,
  'exercise.retire_chapter': false,
  'exercise.record_rig': false,
  'timer.wait': false,
  'timer.start': false,
  'timer.cancel': false,
  'debug.push_test_channel': false,
  'debug.confirm_channel': false,
  'system.speak': false,
  'system.listen_start': false,
  'system.listen_stop': false,
  'system.set_cues': false,
  'system.lease_acquire': false,
  'system.lease_release': false,
  'slot.identify': true,
  'slot.bind': true,
  'slot.unbind': true,
  'isometric.measure_hold': true,
  'isometric.measure_max': true,
  'isometric.measure_imbalance': true,
  'plan.program.create': false,
  'plan.program.archive': false,
  'plan.block.create': false,
  'plan.block.update': false,
  'plan.block.schedule': false,
  'plan.block.draft': false,
  'plan.block.answer_draft': false,
  'plan.block.roll_over': false,
  'plan.week.review': false,
  'plan.week.answer_change': false,
  'plan.week.create': false,
  'plan.week.update': false,
  'plan.week.skip': false,
  'plan.template.create': false,
  'plan.exercise.create': false,
  'plan.exercise.confirm_load': false,
  'plan.respond_deload_advisory': false,
  'plan.complete_workout': false,
  'plan.attach_to_session': false,
  'profile.set_training_background': false,
  'profile.set_diet_phase': false,
  'profile.log_bodyweight': false,
  'profile.set_weight_milestones': false,
  'profile.log_weekly_checkin': false,
  'profile.respond_recomp_advisory': false,
  'baselines.recalc': false,
  'rir_velocity.fit': false,
  'truecoach.import_week': false,
  'accountability.declare_commitment': false,
  'goal.declare_priorities': false,
  'goal.propose_targets': false,
  'goal.accept_target': false,
  'goal.retire': false,
  'goal.new_chapter': false,
  'goal.weekly_review': false,
  'mock.configure': false,
  'mock.inject_error': false,
};

export function isDeviceCommand(name: WriteToolName): boolean {
  return DEVICE_COMMANDS[name];
}

/** Counts device commands from the call until its handler settles. */
export class DeviceCommandGate {
  private running = 0;
  private readonly named = new Set<string>();

  isBusy(): boolean {
    return this.running > 0;
  }

  /** Whether the command that gave this name to {@link run} is running. */
  isRunning(name: string): boolean {
    return this.named.has(name);
  }

  /**
   * Calls `command` before the first await, so counting never delays a release. A `name` is for a
   * command that never runs beside itself.
   */
  async run<T>(command: () => Promise<T> | T, name?: string): Promise<T> {
    this.running += 1;
    if (name !== undefined) this.named.add(name);
    try {
      return await command();
    } finally {
      this.running -= 1;
      if (name !== undefined) this.named.delete(name);
    }
  }
}
