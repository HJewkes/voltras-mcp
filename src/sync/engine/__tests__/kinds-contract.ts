// What the engine promises when one run takes several kinds of document (VW-1304). The kinds here
// are workouts, plans and rigs, which a workout names by their id.

import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { canonicalJson } from '../../document/canonical-json.js';
import { editExercise, madeUpPlan } from '../../plan/__tests__/made-up-plan.js';
import { PLAN_RULES } from '../../plan/rules.js';
import { madeUpRig } from '../../rig/__tests__/made-up-rig.js';
import { RIG_RULES } from '../../rig/rules.js';
import { Device, DeviceDied, type RunHook } from '../../testing/device.js';
import {
  type DeviceParkedList,
  type DeviceStore,
  type KindStore,
} from '../../testing/device-store.js';
import { createMemoryServer } from '../../testing/memory-server.js';
import { planStore, type PlanStore } from '../../testing/plan-device.js';
import { rigStore, type RigStore } from '../../testing/rig.js';
import { contentsOf } from '../../testing/simulator.js';
import { SyncRefusedError, type VersionServer } from '../../version-server.js';
import { madeUpSet, madeUpWorkout } from '../../workout/__tests__/made-up-workout.js';
import { type WorkoutBody } from '../../workout/schema.js';
import { liveSets } from '../../workout/tombstones.js';
import { SyncUnreachableError } from '../ports.js';

/** A device and the stores it has, whether or not its app knows their kinds yet. */
interface Lifter {
  readonly device: Device;
  readonly rigs: RigStore;
  readonly plans: PlanStore;
}

const BAR = madeUpRig('long bar');

const workoutOn = (rigId: string, setId = 'a'): WorkoutBody =>
  madeUpWorkout({
    sets: [madeUpSet(setId, { rig_id: rigId })],
    deletedSets: [],
    reports: [],
    idleReps: [],
  });

function train({ device }: Lifter, docId: string, body: WorkoutBody): void {
  device.store.startWorkout(docId, body);
  device.store.finishWorkout();
}

const learnRigs = ({ device, rigs }: Lifter): void => device.learn(RIG_RULES, rigs);
const learnPlans = ({ device, plans }: Lifter): void => device.learn(PLAN_RULES, plans);

const setSets = ({ plans }: Lifter, sets: number): void =>
  plans.edit('p-1', (body) => editExercise(body, 'exercise-1', { target_sets: sets }));

/** The rig that the set names, and what is known of it here. */
function rigOf({ device, rigs }: Lifter, docId: string, setId = 'a') {
  const id = liveSets(device.store.documents().get(docId)!).get(setId)!.row.rig_id as string;
  return { id, rig: rigs.documents().get(id) };
}

const parkedOn = ({ device }: Lifter): string[] =>
  device.store.parked
    .parkedDocuments()
    .map(({ kind, docId, reason }) => `${kind} ${docId}: ${reason}`)
    .sort();

const everything = ({ device, rigs, plans }: Lifter): string =>
  [contentsOf(device), ...[rigs, plans].map(textOf)].join('\n');
const textOf = (store: Pick<KindStore<unknown>, 'documents'>): string =>
  canonicalJson(Object.fromEntries(store.documents()));

async function settle(...lifters: Lifter[]): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    for (const { device } of lifters) expect((await device.sync()).outcome).toBe('done');
  }
  for (const lifter of lifters) {
    expect(everything(lifter)).toBe(everything(lifters[0]!));
    const { device, rigs, plans } = lifter;
    for (const store of [device.store, rigs, plans]) expect(store.markedDocuments()).toEqual([]);
  }
}

/** The stores of one device. The others share its parked list, and on a real device its file too. */
export interface KindsToTest {
  readonly makeStore: () => DeviceStore;
  /** In memory unless given. */
  readonly makeRigs?: (store: DeviceStore) => RigStore;
  /** In memory unless given. */
  readonly makePlans?: (store: DeviceStore) => PlanStore;
}

interface Parking {
  readonly parked: DeviceParkedList;
}
const rigsInMemory = ({ parked }: Parking): RigStore => rigStore(parked);
const plansInMemory = ({ parked }: Parking): PlanStore => planStore(parked);

