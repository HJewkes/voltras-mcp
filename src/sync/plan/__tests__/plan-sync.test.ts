import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { DeviceDied } from '../../testing/device.js';
import { createMemoryServer } from '../../testing/memory-server.js';
import { PlanDevice } from '../../testing/plan-device.js';
import { type VersionServer } from '../../version-server.js';
import { arrangePlan, type PlanBody } from '../schema.js';
import { deleteExercise, editExercise, madeUpExercise, madeUpPlan } from './made-up-plan.js';

const DOC = 'program-1';

const setSets = (device: PlanDevice, sets: number): void =>
  device.store.edit(DOC, (body) => editExercise(body, 'exercise-1', { target_sets: sets }));
const setsOf = (device: PlanDevice): number =>
  device.plan(DOC)!.exercises.find((row) => row.id === 'exercise-1')!.target_sets;
const shown = (device: PlanDevice): PlanBody => arrangePlan(device.plan(DOC)!);

async function syncAll(...devices: PlanDevice[]): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    for (const device of devices) expect((await device.sync()).outcome).toBe('done');
  }
}

const headIds = async (server: VersionServer): Promise<string[]> =>
  (await server.documents()).documents
    .find(({ docId }) => docId === DOC)!
    .heads.map((head) => head.versionId);

interface Trio {
  readonly server: VersionServer;
  readonly ipad: PlanDevice;
  readonly mac: PlanDevice;
  readonly phone: PlanDevice;
}

/** Three devices that hold the same plan. */
async function trio(): Promise<Trio> {
  const server = createMemoryServer({ sha256 });
  const [ipad, mac, phone] = ['ipad', 'mac', 'phone'].map(
    (name) => new PlanDevice(name, server, sha256),
  ) as [PlanDevice, PlanDevice, PlanDevice];
  ipad.store.add(DOC, madeUpPlan());
  await syncAll(ipad, mac, phone);
  return { server, ipad, mac, phone };
}

/** The iPad says 4 sets and the Mac 5. The phone changed nothing. */
async function clash(): Promise<Trio> {
  const all = await trio();
  setSets(all.ipad, 4);
  setSets(all.mac, 5);
  await syncAll(all.ipad, all.mac, all.phone);
  return all;
}

/** The version in which the first exercise has this many sets. */
async function offerOf(device: PlanDevice, sets: number) {
  const question = device.question(DOC)!;
  const offers = await device.offers(question);
  const offer = offers.find(({ body }) =>
    body.exercises.some((row) => row.id === 'exercise-1' && row.target_sets === sets),
  )!;
  return { question, offer };
}

async function choose(device: PlanDevice, sets: number): Promise<boolean> {
  const { question, offer } = await offerOf(device, sets);
  return device.choose(question, offer.versionId);
}

describe('a plan changed on one device', () => {
  it('reaches the others without a question', async () => {
    const { ipad, mac, phone } = await trio();
    setSets(mac, 5);
    mac.store.edit(DOC, (body) => deleteExercise(body, 'exercise-2'));

    await syncAll(mac, ipad, phone);

    for (const device of [ipad, phone]) {
      expect(shown(device)).toEqual(shown(mac));
      expect(device.question(DOC)).toBeUndefined();
    }
  });
});

