// One made-up device: a store, a clock that may be wrong, and a network that may fail (VW-1304).

import { type Sha256 } from '../document/version.js';
import { SyncUnreachableError, type SyncServer } from '../engine/ports.js';
import { WORKOUT_RULES, type DocumentRules } from '../engine/rules.js';
import {
  createSyncEngine,
  syncedKind,
  type SyncedKind,
  type SyncEngine,
  type SyncOptions,
  type SyncReport,
} from '../engine/sync.js';
import { type VersionServer } from '../version-server.js';
import { type WorkoutBody } from '../workout/schema.js';
import { type DeviceStore, type KindStore, type StepHook } from './device-store.js';
import { WorkoutMemoryStore } from './memory-store.js';
import { NEXT_RULES, toNext, type NextBody } from './next-schema.js';

/** The app died here. Whatever the store had saved is still there. */
export class DeviceDied extends Error {
  constructor(step: string) {
    super(`the device died at ${step}`);
    this.name = 'DeviceDied';
  }
}

/**
 * Called at every step of a run: each store write, and each request before it is sent
 * (`push: sending`) and once the server has answered (`push: answered`). Throw `DeviceDied` to stop
 * the app there, or `SyncUnreachableError` at a request to lose it or its answer.
 */
export type RunHook = (step: string) => void;

/** Far more steps than any run in the simulator needs. */
const ENDLESS = 5000;

/** A device that syncs one kind of document, and others once it learns them. */
export class SyncingDevice<Body, Store extends KindStore<Body>> {
  online = true;
  /** How far this device's clock is off, in milliseconds. */
  clockOffset = 0;
  private readonly learned: SyncedKind[] = [];
  private readonly hooked: { onStep: StepHook }[] = [];
  /** Takes in and sends nothing, as the app does on practice units. */
  fetchOnly = false;
  /** Which kind the engine is given first. Must not matter. */
  newestKindFirst = false;

  constructor(
    readonly name: string,
    private server: VersionServer,
    private readonly sha256: Sha256,
    protected rules: DocumentRules<Body>,
    readonly store: Store,
  ) {}

  /** An app update that brings a new kind. Its store must share this device's parked list. */
  learn<Other>(rules: DocumentRules<Other>, store: KindStore<Other>): void {
    this.learned.push(syncedKind(rules, store.forEngine));
    this.hooked.push(store);
  }

  connectTo(server: VersionServer): void {
    this.server = server;
  }

  /** Runs sync once in a freshly started app. Rejects with `DeviceDied` if the hook says so. */
  async sync(onStep: RunHook = () => undefined, options: SyncOptions = {}): Promise<SyncReport> {
    let steps = 0;
    const hook: RunHook = (step) => {
      steps += 1;
      if (steps > ENDLESS) throw new Error(`the run never ends; now at ${step}`);
      onStep(step);
    };
    this.watch(hook);
    try {
      return await this.engine(hook).sync(options);
    } finally {
      this.watch(() => undefined);
    }
  }

  engine(hook: RunHook = () => undefined): SyncEngine {
    const kinds = [syncedKind(this.rules, this.store.forEngine), ...this.learned];
    return createSyncEngine({
      kinds: this.newestKindFirst ? kinds.reverse() : kinds,
      parked: this.store.parked,
      server: this.network(hook),
      sha256: this.sha256,
      fetchOnly: this.fetchOnly,
    });
  }

  /** Calls `hook` at every step of every store. */
  watch(hook: RunHook): void {
    this.store.onStep = hook;
    this.store.parked.onStep = hook;
    for (const store of this.hooked) store.onStep = hook;
  }

  private network(hook: RunHook): SyncServer {
    const ask = async <Reply>(name: string, request: () => Promise<Reply>): Promise<Reply> => {
      if (!this.online) throw new SyncUnreachableError();
      hook(`${name}: sending`);
      const reply = await request();
      hook(`${name}: answered`);
      return reply;
    };
    return {
      deviceId: this.name,
      push: (request) => ask('push', () => this.server.push(this.name, request)),
      changes: (after) => ask('changes', () => this.server.changes(after)),
      version: (versionId) => ask('version', () => this.server.version(versionId)),
      documents: () => ask('documents', () => this.server.documents()),
    };
  }
}

/** A device that trains. */
export class Device extends SyncingDevice<WorkoutBody, DeviceStore> {
  constructor(
    name: string,
    server: VersionServer,
    sha256: Sha256,
    store: DeviceStore = new WorkoutMemoryStore(),
  ) {
    super(name, server, sha256, WORKOUT_RULES, store);
  }

  get schema(): number {
    return this.rules.type.schema;
  }

  /** Installs the made-up next version of the app. */
  update(): void {
    // The store holds whatever body the installed app uses; only this class sees both.
    this.rules = NEXT_RULES as unknown as DocumentRules<WorkoutBody>;
    this.store.migrate(toNext);
  }

  mood(docId: string): string | null {
    return (this.store.documents().get(docId) as NextBody).mood;
  }

  setMood(docId: string, mood: string): void {
    this.store.edit(docId, (body) => ({ ...body, mood }) as NextBody);
  }
}
