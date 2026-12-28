// VW-1060: a store cut at t hydrates to what a driven mock run held at t.
//
// The run goes through the real tools on the mock adapter, over a real store, with the audit
// trail recording, and through the real event bridge: the only stand-ins are the clock, the
// motor start, and the unit's own frames, settings and rep events. All names, ids and numbers are synthetic.

import type * as ChildProcess from 'node:child_process';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MovementPhase } from '@voltras/workout-analytics';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClientConnection, type ClientConnection } from '../../client-connection.js';
import { loadConfig, type Config } from '../../config.js';
import { isTrueCoachConfigured } from '../../integrations/truecoach/client.js';
import type { ToolResult } from '../../tools/helpers.js';
import {
  hydrateLiveStates,
  NEVER_STORED,
  type HydratedSlot,
  type HydrationSource,
} from '../live-state-hydrate.js';
import { wireBridgeForSlot } from '../event-bridge.js';
import type { LiveState } from '../live-state.js';
import { prepareReplay } from '../replay-boot.js';
import { bootstrapState, getSlot, type ServerState } from '../server-state.js';
import { __resetSessionRecorder, getSessionRecorder } from '../session-recorder.js';

// A regression here must fail the test, never start the real TrueCoach submitter.
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof ChildProcess>()),
  spawn: vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })),
}));

const FIRST = 'cable-chest-press';
const SECOND = 'cable-row';
const T0 = Date.parse('2026-01-05T10:00:00.000Z');

let dir: string;
let config: Config;
let state: ServerState;
let connection: ClientConnection;
let sequence = 0;
let unwire: () => void;
/** The listeners the bridge put on the client, by name. */
let unit: Record<string, (payload: unknown) => void>;
/** Every live state worth checking, when a test asks for one per frame. */
let sweep: Recorded[] | undefined;

const live = (): LiveState => getSlot(state).live;
const source = (): HydrationSource => state.store as unknown as HydrationSource;
const now = (): Date => new Date(Date.now());
const wait = (ms: number): void => void vi.setSystemTime(Date.now() + ms);

async function call(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  wait(1000);
  const handler = connection.placeholders.get(name)!.handler as (
    args: unknown,
    extra: unknown,
  ) => Promise<ToolResult>;
  const result = await handler(args, {});
  const text = (result.content[0] as { text: string }).text;
  expect(result.isError, `${name}: ${text}`).toBeFalsy();
  return JSON.parse(text);
}

function sample(phase: MovementPhase, metres: number, metresPerSecond: number): void {
  wait(100);
  sequence += 1;
  unit.onFrame!({
    sequence,
    timestamp: Date.now(),
    phase,
    position: metres * 1000,
    velocity: metresPerSecond * 1000,
    force: 500,
  });
  sweep?.push(record());
}

/** A setting moved, on the unit or by a tool: either way the bridge hears the unit's echo. */
async function dial(settings: Record<string, unknown>): Promise<void> {
  wait(100);
  unit.onSettingsUpdate!(settings);
  // The bridge pins the effort context again without waiting for it.
  await new Promise((resolve) => setImmediate(resolve));
  sweep?.push(record());
}

function lift(): void {
  for (const at of [0, 0.2, 0.4]) sample(MovementPhase.CONCENTRIC, at, 0.6);
}

function lower(): void {
  for (const at of [0.4, 0.2, 0]) sample(MovementPhase.ECCENTRIC, at, 0.4);
}

function deviceRep(repNumber: number, setCounter = 1): void {
  // Its own instant, so a moment recorded at the frame before it is before it.
  wait(10);
  unit.onPerRep!({
    phase: 'return',
    repCount: repNumber,
    setCounter,
    frameCounter: sequence,
    targetWeightTenths: (live().snapshotDevice().weightLbs ?? 0) * 10,
  });
}

function rep(repNumber: number, setCounter = 1): void {
  lift();
  deviceRep(repNumber, setCounter);
  lower();
}