describe('a plan changed on two devices', () => {
  it('asks on every device, and each goes on showing the plan it showed', async () => {
    const { server, ipad, mac, phone } = await clash();

    expect([ipad, mac, phone].map(setsOf)).toEqual([4, 5, 3]);
    const open = await headIds(server);
    expect(open).toHaveLength(2);
    for (const device of [ipad, mac, phone]) {
      const question = device.question(DOC)!;
      expect(question.heads.map((head) => head.versionId)).toEqual(open);
      const offers = await device.offers(question);
      expect(offers.map(({ body }) => body.exercises[0]!.target_sets)).toEqual([4, 5]);
    }
  });

  it('does not ask when both made the same change', async () => {
    const { server, ipad, mac, phone } = await trio();
    setSets(ipad, 4);
    setSets(mac, 4);

    await syncAll(ipad, mac, phone);

    expect([ipad, mac, phone].map(setsOf)).toEqual([4, 4, 4]);
    expect(mac.question(DOC)).toBeUndefined();
    expect(await headIds(server)).toHaveLength(1);
  });

  it.each([4, 5])('shows the chosen plan everywhere, with %i sets', async (sets) => {
    const { server, ipad, mac, phone } = await clash();

    expect(await choose(phone, sets)).toBe(true);
    await syncAll(phone, ipad, mac);

    for (const device of [ipad, mac, phone]) {
      expect(setsOf(device)).toBe(sets);
      expect(device.question(DOC)).toBeUndefined();
      expect(device.store.markedDocuments()).toEqual([]);
    }
    expect(await headIds(server)).toHaveLength(1);
  });

  it('can be answered without a network', async () => {
    const { ipad, mac } = await clash();
    mac.online = false;

    expect(await choose(mac, 4)).toBe(true);
    expect((await mac.sync()).outcome).toBe('unreachable');
    expect(setsOf(mac)).toBe(5);

    mac.online = true;
    await syncAll(mac, ipad);
    expect([setsOf(mac), setsOf(ipad)]).toEqual([4, 4]);
  });

  it('takes the rows only the other plan had off every device', async () => {
    const { ipad, mac, phone } = await trio();
    setSets(ipad, 4);
    mac.store.edit(DOC, (body) => ({
      ...body,
      exercises: [...body.exercises, madeUpExercise('exercise-9', 'workout-2')],
    }));
    await syncAll(ipad, mac, phone);

    await choose(phone, 4);
    await syncAll(phone, mac, ipad);

    expect(shown(mac)).toEqual(shown(ipad));
    expect(shown(mac).exercises.map((row) => row.id)).not.toContain('exercise-9');
  });

  it('asks once more when two devices chose differently, and not when they agreed', async () => {
    const apart = await clash();
    await choose(apart.ipad, 4);
    await choose(apart.mac, 5);
    await syncAll(apart.ipad, apart.mac, apart.phone);

    expect(apart.phone.question(DOC)).toBeDefined();
    expect([apart.ipad, apart.mac].map(setsOf)).toEqual([4, 5]);

    const agreed = await clash();
    await choose(agreed.ipad, 5);
    await choose(agreed.mac, 5);
    await syncAll(agreed.ipad, agreed.mac, agreed.phone);

    expect([agreed.ipad, agreed.mac, agreed.phone].map(setsOf)).toEqual([5, 5, 5]);
    expect(agreed.phone.question(DOC)).toBeUndefined();
  });

  it('does not use an answer on a change that was never on the screen', async () => {
    const { ipad, mac, phone } = await clash();
    await choose(phone, 4);
    setSets(mac, 6);
    await mac.sync();

    await syncAll(phone, ipad, mac);

    expect([ipad, mac].map(setsOf)).toEqual([4, 6]);
    const offers = await phone.offers(phone.question(DOC)!);
    expect(offers.map(({ body }) => body.exercises[0]!.target_sets).sort()).toEqual([4, 6]);
  });

  it('refuses an answer to a question that has changed since it was shown', async () => {
    const { mac, phone } = await clash();
    const { question, offer } = await offerOf(phone, 4);
    setSets(mac, 6);
    await mac.sync();
    await phone.sync();

    expect(await phone.choose(question, offer.versionId)).toBe(false);
    expect(phone.question(DOC)!.question!.chosen).toBeNull();
  });

  it('settles three plans with one answer', async () => {
    const { server, ipad, mac, phone } = await trio();
    [ipad, mac, phone].forEach((device, i) => setSets(device, 4 + i));
    await syncAll(ipad, mac, phone);
    expect(await headIds(server)).toHaveLength(3);

    await choose(ipad, 5);
    await syncAll(ipad, mac, phone);

    expect([ipad, mac, phone].map(setsOf)).toEqual([5, 5, 5]);
    expect(await headIds(server)).toHaveLength(1);
  });

  it('sends the answer once more when the run dies at any step', async () => {
    for (let at = 0, died = true; died; at += 1) {
      const { server, ipad, mac, phone } = await clash();
      await choose(phone, 4);
      let step = 0;
      died = false;
      await phone
        .sync((name) => {
          step += 1;
          if (step - 1 !== at) return;
          died = true;
          throw new DeviceDied(name);
        })
        .catch((error: unknown) => expect(error).toBeInstanceOf(DeviceDied));

      await syncAll(phone, ipad, mac);

      expect([ipad, mac, phone].map(setsOf), `step ${at}`).toEqual([4, 4, 4]);
      expect(await headIds(server)).toHaveLength(1);
    }
  });

  it('gives a new device the latest plan to show, and the question', async () => {
    const { server } = await clash();
    const tablet = new PlanDevice('tablet', server, sha256);

    await tablet.sync();

    expect(setsOf(tablet)).toBe(5);
    expect(tablet.question(DOC)).toBeDefined();
  });

  it('can keep the other plan as a program of its own, once for all devices', async () => {
    const { ipad, mac, phone } = await clash();
    for (const device of [ipad, mac]) {
      const { offer } = await offerOf(device, 5);
      await device.keepToo(DOC, offer);
      await choose(device, 4);
    }

    await syncAll(ipad, mac, phone);

    const plans = [...phone.store.documents().values()];
    expect(plans.map((plan) => plan.program.name)).toEqual([
      'Made-up program',
      'Made-up program (other)',
    ]);
    expect(plans[1]!.exercises.map((row) => row.target_sets).sort()).toEqual([3, 3, 5]);
    expect(setsOf(phone)).toBe(4);
  });
});

describe('a plan that claims a row of another program', () => {
  it('is set aside, and the row stays where it is', async () => {
    const { ipad, mac } = await trio();
    mac.online = false;
    ipad.store.add('program-2', madeUpPlan());
    await ipad.sync();
    mac.online = true;

    await syncAll(mac);

    expect(mac.store.parked.parkedDocuments()).toMatchObject([
      { docId: 'program-2', reason: 'owned_elsewhere' },
    ]);
    expect(shown(mac)).toEqual(madeUpPlan());
  });
});
