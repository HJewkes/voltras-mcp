// VW-1112: a cascade over both units of a shared bar reads back the load on the bar, and a
// load-limit refusal on a bar says what the per-unit limit comes to on it.
//
// The limit is still checked on each unit's own setting: these tests pin that a bar's weight,
// weighed, stated, unknown or mistyped, never changes what is refused or what is written.
// Fake units report back what they were sent; the store is a fake with one card and one rig.
// Every id, weight and limit is synthetic.

import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import type { StoredRig } from '../../store/types.js';

const FakeTrainingMode = {
  Idle: 0,
  WeightTraining: 1,
  ResistanceBand: 2,
  Rowing: 3,
  Damper: 4,
  CustomCurves: 6,
  Isokinetic: 7,
  Isometric: 8,
  0: 'Idle',
  1: 'WeightTraining',
  2: 'ResistanceBand',
  3: 'Rowing',
  4: 'Damper',
  6: 'CustomCurves',
  7: 'Isokinetic',
  8: 'Isometric',
} as const;

class FakeVoltraSDKError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

vi.mock('@voltras/node-sdk', () => ({
  TrainingMode: FakeTrainingMode,
  TrainingModeNames: FakeTrainingMode,
  VoltraSDKError: FakeVoltraSDKError,
  VoltraClient: class {},
}));

vi.mock('../../state/event-bridge.js', () => ({
  wireBridgeForSlot: vi.fn(() => vi.fn()),
}));

const { registerDeviceTools } = await import('../device-tools.js');
const { makeFakeLease, makeRecordingChannels } =
  await import('../../state/__tests__/fixtures/lease-fence.js');

const BAR_LIFT = 'vts-squat';
const CABLE_LIFT = 'cable-single-arm-row';
const RIG_ID = 'synthetic-rig';
const AT = '2026-03-02T12:00:00.000Z';

type Report = Record<string, number>;

