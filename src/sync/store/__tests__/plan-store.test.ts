// A program between the real store and its document, and the questions about it (VW-1304). Made-up
// data.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { type PulledDocument } from '../../engine/ports.js';
import {
  deleteExercise,
  editExercise,
  madeUpExercise,
  madeUpPlan,
  madeUpSchedule,
} from '../../plan/__tests__/made-up-plan.js';
import { calendarQuestion, planChoice } from '../../plan/question.js';
import { arrangePlan, type PlanBody } from '../../plan/schema.js';
import { createMemoryServer } from '../../testing/memory-server.js';
import { PlanDevice } from '../../testing/plan-device.js';
import { type VersionServer } from '../../version-server.js';
import { keepBoth, settleOverlap } from '../plan-answers.js';
import { SqliteDeviceStore } from './sqlite-device-store.js';

const AT = '2026-03-20T12:00:00.000Z';
const [MARCH, APRIL] = ['2026-03-02', '2026-04-06'] as const;

let dir: string;
const open = new Set<SqliteDeviceStore>();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'plan-store-'));
});
afterEach(async () => {
  for (const store of open) await store.close();
  open.clear();
  rmSync(dir, { recursive: true, force: true });
});

function openStore(name = 'store'): SqliteDeviceStore {
  const store = new SqliteDeviceStore(join(dir, `${name}.sqlite`));
  open.add(store);
  return store;
}

const pulled = (
  body: PlanBody,
  extra: Partial<PulledDocument<PlanBody>> = {},
): PulledDocument<PlanBody> => ({
  docId: 'p-1',
  body,
  agreed: { versionId: 'v1', bodyHash: 'h1' },
  notes: [],
  resend: false,
  take: [],
  ...extra,
});

/** The made-up plan with ids of its own, so that two of them fit in one store. */
function planOn(id: string, startsOn: string): PlanBody {
  const text = JSON.stringify(madeUpPlan({ deleted: [] }));
  const own = text.replace(
    /"((?:block|week|workout|exercise|schedule|outside)-[^"]*)"/g,
    `"${id}-$1"`,
  );
  const plan = JSON.parse(own) as PlanBody;
  return arrangePlan({
    ...plan,
    program: { ...plan.program, name: `Program ${id}` },
    schedules: [madeUpSchedule(`${id}-s`, `${id}-block-1`, 1, startsOn)],
  });
}

const startsOf = ({ schedules }: PlanBody): (string | null)[] =>
  schedules.map((row) => row.starts_on);

describe('a pulled plan', () => {
  it('is stored as it was, down to what was deleted, and is not sent back', async () => {
    const { planSync } = openStore();

    expect(await planSync.apply(pulled(madeUpPlan()))).toBe('applied');

    expect((await planSync.read('p-1')).body).toEqual(madeUpPlan());
    expect(await planSync.markedDocuments()).toEqual([]);
  });

  it('brings its own schedules where a place in the order is taken, and loses none', async () => {
    const { planSync } = openStore();
    const first = madeUpSchedule('schedule-1', 'block-1', 1, MARCH);
    const here = [first, madeUpSchedule('mine', 'block-1', 2, '2026-03-09')];
    await planSync.apply(pulled(madeUpPlan({ schedules: here })));
    const schedules = [
      first,
      madeUpSchedule('theirs', 'block-1', 2, '2026-03-16'),
      { ...madeUpSchedule('mine', 'block-1', 3, '2026-03-09'), reason: 'holiday' },
    ];

    expect(await planSync.apply(pulled(madeUpPlan({ schedules })))).toBe('applied');

    expect((await planSync.read('p-1')).body!.schedules).toEqual(schedules);
  });

  it('can pass an outside id from one row to another, and a row to a new parent', async () => {
    const { planSync } = openStore();
    await planSync.apply(pulled(madeUpPlan()));
    const plan = madeUpPlan();
    const [, second] = plan.workouts;
    const changed = arrangePlan({
      ...plan,
      workouts: [{ ...second!, external_id: 'outside-1' }],
      exercises: plan.exercises.map((row) => ({ ...row, workout_template_id: 'workout-2' })),
      deleted: [...plan.deleted, { part: 'workouts', id: 'workout-1', deletedAt: AT }],
    });

    expect(await planSync.apply(pulled(changed))).toBe('applied');

    expect((await planSync.read('p-1')).body).toEqual(changed);
  });

  it('is set aside when it holds a row of another program, and the row stays there', async () => {
    const { planSync } = openStore();
    await planSync.apply(pulled(madeUpPlan()));
    const thief = { ...planOn('b', APRIL), blocks: madeUpPlan().blocks, schedules: [], weeks: [] };
    const body = { ...thief, workouts: [], exercises: [] };

    expect(await planSync.apply(pulled(body, { docId: 'p-2' }))).toBe('owned_elsewhere');

    expect(await planSync.ownersOf('p-2', ['blocks:block-1', 'weeks:unknown'])).toEqual([
      { id: 'blocks:block-1', docId: 'p-1' },
    ]);
    expect((await planSync.read('p-1')).body).toEqual(madeUpPlan());
    expect((await planSync.read('p-2')).body).toBeNull();
  });

  it('is refused whole when another program has its outside id', async () => {
    const { planSync } = openStore();
    await planSync.apply(pulled(madeUpPlan()));
    const other = planOn('b', APRIL);
    const workouts = other.workouts.map((row) => ({ ...row, external_id: 'outside-1' }));

    const body = { ...other, workouts: workouts.slice(0, 1), exercises: [] };
    expect(await planSync.apply(pulled(body, { docId: 'p-2' }))).toBe('refused');

    expect((await planSync.read('p-2')).body).toBeNull();
  });
});

