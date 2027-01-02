// A workout that the server dies in, and that the lifter continues (VW-1282): the built program,
// killed in the middle of a set and started again on the same scratch store, with two practice
// units. The first server is one that Claude started, the second is `serve`.
//
// It runs `dist`, so rebuild before trying a change.

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import type { SnapshotResponse } from '../dashboard/read-models/index.js';
import { WRITE_TOKEN_HEADER } from '../dashboard/write-guard.js';
import { SlotBindingsStore } from '../state/slot-bindings.js';
import { openTestStore } from '../store/__tests__/open-test-store.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BIN = join(ROOT, 'dist/bin.js');
const PRELOAD = pathToFileURL(join(ROOT, 'src/__tests__/fixtures/two-practice-units.mjs')).href;
const PORT = '45736';
const PAGE = `http://127.0.0.1:${PORT}`;
const SIDES = ['left', 'right'] as const;
const PRESS = 'cable-chest-press';
const FLY = 'cable-chest-fly';

type Json = Record<string, unknown>;

let home: string;
let env: Record<string, string>;
let serve: ChildProcessWithoutNullStreams | undefined;
let claude: Client | undefined;

beforeAll(async () => {
  if (!existsSync(BIN)) {
    const built = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
    if (built.status !== 0) throw new Error('the server could not be built');
  }
  home = mkdtempSync(join(tmpdir(), 'vmcp-continue-'));
  env = {
    PATH: process.env['PATH'] ?? '',
    HOME: home,
    VOLTRA_ADAPTER: 'mock',
    VMCP_MOCK_REPORTS_LOAD: 'on',
    VMCP_DB_PATH: join(home, 'store.sqlite'),
    VMCP_SLOT_BINDINGS_PATH: join(home, 'slot-bindings.json'),
    VMCP_DASHBOARD_PORT: PORT,
    VMCP_DASHBOARD_CONTROL: 'workout',
  };
  const bindings = SlotBindingsStore.open(env['VMCP_SLOT_BINDINGS_PATH']!);
  for (const side of SIDES) bindings.bind(`practice-${side}`, side);
  await seedPlan();
}, 180_000);

afterAll(async () => {
  await claude?.close();
  serve?.kill('SIGKILL');
  rmSync(home, { recursive: true, force: true });
});

/** Two days: the first has one set of the press, then three of the fly. */
async function seedPlan(): Promise<void> {
  const store = openTestStore({ path: env['VMCP_DB_PATH']! });
  const createdAt = new Date().toISOString();
  await store.putTrainingProgram({ id: 'prog', name: 'Plan', createdAt });
  const block = { id: 'block', programId: 'prog', orderIndex: 0, name: 'Block', weeksCount: 1 };
  await store.putTrainingBlock(block);
  await store.putTrainingWeek({ id: 'week', blockId: 'block', orderIndex: 0, isDeload: false });
  for (const [orderIndex, id] of ['day-a', 'day-b'].entries()) {
    await store.putWorkoutTemplate({ id, weekId: 'week', name: id, orderIndex });
  }
  const lifts = [
    { workoutTemplateId: 'day-a', exerciseId: PRESS, targetSets: 1 },
    { workoutTemplateId: 'day-a', exerciseId: FLY, targetSets: 3 },
    { workoutTemplateId: 'day-b', exerciseId: PRESS, targetSets: 3 },
  ];
  for (const [orderIndex, lift] of lifts.entries()) {
    await store.putPlannedExercise({ id: `row-${String(orderIndex)}`, orderIndex, ...lift });
  }
  await store.close();
}

async function look(): Promise<SnapshotResponse> {
  return (await (await fetch(`${PAGE}/api/snapshot`)).json()) as SnapshotResponse;
}

/** One tap, from a screen that has just refreshed unless `shown` says what it last read. */
async function tap(name: string, fields: object = {}, shown?: SnapshotResponse): Promise<Json> {
  const { freshness } = shown ?? (await look());
  const { token } = (await (await fetch(`${PAGE}/api/bootstrap`)).json()) as { token: string };
  const reply = await fetch(`${PAGE}/api/control/${name}`, {
    method: 'POST',
    headers: { origin: PAGE, 'content-type': 'application/json', [WRITE_TOKEN_HEADER]: token },
    body: JSON.stringify({ actionId: randomUUID(), freshness, ...fields }),
  });
  return (await reply.json()) as Json;
}

