// VW-1031: the read-back rules the tool-level tests cannot reach, driven
// against `cascadeAcrossSlots` with a short bound. The tool always requests
// all four setters; the helper accepts a partial plan, which is how a setting
// truly absent from the request shows up here.

import { describe, it, expect, vi } from 'vitest';

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: class VoltraSDKError extends Error {},
  TrainingMode: {
    Idle: 0,
    WeightTraining: 1,
    Damper: 4,
    Isokinetic: 7,
    0: 'Idle',
    1: 'WeightTraining',
    4: 'Damper',
    7: 'Isokinetic',
  },
}));

const { cascadeAcrossSlots } = await import('../bilateral-cascade.js');
const { TrainingMode } = await import('@voltras/node-sdk');

type Report = Record<string, number>;

/** A unit that reports `onModeChange` with each mode write and echoes the weight unless told not to. */
function makeTarget(onModeChange: Report, echoWeight = true) {
  const listeners = new Set<(report: Report) => void>();
  const emit = (report: Report): void => listeners.forEach((listener) => listener(report));
  const client = {
    setMode: vi.fn(async (mode: number) => emit({ trainingMode: mode, ...onModeChange })),
    setWeight: vi.fn(async (lbs: number) => (echoWeight ? emit({ baseWeight: lbs }) : undefined)),
    setEccentric: vi.fn(async () => undefined),
    setChains: vi.fn(async () => undefined),
    onSettingsUpdate: vi.fn((listener: (report: Report) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  return { slotId: 'left', client } as never;
}

const SHORT = { readBackTimeoutMs: 50 };

describe('VW-1031 — cascade read-back', () => {
  it('an eccentric left on the unit and absent from the request is a leftover', async () => {
    const target = makeTarget({ eccentric: 30, inverseChains: 0, chains: 0 });

    const [result] = await cascadeAcrossSlots(
      [target],
      { mode: TrainingMode.WeightTraining, weightLbs: 20 },
      false,
      SHORT,
    );

    expect(result.readBack?.leftover).toEqual(['eccentricOverloadLbs']);
  });

  it('a setting that does not add load in the target mode is not a leftover', async () => {
    const target = makeTarget({ eccentric: 0, chains: 0, inverseChains: 0, damperLevel: 6 });

    const [result] = await cascadeAcrossSlots(
      [target],
      { mode: TrainingMode.WeightTraining, weightLbs: 20 },
      false,
      SHORT,
    );

    expect(result.readBack?.leftover).toBeUndefined();
    expect(result.readBack?.unconfirmed).toBeUndefined();
  });

  it('a load setting the unit did not report after the writes reads unconfirmed', async () => {
    const target = makeTarget({});

    const [result] = await cascadeAcrossSlots(
      [target],
      { mode: TrainingMode.WeightTraining, weightLbs: 20 },
      false,
      SHORT,
    );

    expect(result.readBack?.unconfirmed).toEqual(['inverseChainsLbs']);
    expect(result.readBack?.eccentricOverloadLbs).toBe('unconfirmed');
  });

  it('a weight reported before the weight write is not its read-back', async () => {
    const target = makeTarget({ baseWeight: 50 }, false);

    const [result] = await cascadeAcrossSlots(
      [target],
      { mode: TrainingMode.WeightTraining, weightLbs: 20 },
      false,
      SHORT,
    );

    expect(result.readBack?.weightLbs).toBe('unconfirmed');
    expect(result.readBack?.timedOut).toBe(true);
  });
});
