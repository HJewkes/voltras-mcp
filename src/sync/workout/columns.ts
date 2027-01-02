// Every column of every table a workout document carries, and what sync does with it (VW-1304).
//
// A test compares this list with a real store's schema, so a column added by a migration fails the
// build until someone decides here whether it travels. Adding a `synced` column changes the
// document: raise `WORKOUT_SCHEMA`, add an upgrade step and save a new example.
//
// `rigs` is not here on purpose. A rig is to travel as its own document (kind `rig`), so measuring
// one again changes that document and not every workout done on it.
//
// The change triggers are to be built from this same list (`syncedColumns`), so that whatever
// travels also marks its workout when it is edited.

import {
  carriedColumns,
  syncedColumnNames,
  type CarriedRow,
  type TableColumns,
  derived,
  implied,
  local,
  text,
  integer,
  jsonText,
  textOrNull,
  integerOrNull,
  realOrNull,
  jsonTextOrNull,
} from '../document/columns.js';

export { type ColumnRule } from '../document/columns.js';

export const WORKOUT_COLUMNS = {
  sessions: {
    id: implied, // the document id
    started_at: text,
    ended_at: textOrNull,
    exercise_id: textOrNull,
    exercise_name: textOrNull,
    notes: textOrNull,
    user_id: textOrNull,
    bilateral_group_id: textOrNull,
    source: text,
    catalog_version: textOrNull,
    diet_phase: textOrNull,
    lifter: textOrNull,
    pre_session_carbs_level: textOrNull,
    pre_session_carbs_hours_since_meal: realOrNull,
    kind: textOrNull,
    closed_by: textOrNull,
  },
  sets: {
    id: text,
    session_id: implied,
    user_id: textOrNull,
    started_at: text,
    ended_at: text,
    partial: integer,
    partial_reason: textOrNull,
    training_mode: textOrNull,
    weight_lbs: realOrNull,
    exercise_id: textOrNull,
    set_purpose: text,
    is_warmup: derived, // generated from set_purpose
    setup_id: derived, // ids are counters, so the same id can mean two benches on two devices
    set_index_in_session: integerOrNull,
    device_id: textOrNull,
    side: textOrNull,
    slot: textOrNull,
    bilateral_group_id: textOrNull,
    group_source: textOrNull,
    chains_lbs: realOrNull,
    damper_level: integerOrNull,
    eccentric_pct: realOrNull,
    inverse_chains_lbs: realOrNull,
    assist_mode: textOrNull,
    settings_json: jsonTextOrNull,
    settings_hash: textOrNull,
    firmware_rep_count: integerOrNull,
    firmware_peak_force_lbs: realOrNull,
    firmware_peak_power: realOrNull,
    firmware_time_to_peak_ms: integerOrNull,
    firmware_summary_duration_ms: integerOrNull,
    firmware_reps_json: jsonTextOrNull,
    sample_rate_hz: realOrNull,
    position_units: textOrNull,
    velocity_units: textOrNull,
    derive_version: textOrNull,
    auto_created_by: textOrNull,
    upgraded: integerOrNull,
    lifter: textOrNull,
    battery_pct: integerOrNull,
    rest_before_sec: realOrNull,
    source: text,
    kind: implied, // copied from the session
    effort_context_json: jsonTextOrNull,
    cue_record_json: jsonTextOrNull,
    capture: textOrNull,
    logged_reps: integerOrNull,
    stated_rir: { ...integerOrNull, carriedIn: 'statedEffort' },
    load_basis: textOrNull,
    purpose_stated: integerOrNull,
    limb: textOrNull,
    coupling: textOrNull,
    rig_id: textOrNull, // the id only; the rig travels as its own document
  },
  reps: {
    id: text,
    set_id: implied,
    rep_index: integer,
    payload: jsonText,
  },
  // Only the lifter's own answer travels. The verdict around it is worked out from the set again.
  failure_anchors: {
    id: local,
    user_id: derived,
    set_id: implied,
    exercise_id: derived,
    setup_id: derived,
    side: derived,
    lifter: derived,
    observed_at: derived,
    source: derived,
    terminal_velocity_mps: derived,
    load_lbs: derived,
    rep_count: derived,
    set_index_in_session: derived,
    session_position_sec: derived,
    filter_inputs_json: derived,
    filter_verdict: derived,
    filter_version: derived,
    self_reported_rir: { ...realOrNull, carriedIn: 'statedEffort' },
  },
  // Rows of kind `rir` are left out of `reports`: `statedEffort` carries what they say.
  self_reports: {
    id: text,
    user_id: text,
    session_id: implied,
    set_id: textOrNull,
    muscle_group: textOrNull,
    kind: text,
    question_code: textOrNull,
    value_num: realOrNull,
    value_text: textOrNull,
    recorded_at: text,
  },
  program_assignments: {
    id: local, // two devices make the same link under different ids
    session_id: implied,
    planned_exercise_id: { ...textOrNull, carriedIn: 'links' },
    workout_template_id: { ...textOrNull, carriedIn: 'links' },
    assigned_at: { ...text, carriedIn: 'links' },
  },
  idle_reps: {
    id: text,
    user_id: textOrNull,
    session_id: implied,
    device_id: textOrNull,
    slot: textOrNull,
    side: textOrNull,
    observed_at: text,
    weight_lbs: realOrNull,
    payload: jsonTextOrNull,
  },
} as const satisfies TableColumns;

type Columns = typeof WORKOUT_COLUMNS;
export type WorkoutTable = keyof Columns;

/** One workout row, see `CarriedRow`. */
export type SyncedRow<Table extends WorkoutTable> = CarriedRow<Columns[Table]>;

/**
 * Every column whose edit changes the document, wherever the document carries it. This is the list
 * for change triggers. To build or read a row object use `rowColumns`.
 */
export const syncedColumns = (table: WorkoutTable): string[] =>
  syncedColumnNames(WORKOUT_COLUMNS[table]);

/** The columns in `SyncedRow<table>`: the synced ones, less those carried in another field. */
export const rowColumns = (table: WorkoutTable): ReturnType<typeof carriedColumns> =>
  carriedColumns(WORKOUT_COLUMNS[table]);
