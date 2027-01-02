// VW-1112: `plan.warmup_ramp` on a bar two units share, called through the registered tool.
//
// With a weighed bar each rung is a share of the load on the bar (2 × setting + bar), and each
// unit is set to (rung − bar) / 2: rounded DOWN, never under the unit's lightest setting, never
// over its heaviest, and never over the cable-only rung, so a bar weight only ever lightens a
// rung. With the bar weight unknown there is no conversion: the cable rungs and a plain note.
// Every weight here is synthetic.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ServerState } from '../../state/server-state.js';
import type { SetupCard, StoredRig } from '../../store/types.js';
import { perUnitForBarTarget } from '../../analytics/bar-target.js';
import { rampRows, registerWarmupRampTools, type WarmupRamp } from '../warmup-ramp-tools.js';

const NOW = '2026-07-25T12:00:00.000Z';
const AT = '2026-07-01T12:00:00.000Z';
const WEEKLY = Array.from({ length: 30 }, (_, i) =>
  new Date(Date.UTC(2026, 0, 1 + i * 7, 12)).toISOString(),
);
const BAR_LIFT = 'vts-squat';
const CABLE_LIFT = 'chest-press';
const RIG_ID = 'synthetic-rig';

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
});

afterAll(() => {
  vi.useRealTimers();
});

interface Rack {
  card?: Partial<SetupCard>;
  rig?: Partial<StoredRig>;
  /** A working set of the same lift earlier in the session, so the muscle is warm. */
  warm?: boolean;
}

function makeState({ card, rig, warm = false }: Rack): ServerState {
  const working = {
    id: 'earlier',
    sessionId: 'session-1',
    startedAt: AT,
    endedAt: AT,
    partial: false,
    exerciseId: BAR_LIFT,
    weightLbs: 40,
    reps: [{ id: 'r', setId: 'earlier', index: 0 }],
  };
  const setups =
    card === undefined
      ? []
      : [{ id: 'setup-1', exerciseId: BAR_LIFT, detectedAt: AT, confirmedAt: AT, card }];
  return {
    slots: new Map([
      ['primary', { slotId: 'primary', live: { session: { sessionId: 'session-1' } } }],
    ]),
    exercises: {
      getById: (id: string) =>
        ({
          [BAR_LIFT]: { id: BAR_LIFT, name: 'VTS Squat', muscleGroups: ['quads'], equipment: [] },
          [CABLE_LIFT]: {
            id: CABLE_LIFT,
            name: 'Chest Press',
            muscleGroups: ['chest'],
            equipment: [],
          },
        })[id],
    },
    store: {
      getSetsForSession: (id: string) =>
        Promise.resolve(
          id === 'history-1'
            ? [working, { ...working, id: 'earlier-cable', exerciseId: CABLE_LIFT }]
            : warm
              ? [working]
              : [],
        ),
      getMostRecentSessionIdForExercise: () => Promise.resolve('history-1'),
      getTrainingProfile: () =>
        Promise.resolve({ declaredTier: 'intermediate', everPlateaued: true }),
      listSessionReviewRows: () => Promise.resolve([]),
      listTrainingDayInstants: () => Promise.resolve(WEEKLY),
      getSessionDateSpan: () =>
        Promise.resolve({ first: '2026-01-01T00:00:00.000Z', last: '2026-07-23T00:00:00.000Z' }),
      listExerciseSetups: () => Promise.resolve(setups),
      getRig: (id: string) =>
        Promise.resolve(
          rig !== undefined && id === RIG_ID
            ? { id: RIG_ID, userId: 'local', name: 'synthetic bar', createdAt: AT, ...rig }
            : undefined,
        ),
    },
  } as unknown as ServerState;
}

/** Call `plan.warmup_ramp` as a client would, through the registered tool. */
async function rampTool(rack: Rack, args: Record<string, unknown>): Promise<WarmupRamp> {
  let callback: ((input: unknown) => Promise<unknown>) | undefined;
  const placeholders = {
    get: () => ({
      update: (u: { callback: (input: unknown) => Promise<unknown> }) => {
        callback = u.callback;
      },
    }),
  };
  registerWarmupRampTools({} as never, makeState(rack), placeholders as never);
  const result = (await callback!(args)) as { isError?: boolean; content: { text: string }[] };
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text) as WarmupRamp;
}

const ON_RIG = { anchor: 'low', rigId: RIG_ID } as const;
const MEASURED: Partial<StoredRig> = {
  movingMassLbs: 14,
  uncertaintyLbs: 2,
  method: 'bar_lift_test',
  measuredAt: AT,
};

function stated(movingMassLbs: number): Partial<StoredRig> {
  return { movingMassLbs, method: 'stated', measuredAt: AT };
}

const weights = (ramp: WarmupRamp) => ramp.rows.map((row) => row.weightLbs);

