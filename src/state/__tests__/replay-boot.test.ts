// VW-1141: a server started at a past moment works on a copy, reaches nothing outside it, and
// names on the snapshot what the store cannot answer.
//
// The runs go through the real tools on the mock adapter, over a real store. All names, ids
// and numbers are synthetic.

import type * as ChildProcess from 'node:child_process';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MovementPhase, setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClientConnection, type ClientConnection } from '../../client-connection.js';
import { loadConfig, type Config } from '../../config.js';
import { startRemoteAccess } from '../../dashboard/remote/listener.js';
import { REPLAY_UNKNOWN_FIELDS, type SnapshotResponse } from '../../dashboard/read-models/index.js';
import { DEFAULT_DASHBOARD_HOST, startDashboardServer } from '../../dashboard/server.js';
import { isTrueCoachConfigured } from '../../integrations/truecoach/client.js';
import type { ToolResult } from '../../tools/helpers.js';
import { wireBridgeForSlot } from '../event-bridge.js';
import { prepareReplay } from '../replay-boot.js';
import { ALWAYS_UNKNOWN } from '../replay-unknown.js';
import { bootstrapState } from '../bootstrap-state.js';
import { getSlot, type ServerState } from '../server-state.js';
import { __resetSessionRecorder, getSessionRecorder } from '../session-recorder.js';

// A regression here must fail the test, never start the real TrueCoach submitter.
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof ChildProcess>()),
  spawn: vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })),
}));

const EXERCISE = 'cable-chest-press';
const T0 = Date.parse('2026-01-05T10:00:00.000Z');

let dir: string;
let config: Config;
let state: ServerState;
let connection: ClientConnection;
let unwire: () => void;
/** The listeners the bridge put on the client, by name. */
let unit: Record<string, (payload: unknown) => void>;
let sequence = 0;
/** Undoes each replay a test booted. */
let cleanups: (() => Promise<void>)[];

const now = (): Date => new Date(Date.now());
const wait = (ms: number): void => void vi.setSystemTime(Date.now() + ms);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  cleanups = [];
  dir = mkdtempSync(join(tmpdir(), 'vmcp-replay-boot-'));
  config = loadConfig({
    VOLTRA_ADAPTER: 'mock',
    HOME: dir,
    VMCP_DB_PATH: join(dir, 'store.sqlite'),
  });
  state = await bootstrapState(config);
  connection = createClientConnection();
  connection.activate(state);
  const { client, live } = getSlot(state);
  vi.spyOn(client, 'prepareRecording').mockResolvedValue(undefined);
  vi.spyOn(client, 'startRecording').mockResolvedValue(undefined);
  vi.spyOn(client, 'connectedDeviceId', 'get').mockReturnValue('unit-a');
  unit = {};
  for (const name of ['onFrame', 'onPerRep'] as const) {
    vi.spyOn(client, name).mockImplementation((listener: unknown) => {
      unit[name] = listener as (payload: unknown) => void;
      return () => undefined;
    });
  }
  unwire = wireBridgeForSlot(state, getSlot(state));
  live.applySettings({
    connected: true,
    deviceId: 'unit-a',
    weightLbs: 50,
    trainingMode: 'Weight Training',
  });
});

