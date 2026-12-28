// VW-1060: a store cut at t hydrates to what a driven mock run held at t.
//
// The run goes through the real tools on the mock adapter, over a real store, with the audit
// trail recording: the only stand-ins are the clock, the motor start, and samples fed
// straight to the live state. All names, ids and numbers are synthetic.

import type * as ChildProcess from 'node:child_process';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MovementPhase, type WorkoutSample } from '@voltras/workout-analytics';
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

function sample(phase: WorkoutSample['phase'], position: number, velocity: number): void {
  wait(100);
  sequence += 1;
  live().processSample({ sequence, timestamp: Date.now(), phase, position, velocity, force: 50 });
}

function lift(): void {
  for (const at of [0, 0.2, 0.4]) sample(MovementPhase.CONCENTRIC, at, 0.6);
}

function lower(): void {
  for (const at of [0.4, 0.2, 0]) sample(MovementPhase.ECCENTRIC, at, 0.4);
}

function deviceRep(repNumber: number): void {
  live().appendFirmwareRep({
    ts: Date.now(),
    repNumber,
    setCounter: 1,
    frameCounter: 0,
    targetWeightTenths: 500,
  });
}

function rep(repNumber: number): void {
  lift();
  deviceRep(repNumber);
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

async function expectSameAs(recorded: Recorded): Promise<HydratedSlot> {
  const slot = await hydrate(recorded.at);
  expect({ ...record(slot.live), at: recorded.at }).toEqual(recorded);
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
    rep(1);
    lift();
    const midRep = record();
    lower();
    deviceRep(2);
    rep(3);
    await call('set.end');
    await call('set.start');
    rep(1);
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
    deviceRep(1);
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
    expect(record(atName.live).completedSets).toEqual(named.completedSets);
    expect(record(atFirst.live).session).toEqual(first.session);
    expect(atFirst.live.session?.exerciseId).toBe(FIRST);
    expect(record(atFirst.live).completedSets).toEqual(first.completedSets);
  });

  it('knows no device settings between sets, and says so', async () => {
    await call('session.start', { exerciseId: FIRST });
    await call('set.start');
    rep(1);
    await call('set.end');

    const slot = await hydrate(now());

    expect(slot.live.snapshotDevice()).toEqual({ connected: false });
    expect(slot.unreconstructed).toContain('device: settings');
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
