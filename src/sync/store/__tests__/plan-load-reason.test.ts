// Why a load is what it is, and what a dumbbell weight counts, on two and three devices with real
// stores (VW-1298, VW-1304). Every plan here is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { madeUpPlan } from '../../plan/__tests__/made-up-plan.js';
import { planChoice } from '../../plan/question.js';
import { createMemoryServer } from '../../testing/memory-server.js';
import { PlanDevice } from '../../testing/plan-device.js';
import { keepBoth } from '../plan-answers.js';
import { SqliteDeviceStore } from './sqlite-device-store.js';

const ROW = 'exercise-1';
const why = (code: string): string => `{"code": "${code}",  "data":{"b":1,"a":2.50}}`;

interface Device {
  store: SqliteDeviceStore;
  sync: PlanDevice;
}

let server: ReturnType<typeof createMemoryServer>;
let devices: Device[];
beforeEach(() => {
  server = createMemoryServer({ sha256 });
  devices = [];
});
afterEach(async () => {
  for (const { store } of devices) await store.close();
});

/** Devices that all hold the made-up plan. */
async function start(count: number): Promise<Device[]> {
  for (let i = 0; i < count; i += 1) {
    const store = new SqliteDeviceStore();
    devices.push({ store, sync: new PlanDevice(`device-${i}`, server, sha256, store.plans) });
  }
  devices[0]!.sync.store.add('p', madeUpPlan());
  await syncAll();
  return devices;
}

async function syncAll(): Promise<void> {
  for (let i = 0; i < 4; i += 1) for (const { sync } of devices) await sync.sync();
}

/** As the app writes a row: a plain update of the store. */
function write({ store }: Device, set: string): void {
  store.db.prepare(`UPDATE planned_exercises SET ${set} WHERE id = '${ROW}'`).run();
}

const rowOn = ({ sync }: Device) => sync.plan('p')!.exercises.find(({ id }) => id === ROW)!;
const loadOn = (device: Device) => {
  const { target_weight_lbs, target_load_basis, load_reason_json } = rowOn(device);
  return [target_weight_lbs, target_load_basis, load_reason_json];
};
const sent = async (): Promise<number> => (await server.changes(0)).next;

describe('the reason and the basis of a load', () => {
  it('reach the other device exactly as written, and can be taken back', async () => {
    const [a, b] = (await start(2)) as [Device, Device];

    write(
      a,
      `load_reason_json = '${why('x')}', target_load_basis = 'dumbbell_pair', target_weight_lbs = 100`,
    );
    await syncAll();
    expect(loadOn(b)).toEqual([100, 'dumbbell_pair', why('x')]);

    write(b, 'target_load_basis = NULL');
    await syncAll();
    expect(loadOn(a)).toEqual([100, null, why('x')]);
  });
});

describe('plans that differ in the reason for a load', () => {
  const because = (code: string): string => `load_reason_json = '${why(code)}'`;

  it.each<[string, string[]]>([
    ['the reasons only', [because('a'), because('b')]],
    ['a reason on one device and the sets on the other', [because('a'), 'target_sets = 5']],
    [
      'the same new load for two reasons',
      ['a', 'b'].map((code) => `target_weight_lbs = 50, ${because(code)}`),
    ],
    ['three reasons on three devices', [because('a'), because('b'), because('c')]],
  ])('ask nothing and settle on one plan: %s', async (_name, writes) => {
    const all = await start(writes.length);
    writes.forEach((set, i) => write(all[i]!, set));
    await syncAll();
    const before = await sent();
    await syncAll();

    expect(all.map(({ sync }) => sync.question('p'))).toEqual(writes.map(() => undefined));
    expect((await server.documents()).documents.map(({ heads }) => heads.length)).toEqual([1]);
    expect(await sent()).toBe(before);
    for (const device of all) expect(rowOn(device)).toEqual(rowOn(all[0]!));
    expect(rowOn(all[0]!).target_sets).toBe(writes[1] === 'target_sets = 5' ? 5 : 3);
  });
});

describe('plans that differ in what a dumbbell weight counts', () => {
  const PAIR = "target_weight_lbs = 100, target_load_basis = 'dumbbell_pair'";

  it.each([
    ['a pair, or nobody said', 0, PAIR, 'target_weight_lbs = 100, target_load_basis = NULL'],
    ['a pair, or nobody said', 1, PAIR, 'target_weight_lbs = 100, target_load_basis = NULL'],
    [
      'a pair at 100, or 50 each',
      0,
      PAIR,
      "target_weight_lbs = 50, target_load_basis = 'dumbbell_each'",
    ],
    [
      'a pair at 100, or 50 each',
      1,
      PAIR,
      "target_weight_lbs = 50, target_load_basis = 'dumbbell_each'",
    ],
  ])('ask, and keep each weight with its own meaning: %s, choosing %i', async (_, which, x, y) => {
    const [a, b] = (await start(2)) as [Device, Device];
    write(a, x);
    write(b, y);
    await syncAll();
    const question = b.sync.question('p')!;
    const { offers, comparisons } = (await planChoice(question, sha256))!;
    const loads = offers.map(({ body }) => body.exercises.find(({ id }) => id === ROW)!);
    const meaning = ({ target_weight_lbs, target_load_basis }: (typeof loads)[number]) => [
      target_weight_lbs,
      target_load_basis,
    ];
    expect(comparisons[0]!.differences).toHaveLength(1);

    const { versionId } = offers[which]!;
    expect(await keepBoth(b.store.planSync, question, versionId, () => 'copy', sha256)).toBe(true);
    await syncAll();

    for (const device of [a, b]) {
      expect(meaning(rowOn(device))).toEqual(meaning(loads[which]!));
      const [, copy] = [...device.sync.store.documents()].find(([id]) => id !== 'p')!;
      expect(copy.exercises.map(meaning)).toContainEqual(meaning(loads[1 - which]!));
    }
  });
});