/** A unit that reports back each setting it is sent, unless `silent`. */
function makeUnit() {
  const listeners = new Set<(report: Report) => void>();
  const unit = { silent: false };
  const report = async (key: string, value: number): Promise<void> => {
    if (!unit.silent) listeners.forEach((listener) => listener({ [key]: value }));
  };
  const client = {
    isConnected: true,
    connectionState: 'connected',
    connectedDeviceId: 'V-SYNTH',
    hasConfirmedState: true,
    motorState: 'unloaded',
    guidedLoadState: { phase: 'idle', countdownRemainingMs: null, fitnessModeRaw: null },
    setAdapter: vi.fn(),
    getAdapter: vi.fn(() => null),
    dispose: vi.fn(),
    setMode: vi.fn((mode: number) => report('trainingMode', mode)),
    setWeight: vi.fn((lbs: number) => report('baseWeight', lbs)),
    setChains: vi.fn((lbs: number) => report('chains', lbs)),
    setEccentric: vi.fn((lbs: number) => report('eccentric', lbs)),
    onGuidedLoadState: vi.fn(() => () => undefined),
    onSettingsUpdate: vi.fn((listener: (report: Report) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  return { unit, client };
}

function makeSlot(slotId: string, exerciseId: string) {
  const { unit, client } = makeUnit();
  return {
    slotId,
    unit,
    client,
    live: {
      session: undefined,
      snapshotSession: () => ({ sessionId: `sess-${slotId}`, exerciseId }),
      snapshotDevice: () => ({ connected: true, weightLbs: 20, trainingMode: 'WeightTraining' }),
      snapshotSet: () => undefined,
      markDisconnected: vi.fn(),
      takePendingDisconnectNotice: vi.fn(() => undefined),
    },
  };
}

type FakeSlot = ReturnType<typeof makeSlot>;

interface Rack {
  exerciseId?: string;
  /** The rig the card names; absent means the card names none. */
  rig?: Partial<StoredRig>;
  limitLbs?: number;
}

function rigOf(fields: Partial<StoredRig>): StoredRig {
  return { id: RIG_ID, userId: 'local', name: 'synthetic bar', createdAt: AT, ...fields };
}

function makeHarness({ exerciseId = BAR_LIFT, rig, limitLbs = 1000 }: Rack) {
  const slots = new Map<string, FakeSlot>([
    ['left', makeSlot('left', exerciseId)],
    ['right', makeSlot('right', exerciseId)],
  ]);
  const card = { anchor: 'low', units: 2, ...(rig !== undefined ? { rigId: RIG_ID } : {}) };
  const state = {
    slots,
    manager: { devices: [], scan: vi.fn(), connect: vi.fn(), disconnect: vi.fn() },
    lease: makeFakeLease(),
    channels: makeRecordingChannels(),
    config: { mountRatingLbs: undefined, loadLimitLbs: limitLbs },
    store: {
      listTrainingDayInstants: async () => [],
      getTrainingProfile: async () => null,
      listExerciseSetups: async () => [
        { id: 'setup-1', exerciseId, confirmedAt: AT, detectedAt: AT, card },
      ],
      getRig: async (id: string) => (rig !== undefined && id === RIG_ID ? rigOf(rig) : undefined),
    },
    lastSetEndedAtMs: new Map<string, number>(),
  };
  const placeholders = new Map<string, { callback: (args: unknown) => Promise<unknown> }>();
  const server = {
    tool: vi.fn((name: string, ...rest: unknown[]) => {
      const reg = {
        callback: rest[rest.length - 1] as (args: unknown) => Promise<unknown>,
        update: vi.fn((u: { callback?: (args: unknown) => Promise<unknown> }) => {
          if (u.callback) reg.callback = u.callback;
        }),
      };
      placeholders.set(name, reg);
      return reg;
    }),
  };
  for (const name of ['device.set_weight', 'bilateral.cascade']) {
    server.tool(name, () => undefined);
  }
  registerDeviceTools(server as never, state as never, placeholders as never);
  return { slots, placeholders };
}

interface Called {
  isError?: boolean;
  payload: Record<string, unknown>;
  weightWrites: number[][];
}

async function run(rack: Rack, tool: string, args: unknown, silent?: string): Promise<Called> {
  const h = makeHarness(rack);
  if (silent !== undefined) h.slots.get(silent)!.unit.silent = true;
  const result = (await h.placeholders.get(tool)!.callback(args)) as {
    isError?: boolean;
    content: { text: string }[];
  };
  const weightWrites = [...h.slots.values()].map((slot) =>
    (slot.client.setWeight as Mock).mock.calls.map((call) => call[0] as number),
  );
  return {
    isError: result.isError,
    payload: JSON.parse(result.content[0]!.text) as Record<string, unknown>,
    weightWrites,
  };
}

function cascadeAt(weightLbs: number) {
  return { mode: 'WeightTraining', weightLbs, eccentricOverloadLbs: 0, chainsLbs: 0 };
}

const WEIGHED: Partial<StoredRig> = {
  movingMassLbs: 14,
  uncertaintyLbs: 2,
  method: 'bar_lift_test',
  measuredAt: AT,
};

describe('bilateral.cascade reads back the load on a shared bar (VW-1112)', () => {
  it('says the unit setting first, then the estimate on a weighed bar', async () => {
    const { payload } = await run({ rig: WEIGHED }, 'bilateral.cascade', cascadeAt(40));

    expect(payload.barLoad).toMatchObject({
      text: '40 lb each, ≈ 94 lb on the bar',
      bar_lbs: 94,
      measured: true,
      unit_lbs: [40, 40],
    });
  });

  it('marks a stated weight as stated', async () => {
    const rig: Partial<StoredRig> = { movingMassLbs: 14, method: 'stated', measuredAt: AT };

    const { payload } = await run({ rig }, 'bilateral.cascade', cascadeAt(40));

    expect((payload.barLoad as { text: string }).text).toBe(
      '40 lb each, ≈ 94 lb on the bar (stated)',
    );
  });

  it('gives no bar number for a rig nobody weighed, or a card that names none', async () => {
    for (const rack of [{ rig: {} }, {}]) {
      const { payload } = await run(rack, 'bilateral.cascade', cascadeAt(40));

      expect(payload.barLoad).toMatchObject({ text: '40 lb each, bar weight not measured' });
      expect(payload.barLoad).not.toHaveProperty('bar_lbs');
    }
  });

  it('gives no total when a unit did not read its setting back', async () => {
    const { payload } = await run({ rig: WEIGHED }, 'bilateral.cascade', cascadeAt(40), 'right');

    expect(payload.barLoad).toMatchObject({
      text: '40 + ? lb: a unit did not read back its setting, treat the bar as loaded',
      unit_lbs: [40, null],
    });
    expect(payload.barLoad).not.toHaveProperty('bar_lbs');
  });

  it('adds nothing to a cascade on a lift that is not a shared bar', async () => {
    const { payload } = await run({ exerciseId: CABLE_LIFT }, 'bilateral.cascade', {
      ...cascadeAt(40),
    });

    expect(payload).not.toHaveProperty('barLoad');
  });
});

describe('the load limit on a shared bar stays per unit (VW-1112)', () => {
  it('refuses on the per-unit setting and says what the limit comes to on a weighed bar', async () => {
    const out = await run({ rig: WEIGHED, limitLbs: 50 }, 'bilateral.cascade', cascadeAt(60));

    expect(out.isError).toBe(true);
    expect(out.payload.code).toBe('LOAD_LIMIT_EXCEEDED');
    expect(out.payload.message).toContain('over the load limit of 50 lb');
    expect(out.payload.message).toMatch(
      /The limit is per unit\. These units share one bar, so both at 50 lb each is ≈ 114 lb on the bar\.$/,
    );
    expect(out.weightWrites).toEqual([[], []]);
  });

  it('says the bar weight is not measured, with no bar number, on an unweighed bar', async () => {
    const out = await run({ rig: {}, limitLbs: 50 }, 'device.set_weight', {
      slot: 'left',
      lbs: 60,
    });

    expect(out.payload.code).toBe('LOAD_LIMIT_EXCEEDED');
    expect(out.payload.message).toMatch(
      /both at 50 lb each is 100 lb of cable plus the bar \(bar weight not measured\)\.$/,
    );
    expect(out.payload.message).not.toContain('≈');
    expect(out.weightWrites).toEqual([[], []]);
  });

  it('keeps the refusal words unchanged off a shared bar', async () => {
    const out = await run(
      { exerciseId: CABLE_LIFT, limitLbs: 50 },
      'bilateral.cascade',
      cascadeAt(60),
    );

    expect(out.payload.code).toBe('LOAD_LIMIT_EXCEEDED');
    expect(out.payload.message).not.toContain('per unit');
  });

  it('lets a per-unit setting under the limit through, though the bar total is over it', async () => {
    const out = await run({ rig: WEIGHED, limitLbs: 50 }, 'bilateral.cascade', cascadeAt(40));

    expect(out.isError).toBeUndefined();
    expect(out.weightWrites).toEqual([[40], [40]]);
  });

  it('never lets a mistyped bar weight raise or lower what is written or refused', async () => {
    for (const movingMassLbs of [5000, -5000]) {
      const rig: Partial<StoredRig> = { movingMassLbs, method: 'stated', measuredAt: AT };

      const under = await run({ rig, limitLbs: 50 }, 'bilateral.cascade', cascadeAt(40));
      const over = await run({ rig, limitLbs: 50 }, 'bilateral.cascade', cascadeAt(60));

      expect(under.weightWrites).toEqual([[40], [40]]);
      expect(over.payload.code).toBe('LOAD_LIMIT_EXCEEDED');
      expect(over.weightWrites).toEqual([[], []]);
    }
  });
});