describe('a past workout', () => {
  const linked = (store: SqliteDeviceStore): unknown =>
    store.db
      .prepare('SELECT planned_exercise_id AS id FROM program_assignments WHERE session_id = ?')
      .all('done')
      .map((row) => (row as { id: string | null }).id);

  it('keeps its links through every change of the plan, and is never marked', async () => {
    const store = openStore();
    const { planSync } = store;
    await planSync.apply(pulled(madeUpPlan()));
    await store.rows.putSession({ id: 'done', startedAt: AT, endedAt: AT });
    store.db
      .prepare(
        `INSERT INTO program_assignments (id, session_id, planned_exercise_id, assigned_at)
         VALUES ('link', 'done', 'exercise-1', ?)`,
      )
      .run(AT);
    store.db.exec('DELETE FROM sync_marks');

    await planSync.apply(pulled(editExercise(madeUpPlan(), 'exercise-1', { target_sets: 9 })));
    expect(linked(store)).toEqual(['exercise-1']);

    await planSync.apply(pulled(arrangePlan(deleteExercise(madeUpPlan(), 'exercise-1'))));
    expect(linked(store)).toEqual([null]);

    await planSync.apply(pulled(madeUpPlan()));
    await store.forEngine.tidyUp();
    expect(linked(store)).toEqual(['exercise-1']);
    expect(store.db.prepare('SELECT * FROM sync_marks').all()).toEqual([]);
  });
});

/** Two real stores and a server. Reopen one to see what a restart leaves. */
interface Pair {
  readonly server: VersionServer;
  readonly stores: Record<'ipad' | 'mac', SqliteDeviceStore>;
  readonly ipad: PlanDevice;
  readonly mac: PlanDevice;
}

function pair(): Pair {
  const server = createMemoryServer({ sha256 });
  const stores = { ipad: openStore('ipad'), mac: openStore('mac') };
  const device = (name: 'ipad' | 'mac') => new PlanDevice(name, server, sha256, stores[name].plans);
  return { server, stores, ipad: device('ipad'), mac: device('mac') };
}

async function reopen({ server, stores }: Pair, name: 'ipad' | 'mac') {
  await stores[name].close();
  open.delete(stores[name]);
  const store = openStore(name);
  return { store, device: new PlanDevice(name, server, sha256, store.plans) };
}

async function syncAll(...devices: PlanDevice[]): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    for (const device of devices) expect((await device.sync()).outcome).toBe('done');
  }
}

/** The iPad says 4 sets and the Mac 5, and the Mac has one exercise more. */
async function clash(): Promise<Pair> {
  const both = pair();
  const { ipad, mac } = both;
  ipad.store.add('p-1', madeUpPlan());
  await syncAll(ipad, mac);
  ipad.store.edit('p-1', (body) => editExercise(body, 'exercise-1', { target_sets: 4 }));
  mac.store.edit('p-1', (body) => {
    const changed = editExercise(body, 'exercise-1', { target_sets: 5 });
    const added = madeUpExercise('exercise-9', 'workout-2');
    return { ...changed, exercises: [...changed.exercises, added] };
  });
  await syncAll(ipad, mac);
  return both;
}

