// The session totals when two units did the work (VW-1176). Each unit logs its own session and
// the page opens one, so the header used to show one cable's volume as the whole. Every load here
// is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type StoredSet } from '../../store/types.js';
import { buildSessionSummary } from '../read-models/session-summary.js';
import { headerTotals, type HeaderTotals } from '../../ui/summary/session-summary-model.js';

const AT = Date.parse('2026-03-18T12:00:00.000Z');
const BAR = 'vts-squat';
const HANDLES = 'cable-chest-fly';
const LEFT = 'left-session';
const RIGHT = 'right-session';

let store: SessionStore;
let written = 0;

beforeEach(async () => {
  store = openTestStore();
  written = 0;
  for (const id of [LEFT, RIGHT]) {
    const startedAt = new Date(AT).toISOString();
    const endedAt = new Date(AT + 30 * 60_000).toISOString();
    await store.putSession({ kind: 'training', id, startedAt, endedAt, exerciseId: BAR });
  }
});

afterEach(async () => {
  await store.close();
});

type Row = Partial<Omit<StoredSet, 'reps'>> & { count: number };

async function put(sessionId: string, exerciseId: string, { count, ...row }: Row): Promise<void> {
  written += 1;
  const at = new Date(AT + written * 60_000).toISOString();
  const base = { id: `set-${written}`, sessionId, exerciseId, userId: LOCAL_USER_ID };
  await store.putSet({
    ...base,
    startedAt: at,
    endedAt: at,
    partial: false,
    reps: [],
    loggedReps: count,
    firmwareRepCount: count,
    ...row,
  });
}

/** One set on two units, each row in its own unit's session. */
async function pair(exerciseId: string, left: Row, right: Row): Promise<void> {
  const bilateralGroupId = `pair-${written}`;
  await put(LEFT, exerciseId, { ...left, bilateralGroupId });
  await put(RIGHT, exerciseId, { ...right, bilateralGroupId });
}

async function totals(sessionId: string): Promise<HeaderTotals> {
  return headerTotals((await buildSessionSummary({ store, nameOf: () => undefined }, sessionId))!);
}

/** The totals from each unit's session, which must be the same. */
async function fromBothSides(): Promise<HeaderTotals> {
  const [left, right] = [await totals(LEFT), await totals(RIGHT)];
  expect(right).toEqual(left);
  return left;
}