describe('plan.warmup_ramp on a weighed shared bar (VW-1112)', () => {
  it('makes each rung a share of the load on the bar, rounded down per unit', async () => {
    const ramp = await rampTool(
      { card: ON_RIG, rig: MEASURED },
      { exerciseId: BAR_LIFT, workingWeightLbs: 40, workingWeightIs: 'each_unit' },
    );

    // 40 lb a unit and a 14 lb bar is 94 on the bar; the rungs are 58%, 70% and 87.5% of it.
    // 58.3% of 94 is 54.8 on the bar, (54.8 - 14) / 2 = 20.4 a unit, so 20.
    expect(weights(ramp)).toEqual([20, 25, 34]);
    expect(ramp.rows.map((row) => row.onBarLbs)).toEqual([54, 64, 82]);
    expect(ramp.barNote).toContain('about 14 lb (measured)');
  });

  it('is never heavier than the cable-only rung', async () => {
    const ramp = await rampTool(
      { card: ON_RIG, rig: MEASURED },
      { exerciseId: BAR_LIFT, workingWeightLbs: 40, workingWeightIs: 'each_unit' },
    );

    const cable = rampRows(40, 'intermediate').map((row) => row.weightLbs);
    weights(ramp).forEach((lbs, i) => expect(lbs).toBeLessThanOrEqual(cable[i]!));
  });

  it("never goes under the unit's lightest setting", async () => {
    const ramp = await rampTool(
      { card: ON_RIG, rig: MEASURED },
      { exerciseId: BAR_LIFT, workingWeightLbs: 10, workingWeightIs: 'each_unit' },
    );

    expect(weights(ramp)[0]).toBe(5);
    for (const lbs of weights(ramp)) expect(lbs).toBeGreaterThanOrEqual(5);
  });

  it("never goes over the unit's heaviest setting, though the cable-only rung would", async () => {
    const cable = rampRows(250, 'intermediate').map((row) => row.weightLbs);

    const ramp = await rampTool(
      { card: ON_RIG, rig: MEASURED },
      { exerciseId: BAR_LIFT, workingWeightLbs: 250, workingWeightIs: 'each_unit' },
    );

    expect(Math.max(...cable)).toBeGreaterThan(200);
    expect(Math.max(...weights(ramp))).toBe(200);
  });

  it('cannot be raised by a mistyped bar weight, however large either way', async () => {
    const cable = rampRows(40, 'intermediate').map((row) => row.weightLbs);

    for (const mass of [5000, -5000]) {
      const ramp = await rampTool(
        { card: ON_RIG, rig: stated(mass) },
        { exerciseId: BAR_LIFT, workingWeightLbs: 40, workingWeightIs: 'each_unit' },
      );

      weights(ramp).forEach((lbs, i) => {
        expect(lbs).toBeLessThanOrEqual(cable[i]!);
        expect(lbs).toBeGreaterThanOrEqual(5);
      });
    }
  });

  it('says a stated bar weight is stated', async () => {
    const ramp = await rampTool(
      { card: ON_RIG, rig: stated(14) },
      { exerciseId: BAR_LIFT, workingWeightLbs: 40, workingWeightIs: 'each_unit' },
    );

    expect(ramp.barNote).toContain('about 14 lb (stated)');
  });

  it('keeps a feel set at the working setting and gives the load on the bar beside it', async () => {
    const ramp = await rampTool(
      { card: ON_RIG, rig: MEASURED, warm: true },
      { exerciseId: BAR_LIFT, workingWeightLbs: 40, workingWeightIs: 'each_unit' },
    );

    expect(ramp.feelSetOnly).toBe(true);
    expect(ramp.rows).toEqual([expect.objectContaining({ weightLbs: 40, onBarLbs: 94 })]);
  });
});

describe('plan.warmup_ramp on a bar whose weight is not known (VW-1112)', () => {
  it('keeps the cable rungs, gives no load on the bar, and says why', async () => {
    const cable = rampRows(40, 'intermediate').map((row) => row.weightLbs);

    for (const rack of [{ card: ON_RIG, rig: {} }, { card: { anchor: 'low' as const } }, {}]) {
      const ramp = await rampTool(rack, {
        exerciseId: BAR_LIFT,
        workingWeightLbs: 40,
        workingWeightIs: 'each_unit',
      });

      expect(weights(ramp)).toEqual(cable);
      expect(ramp.rows.some((row) => row.onBarLbs !== undefined)).toBe(false);
      expect(ramp.barNote).toContain('the bar weight is not measured');
    }
  });

  it('adds nothing off a shared bar', async () => {
    const handles = await rampTool(
      { card: { anchor: 'low', coupling: 'independent', rigId: RIG_ID }, rig: MEASURED },
      { exerciseId: BAR_LIFT, workingWeightLbs: 40, workingWeightIs: 'each_unit' },
    );
    const cableLift = await rampTool({}, { exerciseId: CABLE_LIFT, workingWeightLbs: 40 });

    for (const ramp of [handles, cableLift]) {
      expect(weights(ramp)).toEqual(rampRows(40, 'intermediate').map((row) => row.weightLbs));
      expect(ramp).not.toHaveProperty('barNote');
    }
  });
});

describe('perUnitForBarTarget (VW-1112)', () => {
  const LADDER = { stepLbs: 1, minLbs: 5, maxLbs: 200 };

  it('gives no conversion at all for a bar nobody weighed', () => {
    expect(perUnitForBarTarget(94, undefined, LADDER, 40)).toEqual({
      kind: 'no_conversion',
      reason: 'no_rig',
    });
    expect(perUnitForBarTarget(94, {}, LADDER, 40)).toEqual({
      kind: 'no_conversion',
      reason: 'rig_not_weighed',
    });
  });

  it('rounds down to the step, and keeps within the unit and the ceiling', () => {
    const rig = { movingMassLbs: 14, method: 'bar_lift_test' } as const;

    expect(perUnitForBarTarget(55, rig, LADDER, 40)).toEqual({ kind: 'per_unit', weightLbs: 20 });
    expect(perUnitForBarTarget(60, rig, { ...LADDER, stepLbs: 5 }, 40)).toEqual({
      kind: 'per_unit',
      weightLbs: 20,
    });
    expect(perUnitForBarTarget(10, rig, LADDER, 40)).toEqual({ kind: 'per_unit', weightLbs: 5 });
    expect(perUnitForBarTarget(1000, rig, LADDER, 500)).toEqual({
      kind: 'per_unit',
      weightLbs: 200,
    });
    expect(perUnitForBarTarget(1000, rig, LADDER, 40)).toEqual({ kind: 'per_unit', weightLbs: 40 });
  });
});
