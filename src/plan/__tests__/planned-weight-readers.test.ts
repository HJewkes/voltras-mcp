// Every reader of a planned weight, on one row nobody has explained (VW-1186): 80 on a shared
// bar, which could be each unit or both cables together. A reader that uses the number anyway can
// double what a person lifts. Every load here is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UNIT_LADDER } from '../../analytics/bar-target.js';
import { workOutOffer, type OfferFacts } from '../../control/offered-load.js';
import { buildSessionSummary } from '../../dashboard/read-models/session-summary.js';
import type { SessionSummaryExercise } from '../../dashboard/read-models/session-summary-view.js';
import { nextLoad } from '../../ui/summary/session-summary-model.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type StoredPlannedExercise } from '../../store/types.js';
import { plannedLoad } from '../../ui/planner/store/loads.js';
import { driftSetFor } from '../drift-set.js';
import type { LiftUnitsSource } from '../lift-units.js';
import { withPlannedLoad } from '../planned-load-read.js';
import { plannedUnitSetting } from '../planned-load.js';
import { statedPlannedLoad } from '../planned-weight-view.js';

vi.mock('@voltras/node-sdk', () => ({ VoltraSDKError: class extends Error {} }));

const { resolveWorkingLoad } = await import('../../tools/warmup-working-load.js');

const BAR = 'vts-squat';
const AT = '2026-03-02T12:00:00.000Z';
const UNMARKED: StoredPlannedExercise = {
  id: 'row',
  workoutTemplateId: 't',
  exerciseId: BAR,
  orderIndex: 0,
  targetSets: 1,
  targetRepsLow: 5,
  targetRepsHigh: 8,
  targetWeightLbs: 80,
};
const MARKED: StoredPlannedExercise = { ...UNMARKED, targetWeightScale: 'bar_total' };

let store: SessionStore;
let units: LiftUnitsSource;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-03-03T12:00:00.000Z'), toFake: ['Date'] });
  store = openTestStore();
  units = { store, exercises: { getById: () => undefined } };
  await store.putTrainingProgram({ id: 'p', name: 'p', createdAt: AT });
  const block = { id: 'b', programId: 'p', orderIndex: 0, name: 'b', weeksCount: 1 };
  await store.putTrainingBlock(block);
  await store.putTrainingWeek({ id: 'w', blockId: 'b', orderIndex: 0, isDeload: false });
  await store.putWorkoutTemplate({ id: 't', weekId: 'w', name: 't', orderIndex: 0 });
  const session = { id: 's', startedAt: AT, endedAt: AT, exerciseId: BAR, kind: 'training' };
  await store.putSession(session as never);
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

/** The session done with the plan's row, and one set that recorded `weightLbs`, or no load. */
async function summarise(
  row: StoredPlannedExercise,
  weightLbs?: number,
): Promise<SessionSummaryExercise> {
  await store.putPlannedExercise(row);
  const set = { id: 'set', sessionId: 's', exerciseId: BAR, userId: LOCAL_USER_ID, partial: false };
  const load = weightLbs === undefined ? {} : { weightLbs };
  await store.putSet({ ...set, ...load, startedAt: AT, endedAt: AT, reps: [], loggedReps: 6 });
  const summary = await buildSessionSummary({ store, units, nameOf: () => undefined }, 's');
  return summary!.exercises[0]!;
}

describe('an unexplained weight on a shared bar (VW-1186)', () => {
  it('gives no unit a setting', () => {
    const reading = plannedUnitSetting(UNMARKED, 'shared_bar', UNIT_LADDER);

    expect(reading).toEqual({ kind: 'no_load', reason: 'scale_unknown' });
  });

  it('gives the coach no load', async () => {
    expect((await withPlannedLoad(units, UNMARKED)).plannedLoad?.kind).toBe('no_load');
  });

  it('gives a message no load to state', () => {
    expect(statedPlannedLoad(UNMARKED, 'shared_bar')).toBeUndefined();
  });

  it('gives the screen no load to offer', () => {
    const facts = { row: UNMARKED, lift: 'shared_bar', units: [] } as unknown as OfferFacts;

    expect(workOutOffer(facts)).toMatchObject({ kind: 'none', reason: 'scale_unknown' });
  });

  it('is shown by the app as unclear', () => {
    const at = { exercise: undefined, isLater: false };

    expect(plannedLoad(UNMARKED, 'shared_bar', at)).toEqual({
      ...{ kind: 'unclear', lbs: 80 },
      asks: 'each_or_total',
    });
  });

  it('gives a warm-up nothing to climb to', async () => {
    await store.putPlannedExercise(UNMARKED);
    const input = { exerciseId: BAR, plannedExerciseId: UNMARKED.id } as never;

    const load = await resolveWorkingLoad(units as unknown as ServerState, input);

    expect(load.kind).toBe('ask');
  });

  it.each([80, 40])('is not compared with a set at %s on one unit', async (weightLbs) => {
    await summarise(UNMARKED, weightLbs);
    const sets = await store.getSetsForSession('s');

    expect(await driftSetFor({ units, history: store }, UNMARKED, sets)).toBeUndefined();
  });

  it('gives the session summary no next load when the session recorded none', async () => {
    const exercise = await summarise(UNMARKED);

    expect(exercise.progression).toMatchObject({ targetWeightLbs: null });
    expect(nextLoad(exercise)).toBeNull();
  });
});

