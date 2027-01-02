// Two or three made-up devices that train, edit, lose the network, die and sync, in an order chosen
// from a seed (VW-1304). Beside them runs a plain list of every set made, which knows nothing about
// sync and so can tell whether sync lost one.

import { canonicalJson } from '../document/canonical-json.js';
import { type Sha256 } from '../document/version.js';
import { SyncUnreachableError } from '../engine/ports.js';
import { type VersionServer } from '../version-server.js';
import { madeUpSet, madeUpWorkout } from '../workout/__tests__/made-up-workout.js';
import {
  arrangeWorkout,
  type WorkoutBody,
  type WorkoutContents,
  type WorkoutSet,
} from '../workout/schema.js';
import { liveSets, releaseSet } from '../workout/tombstones.js';
import { Device, DeviceDied, type RunHook } from './device.js';
import { type DeviceStore } from './device-store.js';
import { createMemoryServer } from './memory-server.js';
import { toNext } from './next-schema.js';
import { seededRandom, type Random } from './random.js';

export interface SimulationOptions {
  readonly seed: number;
  readonly devices: number;
  readonly steps: number;
  readonly sha256: Sha256;
  /** With `true`, every clock is right, whatever the steps say. */
  readonly rightClocks?: boolean;
  /** With `true`, the first device runs the next version of the app from the start. */
  readonly mixedApps?: boolean;
  /** With `true`, the last device sends nothing until the steps are over. */
  readonly oneOnlyFetches?: boolean;
  /** Makes each device's store; in memory when left out. */
  readonly makeStore?: () => DeviceStore;
  /** An empty server; in memory when left out. It must know the devices by their names. */
  readonly server?: VersionServer;
}

const HOUR = 3_600_000;
const CLOCK_ERRORS = [-9 * 365 * 24 * HOUR, -5 * HOUR, 0, HOUR, 3 * 365 * 24 * HOUR];
/** Enough rounds for every device to have answered every other one. */
const MAX_ROUNDS = 12;

export class Simulation {
  readonly server: VersionServer;
  readonly devices: Device[];
  /** Every set of a finished workout that nobody deleted. */
  readonly finished = new Set<string>();
  /** What happened, for reading after a failure. */
  readonly log: string[] = [];
  private readonly random: Random;
  private now = Date.parse('2026-03-02T12:00:00.000Z');
  private made = 0;

  constructor(private readonly options: SimulationOptions) {
    this.random = seededRandom(options.seed);
    this.server = options.server ?? createMemoryServer({ sha256: options.sha256 });
    const names = ['ipad', 'mac', 'phone'].slice(0, options.devices);
    this.devices = names.map(
      (name) => new Device(name, this.server, options.sha256, options.makeStore?.()),
    );
    if (options.mixedApps === true) this.devices[0]!.update();
    this.devices.at(-1)!.fetchOnly = options.oneOnlyFetches === true;
  }

  /** Takes all the random steps, then lets every device sync until nothing moves. */
  async run(): Promise<void> {
    for (let i = 0; i < this.options.steps; i += 1) await this.step();
    for (const device of this.devices) {
      if (device.store.isWorkoutOpen()) this.finish(device);
      device.online = true;
      device.fetchOnly = false;
      if (this.options.mixedApps === true && device.schema === 1) device.update();
    }
    await this.settle();
  }

