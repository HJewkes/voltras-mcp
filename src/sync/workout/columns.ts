// Every column of every table a workout document carries, and what sync does with it (VW-1304).
//
// A test compares this list with a real store's schema, so a column added by a migration fails the
// build until someone decides here whether it travels. Adding a `synced` column changes the
// document: raise `WORKOUT_SCHEMA`, add an upgrade step and save a new example.
//
// The change triggers are to be built from this same list (`syncedColumns`), so that whatever
// travels also marks its workout when it is edited.

/**
 * What sync does with a column.
 *
 * - `synced`: the document carries it.
 * - `derived`: worked out on each device from what was synced. Never sent, never overwritten.
 * - `implied`: the document's own structure says it, such as the set a rep belongs to. A writer
 *   fills it in from there.
 * - `local`: means something on one device only.
 */
export type ColumnUse = 'synced' | 'derived' | 'implied' | 'local';

/**
 * How a value is carried. `json_text` is a string holding JSON, carried as its exact stored text:
 * never parse it and write it back, because that can change the text and so the hash.
 */
export type ColumnType = 'text' | 'json_text' | 'integer' | 'real';

/** Document fields that carry a column somewhere other than its table's own row. */
export type CarriedIn = 'statedEffort' | 'links';

export interface SyncedColumn {
  readonly use: 'synced';
  readonly type: ColumnType;
  /** True when the column may hold NULL, which the document writes as `null`. */
  readonly nullable: boolean;
  /** Set when the value is not in the row object but in this field of the document. */
  readonly carriedIn?: CarriedIn;
}

export interface UnsyncedColumn {
  readonly use: Exclude<ColumnUse, 'synced'>;
}

export type ColumnRule = SyncedColumn | UnsyncedColumn;

const derived = { use: 'derived' } as const;
const implied = { use: 'implied' } as const;
const local = { use: 'local' } as const;

const text = { use: 'synced', type: 'text', nullable: false } as const;
const integer = { use: 'synced', type: 'integer', nullable: false } as const;
const jsonText = { use: 'synced', type: 'json_text', nullable: false } as const;
const textOrNull = { use: 'synced', type: 'text', nullable: true } as const;
const integerOrNull = { use: 'synced', type: 'integer', nullable: true } as const;
const realOrNull = { use: 'synced', type: 'real', nullable: true } as const;
const jsonTextOrNull = { use: 'synced', type: 'json_text', nullable: true } as const;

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
    rig_id: textOrNull,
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
  rigs: {
    id: text,
    user_id: text,
    name: text,
    moving_mass_lbs: realOrNull,
    friction_lbs: realOrNull,
    uncertainty_lbs: realOrNull,
    method: textOrNull,
    measured_at: textOrNull,
    created_at: text,
  },
} as const satisfies Record<string, Record<string, ColumnRule>>;

type Columns = typeof WORKOUT_COLUMNS;
export type WorkoutTable = keyof Columns;

type CarriedValue<Rule> = Rule extends SyncedColumn
  ? (Rule['type'] extends 'text' | 'json_text' ? string : number) | NullIfNullable<Rule>
  : never;
type NullIfNullable<Rule extends SyncedColumn> = Rule['nullable'] extends true ? null : never;

type RowColumn<Table extends WorkoutTable> = {
  [Name in keyof Columns[Table]]: Columns[Table][Name] extends { readonly carriedIn: CarriedIn }
    ? never
    : Columns[Table][Name] extends SyncedColumn
      ? Name
      : never;
}[keyof Columns[Table]];

/**
 * One row as the document carries it: column names as in the store, every one present, NULL as
 * `null`. A column that is missing is a fault, never a NULL.
 */
export type SyncedRow<Table extends WorkoutTable> = {
  readonly [Name in RowColumn<Table>]: CarriedValue<Columns[Table][Name]>;
};

const rulesOf = (table: WorkoutTable): [string, ColumnRule][] =>
  Object.entries(WORKOUT_COLUMNS[table]);

/**
 * Every column whose edit changes the document, wherever the document carries it. This is the list
 * for change triggers, except that `rigs` gets none: its rows are only copied along with a set. To
 * build or read a row object use `rowColumns`.
 */
export function syncedColumns(table: WorkoutTable): string[] {
  return rulesOf(table)
    .filter(([, rule]) => rule.use === 'synced')
    .map(([name]) => name);
}

/** The columns in `SyncedRow<table>`: the synced ones, less those carried in another field. */
export function rowColumns(table: WorkoutTable): (SyncedColumn & { readonly name: string })[] {
  return rulesOf(table).flatMap(([name, rule]) =>
    rule.use === 'synced' && rule.carriedIn === undefined ? [{ name, ...rule }] : [],
  );
}