describe('the session totals for work two units did (VW-1176)', () => {
  it('add both cables on a shared bar', async () => {
    await pair(BAR, { count: 12, weightLbs: 40 }, { count: 12, weightLbs: 40 });
    await pair(BAR, { count: 10, weightLbs: 40 }, { count: 10, weightLbs: 45 });

    expect(await fromBothSides()).toMatchObject({
      exerciseCount: 1,
      setCount: 2,
      totalReps: 22,
      volumeLbs: 960 + 850,
      leftOutLabel: null,
    });
  });

  it("add each side's own reps at its own load on separate handles", async () => {
    await pair(HANDLES, { count: 12, weightLbs: 20 }, { count: 10, weightLbs: 25 });

    expect(await fromBothSides()).toMatchObject({
      setCount: 1,
      totalReps: 12,
      volumeLbs: 240 + 250,
    });
  });

  it("use the bar's one count for both the reps and the volume when the units disagree", async () => {
    await pair(BAR, { count: 12, weightLbs: 40 }, { count: 10, weightLbs: 40 });

    expect(await fromBothSides()).toMatchObject({ totalReps: 10, volumeLbs: 800 });
  });

  it.each([
    ['a shared bar', BAR],
    ['separate handles', HANDLES],
  ])('leave a set out when one unit has a load and no reps, on %s', async (_, exerciseId) => {
    await pair(exerciseId, { count: 10, weightLbs: 40 }, { count: 0, weightLbs: 40 });

    expect(await fromBothSides()).toMatchObject({
      setCount: 1,
      totalReps: 10,
      volumeLbs: null,
      leftOutLabel: 'excl. 1 set missing one unit',
    });
  });

  it('count a pair once when one session holds both rows', async () => {
    const group = { bilateralGroupId: 'same-session' };
    await put(LEFT, HANDLES, { count: 12, weightLbs: 20, ...group });
    await put(LEFT, HANDLES, { count: 12, weightLbs: 20, ...group });

    expect(await totals(LEFT)).toMatchObject({ setCount: 1, totalReps: 12, volumeLbs: 480 });
  });

  it.each([
    ['the owner first', [undefined, 'guest']],
    ['the guest first', ['guest', undefined]],
  ])('add both units for each of two people in one session, %s', async (_, lifters) => {
    for (const lifter of lifters) {
      const who = lifter === undefined ? {} : { lifter };
      await pair(
        HANDLES,
        { count: 10, weightLbs: 20, ...who },
        { count: 10, weightLbs: 20, ...who },
      );
    }

    expect(await fromBothSides()).toMatchObject({
      setCount: 2,
      totalReps: 20,
      volumeLbs: 800,
      leftOutLabel: null,
    });
  });

  it('add both units when only one row was given to another lifter', async () => {
    await pair(HANDLES, { count: 10, weightLbs: 20 }, { count: 10, weightLbs: 20 });
    await store.patchSetLifter('set-2', 'guest');

    expect(await fromBothSides()).toMatchObject({ volumeLbs: 400, leftOutLabel: null });
  });

  it('never count a pair on two lifts when one row was moved to another lift', async () => {
    const group = { bilateralGroupId: 'split' };
    await put(LEFT, HANDLES, { count: 10, weightLbs: 20, ...group });
    await put(LEFT, 'cable-row', { count: 10, weightLbs: 20, ...group });

    expect(await totals(LEFT)).toMatchObject({
      volumeLbs: null,
      leftOutLabel: 'excl. 2 sets missing one unit',
    });
  });

  it('leave a set out, and say so, when the other load is not on record', async () => {
    await pair(BAR, { count: 12, weightLbs: 40 }, { count: 12, weightLbs: 40 });
    await pair(BAR, { count: 12, weightLbs: 40 }, { count: 12 });

    expect(await fromBothSides()).toMatchObject({
      setCount: 2,
      volumeLbs: 960,
      leftOutLabel: 'excl. 1 set missing one unit',
    });
  });

  it.each([
    ['a pair with no partner row', HANDLES, { bilateralGroupId: 'alone' }],
    ['a bar set with no pair at all', BAR, {}],
  ])('never double one unit to fill the gap: %s', async (_, exerciseId, extra) => {
    await put(LEFT, exerciseId, { count: 12, weightLbs: 40, ...extra });
    await put(LEFT, exerciseId, {
      count: 12,
      weightLbs: 40,
      ...extra,
      bilateralGroupId: 'alone-2',
    });

    expect(await totals(LEFT)).toMatchObject({
      setCount: 2,
      totalReps: 24,
      volumeLbs: null,
      leftOutLabel: 'excl. 2 sets missing one unit',
    });
  });

  it('call a pair with no load on either unit one unloaded set', async () => {
    await pair(HANDLES, { count: 12 }, { count: 12 });

    expect((await fromBothSides()).leftOutLabel).toBe('excl. 1 unloaded set');
  });
});

describe('the session totals for work one unit did (VW-1176)', () => {
  it('are its own, as before', async () => {
    await put(LEFT, HANDLES, { count: 12, weightLbs: 20 });
    await put(LEFT, HANDLES, { count: 10, weightLbs: 20 });

    expect(await totals(LEFT)).toMatchObject({
      setCount: 2,
      totalReps: 22,
      volumeLbs: 440,
      leftOutLabel: null,
    });
  });

  it.each(['left', 'both'] as const)(
    'are complete on a bar lift when the set was stated as worked by: %s',
    async (limb) => {
      await put(LEFT, BAR, { count: 12, weightLbs: 40, limb });

      expect(await totals(LEFT)).toMatchObject({ volumeLbs: 480, leftOutLabel: null });
    },
  );

  it('are complete on a bar lift whose card says one unit', async () => {
    const at = new Date(AT).toISOString();
    await store.putExerciseSetup({
      id: 'card',
      userId: LOCAL_USER_ID,
      exerciseId: BAR,
      label: 'synthetic',
      detectedAt: at,
      confirmedAt: at,
      clusterVersion: 'setup@1.0.0',
      card: { anchor: 'low', units: 1, unitSlot: 'left' },
    });
    await put(LEFT, BAR, { count: 12, weightLbs: 40 });

    expect(await totals(LEFT)).toMatchObject({ volumeLbs: 480, leftOutLabel: null });
  });
});
