// VW-1052: every device write that sets load passes the lifter's load limit.
//
// One table drives each path: an over-limit value is refused with the limit
// named and no write reaches the client, while an at-limit and a just-under
// value are not refused by the limit. Weight, chains and eccentric are checked
// as one combined peak against what the slot already holds; band and the
// isokinetic eccentric weights are checked on their own.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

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
const { makeVoiceWeight } = await import('../voice-weight-context.js');
const { createWeightFastPath } = await import('../voice-weight.js');
const { makeFakeLease, makeRecordingChannels } =
  await import('../../state/__tests__/fixtures/lease-fence.js');
const { DeviceCommandGate } = await import('../../state/device-command-gate.js');

const LIMIT = 100;

/** Passed as the limit to run with no limit set, as when VMCP_LOAD_LIMIT_LBS is unset. */
const NO_LIMIT = null;

/** Every client method that writes to the unit; a refusal must leave all of them uncalled. */
const WRITE_METHODS = [
  'setMode',
  'setWeight',
  'setChains',
  'setEccentric',
  'setBandMaxForce',
  'setIsokineticTargetSpeed',
  'setIsokineticEccMode',
  'setIsokineticEccSpeedLimit',
  'setIsokineticEccConstWeight',
  'setIsokineticEccOverloadWeight',
  'startGuidedLoad',
  'unloadDevice',
] as const;

type WriteMethod = (typeof WRITE_METHODS)[number];
type FakeClient = Record<WriteMethod, Mock> & Record<string, unknown>;

interface DeviceSettings {
  weightLbs?: number;
  chainSettingLbs?: number;
  eccentricPercentTenths?: number;
}

function makeFakeClient(): FakeClient {
  const writes = Object.fromEntries(
    WRITE_METHODS.map((name) => [name, vi.fn(async () => undefined)]),
  ) as Record<WriteMethod, Mock>;
  return {
    ...writes,
    isConnected: true,
    connectionState: 'connected',
    connectedDeviceId: 'V-TEST',
    hasConfirmedState: true,
    motorState: 'unloaded',
    guidedLoadState: { phase: 'idle', countdownRemainingMs: null, fitnessModeRaw: null },
    setAdapter: vi.fn(),
    getAdapter: vi.fn(() => null),
    dispose: vi.fn(),
    onGuidedLoadState: vi.fn(() => () => undefined),
    onSettingsUpdate: vi.fn(() => () => undefined),
  };
}

function makeSlot(slotId: string, device: DeviceSettings) {
  return {
    slotId,
    client: makeFakeClient(),
    live: {
      session: undefined,
      snapshotDevice: () => ({ connected: true, ...device }),
      snapshotSet: () => undefined,
      markDisconnected: vi.fn(),
      takePendingDisconnectNotice: vi.fn(() => undefined),
    },
  };
}

type FakeSlot = ReturnType<typeof makeSlot>;