describe('a planned weight in the session summary (VW-1186)', () => {
  it("is one unit's number when the row says it is the total", async () => {
    const exercise = await summarise(MARKED);

    expect(exercise.progression?.targetWeightLbs).toBe(40);
  });

  it('is not known without a way to look the lift up', async () => {
    await summarise(MARKED);

    const summary = await buildSessionSummary({ store, nameOf: () => undefined }, 's');

    expect(summary!.exercises[0]!.progression?.targetWeightLbs).toBeNull();
  });
});

/**
 * Every source file that names a planned weight, grouped by why it may. A new file fails the test below
 * until somebody says how it treats a number whose meaning is not known. A file that turns the
 * number into a load or a comparison goes through `src/plan/planned-load.ts` and gets a case above.
 */
const LISTED: readonly (readonly [string, readonly string[]])[] = [
  [
    'Checks the scale before the number becomes a load, a comparison or a word on a screen.',
    [
      'control/offered-load.ts',
      'dashboard/read-models/plan-tree.ts',
      'dashboard/read-models/session-plan.ts',
      'dashboard/read-models/session-summary.ts',
      'plan/drift-set.ts',
      'plan/planned-load-read.ts',
      'plan/planned-load.ts',
      'plan/planned-weight-view.ts',
      'tools/warmup-working-load.ts',
      'ui/plan-choice/changes.ts',
      'ui/planner/store/loads.ts',
    ],
  ],
  [
    'Prints or adds to a number the server has already checked.',
    [
      'dashboard/read-models/session-summary-view.ts',
      'dashboard/spa/planner/planner-model.ts',
      'ui/summary/session-summary-model.ts',
    ],
  ],
  [
    'Writes the number, or carries a write to the store.',
    [
      'actions/command-summary.ts',
      'dashboard/plan-api.ts',
      'dashboard/plan-targets.ts',
      'dashboard/spa/planner/PlanBuilderPage.tsx',
      'dashboard/spa/planner/planner-client.ts',
      'dashboard/spa/planner/target-fields.ts',
      'integrations/truecoach/instruction.ts',
      'plan/planned-scale.ts',
      'plan/todays-plan.ts',
      'schemas/plan.ts',
      'tools/coach-draft-write.ts',
      'tools/coach-week-write.ts',
      'tools/plan-tools.ts',
      'tools/truecoach-tools.ts',
      'ui/planner/store/dress.ts',
      'ui/planner/store/open-draft.ts',
    ],
  ],
  ['Writes what was lifted, with the scale it was lifted at.', ['plan/lifted-to-plan.ts']],
  [
    'Asks what an unmarked number counts, and stores the answer.',
    ['plan/load-basis-answer.ts', 'tools/plan-confirm-load.ts'],
  ],
  [
    'Keeps the number and its scale together, in the store or on the way to another device.',
    [
      'store/portable/anonymize-rules.ts',
      'store/sqlite-store.ts',
      'store/step-back-v56.ts',
      'store/types.ts',
      'sync/plan/columns.ts',
    ],
  ],
  [
    'Synthetic data or generated text.',
    [
      'docs/personas/plan.ts',
      'docs/skill-inventory-notes.ts',
      'docs/summary-preview-seed.ts',
      'ui/plan-choice/made-up/plans.ts',
      'ui/plan-choice/made-up/source.ts',
    ],
  ],
  [
    "Another number: one unit's guided load.",
    [
      'schemas/device.ts',
      'tools/device-handler-helpers.ts',
      'tools/device-tools.ts',
      'tools/guided-load-readback.ts',
    ],
  ],
  [
    "Another number: the live set's own target.",
    ['dashboard/spa/adapter.ts', 'ui/live/exercise-hero-view.ts'],
  ],
  ['Names it in a comment only.', ['store/working-sets.ts']],
];

describe('the files that name a planned weight (VW-1186)', () => {
  it('are all listed, with the reason each may', () => {
    const src = fileURLToPath(new URL('../../', import.meta.url));
    const naming = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => /\.tsx?$/.test(file) && !file.includes('__tests__/'))
      .filter((file) => /\b(targetWeightLbs|target_weight_lbs)\b/.test(read(src, file)))
      .sort();

    expect(naming).toEqual(LISTED.flatMap(([, files]) => files).sort());
  });
});

function read(src: string, file: string): string {
  return readFileSync(`${src}${file}`, 'utf8');
}