afterEach(async () => {
  for (const cleanup of cleanups) await cleanup();
  unwire();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  __resetSessionRecorder();
  await connection.server.close();
  state.manager.dispose();
  await state.store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function callOn(
  target: ClientConnection,
  name: string,
  args: Record<string, unknown> = {},
): Promise<void> {
  const handler = target.placeholders.get(name)!.handler as (
    args: unknown,
    extra: unknown,
  ) => Promise<ToolResult>;
  const result = await handler(args, {});
  expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).toBeFalsy();
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<void> {
  wait(1000);
  await callOn(connection, name, args);
}

function rep(repNumber: number): void {
  const phases = [
    [MovementPhase.CONCENTRIC, [0, 0.2, 0.4]],
    [MovementPhase.ECCENTRIC, [0.4, 0.2, 0]],
  ] as const;
  for (const [phase, positions] of phases) {
    for (const metres of positions) {
      wait(100);
      sequence += 1;
      const timestamp = Date.now();
      const position = metres * 1000;
      unit.onFrame!({ sequence, timestamp, phase, position, velocity: 600, force: 500 });
    }
    if (phase !== MovementPhase.CONCENTRIC) continue;
    wait(10);
    unit.onPerRep!({
      phase: 'return',
      repCount: repNumber,
      setCounter: 1,
      frameCounter: sequence,
      targetWeightTenths: 500,
    });
  }
}

const at = (moment: Date): NodeJS.ProcessEnv => ({ VMCP_REPLAY_AT: moment.toISOString() });

/** Boot on `moment` the way `runServer` does. */
async function replayAt(
  moment: Date,
  from: Config = config,
): Promise<{ config: Config; state: ServerState }> {
  const replay = (await prepareReplay(from, at(moment)))!;
  const onExit = process.listeners('exit').at(-1)!;
  const replaying = await bootstrapState(replay.config);
  replay.install(replaying);
  cleanups.push(async () => {
    replaying.manager.dispose();
    await replaying.store.close();
    // The server removes the copy on process exit, which a test worker never reaches.
    process.off('exit', onExit);
    onExit(0);
    expect(existsSync(dirname(replay.config.dbPath))).toBe(false);
  });
  return { config: replay.config, state: replaying };
}

async function snapshotOf(served: ServerState): Promise<SnapshotResponse> {
  const server = await startDashboardServer({ port: 0, state: served });
  try {
    const reply = await fetch(`http://${DEFAULT_DASHBOARD_HOST}:${server.port}/api/snapshot`);
    return (await reply.json()) as SnapshotResponse;
  } finally {
    await server.close();
  }
}

/** One finished set, then one still open. Returns a moment inside the open one. */
async function insideAnOpenSet(): Promise<Date> {
  await call('session.start', { exerciseId: EXERCISE });
  await call('set.start');
  rep(1);
  await call('set.end');
  await call('set.start');
  rep(1);
  rep(2);
  const moment = now();
  rep(3);
  await call('set.end');
  await call('session.end');
  return moment;
}

describe('the replay flag', () => {
  it('does nothing when it is unset', async () => {
    expect(await prepareReplay({ ...config, adapter: 'node' }, {})).toBeUndefined();
  });

  it('refuses a real adapter', async () => {
    await expect(prepareReplay({ ...config, adapter: 'node' }, at(now()))).rejects.toThrow(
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
});

describe('a replaying server', () => {
  it('installs the rebuilt state on a copy and never writes the source', async () => {
    const moment = await insideAnOpenSet();
    const before = readFileSync(config.dbPath);

    const replaying = await replayAt(moment);
    await replaying.state.store.putSession({ id: 'written', startedAt: now().toISOString() });

    expect(replaying.config.dbPath).not.toBe(config.dbPath);
    expect(existsSync(replaying.config.dbPath)).toBe(true);
    expect(getSlot(replaying.state).live.snapshotCompletedSets()).toHaveLength(1);
    expect(await state.store.getSession('written')).toBeUndefined();
    expect(readFileSync(config.dbPath).equals(before)).toBe(true);
  });

  it('keeps an open set whose row ends after the moment', async () => {
    const moment = await insideAnOpenSet();

    const replaying = await replayAt(moment);

    const open = getSlot(replaying.state).live.snapshotSet();
    expect(open?.status).toBe('active');
    expect(open?.reps).toHaveLength(2);
    // The inactivity watchdog closes a set by this field, and the replayed one is long past it.
    expect(open).not.toHaveProperty('lastActivityAt');
  });

  it('knows the movement class of a set before bootstrap has seeded the catalog', async () => {
    const moment = await insideAnOpenSet();
    setCatalog([]);

    const replaying = await replayAt(moment);

    expect(getSlot(replaying.state).live.snapshotSet()?.movementClass).toBe('push');
  });

  /** Every file under the test's home directory, with its bytes. */
  function homeFiles(): Record<string, string> {
    const paths = readdirSync(dir, { recursive: true, encoding: 'utf8' });
    const files = paths.filter((path) => statSync(join(dir, path)).isFile()).sort();
    return Object.fromEntries(files.map((p) => [p, readFileSync(join(dir, p)).toString('base64')]));
  }

  /** Every outbound setting on, and every path under the test's home directory. */
  function outboundConfig(): Config {
    vi.stubEnv('VMCP_RECORD_SESSION', '1');
    vi.stubEnv('VMCP_CAPTURE_DIR', join(dir, 'captures'));
    __resetSessionRecorder();
    return loadConfig({
      VOLTRA_ADAPTER: 'mock',
      HOME: dir,
      VMCP_DB_PATH: config.dbPath,
      VMCP_JOURNAL_DIR: join(dir, 'journal'),
      VMCP_TRUECOACH_OUTBOX: 'on',
      VMCP_TRUECOACH_SUBMIT_ON_END: 'on',
      VMCP_TRUECOACH_USERNAME: 'someone',
      VMCP_TRUECOACH_PASSWORD: 'synthetic',
      VMCP_REMOTE_HOST: 'wall.example.ts.net',
      VMCP_SYNC_SERVER: 'https://sync.example.ts.net',
    });
  }

  it('ends a replayed session without touching anything outside its copy', async () => {
    const outbound = outboundConfig();
    state.slotBindings.bind('unit-a', 'left');
    await call('session.start', { exerciseId: EXERCISE });
    await call('set.start', { setPurpose: 'working' });
    rep(1);
    await call('set.end');
    const before = homeFiles();

    const replaying = await replayAt(now(), outbound);
    const client = createClientConnection();
    client.activate(replaying.state);
    await callOn(client, 'session.end');
    const boundTo = replaying.state.slotBindings.get('unit-a')?.physicalSide;
    replaying.state.slotBindings.bind('unit-a', 'right');
    getSessionRecorder().record(new Uint8Array(1));
    await client.server.close();

    expect(boundTo).toBe('left');
    expect(homeFiles()).toEqual(before);
    expect(spawn).not.toHaveBeenCalled();
    expect(replaying.config.journal.enabled).toBe(false);
    expect(outbound.syncServer).toBeDefined();
    expect(replaying.config.syncServer).toBeUndefined();
    expect(isTrueCoachConfigured(replaying.config.trueCoach)).toBe(false);
    // Any path added to the config later has to be moved too.
    expect(JSON.stringify(replaying.config)).not.toContain(dir);
  });

  it('opens no port for paired devices and leaves their file alone', async () => {
    const outbound = outboundConfig();
    writeFileSync(join(dir, 'paired-devices.json'), '{}');

    const replaying = await replayAt(now(), outbound);
    const remote = await startRemoteAccess(replaying.config, replaying.state, true);
    await remote.close();

    expect(remote.status).toEqual({ listening: false, port: null, reason: 'not_configured' });
    expect(dirname(replaying.config.pairedDevicesPath)).toBe(dirname(replaying.config.dbPath));
  });

  it('switches dashboard control off, whatever the server was given', async () => {
    const replaying = await replayAt(now(), { ...config, dashboardControl: 'release' });
    expect(replaying.config.dashboardControl).toBe('off');
  });
});

describe('the snapshot', () => {
  it('says it is a replay, names what is unknown, and dates what was last known', async () => {
    const moment = await insideAnOpenSet();

    const snapshot = await snapshotOf((await replayAt(moment)).state);

    const { replay } = snapshot;
    expect(replay?.at).toBe(moment.toISOString());
    expect(replay?.unknown).toEqual([...REPLAY_UNKNOWN_FIELDS]);
    expect(Object.keys(replay!.slots)).toEqual(['primary']);
    const { unknown, lastKnown } = replay!.slots.primary!;
    expect(unknown).toEqual(expect.arrayContaining([...ALWAYS_UNKNOWN]));
    expect(unknown).not.toContain('session');
    expect(unknown).not.toContain('set');
    expect(lastKnown.exercise).toMatchObject({ exercise: EXERCISE });
    expect(lastKnown.weight).toMatchObject({ weightLbs: 50 });
    expect(Date.parse(lastKnown.weight!.at)).toBeLessThanOrEqual(moment.getTime());
  });

  it('gives an open set no effort and no headline count', async () => {
    const moment = await insideAnOpenSet();

    const { sets, devices } = await snapshotOf((await replayAt(moment)).state);

    for (const active of [sets.active, devices[0]?.sets?.active]) {
      expect(active?.reps).toHaveLength(2);
      expect(active?.effort).toBeNull();
      expect(active).not.toHaveProperty('repCount');
    }
    expect(devices[0]?.device).toEqual({ connected: false });
  });

  it('gives a finished set an effort only when its row holds the context', async () => {
    const moment = await insideAnOpenSet();
    const { state: replaying } = await replayAt(moment);
    const known = await snapshotOf(replaying);
    const { live } = getSlot(replaying);
    const [record] = live.snapshotCompletedSets();
    const { effortContext: _context, ...bare } = record!.set;
    vi.spyOn(live, 'snapshotCompletedSets').mockReturnValue([{ ...record!, set: bare }]);

    const unknown = await snapshotOf(replaying);

    expect(known.sets.completed[0]?.effort).not.toBeNull();
    expect(known.sets.completed[0]?.set.repCount).toBe(1);
    expect(unknown.sets.completed[0]?.effort).toBeNull();
  });

  it('sends no rest or pace, which would run on the clock of the machine replaying', async () => {
    const moment = await insideAnOpenSet();

    const snapshot = await snapshotOf((await replayAt(moment)).state);

    expect(snapshot.session).not.toBeNull();
    expect(snapshot.rest).toBeNull();
    expect(snapshot.sessionPace).toBeNull();
  });

  it('names a missing session and set at a moment outside every session', async () => {
    await insideAnOpenSet();

    const snapshot = await snapshotOf((await replayAt(new Date(T0 - 1000))).state);

    expect(snapshot.session).toBeNull();
    expect(snapshot.replay?.slots.primary?.unknown).toEqual(
      expect.arrayContaining(['session', 'set']),
    );
  });

  it('carries no replay on a live server', async () => {
    await call('session.start', { exerciseId: EXERCISE });

    const snapshot = await snapshotOf(state);

    expect(snapshot.replay).toBeNull();
    expect(snapshot.rest).not.toBeNull();
  });
});
