// Random runs of devices that sync workouts and rigs, where a device may learn rigs late and the
// server may be replaced (VW-1304). To run a failing seed alone:
//   SYNC_SEED=123 npx vitest run src/sync/engine/__tests__/kinds-simulation.test.ts

import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { madeUpRig } from '../../rig/__tests__/made-up-rig.js';
import { RIG_RULES } from '../../rig/rules.js';
import { Device, DeviceDied } from '../../testing/device.js';
import { createMemoryServer } from '../../testing/memory-server.js';
import { seededRandom, type Random } from '../../testing/random.js';
import { rigStore } from '../../testing/rig.js';
import { contentsOf } from '../../testing/simulator.js';
import { madeUpSet, madeUpWorkout } from '../../workout/__tests__/made-up-workout.js';
import { type WorkoutContents } from '../../workout/schema.js';
import { SyncUnreachableError } from '../ports.js';

const ONE_SEED = process.env['SYNC_SEED'];
const RUNS = Number(process.env['SYNC_RUNS'] ?? 100);
const seeds =
  ONE_SEED === undefined ? Array.from({ length: RUNS }, (_, i) => i + 1) : [Number(ONE_SEED)];
const TIMEOUT_MS = Math.max(60_000, RUNS * 400);
const STEPS = 50;
const MAX_ROUNDS = 12;

class KindsSimulation {
  readonly log: string[] = [];
  private readonly random: Random;
  private readonly lifters;
  /** Rig ids, and for each workout the rig it names. */
  private readonly rigs: string[] = [];
  private readonly workouts = new Map<string, string>();
  private server = createMemoryServer({ sha256 });
  private servers = 1;

  constructor(seed: number, devices: number) {
    this.random = seededRandom(seed);
    this.lifters = ['ipad', 'mac', 'phone'].slice(0, devices).map((name) => {
      const device = new Device(name, this.server, sha256);
      device.newestKindFirst = this.random.chance(0.5);
      return { name, device, rigs: rigStore(device.store.parked), knowsRigs: false };
    });
  }

  async run(): Promise<void> {
    for (let i = 0; i < STEPS; i += 1) await this.step();
    for (const lifter of this.lifters) {
      lifter.device.online = true;
      this.learn(lifter);
    }
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      let moved = 0;
      for (const { device } of this.lifters) {
        const { sent, merged, applied } = await device.sync();
        moved += sent + merged + applied;
      }
      if (moved === 0) return;
    }
    throw new Error('the devices never stopped sending');
  }

  private async step(): Promise<void> {
    const lifter = this.random.pick(this.lifters);
    const { device, rigs, name } = lifter;
    const kind = this.random.below(20);
    if (kind < 3) return this.makeRig(lifter);
    if (kind < 6) return this.train(lifter);
    if (kind < 8 && rigs.documents().size > 0) {
      const id = this.random.pick([...rigs.documents().keys()]);
      this.log.push(`${name} renames ${id}`);
      return rigs.edit(id, (rig) => ({ ...rig, name: `name ${this.log.length}` }));
    }
    if (kind === 8) return this.learn(lifter);
    if (kind === 9) {
      device.online = !device.online;
      return void this.log.push(`${name} online: ${device.online}`);
    }
    if (kind === 10 && this.random.chance(0.3)) return this.replaceServer();
    await this.syncBadly(lifter);
  }

  private makeRig({ name, rigs }: (typeof this.lifters)[number]): void {
    const id = `rig-${this.rigs.length + 1}`;
    this.rigs.push(id);
    rigs.add(id, madeUpRig(id));
    this.log.push(`${name} makes ${id}`);
  }

  private train({ name, device }: (typeof this.lifters)[number]): void {
    if (this.rigs.length === 0) return;
    const [rig, n] = [this.random.pick(this.rigs), this.workouts.size + 1];
    const sets = [madeUpSet(`set-${n}`, { rig_id: rig })];
    const body = madeUpWorkout({ sets, deletedSets: [], reports: [], idleReps: [] });
    device.store.startWorkout(`workout-${n}`, body);
    device.store.finishWorkout();
    this.workouts.set(`workout-${n}`, rig);
    this.log.push(`${name} trains workout-${n} on ${rig}`);
  }

  private learn(lifter: (typeof this.lifters)[number]): void {
    if (lifter.knowsRigs) return;
    lifter.device.learn(RIG_RULES, lifter.rigs);
    lifter.knowsRigs = true;
    this.log.push(`${lifter.name} learns rigs`);
  }

  private replaceServer(): void {
    this.servers += 1;
    this.server = createMemoryServer({ sha256, epoch: `epoch-${this.servers}` });
    for (const { device } of this.lifters) device.connectTo(this.server);
    this.log.push('the server is replaced');
  }

  private async syncBadly({ name, device }: (typeof this.lifters)[number]): Promise<void> {
    const kind = this.random.pick(['whole', 'dies', 'loses the network']);
    const at = this.random.below(40);
    let step = 0;
    const run = device.sync((now) => {
      step += 1;
      if (kind === 'whole' || step - 1 !== at) return;
      if (kind === 'dies') throw new DeviceDied(now);
      if (/^(push|changes|version)/.test(now)) throw new SyncUnreachableError();
    });
    await run.catch((error: unknown) => {
      if (!(error instanceof DeviceDied)) throw error;
    });
    this.log.push(`${name} syncs (${kind} at ${at})`);
  }

  async problems(): Promise<string[]> {
    const { documents } = await this.server.documents();
    const views = this.lifters.map(
      ({ device, rigs }) => contentsOf(device) + JSON.stringify([...rigs.documents()].sort()),
    );
    return [
      ...this.lifters.flatMap(({ name, device, rigs }) => {
        const held = device.store.documents();
        const rigIn = (docId: string): unknown =>
          (held.get(docId) as WorkoutContents | undefined)?.sets[0]!.row.rig_id;
        return [
          ...this.rigs.filter((id) => !rigs.documents().has(id)).map((id) => `${name} lost ${id}`),
          ...[...this.workouts]
            .filter(([docId, rig]) => rigIn(docId) !== rig)
            .map(([docId]) => `${name} lost ${docId} or its rig`),
          ...[...device.store.markedDocuments(), ...rigs.markedDocuments()].map(
            (id) => `${name} still has ${id} to send`,
          ),
          ...device.store.parked.parkedDocuments().map(({ docId }) => `${name} parks ${docId}`),
        ];
      }),
      ...(new Set(views).size > 1 ? ['the devices differ'] : []),
      ...documents.filter(({ heads }) => heads.length > 1).map(({ docId }) => `${docId} is split`),
    ];
  }
}

describe('devices with workouts and rigs, in random order', { timeout: TIMEOUT_MS }, () => {
  it.each([2, 3])('end up with the same of both kinds, with %i devices', async (devices) => {
    for (const seed of seeds) {
      const simulation = new KindsSimulation(seed, devices);
      await simulation.run().catch((error: unknown) => {
        throw new Error(`seed ${seed}\n${simulation.log.join('\n')}`, { cause: error });
      });
      const problems = await simulation.problems();
      const story = problems.length === 0 ? '' : simulation.log.join('\n');
      expect({ seed, problems, story }).toEqual({ seed, problems: [], story: '' });
    }
  });
});
