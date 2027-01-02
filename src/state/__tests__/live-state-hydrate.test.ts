// VW-1060: a replay shows what the store had recorded by t, and names the rest.
//
// The runs go through the real tools on the mock adapter, over a real store, with the audit
// trail recording, and through the real event bridge: the only stand-ins are the clock, the
// motor start, and the unit's own frames, settings and rep events. All names, ids and numbers
// are synthetic.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MovementPhase } from '@voltras/workout-analytics';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClientConnection, type ClientConnection } from '../../client-connection.js';
import { loadConfig } from '../../config.js';
import type { StoredSet } from '../../store/types.js';
import type { ToolResult } from '../../tools/helpers.js';
import { wireBridgeForSlot } from '../event-bridge.js';
import {
  hydrateLiveStates,
  type HydratedSlot,
  type HydrationSource,
} from '../live-state-hydrate.js';
import type { LiveState } from '../live-state.js';
import { ALWAYS_UNKNOWN } from '../replay-unknown.js';
import { bootstrapState } from '../bootstrap-state.js';
import { getSlot, type ServerState } from '../server-state.js';

const FIRST = 'cable-chest-press';
const SECOND = 'cable-row';
const T0 = Date.parse('2026-01-05T10:00:00.000Z');

let dir: string;
let state: ServerState;
let connection: ClientConnection;
let sequence = 0;
let unwire: () => void;
/** The listeners the bridge put on the client, by name. */
let unit: Record<string, (payload: unknown) => void>;
let unitId: string;
/** The live state at every frame, when a test asks for one. */
let sweep: Ran[] | undefined;

type Fields = Record<string, unknown>;

const live = (): LiveState => getSlot(state).live;
const source = (): HydrationSource => state.store as unknown as HydrationSource;
const now = (): Date => new Date(Date.now());
const iso = (ms: number): string => new Date(ms).toISOString();
const wait = (ms: number): void => void vi.setSystemTime(Date.now() + ms);

async function boot(): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  sequence = 0;
  sweep = undefined;
  unitId = 'unit-a';
  dir = mkdtempSync(join(tmpdir(), 'vmcp-hydrate-'));
  state = await bootstrapState(
    loadConfig({ VOLTRA_ADAPTER: 'mock', HOME: dir, VMCP_DB_PATH: join(dir, 'store.sqlite') }),
  );
  connection = createClientConnection();
  connection.activate(state);
  const { client } = getSlot(state);
  vi.spyOn(client, 'prepareRecording').mockResolvedValue(undefined);
  vi.spyOn(client, 'startRecording').mockResolvedValue(undefined);
  vi.spyOn(client, 'connectedDeviceId', 'get').mockImplementation(() => unitId);
  unit = {};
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
}

async function shutdown(): Promise<void> {
  unwire();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await connection.server.close();
  state.manager.dispose();
  await state.store.close();
  rmSync(dir, { recursive: true, force: true });
}

beforeEach(boot);
afterEach(shutdown);

async function call(name: string, args: Fields = {}): Promise<unknown> {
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
  sweep?.push(ran());
}