function makeHarness(slots: Record<string, DeviceSettings>, limit: number | null = LIMIT) {
  const slotMap = new Map<string, FakeSlot>(
    Object.entries(slots).map(([id, device]) => [id, makeSlot(id, device)]),
  );
  const state = {
    slots: slotMap,
    manager: { devices: [], scan: vi.fn(), connect: vi.fn(), disconnect: vi.fn() },
    lease: { ...makeFakeLease(), isLent: () => false, commands: new DeviceCommandGate() },
    channels: makeRecordingChannels(),
    config: { mountRatingLbs: undefined, loadLimitLbs: limit ?? undefined },
    store: { listTrainingDayInstants: async () => [], getTrainingProfile: async () => null },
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
  for (const name of TOOL_NAMES) server.tool(name, () => undefined);
  registerDeviceTools(server as never, state as never, placeholders as never);
  return { state, slots: slotMap, placeholders };
}

const TOOL_NAMES = [
  'device.scan',
  'device.connect',
  'device.disconnect',
  'device.set_weight',
  'device.set_mode',
  'device.set_chains',
  'device.set_eccentric',
  'device.set_damper_level',
  'device.set_assist_mode',
  'device.set_band_max_force',
  'device.set_isokinetic_target_speed',
  'device.set_isokinetic_ecc_mode',
  'device.set_isokinetic_ecc_speed_limit',
  'device.set_isokinetic_ecc_const_weight',
  'device.set_isokinetic_ecc_overload_weight',
  'device.configure_isokinetic',
  'device.unload',
  'device.start_guided_load',
  'device.exit_guided_load',
  'device.enter_row_mode',
  'device.start_row',
  'device.get_state',
  'device.send_raw',
  'bilateral.cascade',
  'bilateral.start_guided_load',
  'slot.swap',
] as const;

interface Outcome {
  limit: number | null;
  code?: string;
  message?: string;
  clients: FakeClient[];
}

async function callTool(
  tool: string,
  args: unknown,
  slots: Record<string, DeviceSettings>,
  limit: number | null = LIMIT,
): Promise<Outcome> {
  const h = makeHarness(slots, limit);
  const result = (await h.placeholders.get(tool)!.callback(args)) as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  const payload = JSON.parse(result.content[0].text) as { code?: string; message?: string };
  const clients = [...h.slots.values()].map((slot) => slot.client);
  return result.isError === true ? { ...payload, limit, clients } : { limit, clients };
}

async function speak(lbs: number, device: DeviceSettings): Promise<Outcome> {
  const h = makeHarness({ primary: device });
  const events: Array<{ content: string; meta: Record<string, string> }> = [];
  const handle = createWeightFastPath(
    { publish: (event: (typeof events)[number]) => events.push(event) } as never,
    makeVoiceWeight(h.state as never),
  );
  await handle({
    command: { kind: 'absolute', lbs },
    transcript: `set it to ${lbs}`,
    sttModel: 'test',
    latencyMs: 0,
    audioDurationMs: 0,
  } as never);
  const clients = [h.slots.get('primary')!.client];
  const rejected = events.find((event) => event.meta.reason === 'set_failed');
  if (rejected === undefined) return { limit: LIMIT, clients };
  const detail = (JSON.parse(rejected.content) as { detail?: string }).detail ?? '';
  return { code: 'LOAD_LIMIT_EXCEEDED', message: detail, limit: LIMIT, clients };
}

/** Holds 60 lb, 20 lb chains and 10 lb eccentric overload: a 90 lb combined peak. */
const LOADED: DeviceSettings = { weightLbs: 60, chainSettingLbs: 20, eccentricPercentTenths: 100 };
const BARE: DeviceSettings = { weightLbs: 50, chainSettingLbs: 0, eccentricPercentTenths: 0 };

interface Path {
  name: string;
  /** Values for over the limit, exactly at it, and just under it. */
  values: [number, number, number];
  run: (value: number) => Promise<Outcome>;
  /** The write an allowed value reaches, when the path gets that far in this harness. */
  writes?: WriteMethod;
}

const one =
  (tool: string, field: string, device: DeviceSettings = BARE) =>
  (value: number) =>
    callTool(tool, { [field]: value }, { primary: device });

const PATHS: Path[] = [
  {
    name: 'device.set_weight (combined with held chains + eccentric)',
    values: [71, 70, 69],
    run: one('device.set_weight', 'lbs', LOADED),
    writes: 'setWeight',
  },
  {
    name: 'voice weight fast-path',
    values: [71, 70, 69],
    run: (lbs) => speak(lbs, LOADED),
    writes: 'setWeight',
  },
  {
    name: 'device.set_chains (combined with held weight + eccentric)',
    values: [31, 30, 29],
    run: one('device.set_chains', 'lbs', LOADED),
    writes: 'setChains',
  },
  {
    name: 'device.set_eccentric (combined with held weight + chains)',
    values: [21, 20, 19],
    run: one('device.set_eccentric', 'overloadLbs', LOADED),
    writes: 'setEccentric',
  },
  {
    // Band tops out at 70 lb, so this row runs under a lower limit.
    name: 'device.set_band_max_force (on its own, under a 60 lb limit)',
    values: [61, 60, 59],
    run: (lbs) => callTool('device.set_band_max_force', { lbs }, { primary: BARE }, 60),
    writes: 'setBandMaxForce',
  },
  {
    name: 'device.set_isokinetic_ecc_const_weight (on its own)',
    values: [101, 100, 99],
    run: one('device.set_isokinetic_ecc_const_weight', 'lbs'),
    writes: 'setIsokineticEccConstWeight',
  },
  {
    name: 'device.set_isokinetic_ecc_overload_weight (on its own)',
    values: [101, 100, 99],
    run: one('device.set_isokinetic_ecc_overload_weight', 'lbs'),
    writes: 'setIsokineticEccOverloadWeight',
  },
  {
    name: 'device.configure_isokinetic eccConstWeightLbs',
    values: [101, 100, 99],
    run: (lbs) =>
      callTool(
        'device.configure_isokinetic',
        { targetSpeedMmPerSec: 500, eccMode: 'constant', eccConstWeightLbs: lbs },
        { primary: BARE },
      ),
    writes: 'setIsokineticEccConstWeight',
  },
  {
    name: 'device.start_guided_load (target combined with held chains + eccentric)',
    values: [71, 70, 69],
    run: one('device.start_guided_load', 'targetWeightLbs', LOADED),
  },
  {
    name: 'bilateral.cascade (both sides)',
    values: [71, 70, 69],
    run: (lbs) =>
      callTool(
        'bilateral.cascade',
        { mode: 'WeightTraining', weightLbs: lbs, eccentricOverloadLbs: 10, chainsLbs: 20 },
        { left: BARE, right: BARE },
      ),
    writes: 'setWeight',
  },
  {
    name: 'bilateral.start_guided_load (both sides)',
    values: [71, 70, 69],
    run: (lbs) =>
      callTool(
        'bilateral.start_guided_load',
        { targetWeightLbs: lbs },
        { left: LOADED, right: LOADED },
      ),
  },
];

function expectRefused(outcome: Outcome): void {
  expect(outcome.code).toBe('LOAD_LIMIT_EXCEEDED');
  expect(outcome.message).toContain(`load limit of ${outcome.limit} lb`);
  for (const client of outcome.clients) {
    for (const method of WRITE_METHODS) expect(client[method]).not.toHaveBeenCalled();
  }
}

function expectNotRefusedByLimit(outcome: Outcome, writes: WriteMethod | undefined): void {
  expect(outcome.code).not.toBe('LOAD_LIMIT_EXCEEDED');
  if (writes === undefined) return;
  for (const client of outcome.clients) expect(client[writes]).toHaveBeenCalled();
}

describe('the load limit on every load-writing path (VW-1052)', () => {
  describe.each(PATHS)('$name', ({ values: [over, at, under], run, writes }) => {
    it('refuses a value over the limit, naming it, and writes nothing', async () => {
      expectRefused(await run(over));
    });

    it('allows a value exactly at the limit', async () => {
      expectNotRefusedByLimit(await run(at), writes);
    });

    it('allows a value just under the limit', async () => {
      expectNotRefusedByLimit(await run(under), writes);
    });
  });

  it('refuses a paired guided load on both sides when one side holds more chains', async () => {
    const outcome = await callTool(
      'bilateral.start_guided_load',
      { targetWeightLbs: 80 },
      { left: BARE, right: { ...BARE, chainSettingLbs: 30 } },
    );
    expectRefused(outcome);
  });

  it('assumes the device maximum for a weight the unit has not reported', async () => {
    const outcome = await callTool('device.set_chains', { lbs: 5 }, { primary: {} });
    expectRefused(outcome);
  });

  it('never clamps: the refused weight is not written at the limit instead', async () => {
    const outcome = await callTool('device.set_weight', { lbs: 150 }, { primary: BARE });
    expectRefused(outcome);
    expect(outcome.clients[0].setWeight).not.toHaveBeenCalledWith(LIMIT);
  });
});

/** Holds 150 lb with 50 lb chains: a 200 lb peak, already over the limit (set on the unit itself). */
const OVER: DeviceSettings = { weightLbs: 150, chainSettingLbs: 50, eccentricPercentTenths: 0 };

const cascadeTo = (weightLbs: number, chainsLbs: number, eccentricOverloadLbs = 0) => ({
  mode: 'WeightTraining',
  weightLbs,
  eccentricOverloadLbs,
  chainsLbs,
});

describe('lowering a load that is already over the limit (VW-1052)', () => {
  it('lets the weight come down even while the unit stays over', async () => {
    const outcome = await callTool('device.set_weight', { lbs: 120 }, { primary: OVER });
    expectNotRefusedByLimit(outcome, 'setWeight');
  });

  it('lets chains go to zero when the weight has not been reported', async () => {
    const outcome = await callTool('device.set_chains', { lbs: 0 }, { primary: {} });
    expectNotRefusedByLimit(outcome, 'setChains');
  });

  it('lets an eccentric overload go to zero or assisted when nothing has been reported', async () => {
    expectNotRefusedByLimit(
      await callTool('device.set_eccentric', { overloadLbs: 0 }, { primary: {} }),
      'setEccentric',
    );
    expectNotRefusedByLimit(
      await callTool('device.set_eccentric', { overloadLbs: -20 }, { primary: {} }),
      'setEccentric',
    );
  });

  it('lets a cascade lower every setting on both sides while both stay over', async () => {
    const outcome = await callTool('bilateral.cascade', cascadeTo(120, 0), {
      left: OVER,
      right: OVER,
    });
    expectNotRefusedByLimit(outcome, 'setWeight');
  });

  it('refuses trading chains for weight at the same over-limit peak', async () => {
    const outcome = await callTool('bilateral.cascade', cascadeTo(200, 0), {
      left: OVER,
      right: OVER,
    });
    expectRefused(outcome);
  });

  it('refuses a cascade whose writes could pass through a higher peak on the way down', async () => {
    // 40 + 40 chains now, 80 + 0 after: both 80 lb, but 80 + 40 chains in between.
    const before: DeviceSettings = {
      weightLbs: 40,
      chainSettingLbs: 40,
      eccentricPercentTenths: 0,
    };
    const outcome = await callTool('bilateral.cascade', cascadeTo(80, 0), {
      left: before,
      right: before,
    });
    expectRefused(outcome);
  });

  it('writes neither side when one side only lowers and the other raises past the limit', async () => {
    const outcome = await callTool('bilateral.cascade', cascadeTo(120, 0), {
      left: OVER,
      right: BARE,
    });
    expectRefused(outcome);
  });

  it('still refuses a guided load over the limit when the unit already held more', async () => {
    const outcome = await callTool(
      'device.start_guided_load',
      { targetWeightLbs: 120 },
      {
        primary: OVER,
      },
    );
    expectRefused(outcome);
  });
});

describe('with no load limit set (VW-1052)', () => {
  it('writes a load the device accepts, whatever its size', async () => {
    const outcome = await callTool('device.set_weight', { lbs: 200 }, { primary: OVER }, NO_LIMIT);
    expectNotRefusedByLimit(outcome, 'setWeight');
  });

  it('starts guided load at any target', async () => {
    const outcome = await callTool(
      'device.start_guided_load',
      { targetWeightLbs: 200 },
      { primary: OVER },
      NO_LIMIT,
    );
    expect(outcome.code).not.toBe('LOAD_LIMIT_EXCEEDED');
  });

  it('writes an isokinetic eccentric weight with no limit to check it against', async () => {
    const outcome = await callTool(
      'device.set_isokinetic_ecc_const_weight',
      { lbs: 150 },
      { primary: BARE },
      NO_LIMIT,
    );
    expectNotRefusedByLimit(outcome, 'setIsokineticEccConstWeight');
  });
});

describe('release paths never meet the load limit (VW-1052)', () => {
  it('unloads a unit held far over the limit', async () => {
    const outcome = await callTool('device.unload', {}, { primary: OVER }, 1);
    expect(outcome.code).not.toBe('LOAD_LIMIT_EXCEEDED');
    expect(outcome.clients[0].unloadDevice).toHaveBeenCalled();
  });

  it('is imported only by what offers or writes a load', () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
    const importers = listSourceFiles(root)
      .filter((file) => readFileSync(file, 'utf8').includes("/load-ceiling.js'"))
      .map((file) => relative(root, file))
      .sort();
    // An offered load sets a number and releases nothing (VW-1143).
    expect(importers).toEqual([
      'control/apply-load.ts',
      'control/read-offer.ts',
      'tools/device-tools.ts',
    ]);
  });
});

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : listSourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}
