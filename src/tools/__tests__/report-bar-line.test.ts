// VW-1106: a shared bar in the session report reads as one line with the total first and
// what each unit was set to after it, and its rep band is judged once, on the bar's count.
// A stub store; every id and load is synthetic.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { describe, expect, it } from 'vitest';

import type { ServerState } from '../../state/server-state.js';
import { pairRows } from '../../store/__tests__/fixtures/bar-pairs.js';
import type { StoredPlannedExercise, StoredSet } from '../../store/types.js';
import { buildSessionResults } from '../report-tools.js';

const SESSION_ID = 'sess-bar';
const ENDED_AT = new Date(2026, 0, 5, 12, 0, 0).toISOString();

const BAND: StoredPlannedExercise = {
  id: 'pe-bar',
  workoutTemplateId: 'tpl-bar',
  exerciseId: 'vts-squat',
  orderIndex: 0,
  targetSets: 1,
  targetRepsLow: 9,
  targetRepsHigh: 12,
};

function inSession(rows: StoredSet[]): StoredSet[] {
  return rows.map((row) => ({ ...row, sessionId: SESSION_ID }));
}

function stateWith(rows: StoredSet[], planned?: StoredPlannedExercise): ServerState {
  return {
    config: { adapter: 'node' },
    store: {
      getSession: () => Promise.resolve({ id: SESSION_ID, startedAt: ENDED_AT, endedAt: ENDED_AT }),
      getSetsForSession: () => Promise.resolve(rows),
      getSetsInBilateralGroup: (groupId: string) =>
        Promise.resolve(rows.filter((row) => row.bilateralGroupId === groupId)),
      getSelfReportsForSession: () => Promise.resolve([]),
      getAssignmentsForSession: () =>
        Promise.resolve(
          planned === undefined
            ? []
            : [
                {
                  id: 'a1',
                  sessionId: SESSION_ID,
                  workoutTemplateId: 'tpl-bar',
                  assignedAt: ENDED_AT,
                },
              ],
        ),
      getAssignmentsForTemplate: async () => [],
      listAdvisoryDecisions: async () => [],
      getPlannedExercisesForTemplate: () => Promise.resolve(planned === undefined ? [] : [planned]),
      getPlannedExercise: () => Promise.resolve(undefined),
    },
    exercises: { getById: (id: string) => ({ id, name: 'VTS Squat' }) },
  } as unknown as ServerState;
}

describe('a shared bar in the session report (VW-1106)', () => {
  it('prints the total first and the two unit settings after it', async () => {
    const rows = inSession(
      pairRows({ key: 'a', startedAt: ENDED_AT, loads: [40, 45], coupling: 'rigid' }),
    );

    const results = await buildSessionResults(stateWith(rows), SESSION_ID);

    expect(results.exercises[0]?.result).toBe(
      '85 lb x 8 (40 lb + 45 lb) · bar weight not measured',
    );
  });

  it("judges the bar once, on the bar's count, against the rep band", async () => {
    const rows = inSession(
      pairRows({ key: 'b', startedAt: ENDED_AT, reps: [9, 8], coupling: 'rigid' }),
    );

    const results = await buildSessionResults(stateWith(rows, BAND), SESSION_ID);

    expect(results.exercises[0]?.result).toBe(
      '80 lb x 8 (2 × 40 lb) · bar weight not measured · units 9/8, counted 8 (left unit 9, right unit 8)\n' +
        'missed: 1 of 1 set below 9 reps',
    );
  });

  it('leaves two units on their own handles as an L and an R line', async () => {
    const rows = inSession(pairRows({ key: 'c', startedAt: ENDED_AT, coupling: 'independent' }));

    const results = await buildSessionResults(stateWith(rows), SESSION_ID);

    expect(results.exercises[0]?.result).toBe('L 40 lb x 8\nR 40 lb x 8');
  });
});
