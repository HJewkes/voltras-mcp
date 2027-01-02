// What the engine promises, whichever store a device has (VW-1304).

import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { sealVersion, type DocumentVersion } from '../../document/version.js';
import { Device, DeviceDied, type RunHook } from '../../testing/device.js';
import { type DeviceStore } from '../../testing/device-store.js';
import { createMemoryServer } from '../../testing/memory-server.js';
import { contentsOf } from '../../testing/simulator.js';
import { SyncRefusedError, type VersionServer } from '../../version-server.js';
import { madeUpSet, madeUpWorkout } from '../../workout/__tests__/made-up-workout.js';
import {
  WORKOUT_DOCUMENT,
  type WorkoutBody,
  type WorkoutContents,
  type WorkoutSet,
} from '../../workout/schema.js';
import { liveSets, releaseSet } from '../../workout/tombstones.js';
import { SyncUnreachableError } from '../ports.js';

const AT = '2026-03-02T14:00:00.000Z';

const workout = (...ids: string[]): WorkoutContents =>
  madeUpWorkout({
    sets: ids.map((id) => madeUpSet(id)),
    deletedSets: [],
    reports: [],
    idleReps: [],
  });

function train(device: Device, docId: string, body: WorkoutBody): void {
  device.store.startWorkout(docId, body);
  device.store.finishWorkout();
}

const editBody =
  (change: (body: WorkoutContents) => WorkoutContents) =>
  (body: WorkoutBody): WorkoutBody =>
    change(body as WorkoutContents);

const setNotes = (device: Device, docId: string, notes: string | null): void =>
  device.store.edit(
    docId,
    editBody((body) => ({ ...body, session: { ...body.session, notes } })),
  );

const setRow = (device: Device, docId: string, id: string, row: object): void =>
  device.store.edit(
    docId,
    editBody((body) => ({
      ...body,
      sets: body.sets.map((set) =>
        set.row.id === id ? { ...set, row: { ...set.row, ...row } } : set,
      ),
    })),
  );

const setLoad = (device: Device, docId: string, id: string, load: number): void =>
  setRow(device, docId, id, { weight_lbs: load });

const deleteSet = (device: Device, docId: string, id: string): void =>
  device.store.edit(
    docId,
    editBody((body) => releaseSet(body, id, AT)),
  );

const contents = (device: Device, docId: string): WorkoutContents =>
  device.store.documents().get(docId) as WorkoutContents;
const notesOf = (device: Device, docId = 'w-1'): string | null =>
  contents(device, docId).session.notes;
const setsIn = (device: Device, docId: string): string[] =>
  [...liveSets(device.store.documents().get(docId)!).keys()].sort();
const setIn = (device: Device, docId: string, id: string): WorkoutSet | undefined =>
  liveSets(device.store.documents().get(docId)!).get(id);

async function settle(...devices: Device[]): Promise<void> {
  for (let round = 0; round < 6; round += 1) {
    for (const device of devices) expect((await device.sync()).outcome).toBe('done');
  }
  for (const device of devices) {
    expect(contentsOf(device)).toBe(contentsOf(devices[0]!));
    expect(device.store.markedDocuments()).toEqual([]);
  }
}

interface Pair {
  readonly server: VersionServer;
  readonly ipad: Device;
  readonly mac: Device;
}

/** Calls `act` the first time the run reaches `step`. */
function onceAt(step: string, act: () => void): RunHook {
  let done = false;
  return (now) => {
    if (done || now !== step) return;
    done = true;
    act();
  };
}

const openVersions = async (server: VersionServer): Promise<number[]> =>
  (await server.documents()).documents.map((document) => document.heads.length);

export interface EngineContractOptions {
  readonly makeStore: () => DeviceStore;
  /** False for a store that cannot hold the made-up next version of the document. */
  readonly canUpdate: boolean;
  /** A new, empty server with an epoch of its own. In memory when left out. */
  readonly makeServer?: () => VersionServer;
}

