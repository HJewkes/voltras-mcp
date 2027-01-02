// A made-up workout for tests. Every id, load and time here is invented.

import { WORKOUT_COLUMNS, type SyncedRow, type WorkoutTable } from '../columns.js';
import { type WorkoutContents, type WorkoutSet } from '../schema.js';

const AT = '2026-03-02T12:00:00.000Z';

/** Every column of a row null, then the given ones. The caller supplies each column that may not be. */
function rowOf<Table extends WorkoutTable>(
  table: Table,
  values: Partial<SyncedRow<Table>>,
): SyncedRow<Table> {
  const nulls = Object.entries(WORKOUT_COLUMNS[table])
    .filter(([, rule]) => rule.use === 'synced' && !('carriedIn' in rule))
    .map(([name]) => [name, null]);
  return { ...Object.fromEntries(nulls), ...values } as SyncedRow<Table>;
}

export function madeUpSet(id: string, values: Partial<SyncedRow<'sets'>> = {}): WorkoutSet {
  return {
    row: rowOf('sets', {
      id,
      user_id: 'local',
      started_at: AT,
      ended_at: '2026-03-02T12:00:40.000Z',
      partial: 0,
      weight_lbs: 42.5,
      exercise_id: 'made-up-row',
      set_purpose: 'working',
      source: 'local',
      ...values,
    }),
    statedEffort: null,
    reps: [
      { id: `${id}-rep-1`, rep_index: 1, payload: '{"b":1.0, "a":"é"}' },
      { id: `${id}-rep-2`, rep_index: 2, payload: '{}' },
    ],
  };
}

export function madeUpWorkout(changes: Partial<WorkoutContents> = {}): WorkoutContents {
  return {
    deleted: false,
    session: {
      ...rowOf('sessions', { started_at: AT, user_id: 'local', source: 'local', kind: 'training' }),
      ended_at: '2026-03-02T13:00:00.000Z',
    },
    sets: [
      {
        ...madeUpSet('set-a', { rig_id: 'rig-1', limb: 'left', side: 'left' }),
        statedEffort: { kind: 'exact', rir: 2 },
      },
      { ...madeUpSet('set-b'), statedEffort: { kind: 'at_least', rir: 4 } },
      madeUpSet('set-c', { capture: 'logged', logged_reps: 8, settings_json: '{"z": 1, "a": 2}' }),
    ],
    deletedSets: [
      { id: 'set-gone-1', deletedAt: AT },
      { id: 'set-gone-2', deletedAt: AT },
    ],
    reports: [
      rowOf('self_reports', { id: 'report-1', user_id: 'local', kind: 'checkin', recorded_at: AT }),
      rowOf('self_reports', {
        id: 'report-2',
        user_id: 'local',
        set_id: 'set-a',
        kind: 'set_note',
        value_text: 'Grip slipped on the last one 💪',
        recorded_at: AT,
      }),
    ],
    links: [
      { target: 'planned_exercise', targetId: 'planned-1', assignedAt: AT },
      { target: 'workout_template', targetId: 'template-1', assignedAt: AT },
    ],
    deletedLinks: [
      { target: 'planned_exercise', targetId: 'planned-0', deletedAt: AT },
      { target: 'workout_template', targetId: 'template-0', deletedAt: AT },
    ],
    idleReps: [
      rowOf('idle_reps', { id: 'idle-1', observed_at: AT, weight_lbs: 20 }),
      rowOf('idle_reps', { id: 'idle-2', observed_at: AT, payload: '{}' }),
    ],
    rigs: [rowOf('rigs', { id: 'rig-1', user_id: 'local', name: 'Made-up bar', created_at: AT })],
    ...changes,
  };
}