const setsOf = (device: PlanDevice): number =>
  device.plan('p-1')!.exercises.find((row) => row.id === 'exercise-1')!.target_sets;

describe('a plan changed on two devices', () => {
  it('asks after a restart too, without a network, and the answer outlives the next one', async () => {
    const both = await clash();
    const first = await reopen(both, 'mac');
    const question = first.device.question('p-1')!;
    const theirs = (await first.device.offers(question)).find(
      ({ body }) => body.exercises[0]!.target_sets === 4,
    )!;
    expect(await first.device.choose(question, theirs.versionId)).toBe(true);
    both.stores.mac = first.store;

    const second = await reopen(both, 'mac');
    expect(second.device.question('p-1')!.question!.chosen).toBe(theirs.versionId);
    expect(setsOf(second.device)).toBe(5);

    await syncAll(second.device, both.ipad);
    expect([setsOf(second.device), setsOf(both.ipad)]).toEqual([4, 4]);
    expect(second.device.question('p-1')).toBeUndefined();
  });

  it('gives the screen what differs, in which weeks, and where each plan came from', async () => {
    const { ipad } = await clash();

    const choice = (await planChoice(ipad.question('p-1')!, sha256))!;

    expect(choice.offers.map(({ deviceId }) => deviceId)).toEqual(['ipad', 'mac']);
    expect(choice.offers.every(({ receivedAt }) => !Number.isNaN(Date.parse(receivedAt)))).toBe(
      true,
    );
    expect(choice.chosen).toBeNull();
    const workout = { block: 'Base', workout: 'Pull', exerciseId: 'made-up-row' };
    expect(choice.comparisons).toEqual([
      {
        first: choice.offers[0]!.versionId,
        second: choice.offers[1]!.versionId,
        differences: [
          {
            part: 'exercises',
            id: 'exercise-1',
            place: { ...workout, week: 1 },
            is: 'changed',
            values: { target_sets: { first: 4, second: 5 } },
          },
          {
            part: 'exercises',
            id: 'exercise-9',
            place: { ...workout, week: 2 },
            is: 'only_second',
            values: {},
          },
        ],
        weeks: [
          { block: 'Base', week: 1 },
          { block: 'Base', week: 2 },
        ],
      },
    ]);
  });

  it('can keep both: the other plan becomes one archived program, whoever asks for it', async () => {
    const { ipad, mac, stores } = await clash();
    for (const [device, { planSync }] of [
      [ipad, stores.ipad],
      [mac, stores.mac],
    ] as const) {
      const question = device.question('p-1')!;
      const chosen = question.heads[0]!.versionId;
      expect(await keepBoth(planSync, question, chosen, () => 'The other one', sha256)).toBe(true);
    }

    await syncAll(ipad, mac);

    for (const device of [ipad, mac]) {
      const [kept, copy, ...more] = [...device.store.documents()]
        .sort(([a], [b]) => (a === 'p-1' ? -1 : b === 'p-1' ? 1 : 0))
        .map(([, body]) => body);
      expect(more).toEqual([]);
      expect(kept!.exercises.map((row) => row.target_sets)).toEqual([4, 3, 3]);
      expect(copy!.exercises.map((row) => row.target_sets).sort()).toEqual([3, 3, 3, 5]);
      expect(copy!.program).toMatchObject({ name: 'The other one' });
      expect(copy!.program.archived_at).not.toBeNull();
    }
  });

  it('does not ask when both only deleted the same exercise', async () => {
    const { ipad, mac } = pair();
    ipad.store.add('p-1', madeUpPlan());
    await syncAll(ipad, mac);
    for (const [device, at] of [
      [ipad, '2026-03-03T12:00:00.000Z'],
      [mac, '2026-03-04T12:00:00.000Z'],
    ] as const) {
      const without = arrangePlan(deleteExercise(device.plan('p-1')!, 'exercise-2', at));
      device.store.add('p-1', without);
    }

    await syncAll(ipad, mac);

    expect(ipad.question('p-1')).toBeUndefined();
    expect(mac.plan('p-1')).toEqual(ipad.plan('p-1'));
    expect(mac.plan('p-1')!.deleted).toContainEqual({
      part: 'exercises',
      id: 'exercise-2',
      deletedAt: '2026-03-03T12:00:00.000Z',
    });
  });
});