/** A setting moved, on the unit or by a tool: either way the bridge hears the unit's echo. */
async function dial(settings: Fields): Promise<void> {
  wait(100);
  unit.onSettingsUpdate!(settings);
  // The bridge pins the effort context again without waiting for it.
  await new Promise((resolve) => setImmediate(resolve));
  sweep?.push(ran());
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

async function startSet(session: Fields = { exerciseId: FIRST }): Promise<void> {
  await call('session.start', session);
  await call('set.start');
}

/** Lift with no set armed until the bridge opens one, and stop inside its next rep. */
function autoArm(): void {
  for (let n = 0; n < 2; n += 1) {
    lift();
    lower();
  }
  lift();
  expect(live().snapshotSet()?.autoCreatedBy).toBe('idle_rep');
}

async function storedSets(from: LiveState = live()): Promise<StoredSet[]> {
  return state.store.getSetsForSession(from.snapshotSession()!.sessionId);
}

interface Ran {
  at: Date;
  session: Fields;
  set: Fields | undefined;
  finished: number;
}

function ran(): Ran {
  return {
    at: now(),
    session: { ...live().snapshotSession() },
    set: live().snapshotSet() as Fields | undefined,
    finished: live().snapshotCompletedSets().length,
  };
}

async function hydrate(at: Date): Promise<HydratedSlot> {
  const [slot] = await hydrateLiveStates(source(), at);
  return slot!;
}

/** Every part of a hydrated slot under the prefix `unknown` uses for it. */
function parts({ live: hydrated }: HydratedSlot): Record<string, Fields> {
  const device = hydrated.snapshotDevice();
  const finished = hydrated.snapshotCompletedSets().flatMap((done, index) => [
    [`completedSets#${index}`, { ...done, set: undefined, device: undefined }],
    [`completedSets.set#${index}`, { ...done.set }],
    // The type needs a value here, so it is the one field shown although it is named.
    [`completedSets.device#${index}`, { ...done.device, connected: undefined }],
  ]);
  return Object.fromEntries([
    ['device', { ...device, connected: undefined }],
    ['session', { ...hydrated.snapshotSession() }],
    ['set', { ...hydrated.snapshotSet() }],
    ...finished,
  ]) as Record<string, Fields>;
}

const present = (fields: Fields): string[] =>
  Object.keys(fields).filter((key) => fields[key] !== undefined);

/** Every field is what the run held, or it is absent and named. Nothing else is honest. */
function expectHonest(owner: string, got: Fields, held: Fields, named: readonly string[]): void {
  for (const field of new Set([...present(got), ...present(held)])) {
    const path = `${owner}.${field}`;
    if (named.includes(path)) expect(got[field], path).toBeUndefined();
    else expect(got[field], path).toEqual(held[field]);
  }
}

/** A finished set shows its row, whatever the run held in memory. */
function expectRow(done: ReturnType<LiveState['snapshotCompletedSets']>[number], row: StoredSet) {
  expect(done.set.setId).toBe(row.id);
  expect(done.set.endedAt).toBe(row.endedAt);
  expect(done.set.exerciseId).toBe(row.exerciseId);
  expect(done.set.setPurpose).toBe(row.setPurpose);
  expect(done.set.reps).toHaveLength(row.reps.length);
  expect(done.set.firmwareReps).toEqual(JSON.parse(row.firmwareRepsJson ?? 'null') ?? undefined);
  expect(done.device).toMatchObject({
    deviceId: row.deviceId,
    weightLbs: row.weightLbs,
    trainingMode: row.trainingMode,
    batteryPercent: row.batteryPct,
    chainSettingLbs: row.chainsLbs,
    eccentricPercentTenths: row.eccentricPct! * 10,
  });
}

async function expectRightOrUnknown(moment: Ran): Promise<HydratedSlot> {
  const slot = await hydrate(moment.at);
  const { live: hydrated, unknown } = slot;
  expect(hydrated.snapshotDevice()).toEqual({ connected: false });
  expectHonest('session', { ...hydrated.snapshotSession() }, moment.session, unknown);
  expect(hydrated.snapshotSet() === undefined).toBe(moment.set === undefined);
  expectHonest('set', { ...hydrated.snapshotSet() }, moment.set ?? {}, unknown);
  const done = hydrated.snapshotCompletedSets();
  const rows = await storedSets(hydrated);
  expect(done).toHaveLength(moment.finished);
  done.forEach((record, index) => expectRow(record, rows[index]!));
  return slot;
}

describe('one past, two futures', () => {
  /** Two finished-or-running sets, and the moments worth asking about. */
  async function past(session: Fields, open: () => unknown): Promise<Date[]> {
    await call('session.start', session);
    const started = now();
    await call('set.start', { setPurpose: 'warmup' });
    rep(1);
    const first = now();
    await call('set.end');
    const between = now();
    await open();
    const opened = now();
    lower();
    lift();
    return [started, first, between, opened, now()];
  }

  async function quiet(): Promise<void> {
    lower();
    await call('set.end');
  }

  /** Every writer that can touch a row, or the memory a row is written from, after t. */
  async function loud(): Promise<void> {
    unitId = 'unit-b';
    await dial({ weight: 90, chains: 35, battery: 40 });
    await call('session.set_exercise', { exerciseId: SECOND });
    await call('session.set_lifter', { lifter: 'Sam' });
    await call('session.checkin', { answers: [{ code: 'went', value: 'well' }] });
    if (live().snapshotSet()?.autoCreatedBy === 'idle_rep') {
      await call('set.start', { setPurpose: 'warmup', lifter: 'Sam', limb: 'left' });
    }
    lower();
    rep(3, 2);
    await call('set.end');
    for (const { id } of await storedSets()) {
      await call('set.update', { setId: id, lifter: 'Alex', limb: 'right' });
    }
    await call('session.end');
  }

  /** Ids are random per run, so each is replaced by the order it first appears in. */
  function comparable(slot: HydratedSlot): { fields: Record<string, Fields>; slot: HydratedSlot } {
    const ids: string[] = [];
    const text = JSON.stringify(parts(slot)).replace(
      /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
      (id) => {
        if (!ids.includes(id)) ids.push(id);
        return `id-${ids.indexOf(id)}`;
      },
    );
    return { fields: JSON.parse(text) as Record<string, Fields>, slot };
  }

  /** A name covers every finished set, so there only the names no row can answer are checked. */
  function expectNamedAbsent(slot: HydratedSlot): void {
    for (const [part, fields] of Object.entries(parts(slot))) {
      const owner = part.split('#')[0]!;
      const named: readonly string[] = part.includes('#') ? ALWAYS_UNKNOWN : slot.unknown;
      const shown = present(fields).map((field) => `${owner}.${field}`);
      expect(shown.filter((path) => named.includes(path))).toEqual([]);
    }
  }

  function expectNoClash(a: HydratedSlot, b: HydratedSlot): void {
    const [left, right] = [comparable(a), comparable(b)];
    expect(Object.keys(left.fields)).toEqual(Object.keys(right.fields));
    for (const [part, fields] of Object.entries(left.fields)) {
      const other = right.fields[part]!;
      const owner = part.split('#')[0]!;
      for (const field of new Set([...present(fields), ...present(other)])) {
        const path = `${owner}.${field}`;
        const known = [[fields, a] as const, [other, b] as const].filter(
          ([held, slot]) => field in held || !slot.unknown.includes(path as never),
        );
        if (known.length === 2) expect(fields[field], path).toEqual(other[field]);
      }
    }
  }

  it.each([
    ['a set started by a call', { exerciseId: FIRST }, () => call('set.start')],
    ['a set the bridge opened', { exerciseId: FIRST }, autoArm],
    ['a set the bridge opened with no exercise id', { exerciseName: 'Band Pull' }, autoArm],
  ])('says nothing the other future would contradict: %s', async (_name, session, open) => {
    const moments = await past(session, open);
    await quiet();
    const calm = await Promise.all(moments.map(hydrate));
    await shutdown();
    await boot();
    expect(await past(session, open)).toEqual(moments);
    await loud();
    const busy = await Promise.all(moments.map(hydrate));

    expect(calm.map((slot) => slot.live.snapshotCompletedSets().length)).toEqual([0, 0, 1, 1, 1]);
    expect(calm.map((slot) => slot.live.snapshotSet() !== undefined)).toEqual([
      false,
      true,
      false,
      true,
      true,
    ]);
    moments.forEach((_at, index) => {
      expectNamedAbsent(calm[index]!);
      expectNamedAbsent(busy[index]!);
      expectNoClash(calm[index]!, busy[index]!);
      const [later, facts] = [busy[index]!.lastKnown, calm[index]!.lastKnown];
      expect(later.weight).toEqual(facts.weight);
      // An upgrade after t takes the set's own date away, so the fact may only get older.
      if (later.exercise?.at === facts.exercise?.at) expect(later).toEqual(facts);
      else expect(later.exercise!.at < facts.exercise!.at).toBe(true);
    });
  });
});

describe('a replay at t', () => {
  it('builds the same state and the same unknowns with no audit trail', async () => {
    await call('session.start', { exerciseName: 'Band Pull' });
    await call('session.set_exercise', { exerciseId: FIRST });
    const between = now();
    await call('set.start');
    rep(1);
    await call('set.end');
    await call('session.set_exercise', { exerciseId: SECOND });
    const switched = now();
    await call('set.start');
    lift();
    const open = now();
    lower();
    await call('set.end');
    const moments = [between, switched, open];
    const audited = await Promise.all(moments.map(hydrate));

    // The trail refuses deletes, so the same store is read as if it held no rows.
    const withoutTrail = new Proxy(source(), {
      get: (target, key) => {
        if (key === 'listActivity') return () => Promise.resolve([]);
        return (target[key as keyof HydrationSource] as (...args: never[]) => unknown).bind(target);
      },
    });
    for (const [index, at] of moments.entries()) {
      const [bare] = await hydrateLiveStates(withoutTrail, at);
      expect(parts(bare!)).toEqual(parts(audited[index]!));
      expect(bare!.unknown).toEqual(audited[index]!.unknown);
    }
    expect(audited[1]!.lastKnown.exercise?.exercise).toBe(SECOND);
    const [bare] = await hydrateLiveStates(withoutTrail, switched);
    expect(bare!.lastKnown.exercise).toMatchObject({ exercise: FIRST, source: 'set' });
  });

  it('is right or unknown at every frame of a run whose settings keep moving', async () => {
    await startSet();
    sweep = [ran()];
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
    sweep.push(ran());
    await dial({ weight: 40, chains: 0 });
    await call('set.start', { setPurpose: 'warmup' });
    rep(1, 2);
    await dial({ weight: 45 });
    rep(2, 2);
    rep(3, 2);
    await call('set.end');
    sweep.push(ran());

    expect(sweep.length).toBeGreaterThan(40);
    for (const moment of sweep) await expectRightOrUnknown(moment);
  });

  it('cuts a rep under way at t and leaves out what came after', async () => {
    await call('session.start', { exerciseId: FIRST });
    await call('set.start', { setPurpose: 'warmup' });
    rep(1);
    await call('set.end');
    await call('set.start', { setPurpose: 'working' });
    rep(1, 2);
    lift();
    const midRep = ran();
    lower();
    deviceRep(2, 2);
    rep(3, 2);
    await call('set.end');
    await call('set.start');
    rep(1, 3);
    await call('set.end');
    await call('session.end');

    const { live: hydrated } = await expectRightOrUnknown(midRep);

    expect(hydrated.snapshotSession()?.setIds).toHaveLength(1);
    expect(hydrated.snapshotSet()?.reps).toHaveLength(2);
    expect(hydrated.snapshotSet()?.reps[1]?.eccentric.samples).toHaveLength(0);
    expect(hydrated.snapshotSet()?.firmwareReps).toHaveLength(1);
  });

  it('does not show a load dialled in after set.start before it was dialled in', async () => {
    await startSet();
    const armed = now();
    await dial({ chains: 35 });
    await dial({ weight: 90 });
    rep(1);
    await call('set.end');

    const slot = await hydrate(armed);

    expect(slot.live.snapshotDevice()).toEqual({ connected: false });
    expect(slot.unknown).toContain('device.weightLbs');
    expect(slot.unknown).toContain('device.chainSettingLbs');
    expect(slot.lastKnown).not.toHaveProperty('weight');
  });

  it('keeps the last reported weight, with its time, when the load moves during a rep', async () => {
    await startSet();
    lift();
    deviceRep(1);
    const reported = now();
    lower();
    lift();
    await dial({ weight: 80 });
    const moved = now();
    deviceRep(2);
    lower();
    await call('set.end');

    const { lastKnown, live: hydrated } = await hydrate(moved);

    expect(lastKnown.weight).toEqual({ weightLbs: 50, at: reported.toISOString() });
    expect(hydrated.snapshotDevice()).not.toHaveProperty('weightLbs');
    expect((await hydrate(now())).lastKnown.weight?.weightLbs).toBe(80);
  });

  it('shows a row without an effort context as the row once closed, and no setting while open', async () => {
    await startSet();
    rep(1);
    const at = now();
    rep(2);
    await call('set.end');
    const [row] = await storedSets();
    const { effortContext: _dropped, ...older } = row!;
    await state.store.putSet(older);

    const open = await hydrate(at);
    const done = await hydrate(now());

    expect(open.live.snapshotDevice()).toEqual({ connected: false });
    expect(open.live.snapshotSet()).not.toHaveProperty('effortContext');
    const [closed] = done.live.snapshotCompletedSets();
    expect(closed?.device).toMatchObject({ weightLbs: 50, chainSettingLbs: 10 });
    expect(closed?.set).not.toHaveProperty('effortContext');
    expect(done.unknown).toContain('completedSets.set.effortContext');
  });

  it('shows no exercise or purpose for an auto-armed set that was later upgraded', async () => {
    await call('session.start', { exerciseName: 'Band Pull' });
    autoArm();
    const armed = now();
    await call('session.set_exercise', { exerciseId: SECOND });
    await call('set.start', { setPurpose: 'warmup' });
    lower();
    await call('set.end');

    const { live: hydrated, unknown } = await hydrate(armed);

    expect(hydrated.snapshotSet()?.autoCreatedBy).toBe('idle_rep');
    for (const field of ['exerciseId', 'movementClass', 'setPurpose', 'isWarmup'] as const) {
      expect(hydrated.snapshotSet()).not.toHaveProperty(field);
      expect(unknown).toContain(`set.${field}`);
    }
    expect((await storedSets())[0]).toMatchObject({ exerciseId: SECOND, setPurpose: 'warmup' });
  });

  it('shows a session nobody ended up to its last set and not after it', async () => {
    await startSet();
    rep(1);
    await call('set.end');
    const lastSetEnded = now();
    wait(1);

    expect((await hydrate(lastSetEnded)).live.snapshotSession()?.setIds).toHaveLength(1);
    for (const at of [now(), new Date(Date.now() + 21 * 86_400_000)]) {
      const after = await hydrate(at);
      expect(after.live.snapshotSession()).toBeUndefined();
      expect(after.live.snapshotCompletedSets()).toEqual([]);
      expect(after.unknown).toContain('session');
    }
  });

  it('names the set as unknown when no row covers t', async () => {
    await startSet();
    rep(1);
    const lost = now();
    // The run is inside a set here. Nothing stored says so yet, as after a crash.
    expect(live().snapshotSet()).toBeDefined();
    const [session] = await state.store.listSessions({ kind: 'any' });
    await state.store.putSession({ ...session!, endedAt: iso(Date.now() + 60_000) });

    const slot = await hydrate(lost);

    expect(slot.live.snapshotSession()).toBeDefined();
    expect(slot.live.snapshotSet()).toBeUndefined();
    expect(slot.unknown).toContain('set');
  });

  it('is empty before the session starts and after it ends', async () => {
    const before = now();
    await startSet();
    rep(1);
    await call('set.end');
    await call('session.end');
    wait(1000);

    for (const at of [before, now()]) {
      const { live: hydrated, lastKnown } = await hydrate(at);
      expect(hydrated.snapshotSession()).toBeUndefined();
      expect(hydrated.snapshotSet()).toBeUndefined();
      expect(hydrated.snapshotCompletedSets()).toEqual([]);
      expect(lastKnown).toEqual({});
    }
  });

  it('gives a guided load its settings at the close and none before it', async () => {
    const id = 'guided';
    await state.store.putSession({ id, startedAt: iso(T0), endedAt: iso(T0 + 9000) });
    await state.store.putSet({
      id: 'guided-set',
      sessionId: id,
      startedAt: iso(T0 + 1000),
      endedAt: iso(T0 + 5000),
      partial: false,
      autoCreatedBy: 'guided_load',
      exerciseId: FIRST,
      weightLbs: 120,
      trainingMode: 'Weight Training',
      reps: [],
    });

    const open = await hydrate(new Date(T0 + 3000));
    const done = await hydrate(new Date(T0 + 6000));

    expect(open.live.snapshotDevice()).toEqual({ connected: false });
    expect(open.live.snapshotSet()?.exerciseId).toBe(FIRST);
    expect(done.live.snapshotCompletedSets()[0]?.device.weightLbs).toBe(120);
  });

  it('does not show the per-rep figures of a row kept in the old units', async () => {
    const id = 'old';
    await state.store.putSession({ id, startedAt: iso(T0), endedAt: iso(T0 + 9000) });
    const event = { ts: T0 + 2000, repNumber: 1, setCounter: 1, frameCounter: 9 };
    await state.store.putSet({
      id: 'old-set',
      sessionId: id,
      startedAt: iso(T0 + 1000),
      endedAt: iso(T0 + 5000),
      partial: false,
      velocityUnits: 'device_native',
      firmwareRepsJson: JSON.stringify([{ ...event, targetWeightTenths: 500, enriched: {} }]),
      reps: [],
    });

    const open = await hydrate(new Date(T0 + 3000));

    expect(open.live.snapshotSet()?.firmwareReps).toEqual([{ ...event, targetWeightTenths: 500 }]);
    expect(open.unknown).toContain('set.firmwareReps.enriched');
  });
});

describe('the last exercise named by t', () => {
  it('comes from the set, with its time, for a session recorded before auditing', async () => {
    const id = 'unaudited';
    await state.store.putSession({ id, startedAt: iso(T0), exerciseId: FIRST });
    await state.store.putSet({
      id: 'unaudited-set',
      sessionId: id,
      startedAt: iso(T0 + 1000),
      endedAt: iso(T0 + 5000),
      partial: false,
      slot: 'primary',
      exerciseId: FIRST,
      reps: [],
    });
    // The lifter changed, then the exercise, and neither left a row. Later calls are audited.
    await state.store.patchSession(id, { lifter: 'Sam' });
    await state.store.putSession({
      id,
      startedAt: iso(T0),
      endedAt: iso(T0 + 9000),
      exerciseId: SECOND,
    });
    wait(20_000);
    await startSet({ exerciseId: SECOND });
    await call('session.set_lifter', { lifter: 'Alex' });

    const slot = await hydrate(new Date(T0 + 8000));

    for (const field of ['exerciseId', 'exerciseName', 'lifter'] as const) {
      expect(slot.live.snapshotSession()).not.toHaveProperty(field);
      expect(slot.unknown).toContain(`session.${field}`);
    }
    expect(slot.unknown).toContain('completedSets.set.lifter');
    expect(slot.lastKnown.exercise).toEqual({
      exercise: FIRST,
      at: iso(T0 + 1000),
      source: 'set',
    });
  });

  it.each(['claimUiAction', 'completeUiAction'] as const)(
    'stays the older one, with its older time, when %s fails for a switch',
    async (write) => {
      await startSet();
      rep(1);
      await call('set.end');
      await call('session.set_exercise', { exerciseId: SECOND });
      const named = now();
      vi.spyOn(state.store, write).mockRejectedValueOnce(new Error('disk full'));
      await call('session.set_exercise', { exerciseId: FIRST });
      const at = now();
      await call('session.end');

      expect((await hydrate(at)).lastKnown.exercise).toEqual({
        exercise: SECOND,
        at: named.toISOString(),
        source: 'session.set_exercise',
      });
    },
  );

  it('ignores a switch the tool refused', async () => {
    await call('session.start', { exerciseId: FIRST });
    const refused = connection.placeholders.get('session.set_exercise')!.handler as (
      args: unknown,
      extra: unknown,
    ) => Promise<ToolResult>;
    expect((await refused({ exerciseId: 'no-such-exercise' }, {})).isError).toBe(true);
    const at = now();
    await call('session.end');

    expect((await hydrate(at)).lastKnown.exercise?.exercise).toBe(FIRST);
  });

  it('names what session.start named until a set or a switch names another', async () => {
    await call('session.start', { exerciseName: 'Band Pull' });
    const started = now();
    await call('session.end');

    expect((await hydrate(started)).lastKnown.exercise).toEqual({
      exercise: 'Band Pull',
      at: started.toISOString(),
      source: 'session.start',
    });
  });
});

describe('two units', () => {
  async function storeSide(slot: string, extra: Partial<StoredSet> = {}): Promise<void> {
    await state.store.putSession({ id: `s-${slot}`, startedAt: iso(T0), endedAt: iso(T0 + 9000) });
    await state.store.putSet({
      id: `set-${slot}`,
      sessionId: `s-${slot}`,
      startedAt: iso(T0 + 1000),
      endedAt: iso(T0 + 5000),
      partial: false,
      slot,
      reps: [],
      ...extra,
    });
  }

  async function slotAt(slotId: string, ms: number): Promise<HydratedSlot | undefined> {
    const slots = await hydrateLiveStates(source(), new Date(T0 + ms));
    return slots.find((slot) => slot.slotId === slotId);
  }

  /** A completed `ok` row, as the audit writes it. */
  async function audit(
    actionName: string,
    [from, to]: [number, number],
    summary: Fields,
    sessionId?: string,
  ): Promise<void> {
    const actionId = `${actionName}-${from}`;
    await state.store.claimUiAction({
      actionId,
      actionName,
      actor: 'coach',
      surface: 'mcp',
      summaryJson: JSON.stringify(summary),
      ...(sessionId === undefined ? {} : { sessionId }),
      inputHash: 'synthetic',
      createdAt: iso(T0 + from),
    });
    await state.store.completeUiAction({
      actionId,
      resultStatus: 'ok',
      result: null,
      completedAt: iso(T0 + to),
    });
  }

  it('fills each slot, and pairs the sets only once both have closed', async () => {
    const pair = {
      coupling: 'rigid',
      firmwareRepCount: 5,
      bilateralGroupId: 'pair',
      groupSource: 'live',
    } as const;
    await storeSide('left', { ...pair, side: 'left' });
    await storeSide('right', { ...pair, side: 'right', endedAt: iso(T0 + 6000) });

    const alone = await slotAt('left', 5500);
    const paired = await slotAt('left', 6500);

    expect(alone?.live.snapshotCompletedSets()[0]).not.toHaveProperty('bilateralGroupId');
    expect(alone?.live.snapshotCompletedSets()[0]).not.toHaveProperty('barCount');
    expect(alone?.unknown).toContain('completedSets.bilateralGroupId');
    expect(paired?.live.snapshotCompletedSets()[0]?.bilateralGroupId).toBe('pair');
    expect(paired?.live.snapshotCompletedSets()[0]?.barCount?.count).toBe(5);
  });

  it('shows neither of two sessions recorded on one slot at once', async () => {
    await storeSide('left');
    await storeSide('right', { slot: 'left' });

    const slot = await slotAt('left', 6000);

    expect(slot?.live.snapshotSession()).toBeUndefined();
    expect(slot?.unknown).toContain('session');
  });

  it("does not take the other unit's switch, recorded under this session, for its own", async () => {
    await storeSide('left', { exerciseId: FIRST });
    await storeSide('right', { exerciseId: FIRST });
    // The audit files a call under the first slot's session, whichever slot it named.
    await audit(
      'session.set_exercise',
      [6000, 6010],
      { slot: 'right', exercise: SECOND },
      's-left',
    );

    expect((await slotAt('left', 7000))?.lastKnown.exercise).toMatchObject({ exercise: FIRST });
    expect((await slotAt('right', 7000))?.lastKnown.exercise).toMatchObject({ exercise: FIRST });
  });

  it('takes no switch from the trail once the slots were swapped', async () => {
    await storeSide('left', { exerciseId: FIRST });
    await audit('slot.swap', [5500, 5510], {});
    await audit('session.set_exercise', [6000, 6010], { slot: 'left', exercise: SECOND }, 's-left');

    expect((await slotAt('left', 7000))?.lastKnown.exercise).toMatchObject({ exercise: FIRST });
  });

  it("does not take the other unit's session.start for its own when that row was lost", async () => {
    for (const [id, startedAt] of [
      ['kept', T0 + 20],
      ['lost', T0 + 10],
    ] as const) {
      await state.store.putSession({ id, startedAt: iso(startedAt), endedAt: iso(T0 + 9000) });
    }
    await state.store.putSet({
      id: 'kept-set',
      sessionId: 'kept',
      startedAt: iso(T0 + 1000),
      endedAt: iso(T0 + 5000),
      partial: false,
      slot: 'right',
      reps: [],
    });
    await audit('session.start', [0, 30], { exercise: SECOND });

    expect((await slotAt('primary', 2000))?.live.snapshotSession()?.sessionId).toBe('lost');
    expect((await slotAt('primary', 2000))?.lastKnown).toEqual({});
  });
});