async function call(name: string, args: object): Promise<void> {
  const answer = await claude!.callTool({ name, arguments: { ...args } }, undefined, {
    timeout: 15_000,
  });
  expect(answer.isError, `${name}: ${JSON.stringify(answer.content)}`).toBeFalsy();
}

const until = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 8_000, interval: 150 });

/** Until each unit has done `reps` of its six. */
async function setOnBoth(reps: number): Promise<void> {
  for (const slot of SIDES) await call('set.start', { slot, setPurpose: 'working' });
  await until(async () => {
    const { devices } = await look();
    for (const side of SIDES) {
      const unit = devices.find(({ slotId }) => slotId === side);
      const done = unit?.sets.active?.reps.length ?? 0;
      expect(done).toBeGreaterThanOrEqual(reps);
    }
  });
}

/** One set of the press, the move to the fly, and a set of it that the server dies in. */
async function trainUntilTheServerDies(): Promise<void> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', PRELOAD, BIN],
    env,
    stderr: 'ignore',
  });
  claude = new Client({ name: 'continue-test', version: '0' });
  await claude.connect(transport);
  await until(async () => void (await look()));
  await call('device.scan', { timeoutMs: 1000 });
  for (const side of SIDES)
    await call('device.connect', { deviceId: `practice-${side}`, slot: side });
  expect(await tap('start-workout', { workoutId: 'day-a' })).toMatchObject({ outcome: 'ok' });
  await setOnBoth(6);
  for (const slot of SIDES) await call('set.end', { slot });
  await until(async () =>
    expect((await tap('next-exercise', { exerciseId: FLY })).error).toBeUndefined(),
  );
  // The load record is renewed while the load is seen, and must be later than the finished set.
  await new Promise((done) => setTimeout(done, 6_000));
  await setOnBoth(2);
  process.kill(transport.pid!, 'SIGKILL');
  await until(async () => expect(look()).rejects.toThrow());
}

it('goes on in the same workout, with the finished sets and the right next set', async () => {
  await trainUntilTheServerDies();
  serve = spawn(process.execPath, ['--import', PRELOAD, BIN, 'serve'], { env });
  await until(async () => void (await look()));

  const cutOff = await look();
  expect(cutOff).toMatchObject({ session: null, workoutOffer: null, mayBeLoaded: true });
  expect(cutOff.rememberedLoads.map(({ side }) => side)).toEqual(['left', 'right']);
  const unfinished = { workoutId: 'day-a', setsDone: 1, mayHaveLostSet: true, canContinue: true };
  expect(cutOff.unfinishedWorkout).toMatchObject(unfinished);
  expect(cutOff.unfinishedWorkout!.blocked).toMatchObject({ error: 'unit_missing' });
  const { id } = cutOff.unfinishedWorkout!;
  expect(await tap('continue-workout', { id })).toMatchObject({ error: 'unit_missing' });
  expect((await look()).rememberedLoads).toHaveLength(2);

  expect(await tap('connect')).toMatchObject({ outcome: 'ok' });
  const shown = await look();
  expect(shown).toMatchObject({ workoutOffer: null, unfinishedWorkout: { blocked: null } });
  expect(await tap('continue-workout', { id }, shown)).toMatchObject({
    outcome: 'ok',
    result: { workoutId: 'day-a', mayHaveLostSet: true },
  });
  // A second tap, from the same screen and then from a fresh one.
  expect(await tap('continue-workout', { id }, shown)).toMatchObject({ error: 'session_changed' });
  expect(await tap('continue-workout', { id })).toMatchObject({ error: 'session_open' });

  const after = await look();
  expect(after).toMatchObject({ unfinishedWorkout: null, workoutOffer: null });
  expect(after.session).toMatchObject({ exerciseId: FLY });
  expect(after.restNext).toMatchObject({ exerciseId: FLY, setNumber: 1 });
  for (const side of SIDES) {
    const unit = after.devices.find(({ slotId }) => slotId === side)!;
    expect(unit.sets.active).toBeNull();
    expect(unit.sets.completed.map(({ exerciseId }) => exerciseId)).toEqual([PRESS]);
  }
}, 90_000);
