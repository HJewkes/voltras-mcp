// Which tables go with the file that fills a new device (VW-1304). Every table is named, so that one
// a later migration adds cannot travel, or stay behind, without anybody deciding it: a test compares
// this list with the real schema.

/**
 * `stays`: about this device alone, and wrong on another. `device_events` can say that a load may be
 * on a unit, `device_bindings` names the units of this device, and `ui_actions` is the trail of the
 * buttons pressed on it.
 */
type Fate = 'travels' | 'stays';

export const FIRST_COPY_TABLES: Readonly<Record<string, Fate>> = {
  accountability_state: 'travels',
  advisory_decisions: 'travels',
  block_schedules: 'travels',
  body_metrics: 'travels',
  commitments: 'travels',
  cue_state: 'travels',
  device_bindings: 'stays',
  device_events: 'stays',
  diet_phases: 'travels',
  disruption_windows: 'travels',
  exercise_baselines: 'travels',
  exercise_chapters: 'travels',
  exercise_setups: 'travels',
  exercise_substitutions: 'travels',
  failure_anchors: 'travels',
  goal_targets: 'travels',
  idle_reps: 'travels',
  import_batches: 'travels',
  isometric_measurements: 'travels',
  isometric_trials: 'travels',
  learned_rest: 'travels',
  limitations: 'travels',
  planned_exercises: 'travels',
  priorities: 'travels',
  program_assignments: 'travels',
  reps: 'travels',
  rigs: 'travels',
  rir_velocity_models: 'travels',
  self_reports: 'travels',
  sessions: 'travels',
  sets: 'travels',
  sync_deletions: 'travels',
  sync_docs: 'travels',
  sync_links: 'travels',
  sync_marks: 'travels',
  sync_notes: 'travels',
  // The pull position travels and lies past these documents, so the new device would never be given
  // them again. They hold only what the server said about its own versions.
  sync_parked: 'travels',
  // The server may hold this version without this device knowing. The new device must ask too.
  sync_sending: 'travels',
  sync_state: 'travels',
  sync_tidy: 'travels',
  training_blocks: 'travels',
  training_profile: 'travels',
  training_programs: 'travels',
  training_weeks: 'travels',
  ui_actions: 'stays',
  users: 'travels',
  weight_milestones: 'travels',
  workout_templates: 'travels',
};

export const STAYING_TABLES: readonly string[] = Object.entries(FIRST_COPY_TABLES)
  .filter(([, fate]) => fate === 'stays')
  .map(([name]) => name);