export function engineContract(options: EngineContractOptions): void {
  let servers = 0;
  const inMemory = (): VersionServer =>
    createMemoryServer({ sha256, epoch: `epoch-${(servers += 1)}` });
  const makeServer = options.makeServer ?? inMemory;

  const newDevice = (name: string, server: VersionServer): Device =>
    new Device(name, server, sha256, options.makeStore());

  /** Two devices that both hold workout `w-1`, with sets `a` and `b`. */
  async function pair(server = makeServer()): Promise<Pair> {
    const ipad = newDevice('ipad', server);
    const mac = newDevice('mac', server);
    train(ipad, 'w-1', workout('a', 'b'));
    await settle(ipad, mac);
    return { server, ipad, mac };
  }

  describe('a device that only fetches', () => {
    it('takes in what others sent, sends nothing, and catches up when it may send', async () => {
      const server = makeServer();
      const [mac, ipad] = [newDevice('mac', server), newDevice('ipad', server)];
      ipad.fetchOnly = true;
      train(mac, 'w-1', workout('a', 'b'));
      train(ipad, 'own', workout('c'));
      await mac.sync();
      const before = await server.changes(0);

      expect(await ipad.sync()).toMatchObject({ outcome: 'done', sent: 0, merged: 0, applied: 1 });
      setNotes(ipad, 'w-1', 'typed on the ipad');
      setLoad(mac, 'w-1', 'a', 60);
      await ipad.sync(undefined, { checkNothingMissing: true });

      expect(setsIn(ipad, 'w-1')).toEqual(['a', 'b']);
      expect(await server.changes(0)).toEqual(before);
      await mac.sync();
      await ipad.sync();
      expect(notesOf(ipad)).toBe('typed on the ipad');
      expect(ipad.store.parked.parkedDocuments()).toMatchObject([{ reason: 'unsent_edit' }]);

      ipad.fetchOnly = false;
      await settle(mac, ipad);
      expect(notesOf(mac)).toBe('typed on the ipad');
      expect(setIn(ipad, 'w-1', 'a')!.row.weight_lbs).toBe(60);
      expect(setsIn(mac, 'own')).toEqual(['c']);
    });

    it('takes in a new version when its own mark meant no change', async () => {
      const { ipad, mac } = await pair();
      ipad.fetchOnly = true;
      ipad.store.edit('w-1', (body) => body);
      setNotes(mac, 'w-1', 'from the mac');
      await mac.sync();

      await ipad.sync();

      expect(notesOf(ipad)).toBe('from the mac');
      expect(ipad.store.parked.parkedDocuments()).toEqual([]);
    });

    it('leaves it to others to merge, and then shows what they made', async () => {
      const { server, ipad, mac } = await pair();
      const phone = newDevice('phone', server);
      phone.fetchOnly = true;
      setNotes(ipad, 'w-1', 'one');
      setLoad(mac, 'w-1', 'a', 60);
      await ipad.sync();
      let phoneRan = false;
      await mac
        .sync((step) => {
          // Both versions are on the server now, and nobody has merged them.
          if (step === 'push: answered') throw new DeviceDied(step);
        })
        .catch(() => (phoneRan = true));
      expect(phoneRan).toBe(true);
      expect(await openVersions(server)).toEqual([2]);

      expect((await phone.sync()).outcome).toBe('done');

      expect(await openVersions(server)).toEqual([2]);
      expect(phone.store.documents().size).toBe(0);
      expect(phone.store.parked.parkedDocuments()).toHaveLength(1);
      await settle(ipad, mac);
      await phone.sync();
      expect(notesOf(phone)).toBe('one');
      expect(phone.store.parked.parkedDocuments()).toEqual([]);
    });
  });

  describe('one sync run', () => {
    it('brings a finished workout and a later edit to the other device', async () => {
      const { ipad, mac } = await pair();
      setNotes(mac, 'w-1', 'from the mac');

      await settle(mac, ipad);

      expect(setsIn(ipad, 'w-1')).toEqual(['a', 'b']);
      expect(notesOf(ipad)).toBe('from the mac');
    });

    it('merges changes made on both devices, and shows the value that lost', async () => {
      const { server, ipad, mac } = await pair();
      setNotes(ipad, 'w-1', 'first');
      setLoad(ipad, 'w-1', 'a', 60);
      setNotes(mac, 'w-1', 'second');

      await settle(ipad, mac);

      expect(notesOf(ipad)).toBe('second');
      expect(setIn(mac, 'w-1', 'a')!.row.weight_lbs).toBe(60);
      expect(await openVersions(server)).toEqual([1]);
      for (const device of [ipad, mac]) {
        expect(device.store.notes('w-1')).toMatchObject([
          { at: ['session'], used: { notes: 'second' }, kept: { notes: 'first' } },
        ]);
      }
    });

    it('sends nothing when a mark turns out to mean no change', async () => {
      const { server, ipad } = await pair();
      const before = await server.changes(0);
      ipad.store.edit('w-1', (body) => body);

      expect(await ipad.sync()).toMatchObject({ outcome: 'done', sent: 0 });

      expect(await server.changes(0)).toEqual(before);
      expect(ipad.store.markedDocuments()).toEqual([]);
    });

    it('keeps practice-only workouts on the device', async () => {
      const { server, ipad } = await pair();
      train(ipad, 'practice', { ...workout(), sets: [madeUpSet('p', { source: 'mock' })] });

      await ipad.sync();

      expect((await server.documents()).documents.map(({ docId }) => docId)).toEqual(['w-1']);
    });

    it('does nothing while a workout is open, and leaves that workout alone', async () => {
      const { server, ipad, mac } = await pair();
      setNotes(mac, 'w-1', 'from the mac');
      await mac.sync();
      setLoad(ipad, 'w-1', 'a', 60);
      const open = workout('c');
      ipad.store.startWorkout('w-2', open);
      const before = await server.documents();

      expect((await ipad.sync()).outcome).toBe('workout_open');

      expect(ipad.store.openWorkout()).toEqual(open);
      expect(notesOf(ipad)).toBeNull();
      expect(await server.documents()).toEqual(before);
    });

    it('stops before writing when a workout starts during the run', async () => {
      const { ipad, mac } = await pair();
      setNotes(mac, 'w-1', 'from the mac');
      await mac.sync();
      const start = (): void => ipad.store.startWorkout('w-2', workout('c'));

      const report = await ipad.sync(onceAt('version: answered', start));

      expect(report).toMatchObject({ outcome: 'workout_open', applied: 0 });
      expect(notesOf(ipad)).toBeNull();
    });
  });

  describe('a run that dies', () => {
    /** Both devices have changed, moved and deleted things, and neither has sent any of it. */
    async function busyPair(): Promise<Pair> {
      const both = await pair();
      const { ipad, mac } = both;
      train(ipad, 'w-2', workout('c', 'd'));
      train(mac, 'w-3', workout('e'));
      await settle(ipad, mac);
      setLoad(mac, 'w-1', 'a', 60);
      deleteSet(mac, 'w-2', 'd');
      mac.store.moveSet('b', 'w-1', 'w-3', AT);
      await mac.sync();
      setNotes(ipad, 'w-1', 'from the ipad');
      train(ipad, 'w-4', workout('f'));
      return both;
    }

    const expectAll = (ipad: Device): void => {
      expect(['w-1', 'w-2', 'w-3', 'w-4'].map((docId) => setsIn(ipad, docId))).toEqual([
        ['a'],
        ['c'],
        ['b', 'e'],
        ['f'],
      ]);
      expect(notesOf(ipad)).toBe('from the ipad');
      expect(setIn(ipad, 'w-1', 'a')!.row.weight_lbs).toBe(60);
      expect(ipad.store.untidy()).toEqual([]);
      expect(ipad.store.parked.parkedDocuments()).toEqual([]);
    };

    /** Runs the same sync again and again, failing one step later each time, until none is left. */
    async function failAtEachStep(fail: (step: string) => void): Promise<string[]> {
      const reached: string[] = [];
      for (let at = 0; ; at += 1) {
        const { server, ipad, mac } = await busyPair();
        let step = 0;
        let failed: string | undefined;
        const hook: RunHook = (name) => {
          step += 1;
          if (step - 1 !== at) return;
          failed = name;
          fail(name);
        };
        await ipad.sync(hook).catch((error: unknown) => {
          if (!(error instanceof DeviceDied)) throw error;
        });
        if (failed === undefined) return reached;
        reached.push(failed);

        await settle(ipad, mac);

        expectAll(ipad);
        expect(await openVersions(server), failed).toEqual([1, 1, 1, 1]);
      }
    }

    it('loses nothing and doubles nothing, at whatever step it dies', async () => {
      const reached = await failAtEachStep((step) => {
        throw new DeviceDied(step);
      });

      expect(reached).toEqual(
        expect.arrayContaining([
          'push: sending',
          'push: answered',
          'recordSent: before',
          'apply: half-way',
          'apply: saved',
          'savePosition: before',
          'tidyUp: before',
        ]),
      );
    });

    it('loses nothing when any one request or its answer is lost', async () => {
      const reached = await failAtEachStep((step) => {
        if (/: (sending|answered)$/.test(step)) throw new SyncUnreachableError();
      });

      expect(reached).toContain('push: answered');
    });

    it('keeps an undo made before the lost answer was settled', async () => {
      const { ipad, mac } = await pair();
      setNotes(ipad, 'w-1', 'a mistake');
      const lose = (): void => {
        throw new SyncUnreachableError();
      };
      expect((await ipad.sync(onceAt('push: answered', lose))).outcome).toBe('unreachable');
      setNotes(ipad, 'w-1', null);

      await settle(ipad, mac);

      expect(notesOf(mac)).toBeNull();
    });
  });

  describe('an edit during a run', () => {
    it.each(['push: sending', 'push: answered', 'recordSent: before'])(
      'is still sent when it comes at "%s"',
      async (step) => {
        const { ipad, mac } = await pair();
        setNotes(ipad, 'w-1', 'early');

        await ipad.sync(onceAt(step, () => setNotes(ipad, 'w-1', 'late')));
        await settle(ipad, mac);

        expect(notesOf(mac)).toBe('late');
      },
    );

    it.each(['changes: answered', 'version: answered'])(
      'is not overwritten by what is being pulled when it comes at "%s"',
      async (step) => {
        const { ipad, mac } = await pair();
        setLoad(mac, 'w-1', 'a', 60);
        await mac.sync();

        await ipad.sync(onceAt(step, () => setNotes(ipad, 'w-1', 'mine')));
        await settle(ipad, mac);

        expect(notesOf(mac)).toBe('mine');
        expect(setIn(ipad, 'w-1', 'a')!.row.weight_lbs).toBe(60);
      },
    );

    it('joins a second call to the run in progress', async () => {
      const { ipad } = await pair();
      setNotes(ipad, 'w-1', 'once');

      const engine = ipad.engine();
      const [first, second] = [engine.sync(), engine.sync()];

      expect(second).toBe(first);
      expect((await first).sent).toBe(1);
    });
  });

  describe('an edit, a delete and a forgotten set', () => {
    const ACTS = {
      edit: (device: Device) => setLoad(device, 'w-1', 'a', 60),
      delete: (device: Device) => deleteSet(device, 'w-1', 'a'),
      /** A fault: the set is gone without a delete record. */
      forget: (device: Device) =>
        device.store.edit(
          'w-1',
          editBody((body) => ({ ...body, sets: body.sets.filter((set) => set.row.id !== 'a') })),
        ),
      nothing: () => undefined,
    };
    type Act = keyof typeof ACTS;
    const acts = Object.keys(ACTS) as Act[];
    // With all three forgetting, no device holds the set any more, so sync has nothing to keep.
    const triples = acts
      .flatMap((x) => acts.flatMap((y) => acts.map((z): Act[] => [x, y, z])))
      .filter((triple) => triple.some((act) => act !== 'forget'));

    it('keep the set unless it was only deleted, whoever does what and syncs first', async () => {
      for (const triple of triples) {
        const { server, ipad, mac } = await pair();
        const phone = newDevice('phone', server);
        const devices = [ipad, mac, phone];
        await settle(...devices);

        triple.forEach((act, i) => ACTS[act](devices[i]!));
        await settle(...devices);

        const stays = triple.includes('edit') || !triple.includes('delete');
        expect(setsIn(phone, 'w-1'), triple.join()).toEqual(stays ? ['a', 'b'] : ['b']);
      }
    });

    it('deletes a set for good, also after both devices merged the same things', async () => {
      const { ipad, mac } = await pair();
      setNotes(ipad, 'w-1', 'x');
      setLoad(mac, 'w-1', 'a', 60);
      await Promise.all([ipad.sync(), mac.sync()]);
      await settle(ipad, mac);

      deleteSet(mac, 'w-1', 'a');
      await settle(mac, ipad);

      expect(setsIn(ipad, 'w-1')).toEqual(['b']);
    });

    it('stops merging when two devices sync in step', async () => {
      const { server, ipad, mac } = await pair();
      for (let round = 0; round < 20; round += 1) {
        setNotes(ipad, 'w-1', `ipad ${round}`);
        setLoad(mac, 'w-1', 'a', round);
        await Promise.all([ipad.sync(), mac.sync()]);
        await Promise.all([ipad.sync(), mac.sync()]);
      }

      await settle(ipad, mac);

      expect(await openVersions(server)).toEqual([1]);
    });
  });

  describe('a set moved to another workout', () => {
    async function pairWithTwo(): Promise<Pair> {
      const both = await pair();
      train(both.ipad, 'w-2', workout('c'));
      await settle(both.ipad, both.mac);
      return both;
    }

    it('moves on the other device too', async () => {
      const { ipad, mac } = await pairWithTwo();
      ipad.store.moveSet('a', 'w-1', 'w-2', AT);

      await settle(ipad, mac);

      expect(setsIn(mac, 'w-1')).toEqual(['b']);
      expect(setsIn(mac, 'w-2')).toEqual(['a', 'c']);
    });

    it('is sent in its new workout first, so the server always has it', async () => {
      const { ipad, mac } = await pairWithTwo();
      ipad.store.moveSet('a', 'w-1', 'w-2', AT);
      const die = (): void => {
        throw new DeviceDied('after the first push');
      };
      await expect(ipad.sync(onceAt('recordSent: saved', die))).rejects.toThrow(DeviceDied);

      await mac.sync();

      expect([...setsIn(mac, 'w-1'), ...setsIn(mac, 'w-2')]).toContain('a');
    });

    it('stays moved when the other device edits it in the old workout', async () => {
      const { server, ipad, mac } = await pairWithTwo();
      ipad.store.moveSet('a', 'w-1', 'w-2', AT);
      setLoad(mac, 'w-1', 'a', 60);

      await settle(ipad, mac);

      for (const device of [ipad, mac]) {
        expect(setsIn(device, 'w-1')).toEqual(['b']);
        expect(setsIn(device, 'w-2')).toEqual(['a', 'c']);
        expect(device.store.parked.parkedDocuments()).toEqual([]);
      }
      expect(await openVersions(server)).toEqual([1, 1]);
    });

    it('takes along an edit made to it in the old workout', async () => {
      const { ipad, mac } = await pairWithTwo();
      ipad.store.moveSet('a', 'w-1', 'w-2', AT);
      setRow(ipad, 'w-2', 'a', { limb: 'left' });
      setLoad(mac, 'w-1', 'a', 60);

      await settle(ipad, mac);

      for (const device of [ipad, mac]) {
        expect(setIn(device, 'w-2', 'a')!.row).toMatchObject({ weight_lbs: 60, limb: 'left' });
        expect(device.store.notes('w-2')).toEqual([]);
      }
    });

    it.each(['ipad', 'mac'])(
      'notes the value that lost when both changed it, %s last',
      async (last) => {
        const { ipad, mac } = await pairWithTwo();
        ipad.store.moveSet('a', 'w-1', 'w-2', AT);
        setLoad(ipad, 'w-2', 'a', 50);
        setLoad(mac, 'w-1', 'a', 60);
        const order = last === 'mac' ? [ipad, mac] : [mac, ipad];

        await settle(...order);

        const [won, lost] = last === 'mac' ? [60, 50] : [50, 60];
        for (const device of [ipad, mac]) {
          expect(setIn(device, 'w-2', 'a')!.row.weight_lbs).toBe(won);
          expect(device.store.notes('w-2')).toMatchObject([
            { at: ['sets', 'a'], used: { weight_lbs: won }, kept: { weight_lbs: lost } },
          ]);
        }
      },
    );

    it('can change places with a set of the other workout', async () => {
      const { ipad, mac } = await pairWithTwo();
      ipad.store.moveSet('a', 'w-1', 'w-2', AT);
      ipad.store.moveSet('c', 'w-2', 'w-1', AT);

      await settle(ipad, mac);

      expect(setsIn(mac, 'w-1')).toEqual(['b', 'c']);
      expect(setsIn(mac, 'w-2')).toEqual(['a']);
    });
  });

  describe.runIf(options.canUpdate)('an older app beside a newer one', () => {
    async function olderAndNewer(): Promise<{ older: Device; newer: Device }> {
      const { ipad: older, mac: newer } = await pair();
      newer.update();
      newer.setMood('w-1', 'good');
      await newer.sync();
      await older.sync();
      return { older, newer };
    }

    it('sets a newer document aside unopened, and keeps showing its own', async () => {
      const { older } = await olderAndNewer();
      const steps: string[] = [];
      await older.sync((step) => void steps.push(step));

      expect(steps).not.toContain('version: sending');
      expect(older.store.parked.parkedDocuments()).toMatchObject([
        { docId: 'w-1', reason: 'newer_schema' },
      ]);
      expect(setsIn(older, 'w-1')).toEqual(['a', 'b']);
    });

    it('can still edit it, and the newer app keeps both the edit and its own field', async () => {
      const { older, newer } = await olderAndNewer();
      setNotes(older, 'w-1', 'from the old app');
      deleteSet(older, 'w-1', 'b');

      await older.sync();
      await newer.sync();
      await older.sync();

      expect(newer.mood('w-1')).toBe('good');
      expect(notesOf(newer)).toBe('from the old app');
      expect(setsIn(newer, 'w-1')).toEqual(['a']);
    });

    it('opens what it had set aside once it is updated', async () => {
      const { older, newer } = await olderAndNewer();
      setNotes(older, 'w-1', 'from the old app');

      older.update();
      await settle(older, newer);

      expect(older.mood('w-1')).toBe('good');
      expect(notesOf(newer)).toBe('from the old app');
      expect(older.store.parked.parkedDocuments()).toEqual([]);
    });
  });

  describe('a server that refuses or is replaced', () => {
    const refusing = (
      server: VersionServer,
      refuse: (version: DocumentVersion) => SyncRefusedError | null,
    ): VersionServer => ({
      ...server,
      push: (deviceId, request) => {
        const error = refuse(request.version);
        return error === null ? server.push(deviceId, request) : Promise.reject(error);
      },
    });

    it('does not let one refused workout hold up the others', async () => {
      const { server, ipad, mac } = await pair();
      train(ipad, 'too-big', workout('c'));
      train(ipad, 'w-3', workout('d'));
      const tooBig = new SyncRefusedError('too_large', 'too large');
      ipad.connectTo(refusing(server, ({ docId }) => (docId === 'too-big' ? tooBig : null)));

      const report = await ipad.sync();
      await mac.sync();

      expect(report.unsent).toEqual([{ kind: 'workout', docId: 'too-big', reason: 'too_large' }]);
      expect(setsIn(mac, 'w-3')).toEqual(['d']);
      expect(ipad.store.markedDocuments()).toEqual(['too-big']);
    });

    it.each(['unauthorized', 'server_error'] as const)(
      'stops and keeps its work when the answer is %s',
      async (code) => {
        const { server, ipad } = await pair();
        setNotes(ipad, 'w-1', 'kept');
        ipad.connectTo(refusing(server, () => new SyncRefusedError(code, 'refused')));

        expect(await ipad.sync()).toMatchObject({ outcome: code, sent: 0 });

        expect(ipad.store.markedDocuments()).toEqual(['w-1']);
      },
    );

    it('sends everything again to a new server', async () => {
      const { ipad, mac } = await pair();
      train(mac, 'w-2', workout('c'));
      await settle(mac, ipad);
      const fresh = makeServer();
      for (const device of [ipad, mac]) device.connectTo(fresh);
      setNotes(ipad, 'w-1', 'after the move');

      await settle(ipad, mac);

      expect(await openVersions(fresh)).toEqual([1, 1]);
      expect(notesOf(mac)).toBe('after the move');
    });

    it('sends a workout whose mark was lost when asked to check the whole list', async () => {
      const { ipad, mac } = await pair();
      train(ipad, 'w-2', workout('c'));
      ipad.store.loseMark('w-2');

      await ipad.sync();
      await mac.sync();
      expect(mac.store.documents().has('w-2')).toBe(false);

      await ipad.sync(undefined, { checkNothingMissing: true });
      await mac.sync();
      expect(setsIn(mac, 'w-2')).toEqual(['c']);
    });
  });

  describe('a version that cannot be applied', () => {
    it('is set aside, lets the others through, and goes in once it can be read', async () => {
      const { server, ipad, mac } = await pair();
      setNotes(ipad, 'w-1', 'changed');
      train(ipad, 'w-2', workout('c'));
      await ipad.sync();
      mac.connectTo({
        ...server,
        version: async (id) => {
          const reply = await server.version(id);
          const damaged = { ...reply.version, body: { damaged: true } };
          return reply.version.docId === 'w-1' ? { ...reply, version: damaged } : reply;
        },
      });

      expect((await mac.sync()).outcome).toBe('done');
      expect(mac.store.parked.parkedDocuments()).toMatchObject([
        { docId: 'w-1', reason: 'hash_mismatch' },
      ]);
      expect(setsIn(mac, 'w-2')).toEqual(['c']);

      mac.connectTo(server);
      await settle(mac, ipad);
      expect(notesOf(mac)).toBe('changed');
      expect(mac.store.parked.parkedDocuments()).toEqual([]);
    });

    it('is set aside when this app does not know the kind', async () => {
      const { server, mac } = await pair();
      const version = await sealVersion(
        { ...WORKOUT_DOCUMENT, kind: 'plan' },
        { docId: 'w-1', body: workout('x'), parents: [] },
        sha256,
      );
      await server.push('ipad', { version });

      await mac.sync();

      expect(mac.store.parked.parkedDocuments()).toMatchObject([
        { kind: 'plan', reason: 'unknown_kind' },
      ]);
      expect(setsIn(mac, 'w-1')).toEqual(['a', 'b']);
    });
  });
}