export function kindsContract({
  makeStore,
  makeRigs = rigsInMemory,
  makePlans = plansInMemory,
}: KindsToTest): void {
  const newLifter = (name: string, server: VersionServer, newestKindFirst = false): Lifter => {
    const device = new Device(name, server, sha256, makeStore());
    device.newestKindFirst = newestKindFirst;
    return { device, rigs: makeRigs(device.store), plans: makePlans(device.store) };
  };

  /** Two devices that know every kind. */
  function pair(newestKindFirst = false) {
    const server = createMemoryServer({ sha256 });
    const ipad = newLifter('ipad', server, newestKindFirst);
    const mac = newLifter('mac', server, newestKindFirst);
    for (const lifter of [ipad, mac]) {
      learnRigs(lifter);
      learnPlans(lifter);
    }
    return { server, ipad, mac };
  }

  describe.each([
    ['workouts', false],
    ['the other kinds', true],
  ])('a run over several kinds, %s first', (_name, newestKindFirst) => {
    it('shows a workout whose rig is not here yet, and the rig once it comes', async () => {
      const { ipad, mac } = pair(newestKindFirst);
      train(ipad, 'w-1', workoutOn('r-1'));
      await settle(ipad, mac);

      expect(rigOf(mac, 'w-1')).toEqual({ id: 'r-1', rig: undefined });
      expect(parkedOn(mac)).toEqual([]);

      ipad.rigs.add('r-1', BAR);
      await settle(ipad, mac);

      expect(rigOf(mac, 'w-1')).toEqual({ id: 'r-1', rig: BAR });
    });

    it('ends the same when the rig comes first', async () => {
      const { ipad, mac } = pair(newestKindFirst);
      ipad.rigs.add('r-1', BAR);
      await settle(ipad, mac);

      train(ipad, 'w-1', workoutOn('r-1'));
      await settle(ipad, mac);

      expect(rigOf(mac, 'w-1')).toEqual({ id: 'r-1', rig: BAR });
    });

    it('brings a kind that the app learns later from its beginning', async () => {
      const server = createMemoryServer({ sha256 });
      const ipad = newLifter('ipad', server, newestKindFirst);
      const mac = newLifter('mac', server, newestKindFirst);
      learnRigs(ipad);
      learnPlans(ipad);
      ipad.rigs.add('r-1', BAR);
      ipad.plans.add('p-1', madeUpPlan());
      train(ipad, 'w-1', workoutOn('r-1'));
      mac.rigs.add('r-2', madeUpRig('made before this app could send it'));
      await ipad.device.sync();
      await mac.device.sync();
      expect(rigOf(mac, 'w-1')).toEqual({ id: 'r-1', rig: undefined });
      expect(parkedOn(mac)).toEqual(['plan p-1: unknown_kind', 'rig r-1: unknown_kind']);

      learnRigs(mac);
      // Its own rig and nothing else: the workouts go on from where they were.
      expect(await mac.device.sync()).toMatchObject({ sent: 1, applied: 1 });

      expect(rigOf(mac, 'w-1')).toEqual({ id: 'r-1', rig: BAR });
      expect(parkedOn(mac)).toEqual(['plan p-1: unknown_kind']);

      learnPlans(mac);
      const steps: string[] = [];
      await mac.device.sync((step) => void steps.push(step));
      await settle(mac, ipad);

      expect(steps).not.toContain('park: saved');
      expect(parkedOn(mac)).toEqual([]);
      expect([...ipad.rigs.documents().keys()]).toEqual(['r-1', 'r-2']);
      expect(mac.plans.documents().has('p-1')).toBe(true);
    });

    /** Fails the same run one step later each time, until no step is left. */
    async function failAtEachStep(
      prepare: () => Promise<{ server: VersionServer; ipad: Lifter; mac: Lifter }>,
      fail: (step: string) => void,
    ): Promise<string[]> {
      const reached: string[] = [];
      for (let at = 0; ; at += 1) {
        const { server, ipad, mac } = await prepare();
        let step = 0;
        let failed: string | undefined;
        const hook: RunHook = (name) => {
          step += 1;
          if (step - 1 !== at) return;
          failed = name;
          fail(name);
        };
        await ipad.device.sync(hook).catch((error: unknown) => {
          if (!(error instanceof DeviceDied)) throw error;
        });
        if (failed === undefined) return reached;
        reached.push(failed);

        await settle(ipad, mac);

        expect(parkedOn(ipad), failed).toEqual([]);
        expect([...ipad.rigs.documents().keys()].sort(), failed).toEqual(['r-1', 'r-2']);
        expect(rigOf(ipad, 'w-2', 'b'), failed).toEqual({ id: 'r-2', rig: madeUpRig('short bar') });
        expect(ipad.plans.documents().get('p-1')!.exercises[0]!.target_sets, failed).toBe(5);
        const { documents } = await server.documents();
        expect(documents.map(({ heads }) => heads.length, failed)).toEqual([1, 1, 1, 1, 1]);
      }
    }

    const FAILURES = {
      'it dies': (step: string): void => {
        throw new DeviceDied(step);
      },
      'the network goes': (step: string): void => {
        if (/: (sending|answered)$/.test(step)) throw new SyncUnreachableError();
      },
    };

    /** Each device has something of every kind that the other has not. */
    async function busyPair() {
      const both = pair(newestKindFirst);
      const { ipad, mac } = both;
      ipad.rigs.add('r-1', BAR);
      ipad.plans.add('p-1', madeUpPlan());
      await settle(ipad, mac);
      setSets(mac, 5);
      mac.rigs.add('r-2', madeUpRig('short bar'));
      train(mac, 'w-2', workoutOn('r-2', 'b'));
      await mac.device.sync();
      return both;
    }

    function changeMore(ipad: Lifter): void {
      train(ipad, 'w-1', workoutOn('r-1'));
      ipad.rigs.edit('r-1', (rig) => ({ ...rig, name: 'renamed' }));
    }

    it.each(Object.entries(FAILURES))('loses nothing at whatever step %s', async (_, fail) => {
      const reached = await failAtEachStep(async () => {
        const both = await busyPair();
        changeMore(both.ipad);
        return both;
      }, fail);

      expect(reached).toEqual(
        expect.arrayContaining(['push: answered', 'apply: half-way', 'savePosition: before']),
      );
    });

    it.each(Object.entries(FAILURES))(
      'loses nothing on a new server at whatever step %s',
      async (_, fail) => {
        const reached = await failAtEachStep(async () => {
          const { ipad, mac } = await busyPair();
          // Two plans that differ have no shared version on a new server, and would ask.
          await settle(ipad, mac);
          changeMore(ipad);
          const server = createMemoryServer({ sha256, epoch: 'epoch-2' });
          for (const { device } of [ipad, mac]) device.connectTo(server);
          await mac.device.sync();
          return { server, ipad, mac };
        }, fail);

        // Every kind starts over on its own, so a run can die between two of them.
        expect(reached.filter((step) => step === 'startEpoch: saved')).toHaveLength(3);
      },
    );
  });

  describe('kinds side by side', () => {
    it('keeps documents apart that share an id', async () => {
      const { server, ipad, mac } = pair();
      const refuse: VersionServer = {
        ...server,
        push: () => Promise.reject(new SyncRefusedError('too_large', 'too large')),
      };
      ipad.rigs.add('same', BAR);
      train(ipad, 'same', workoutOn('same'));
      ipad.device.connectTo(refuse);

      expect((await ipad.device.sync()).unsent).toEqual([
        { kind: 'workout', docId: 'same', reason: 'too_large' },
        { kind: 'rig', docId: 'same', reason: 'too_large' },
      ]);

      ipad.device.connectTo(server);
      await settle(ipad, mac);
      expect(rigOf(mac, 'same')).toEqual({ id: 'same', rig: BAR });
    });

    it('goes on with workouts and rigs while a plan waits for a choice', async () => {
      const { ipad, mac } = pair(true);
      ipad.plans.add('p-1', madeUpPlan());
      await settle(ipad, mac);
      setSets(ipad, 4);
      setSets(mac, 5);
      await ipad.device.sync();
      await mac.device.sync();
      expect(parkedOn(mac)).toEqual(['plan p-1: needs_choice']);

      ipad.rigs.add('r-1', BAR);
      train(ipad, 'w-1', workoutOn('r-1'));
      await ipad.device.sync();
      await mac.device.sync();

      expect(rigOf(mac, 'w-1')).toEqual({ id: 'r-1', rig: BAR });
      expect(parkedOn(mac)).toEqual(['plan p-1: needs_choice']);
    });

    it('tries a parked document again with the rules of its own kind only', async () => {
      const { server, ipad, mac } = pair();
      ipad.rigs.add('r-1', BAR);
      await ipad.device.sync();
      const asked: string[] = [];
      mac.device.connectTo({
        ...server,
        version: async (id) => {
          asked.push(id);
          const reply = await server.version(id);
          return { ...reply, version: { ...reply.version, body: { damaged: true } } };
        },
      });

      await mac.device.sync();

      expect(parkedOn(mac)).toEqual(['rig r-1: hash_mismatch']);
      // Once from the feed, and once more at the end of the run.
      expect(asked).toHaveLength(2);
    });

    it('asks for each page of the feed once, however many kinds there are', async () => {
      const { server, ipad, mac } = pair();
      for (const id of ['r-1', 'r-2', 'r-3', 'r-4']) ipad.rigs.add(id, BAR);
      train(ipad, 'w-1', workoutOn('r-1'));
      await ipad.device.sync();
      await mac.device.sync();
      ipad.rigs.add('r-5', BAR);
      await ipad.device.sync();
      const asked: number[] = [];
      mac.device.connectTo({
        ...server,
        changes: (after) => {
          asked.push(after);
          return server.changes(after);
        },
      });

      await mac.device.sync();

      expect(asked).toEqual([5, 6, 6]);
    });

    it('tidies up only when every kind is applied', async () => {
      const { ipad, mac } = pair();
      ipad.rigs.add('r-1', BAR);
      ipad.plans.add('p-1', madeUpPlan());
      train(ipad, 'w-1', workoutOn('r-1'));
      await ipad.device.sync();
      const steps: string[] = [];

      await mac.device.sync((step) => void steps.push(step));

      const kinds = steps.filter((step) => /^(apply|tidyUp): saved$/.test(step));
      expect(kinds).toEqual([
        ...Array<string>(3).fill('apply: saved'),
        ...Array<string>(3).fill('tidyUp: saved'),
      ]);
    });

    it('leaves every kind alone while a workout is open', async () => {
      const { server, ipad } = pair(true);
      ipad.rigs.add('r-1', BAR);
      ipad.device.store.startWorkout('w-1', workoutOn('r-1'));

      expect((await ipad.device.sync()).outcome).toBe('workout_open');

      expect((await server.documents()).documents).toEqual([]);
    });

    it('sends what the server lacks, of every kind, when asked to check the whole list', async () => {
      const { ipad, mac } = pair();
      ipad.rigs.add('r-1', BAR);
      train(ipad, 'w-1', workoutOn('r-1'));
      ipad.rigs.add('w-1', BAR);
      await ipad.device.sync();
      train(ipad, 'r-1', workoutOn('r-1', 'b'));
      ipad.device.store.loseMark('r-1');

      await ipad.device.sync(undefined, { checkNothingMissing: true });
      await settle(mac, ipad);

      expect(rigOf(mac, 'r-1', 'b')).toEqual({ id: 'r-1', rig: BAR });
    });

    it('forgets what an old server had of a kind it does not know', async () => {
      const server = createMemoryServer({ sha256 });
      const [ipad, mac] = [newLifter('ipad', server), newLifter('mac', server)];
      learnRigs(ipad);
      ipad.rigs.add('r-1', BAR);
      await ipad.device.sync();
      await mac.device.sync();
      expect(parkedOn(mac)).toEqual(['rig r-1: unknown_kind']);

      mac.device.connectTo(createMemoryServer({ sha256, epoch: 'epoch-2' }));
      await mac.device.sync();

      expect(parkedOn(mac)).toEqual([]);
    });
  });
}