interface Recorded {
  at: Date;
  device: Record<string, unknown>;
  session: Record<string, unknown> | undefined;
  set: Record<string, unknown> | undefined;
  completedSets: Record<string, unknown>[];
  repCount: number | undefined;
}

/** The fields `NEVER_STORED` names under `prefix`, so the published list is what is checked. */
function without(value: object | undefined, prefix: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  const named = NEVER_STORED.map((field) => field.split('.'))
    .filter(([owner]) => owner === prefix)
    .map(([, field]) => field);
  return Object.fromEntries(Object.entries(value).filter(([key]) => !named.includes(key)));
}

function record(from: LiveState = live()): Recorded {
  return structuredClone({
    at: now(),
    device: without(from.snapshotDevice(), 'device')!,
    session: without(from.snapshotSession(), 'session'),
    set: without(from.snapshotSet(), 'set'),
    completedSets: from
      .snapshotCompletedSets()
      .map((done) => ({ ...done, set: without(done.set, 'set') })),
    repCount: from.liveRepCount(),
  });
}

async function hydrate(at: Date): Promise<HydratedSlot> {
  const [slot] = await hydrateLiveStates(source(), at, state.exercises);
  return slot!;
}

type Fields = Record<string, unknown>;

/**
 * Each field is what the run held, or absent and named. Nothing else is honest. One name
 * covers every finished set, so there a set that can answer still has to be right.
 */
function expectHonest(owner: string, got: Fields, ran: Fields, named: readonly string[]): void {
  for (const field of new Set([...Object.keys(got), ...Object.keys(ran)])) {
    const path = `${owner}.${field}`;
    const mayBeAbsent = named.includes(path) && !(field in got);
    if (!mayBeAbsent) expect(got[field], path).toEqual(ran[field]);
    if (!owner.startsWith('completedSets') && named.includes(path)) {
      expect(got, path).not.toHaveProperty([field]);
    }
  }
}

async function expectSameAs(recorded: Recorded): Promise<HydratedSlot> {
  const slot = await hydrate(recorded.at);
  const got = record(slot.live);
  const named = slot.unreconstructed;
  expectHonest('device', got.device, recorded.device, named);
  expectHonest('session', got.session ?? {}, recorded.session ?? {}, named);
  expectHonest('set', got.set ?? {}, recorded.set ?? {}, named);
  expect(got.completedSets).toHaveLength(recorded.completedSets.length);
  got.completedSets.forEach((done, index) => {
    const { set, device, ...rest } = done as Record<string, Fields>;
    const ran = recorded.completedSets[index] as Record<string, Fields>;
    expectHonest('completedSets.set', set!, ran.set!, named);
    expectHonest('completedSets.device', device!, ran.device!, named);
    expect(rest).toEqual({ ...ran, set: undefined, device: undefined });
  });
  expect(got.repCount).toBe(recorded.repCount);
  return slot;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  dir = mkdtempSync(join(tmpdir(), 'vmcp-hydrate-'));
  config = loadConfig({
    VOLTRA_ADAPTER: 'mock',
    HOME: dir,
    VMCP_DB_PATH: join(dir, 'store.sqlite'),
  });
  state = await bootstrapState(config);
  connection = createClientConnection();
  connection.activate(state);
  const { client } = getSlot(state);
  vi.spyOn(client, 'startRecording').mockResolvedValue(undefined);
  vi.spyOn(client, 'connectedDeviceId', 'get').mockReturnValue('unit-a');
  unit = {};
  sweep = undefined;
  for (const name of ['onFrame', 'onPerRep', 'onSettingsUpdate'] as const) {
    vi.spyOn(client, name).mockImplementation((listener: unknown) => {
      unit[name] = listener as (payload: unknown) => void;
      return () => undefined;
    });
  }
  unwire = wireBridgeForSlot(state, getSlot(state));
  live().applySettings({
    connected: true,
    deviceId: 'unit-a',
    weightLbs: 50,
    trainingMode: 'Weight Training',
    batteryPercent: 80,
    chainSettingLbs: 10,
    eccentricPercentTenths: 150,
  });
});