describe('two programs with the same dates', () => {
  const namesOn = (device: PlanDevice): string[] => [...device.store.documents().keys()];
  const waitingOn = (device: PlanDevice) =>
    device.store.parked.parkedDocuments().map(({ docId, reason }) => `${docId} ${reason}`);

  /** Each made on its own device while the other did not know. */
  async function sameDates(): Promise<Pair> {
    const both = pair();
    both.ipad.store.add('a', planOn('a', MARCH));
    both.mac.store.add('b', planOn('b', '2026-03-09'));
    await syncAll(both.ipad, both.mac);
    return both;
  }

  const ask = async (device: PlanDevice, { planSync }: SqliteDeviceStore) => {
    const [parked] = device.store.parked.parkedDocuments();
    return calendarQuestion(parked!, await planSync.calendars(), sha256);
  };

  it('are both kept, and each device asks about the other one, also after a restart', async () => {
    const both = await sameDates();

    expect([namesOn(both.ipad), namesOn(both.mac)]).toEqual([['a'], ['b']]);
    expect([waitingOn(both.ipad), waitingOn(both.mac)]).toEqual([['b overlaps'], ['a overlaps']]);
    expect((await both.server.documents()).documents.map(({ docId }) => docId)).toEqual(['a', 'b']);

    const { device, store } = await reopen(both, 'ipad');
    await syncAll(device);
    expect(await ask(device, store)).toMatchObject({
      docId: 'b',
      offer: { deviceId: 'mac', body: { program: { name: 'Program b' } } },
      shared: [
        {
          block: { programId: 'b', name: 'Base', startsOn: '2026-03-09' },
          other: { programId: 'a', name: 'Base', startsOn: MARCH },
          otherProgram: 'Program a',
          from: '2026-03-09',
          to: '2026-03-15',
        },
      ],
    });
  });

  it.each([
    ['here', 'a'],
    ['waiting', 'b'],
  ] as const)('end with one archived, the one %s, and both on every device', async (side, gone) => {
    const { ipad, mac, stores } = await sameDates();
    const [parked] = ipad.store.parked.parkedDocuments();

    expect(await settleOverlap(stores.ipad.planSync, parked!, side, AT, sha256)).toBe(true);
    await syncAll(ipad, mac);

    for (const device of [ipad, mac]) {
      expect(namesOn(device)).toEqual(['a', 'b']);
      expect(waitingOn(device)).toEqual([]);
      for (const id of ['a', 'b']) {
        expect(device.plan(id)!.program.archived_at).toBe(id === gone ? AT : null);
      }
    }
    expect(await settleOverlap(stores.ipad.planSync, parked!, side, AT, sha256)).toBe(false);
  });

  it('settle by themselves once one of them is moved', async () => {
    const { ipad, mac } = await sameDates();

    ipad.store.edit('a', (body) => ({
      ...body,
      schedules: [...body.schedules, madeUpSchedule('a-moved', 'a-block-1', 2, APRIL)],
    }));
    await syncAll(ipad, mac);

    for (const device of [ipad, mac]) {
      expect(namesOn(device)).toEqual(['a', 'b']);
      expect(waitingOn(device)).toEqual([]);
      expect(startsOf(device.plan('a')!)).toEqual([MARCH, APRIL]);
    }
  });

  it('do not ask when they only changed places on one device', async () => {
    const { ipad, mac } = pair();
    ipad.store.add('a', planOn('a', MARCH));
    ipad.store.add('b', planOn('b', APRIL));
    await syncAll(ipad, mac);
    const move = (id: string, startsOn: string): void =>
      ipad.store.edit(id, (body) => ({
        ...body,
        schedules: [...body.schedules, madeUpSchedule(`${id}-2`, `${id}-block-1`, 2, startsOn)],
      }));
    move('a', APRIL);
    move('b', MARCH);

    await ipad.sync();
    await mac.sync();

    expect(waitingOn(mac)).toEqual([]);
    expect(startsOf(mac.plan('a')!)).toEqual([MARCH, APRIL]);
    expect(startsOf(mac.plan('b')!)).toEqual([APRIL, MARCH]);
  });

  it('are no choice between versions, so choosing one answers nothing', async () => {
    const { ipad } = await sameDates();
    const [parked] = ipad.store.parked.parkedDocuments();

    expect(await ipad.choose(parked!, parked!.heads[0]!.versionId)).toBe(false);
    expect(await planChoice(parked!, sha256)).toBeNull();
  });
});
