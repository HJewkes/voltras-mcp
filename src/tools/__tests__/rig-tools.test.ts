// `exercise.record_rig` (VW-1107) against a real store. Every rig, lift and weight is invented.
//
// MUTATION CONTROL. A re-measure that writes a new row fails "re-measures a rig in place"; a
// re-measure that keeps the old friction fails "replaces the whole measurement"; an attach-only
// call that clears the weight fails "only attaches"; a rename through rigId fails "refuses to
// rename"; the schema's unknown-is-not-0 rules each fail one refusal below.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ExerciseRecordRigInput } from '../../schemas/exercise.js';
import type { ServerState } from '../../state/server-state.js';
import type { SqliteSessionStore } from '../../store/sqlite-store.js';
import { openSqliteTestStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID } from '../../store/types.js';
import { NO_CARD_TO_ATTACH, recordRig } from '../rig-tools.js';

const AT = '2026-03-02T12:00:00.000Z';
const LATER = '2026-03-09T12:00:00.000Z';

let dir: string;
let store: SqliteSessionStore;
let state: ServerState;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-rig-'));
  store = openSqliteTestStore({ path: join(dir, 'store.sqlite') });
  state = { store } as unknown as ServerState;
});

afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function fileCard(id: string, exerciseId: string, confirmedAt: string): Promise<void> {
  await store.putExerciseSetup({
    id,
    userId: LOCAL_USER_ID,
    exerciseId,
    detectedAt: AT,
    confirmedAt,
    card: { anchor: 'high', units: 2 },
  });
}

function refusalOf(input: unknown): string | undefined {
  const parsed = ExerciseRecordRigInput.safeParse(input);
  return parsed.success ? undefined : parsed.error.issues.map((i) => i.path.join('.')).join(',');
}

describe('exercise.record_rig', () => {
  it('records a rig nobody has weighed with no number at all', async () => {
    const result = await recordRig(state, { name: 'synthetic bar' }, AT);

    expect(result.recorded).toBe('new');
    expect(await store.getRig(result.rig.id)).toEqual({
      id: result.rig.id,
      userId: LOCAL_USER_ID,
      name: 'synthetic bar',
      createdAt: AT,
    });
    expect(result.note).toMatch(/never 0/);
  });

  it('re-measures a rig in place and says its sets are restated', async () => {
    const first = await recordRig(state, { name: 'synthetic bar' }, AT);

    const again = await recordRig(
      state,
      { rigId: first.rig.id, movingMassLbs: 9, uncertaintyLbs: 1, method: 'bar_lift_test' },
      LATER,
    );

    expect(again.recorded).toBe('remeasured');
    expect(await store.listRigs(LOCAL_USER_ID)).toEqual([
      expect.objectContaining({
        id: first.rig.id,
        movingMassLbs: 9,
        measuredAt: LATER,
        createdAt: AT,
      }),
    ]);
    expect(again.note).toMatch(/restated.*first weighing/);
  });

  it('replaces the whole measurement on a re-measure', async () => {
    const first = await recordRig(
      state,
      {
        name: 'synthetic bar',
        movingMassLbs: 9,
        frictionLbs: 2,
        uncertaintyLbs: 1,
        method: 'bar_lift_test',
      },
      AT,
    );

    await recordRig(state, { rigId: first.rig.id, movingMassLbs: 11, method: 'stated' }, LATER);

    const rig = await store.getRig(first.rig.id);
    expect(rig).toMatchObject({ movingMassLbs: 11, method: 'stated' });
    expect(rig).not.toHaveProperty('frictionLbs');
    expect(rig).not.toHaveProperty('uncertaintyLbs');
  });

  it('only attaches when a rigId comes with no mass, keeping the weight', async () => {
    await fileCard('synthetic-setup', 'vts-squat', AT);
    const first = await recordRig(
      state,
      { name: 'synthetic bar', movingMassLbs: 9, method: 'maker' },
      AT,
    );

    const again = await recordRig(
      state,
      { rigId: first.rig.id, exerciseIds: ['vts-squat'] },
      LATER,
    );

    expect(again.recorded).toBe('unchanged');
    expect(await store.getRig(first.rig.id)).toEqual(first.rig);
    expect(again.note).toMatch(/not measured/);
  });

  it("puts the rig on each lift's latest confirmed card and lists a lift with none", async () => {
    await fileCard('synthetic-older', 'vts-squat', AT);
    await fileCard('synthetic-newer', 'vts-squat', LATER);

    const result = await recordRig(state, {
      name: 'synthetic bar',
      exerciseIds: ['vts-squat', 'vts-row'],
    });

    expect(result.attached).toEqual([{ exerciseId: 'vts-squat', setupId: 'synthetic-newer' }]);
    expect(result.unattached).toEqual([{ exerciseId: 'vts-row', why: NO_CARD_TO_ATTACH }]);
    expect((await store.getExerciseSetup('synthetic-newer'))?.card?.rigId).toBe(result.rig.id);
    expect((await store.getExerciseSetup('synthetic-older'))?.card).not.toHaveProperty('rigId');
  });

  it('refuses to rename a rig, since a new bar is a new rig', async () => {
    const first = await recordRig(state, { name: 'synthetic bar' });

    await expect(
      recordRig(state, { rigId: first.rig.id, name: 'synthetic other bar' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(await store.listRigs(LOCAL_USER_ID)).toHaveLength(1);
  });

  it('refuses a rigId the store does not hold', async () => {
    await expect(recordRig(state, { rigId: 'synthetic-missing' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('exercise.record_rig input', () => {
  it('needs a name for a new rig', () => {
    expect(refusalOf({ movingMassLbs: 9, method: 'stated' })).toBe('name');
  });

  it('refuses a mass without its method, and a method without a mass', () => {
    expect(refusalOf({ name: 'x', movingMassLbs: 9 })).toBe('method');
    expect(refusalOf({ name: 'x', method: 'stated' })).toBe('method');
  });

  it('refuses friction, uncertainty or a date with no mass', () => {
    expect(refusalOf({ name: 'x', frictionLbs: 2 })).toBe('movingMassLbs');
    expect(refusalOf({ name: 'x', uncertaintyLbs: 2 })).toBe('movingMassLbs');
    expect(refusalOf({ name: 'x', measuredAt: AT })).toBe('movingMassLbs');
  });

  it('needs the uncertainty of a bar lift test', () => {
    expect(refusalOf({ name: 'x', movingMassLbs: 9, method: 'bar_lift_test' })).toBe(
      'uncertaintyLbs',
    );
  });

  it('accepts a counterweighted carriage and a stated weight with no uncertainty', () => {
    expect(refusalOf({ name: 'x', movingMassLbs: -3, method: 'stated' })).toBeUndefined();
  });
});