afterEach(async () => {
  unwire();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await connection.server.close();
  state.manager.dispose();
  await state.store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('a store cut at t', () => {
  it('matches the driven run inside an open set and leaves out what came after', async () => {
    await call('session.start', { exerciseId: FIRST, lifter: 'Sam' });
    await call('set.start', { setPurpose: 'warmup' });
    rep(1);
    await call('set.end');
    await call('set.start', { setPurpose: 'working' });
    rep(1, 2);
    lift();
    const midRep = record();
    lower();
    deviceRep(2, 2);
    rep(3, 2);
    await call('set.end');
    await call('set.start');
    rep(1, 3);
    await call('set.end');
    await call('session.end');

    const { live: hydrated } = await expectSameAs(midRep);

    expect(hydrated.snapshotCompletedSets()).toHaveLength(1);
    expect(hydrated.snapshotSession()?.setIds).toHaveLength(1);
    expect(hydrated.snapshotSet()?.reps).toHaveLength(2);
    expect(hydrated.snapshotSet()?.reps[1]?.eccentric.samples).toHaveLength(0);
    expect(hydrated.snapshotSet()?.firmwareReps).toHaveLength(1);
  });

  it('counts an open set on the unit before its first rep, as the run did', async () => {
    await call('session.start', { exerciseId: FIRST });
    await call('set.start');
    rep(1);
    await call('set.end');
    await call('set.start');
    lift();
    const waiting = record();
    lower();
    await call('set.end');

    const { live: hydrated } = await expectSameAs(waiting);

    expect(hydrated.liveRepCount()).toBe(0);
  });

  it('keeps the count a silent unit fell back to once it reports again', async () => {
    await call('session.start', { exerciseId: FIRST });
    await call('set.start');
    rep(1);
    await call('set.end');
    await call('set.start');
    for (let n = 0; n < 6; n += 1) {
      lift();
      lower();
    }
    deviceRep(1, 2);
    const resumed = record();
    await call('set.end');

    const { live: hydrated } = await expectSameAs(resumed);

    expect(hydrated.liveRepCount()).toBe(6);
  });

  it('still knows which set the unit counted its earlier reps into', async () => {
    await call('session.start', { exerciseId: FIRST });
    await call('set.start');
    rep(1);
    await call('set.end');
    await call('set.start');
    lift();
    const at = now();
    lower();
    await call('set.end');

    const { live: hydrated } = await hydrate(at);

    expect(hydrated.belongsToEarlierSet(1)).toBe(true);
    expect(hydrated.belongsToEarlierSet(2)).toBe(false);
  });

  it('shows the exercise the session was on at t, not the one it ended on', async () => {
    await call('session.start', { exerciseName: 'Band Pull' });
    await call('set.start');
    rep(1);
    await call('set.end');
    const named = record();
    await call('session.set_exercise', { exerciseId: FIRST });
    const first = record();
    await call('session.set_exercise', { exerciseId: SECOND });
    await call('session.end');

    const atName = await hydrate(named.at);
    const atFirst = await hydrate(first.at);

    expect(record(atName.live).session).toEqual(named.session);
    await expectSameAs(named);
    expect(record(atFirst.live).session).toEqual(first.session);
    expect(atFirst.live.session?.exerciseId).toBe(FIRST);
    await expectSameAs(first);
  });

  it('knows no device settings between sets, and says so', async () => {
    await call('session.start', { exerciseId: FIRST });
    await call('set.start');
    rep(1);
    await call('set.end');

    const slot = await hydrate(now());

    expect(slot.live.snapshotDevice()).toEqual({ connected: false });
    expect(slot.unreconstructed).toContain('device.weightLbs');
    expect(slot.unreconstructed).toContain('device.damperLevel');
  });

  it('is empty before the session starts and after it ends', async () => {
    const before = now();
    await call('session.start', { exerciseId: FIRST });
    await call('set.start');
    rep(1);
    await call('set.end');
    await call('session.end');
    wait(1000);

    for (const at of [before, now()]) {
      const { live: hydrated } = await hydrate(at);
      expect(hydrated.snapshotSession()).toBeUndefined();
      expect(hydrated.snapshotSet()).toBeUndefined();
      expect(hydrated.snapshotCompletedSets()).toEqual([]);
    }
  });

  it('leaves a lifter label absent and named when a later call may have changed it', async () => {
    await call('session.start', { exerciseId: FIRST });
    const owner = now();
    await call('session.set_lifter', { lifter: 'Sam' });

    const before = await hydrate(owner);
    const after = await hydrate(now());

    expect(before.live.session).not.toHaveProperty('lifter');
    expect(before.unreconstructed).toContain('session.lifter');
    expect(after.live.session?.lifter).toBe('Sam');
    expect(after.unreconstructed).not.toContain('session.lifter');
  });

  it('leaves a set label absent and named when set.update ran after the set', async () => {
    await call('session.start', { exerciseId: FIRST });
    const { setId } = (await call('set.start')) as { setId: string };
    rep(1);
    await call('set.end');
    const at = now();
    await call('set.update', { setId, lifter: 'Sam' });

    const slot = await hydrate(at);

    expect(slot.live.snapshotCompletedSets()[0]?.set).not.toHaveProperty('lifter');
    expect(slot.unreconstructed).toContain('completedSets.set.lifter');
  });

  it('leaves the exercise absent and named when no call was recorded', async () => {
    const id = 'unrecorded';
    await state.store.putSession({ id, startedAt: now().toISOString(), exerciseId: FIRST });
    wait(1000);

    const slot = await hydrate(now());

    expect(slot.live.session?.sessionId).toBe(id);
    expect(slot.live.session).not.toHaveProperty('exerciseId');
    expect(slot.unreconstructed).toContain('session.exerciseId');
  });

  it('does not show a set.start upgrade before it reached an auto-armed set', async () => {
    await call('session.start', { exerciseId: FIRST });
    wait(1000);
    const session = live().snapshotSession()!;
    live().startSet({
      setId: 'auto',
      sessionId: session.sessionId,
      startedAt: now().toISOString(),
      reps: [],
      status: 'active',
      autoCreatedBy: 'idle_rep',
      exerciseId: FIRST,
      movementClass: 'press',
    });
    rep(1);
    const armed = record();
    await call('set.start', { setPurpose: 'warmup' });
    const upgraded = record();
    rep(2);
    await call('set.end');

    const before = await hydrate(armed.at);

    expect(before.live.snapshotSet()).not.toHaveProperty('setPurpose');
    expect(before.live.snapshotSet()?.exerciseId).toBe(FIRST);
    expect(before.unreconstructed).toContain('set.setPurpose');
    expect((await hydrate(upgraded.at)).live.snapshotSet()?.setPurpose).toBe('warmup');
  });
});

describe('device settings at t', () => {
  const settingsAt = async (at: Date): Promise<Fields> =>
    (await hydrate(at)).live.snapshotDevice() as unknown as Fields;

  async function startSet(): Promise<void> {
    await call('session.start', { exerciseId: FIRST });
    await call('set.start');
  }

  it('is right or silent at every frame of a run whose settings keep moving', async () => {
    await startSet();
    sweep = [record()];
    await dial({ weight: 60 });
    rep(1);
    rep(2);
    lift();
    await dial({ chains: 25 });
    deviceRep(3);
    lower();
    await dial({ weight: 70, battery: 70 });
    rep(4);
    await call('set.end');
    sweep.push(record());
    await dial({ weight: 40, chains: 0 });
    await call('set.start');
    rep(1, 2);
    await dial({ weight: 45 });
    rep(2, 2);
    rep(3, 2);
    await call('set.end');
    sweep.push(record());

    for (const moment of sweep) await expectSameAs(moment);
  });

  it('does not show a load dialled in after set.start before it was dialled in', async () => {
    await startSet();
    const armed = record();
    await dial({ chains: 35 });
    await dial({ weight: 90 });
    rep(1);
    const lifting = now();
    rep(2);
    await call('set.end');

    const before = await expectSameAs(armed);

    expect(before.live.snapshotDevice()).not.toHaveProperty('weightLbs');
    expect(before.live.snapshotSet()).not.toHaveProperty('effortContext');
    expect(before.live.snapshotDevice()).not.toHaveProperty('chainSettingLbs');
    expect(before.unreconstructed).toContain('device.weightLbs');
    expect(before.unreconstructed).toContain('device.chainSettingLbs');
    expect(before.unreconstructed).toContain('set.effortContext');
    const after = await hydrate(lifting);
    expect(after.live.snapshotDevice().weightLbs).toBe(90);
    expect(after.live.snapshotSet()).toHaveProperty('effortContext');
  });

  it('knows a setting up to the rep it changed in, and not from there on', async () => {
    await startSet();
    rep(1);
    const before = record();
    lift();
    await dial({ chains: 30 });
    const during = record();
    lower();
    rep(3);
    const closed = record();
    await call('set.end');

    expect((await expectSameAs(before)).live.snapshotDevice().chainSettingLbs).toBe(10);
    const inside = await expectSameAs(during);
    expect(inside.live.snapshotDevice()).not.toHaveProperty('chainSettingLbs');
    expect(inside.unreconstructed).toContain('device.chainSettingLbs');
    expect(inside.live.snapshotSet()).not.toHaveProperty('settingChangedAtRep');
    expect((await expectSameAs(closed)).live.snapshotSet()?.settingChangedAtRep).toBe(2);
    const done = await hydrate(now());
    expect(done.live.snapshotCompletedSets()[0]?.device).not.toHaveProperty('chainSettingLbs');
    expect(done.unreconstructed).toContain('completedSets.device.chainSettingLbs');
  });

  it('knows a weight only while the unit went on reporting it', async () => {
    await startSet();
    rep(1);
    const steady = now();
    rep(2);
    await dial({ weight: 80 });
    const moved = record();
    rep(3);
    await call('set.end');
    const ended = record();

    expect((await settingsAt(steady)).weightLbs).toBe(50);
    expect((await expectSameAs(moved)).live.snapshotDevice()).not.toHaveProperty('weightLbs');
    const done = await expectSameAs(ended);
    expect(done.live.snapshotCompletedSets()[0]?.device).not.toHaveProperty('weightLbs');
    expect(done.unreconstructed).toContain('completedSets.device.weightLbs');
  });

  it('names every setting of a row that cannot record a change', async () => {
    await startSet();
    rep(1);
    const at = now();
    rep(2);
    await call('set.end');
    const [row] = await state.store.getSetsForSession(live().snapshotSession()!.sessionId);
    const { effortContext: _dropped, ...older } = row!;
    await state.store.putSet(older);

    const open = await hydrate(at);
    const done = await hydrate(now());

    expect(open.live.snapshotDevice()).not.toHaveProperty('chainSettingLbs');
    expect(open.unreconstructed).toContain('device.chainSettingLbs');
    expect(open.unreconstructed).toContain('set.settingChangedAtRep');
    expect(done.live.snapshotCompletedSets()[0]?.device).toEqual({
      connected: true,
      deviceId: 'unit-a',
    });
    expect(done.unreconstructed).toContain('completedSets.device.chainSettingLbs');
  });

  it('does not take a rep an auto-armed set adopted for the start of its lifting', async () => {
    await call('session.start', { exerciseId: FIRST });
    for (let n = 0; n < 2; n += 1) {
      lift();
      lower();
    }
    lift();
    expect(live().snapshotSet()?.autoCreatedBy).toBe('idle_rep');
    const adopted = record();
    await dial({ chains: 35 });
    await dial({ weight: 90 });
    lower();
    lift();
    const lifting = now();
    lower();
    await call('set.end');

    const before = await expectSameAs(adopted);

    expect(before.live.snapshotDevice()).not.toHaveProperty('chainSettingLbs');
    expect(before.unreconstructed).toContain('device.chainSettingLbs');
    expect((await settingsAt(lifting)).chainSettingLbs).toBe(35);
  });

  it('keeps the change mark of an auto-armed set whose upgrade is still ahead', async () => {
    await call('session.start', { exerciseId: FIRST });
    for (let n = 0; n < 3; n += 1) {
      lift();
      lower();
    }
    expect(live().snapshotSet()?.autoCreatedBy).toBe('idle_rep');
    lift();
    await dial({ chains: 30 });
    const during = record();
    lower();
    lift();
    const closed = record();
    await call('set.start', { setPurpose: 'warmup' });
    lower();
    await call('set.end');

    expect((await expectSameAs(during)).live.snapshotDevice()).not.toHaveProperty(
      'chainSettingLbs',
    );
    const marked = await expectSameAs(closed);
    expect(marked.live.snapshotSet()).toHaveProperty('settingChangedAtRep');
    expect(marked.live.snapshotSet()).not.toHaveProperty('effortContext');
    expect(marked.live.snapshotDevice()).not.toHaveProperty('chainSettingLbs');
  });

  it('gives a guided load its settings at the close and none before it', async () => {
    const at = (ms: number): string => new Date(T0 + ms).toISOString();
    const id = 'guided';
    await state.store.putSession({ id, startedAt: at(0), exerciseId: FIRST });
    await state.store.putSet({
      id: 'guided-set',
      sessionId: id,
      startedAt: at(1000),
      endedAt: at(5000),
      partial: false,
      autoCreatedBy: 'guided_load',
      exerciseId: FIRST,
      weightLbs: 120,
      trainingMode: 'Weight Training',
      reps: [],
    });
    // Any recorded call shows the trail was being kept.
    wait(10_000);
    await call('session.start', { exerciseId: SECOND });

    const open = await hydrate(new Date(T0 + 3000));
    const done = await hydrate(new Date(T0 + 6000));

    expect(open.live.snapshotDevice()).toEqual({ connected: false });
    expect(open.unreconstructed).toContain('device.weightLbs');
    expect(done.live.snapshotCompletedSets()[0]?.device.weightLbs).toBe(120);
    // Its session opened with no call, so only the set dates the exercise, by id alone.
    expect(open.live.session?.exerciseId).toBe(FIRST);
    expect(open.unreconstructed).toContain('session.exerciseName');
  });
});

describe('two units on one bar', () => {
  async function storeSide(slot: 'left' | 'right', endedAt: number): Promise<void> {
    const at = (ms: number): string => new Date(ms).toISOString();
    await state.store.putSession({ id: `s-${slot}`, startedAt: at(T0) });
    await state.store.putSet({
      id: `set-${slot}`,
      sessionId: `s-${slot}`,
      startedAt: at(T0 + 1000),
      endedAt: at(endedAt),
      partial: false,
      slot,
      side: slot,
      coupling: 'rigid',
      firmwareRepCount: 5,
      bilateralGroupId: 'pair',
      groupSource: 'live',
      reps: [],
    });
  }

  it('fills each slot, and pairs the sets only once both have closed', async () => {
    await storeSide('left', T0 + 5000);
    await storeSide('right', T0 + 6000);
    const at = async (ms: number): Promise<HydratedSlot> =>
      (await hydrateLiveStates(source(), new Date(ms), state.exercises)).find(
        (slot) => slot.slotId === 'left',
      )!;

    const alone = (await at(T0 + 5500)).live.snapshotCompletedSets()[0];
    const paired = (await at(T0 + 6500)).live.snapshotCompletedSets()[0];

    expect(alone).not.toHaveProperty('bilateralGroupId');
    expect(alone).not.toHaveProperty('barCount');
    expect(paired?.bilateralGroupId).toBe('pair');
    expect(paired?.barCount?.count).toBe(5);
  });
});

describe('the replay flag', () => {
  const env = (): NodeJS.ProcessEnv => ({ VMCP_REPLAY_AT: now().toISOString() });

  it('does nothing when it is unset', async () => {
    expect(await prepareReplay({ ...config, adapter: 'node' }, {})).toBeUndefined();
  });

  it('refuses a real adapter', async () => {
    await expect(prepareReplay({ ...config, adapter: 'node' }, env())).rejects.toThrow(
      /VOLTRA_ADAPTER=mock/,
    );
  });

  it.each(['yesterday', '2026-01-05T10:00:00', '2026-13-05T10:00:00Z'])(
    'refuses %s, which does not name one instant',
    async (raw) => {
      await expect(prepareReplay(config, { VMCP_REPLAY_AT: raw })).rejects.toThrow(
        /Invalid VMCP_REPLAY_AT/,
      );
    },
  );

  it('installs the rebuilt state on a copy and never writes the source', async () => {
    await call('session.start', { exerciseId: FIRST });
    await call('set.start');
    rep(1);
    await call('set.end');
    const before = readFileSync(config.dbPath);

    const replay = (await prepareReplay(config, env()))!;
    const replaying = await bootstrapState(replay.config);
    replay.install(replaying);
    await replaying.store.putSession({ id: 'written', startedAt: now().toISOString() });

    expect(replay.config.dbPath).not.toBe(config.dbPath);
    expect(existsSync(replay.config.dbPath)).toBe(true);
    expect(getSlot(replaying).live.snapshotCompletedSets()).toHaveLength(1);
    expect(await state.store.getSession('written')).toBeUndefined();
    expect(readFileSync(config.dbPath).equals(before)).toBe(true);
    replaying.manager.dispose();
    await replaying.store.close();
    // The server removes the copy on process exit, which a test worker never reaches.
    rmSync(dirname(replay.config.dbPath), { recursive: true, force: true });
  });

  /** Every file under the test's home directory, with its bytes. */
  function homeFiles(): Record<string, string> {
    const paths = readdirSync(dir, { recursive: true, encoding: 'utf8' });
    const files = paths.filter((path) => statSync(join(dir, path)).isFile()).sort();
    return Object.fromEntries(files.map((p) => [p, readFileSync(join(dir, p)).toString('base64')]));
  }

  it('ends a replayed session without touching anything outside its copy', async () => {
    vi.stubEnv('VMCP_RECORD_SESSION', '1');
    vi.stubEnv('VMCP_CAPTURE_DIR', join(dir, 'captures'));
    __resetSessionRecorder();
    const live = loadConfig({
      VOLTRA_ADAPTER: 'mock',
      HOME: dir,
      VMCP_DB_PATH: config.dbPath,
      VMCP_JOURNAL_DIR: join(dir, 'journal'),
      VMCP_TRUECOACH_OUTBOX: 'on',
      VMCP_TRUECOACH_SUBMIT_ON_END: 'on',
      VMCP_TRUECOACH_USERNAME: 'someone',
      VMCP_TRUECOACH_PASSWORD: 'synthetic',
    });
    state.slotBindings.bind('unit-a', 'left');
    await call('session.start', { exerciseId: FIRST });
    await call('set.start', { setPurpose: 'working' });
    rep(1);
    await call('set.end');
    const before = homeFiles();

    const replay = (await prepareReplay(live, env()))!;
    const replaying = await bootstrapState(replay.config);
    replay.install(replaying);
    const client = createClientConnection();
    client.activate(replaying);
    const end = client.placeholders.get('session.end')!.handler as (
      args: unknown,
      extra: unknown,
    ) => Promise<ToolResult>;
    const ended = await end({}, {});
    const boundTo = replaying.slotBindings.get('unit-a')?.physicalSide;
    replaying.slotBindings.bind('unit-a', 'right');
    getSessionRecorder().record(new Uint8Array(1));

    expect(ended.isError).toBeFalsy();
    expect(boundTo).toBe('left');
    expect(homeFiles()).toEqual(before);
    expect(spawn).not.toHaveBeenCalled();
    // Any path added to the config later has to be moved too.
    expect(JSON.stringify(replay.config)).not.toContain(dir);
    expect(isTrueCoachConfigured(replay.config.trueCoach)).toBe(false);
    await client.server.close();
    replaying.manager.dispose();
    await replaying.store.close();
    rmSync(dirname(replay.config.dbPath), { recursive: true, force: true });
    __resetSessionRecorder();
    vi.unstubAllEnvs();
  });
});
