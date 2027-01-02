// Every column of every table a plan document carries, and what sync does with it (VW-1304).
//
// A test compares this list with a real store's schema. Adding a `synced` column changes the
// document: raise `PLAN_SCHEMA`, add an upgrade step and save a new example.

import {
  implied,
  integer,
  integerOrNull,
  jsonText,
  jsonTextOrNull,
  realOrNull,
  text,
  textOrNull,
  type CarriedRow,
  type TableColumns,
} from '../document/columns.js';

export const PLAN_COLUMNS = {
  training_programs: {
    id: implied, // the document id
    name: text,
    description: textOrNull,
    created_at: text,
    archived_at: textOrNull,
  },
  training_blocks: {
    id: text,
    program_id: implied,
    order_index: integer,
    name: text,
    focus: textOrNull,
    weeks_count: integer,
    notes: textOrNull,
  },
  block_schedules: {
    id: text,
    block_id: text,
    seq: integer,
    starts_on: textOrNull,
    weeks_count: integer,
    skips_json: jsonText,
    kind: text,
    reason: textOrNull,
    changed_by: text,
    declared_at: text,
  },
  training_weeks: {
    id: text,
    block_id: text,
    order_index: integer,
    name: textOrNull,
    phase_type: textOrNull,
    is_deload: integer,
    week_index: integerOrNull,
  },
  workout_templates: {
    id: text,
    week_id: text,
    day_label: textOrNull,
    name: text,
    notes: textOrNull,
    order_index: integer,
    external_id: textOrNull, // unique in the whole store, not only in its program
  },
  planned_exercises: {
    id: text,
    workout_template_id: text,
    exercise_id: text,
    order_index: integer,
    target_sets: integer,
    target_reps_low: integerOrNull,
    target_reps_high: integerOrNull,
    target_weight_lbs: realOrNull,
    target_rpe: realOrNull,
    rest_sec: integerOrNull,
    notes: textOrNull,
    target_tempo_json: jsonTextOrNull,
    target_rom_m: realOrNull,
    target_rir: realOrNull,
    training_intent: textOrNull,
    goal_kind: textOrNull,
    target_velocity_loss_pct: realOrNull,
    rest_learning: integer,
    external_id: textOrNull, // unique in the whole store, not only in its program
    target_weight_scale: textOrNull,
    load_reason_json: jsonTextOrNull,
    target_load_basis: textOrNull,
  },
} as const satisfies TableColumns;

export type PlanTable = keyof typeof PLAN_COLUMNS;

/** One plan row, see `CarriedRow`. */
export type PlanRow<Table extends PlanTable> = CarriedRow<(typeof PLAN_COLUMNS)[Table]>;