  async settle(): Promise<void> {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      let moved = 0;
      for (const device of this.devices) {
        const report = await device.sync();
        if (report.outcome !== 'done') throw new Error(`${device.name} ended: ${report.outcome}`);
        moved += report.sent + report.merged + report.applied;
      }
      if (moved === 0) return;
    }
    throw new Error('the devices never stopped sending');
  }

  private async step(): Promise<void> {
    this.now += 60_000;
    const device = this.random.pick(this.devices);
    const kind = this.random.below(10);
    if (kind < 2) return this.train(device);
    if (kind < 6) return this.editSomething(device);
    if (kind === 6) return this.disturb(device);
    if (kind === 7) return this.syncTogether();
    await this.syncOnce(device);
  }

  // Training and editing ---------------------------------------------------------------------

  private train(device: Device): void {
    if (device.store.isWorkoutOpen()) return this.finish(device);
    this.made += 1;
    const docId = `workout-${this.made}`;
    const sets = Array.from({ length: 1 + this.random.below(3) }, () => this.newSet(device));
    const body = madeUpWorkout({ sets, deletedSets: [], reports: [], idleReps: [] });
    device.store.startWorkout(docId, { ...this.bodyFor(device, body) });
    this.note(device, `starts ${docId} with ${sets.map((set) => set.row.id).join(' ')}`);
    if (this.random.chance(0.8)) this.finish(device);
  }

  private finish(device: Device): void {
    const ids = [...liveSets(device.store.openWorkout()!).keys()];
    device.store.finishWorkout();
    ids.forEach((id) => this.finished.add(id));
    this.note(device, 'finishes');
  }

  private editSomething(device: Device): void {
    const docIds = [...device.store.documents()].filter(([, body]) => !body.deleted);
    if (docIds.length === 0) return;
    const [docId, body] = this.random.pick(docIds) as [string, WorkoutContents];
    const set = body.sets.length > 0 ? this.random.pick(body.sets) : undefined;
    const kind = this.random.below(12);
    if (kind === 0) return this.addSet(device, docId);
    if (kind === 1 && set) return this.deleteSet(device, docId, set);
    if (kind === 2 && set) return this.moveSet(device, docId, set);
    if (kind === 3 && this.random.chance(0.3)) return this.deleteWorkout(device, docId);
    if (kind < 7 || !set) return this.editSession(device, docId);
    this.editSet(device, docId, set.row.id);
  }

  private addSet(device: Device, docId: string): void {
    const set = this.newSet(device);
    device.store.edit(docId, (body) => ({
      ...(body as WorkoutContents),
      sets: [...(body as WorkoutContents).sets, set],
    }));
    this.finished.add(set.row.id);
    this.note(device, `logs ${set.row.id} in ${docId}`);
  }

  private deleteSet(device: Device, docId: string, set: WorkoutSet): void {
    const id = set.row.id;
    const at = this.clock(device);
    device.store.edit(docId, (body) => ({
      ...body,
      ...releaseSet(body as WorkoutContents, id, at),
    }));
    this.finished.delete(id);
    this.note(device, `deletes ${id} from ${docId}`);
  }

  private moveSet(device: Device, docId: string, set: WorkoutSet): void {
    const others = [...device.store.documents()].filter(
      ([id, body]) => !body.deleted && id !== docId,
    );
    if (others.length === 0) return;
    const [target] = this.random.pick(others);
    device.store.moveSet(set.row.id, docId, target, this.clock(device));
    this.note(device, `moves ${set.row.id} from ${docId} to ${target}`);
  }

  private deleteWorkout(device: Device, docId: string): void {
    const at = this.clock(device);
    const ids = [...liveSets(device.store.documents().get(docId)!).keys()];
    device.store.edit(docId, (body) => {
      const deletedSets = [...body.deletedSets, ...ids.map((id) => ({ id, deletedAt: at }))];
      const gone = { deleted: true, deletedAt: at, deletedSets } as const;
      return this.bodyFor(device, gone);
    });
    ids.forEach((id) => this.finished.delete(id));
    this.note(device, `deletes all of ${docId}`);
  }

  private editSession(device: Device, docId: string): void {
    const change = this.random.pick([
      { lifter: this.random.pick(['guest', null]) },
      { kind: this.random.pick(['training', 'test']) },
      { notes: `note ${this.random.below(4)}` },
    ]);
    device.store.edit(docId, (body) => {
      const contents = body as WorkoutContents;
      return { ...contents, session: { ...contents.session, ...change } };
    });
    this.note(device, `edits ${docId}: ${JSON.stringify(change)}`);
  }

  private editSet(device: Device, docId: string, id: string): void {
    const rir = this.random.below(4);
    const row = this.random.pick([
      { side: this.random.pick(['left', 'right', null]) },
      { weight_lbs: 5 * (1 + this.random.below(4)) },
      {},
    ]);
    device.store.edit(docId, (body) => {
      const contents = body as WorkoutContents;
      const sets = contents.sets.map((set) =>
        set.row.id === id
          ? { ...set, row: { ...set.row, ...row }, statedEffort: { kind: 'exact', rir } as const }
          : set,
      );
      return { ...contents, sets };
    });
    this.note(device, `edits ${id} in ${docId}: ${JSON.stringify({ ...row, rir })}`);
  }

  private newSet(device: Device): WorkoutSet {
    this.made += 1;
    const at = this.clock(device);
    return madeUpSet(`set-${this.made}`, { started_at: at, ended_at: at });
  }

  private bodyFor(device: Device, body: WorkoutBody): WorkoutBody {
    return device.schema === 1 ? body : toNext(body);
  }

  private clock(device: Device): string {
    const offset = this.options.rightClocks === true ? 0 : device.clockOffset;
    return new Date(this.now + offset).toISOString();
  }

  // Syncing and failing ----------------------------------------------------------------------

  private disturb(device: Device): void {
    if (this.random.chance(0.5)) {
      device.clockOffset = this.random.pick(CLOCK_ERRORS);
    } else {
      device.online = !device.online;
      this.note(device, device.online ? 'is back online' : 'goes offline');
    }
  }

  private async syncTogether(): Promise<void> {
    await Promise.all(this.devices.map(async (device) => device.sync()));
    this.log.push('all sync at once');
  }

  private async syncOnce(device: Device): Promise<void> {
    const kind = this.random.pick(['whole', 'dies', 'loses the network', 'edited meanwhile']);
    const at = this.random.below(40);
    let step = 0;
    const hook: RunHook = (name) => {
      // Nothing else can write in the middle of a transaction; only dying is possible there.
      if (kind === 'edited meanwhile' && name.endsWith('half-way')) return;
      step += 1;
      if (kind === 'whole' || step - 1 !== at) return;
      if (kind === 'dies') throw new DeviceDied(name);
      if (kind === 'edited meanwhile') return this.editDuringSync(device, hook);
      if (/^(push|changes|version)/.test(name)) throw new SyncUnreachableError();
    };
    try {
      const { outcome } = await device.sync(hook);
      this.note(device, `syncs (${kind} at ${at}): ${outcome}`);
    } catch (error) {
      if (!(error instanceof DeviceDied)) throw error;
      this.note(device, `syncs: ${error.message}`);
    }
  }

  private editDuringSync(device: Device, hook: RunHook): void {
    // The lifter's own write is no step of the run.
    device.watch(() => undefined);
    this.editSomething(device);
    device.watch(hook);
  }

  private note(device: Device, text: string): void {
    this.log.push(`${device.name} ${text}`);
  }

  // What must be true at the end -------------------------------------------------------------

  /** Everything wrong after all devices have synced. Empty when sync kept its promises. */
  async problems(): Promise<string[]> {
    const views = this.devices.map((device) => ({ device, sets: setsOf(device) }));
    const first = contentsOf(this.devices[0]!);
    const perDevice = views.flatMap(({ device, sets }) => {
      const { store, name } = device;
      const lost = [...this.finished].filter((id) => !sets.includes(id));
      const marked = store.markedDocuments();
      const parked = store.parked
        .parkedDocuments()
        .map(({ docId, reason }) => `${docId} (${reason})`);
      return [
        ...lost.map((id) => `${name} lost ${id}`),
        ...(new Set(sets).size < sets.length ? [`${name} holds a set twice`] : []),
        ...(contentsOf(device) === first ? [] : [`${name} differs from ${this.devices[0]!.name}`]),
        ...marked.map((docId) => `${name} still has ${docId} to send`),
        ...parked.map((text) => `${name} still has ${text} parked`),
        ...store.untidy().map((docId) => `${name} never tidied up after ${docId}`),
      ];
    });
    const { documents } = await this.server.documents();
    const split = documents.filter(({ heads }) => heads.length > 1);
    return [...perDevice, ...split.map(({ docId }) => `${docId} has more than one open version`)];
  }
}

const setsOf = (device: Device): string[] =>
  [...device.store.documents().values()].flatMap((body) => [...liveSets(body).keys()]);

/** Everything a device holds, as one text. */
export function contentsOf(device: Device): string {
  const workouts = [...device.store.documents()];
  return canonicalJson(
    Object.fromEntries(workouts.map(([id, body]) => [id, arrangeWorkout(body)])),
  );
}

const ISO_TIME = /\d{4}-\d{2}-\d{2}T[\d:.]+Z/g;

/** The same, with every time blotted out: what must not depend on a clock. */
export const contentsWithoutTimes = (device: Device): string =>
  contentsOf(device).replace(ISO_TIME, 'time');
