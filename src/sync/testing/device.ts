// One made-up device: a store, a clock that may be wrong, and a network that may fail (VW-1304).

import { type Sha256 } from '../document/version.js';
import { SyncUnreachableError, type SyncServer } from '../engine/ports.js';
import { WORKOUT_RULES, type DocumentRules } from '../engine/rules.js';
import {
  createSyncEngine,
  type SyncEngine,
  type SyncOptions,
  type SyncReport,
} from '../engine/sync.js';
import { type VersionServer } from '../version-server.js';
import { WORKOUT_KIND, type WorkoutBody } from '../workout/schema.js';
import { liveSets, releaseSet } from '../workout/tombstones.js';
import { MemoryStore, type StoreShape } from './memory-store.js';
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

/** A device that syncs one kind of document. */
export class SyncingDevice<Body> {
  readonly store: MemoryStore<Body>;
  online = true;
  /** How far this device's clock is off, in milliseconds. */
  clockOffset = 0;
  /** Kinds another engine on this device would sync. */
  otherKinds: readonly string[] = [];

  constructor(
    readonly name: string,
    private server: VersionServer,
    private readonly sha256: Sha256,
    protected rules: DocumentRules<Body>,
    shape: StoreShape<Body>,
  ) {
    this.store = new MemoryStore(shape);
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
    this.store.onStep = hook;
    try {
      return await this.engine(hook).sync(options);
    } finally {
      this.store.onStep = () => undefined;
    }
  }

  engine(hook: RunHook = () => undefined): SyncEngine {
    return createSyncEngine({
      store: this.store,
      server: this.network(hook),
      rules: this.rules,
      sha256: this.sha256,
      otherKinds: this.otherKinds,
    });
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

/** A workout done only on practice units stays on its device. */
const WORKOUT_SHAPE: StoreShape<WorkoutBody> = {
  kind: WORKOUT_KIND,
  isSent: (body) =>
    body.deleted || !body.sets.length || body.sets.some((set) => set.row.source !== 'mock'),
  ownedIds: (body) => new Set(liveSets(body).keys()),
  without: (body, id) =>
    body.deleted ? body : { ...body, sets: body.sets.filter((set) => set.row.id !== id) },
};

/** A device that trains. */
export class Device extends SyncingDevice<WorkoutBody> {
  constructor(name: string, server: VersionServer, sha256: Sha256) {
    super(name, server, sha256, WORKOUT_RULES, WORKOUT_SHAPE);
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

  moveSet(setId: string, from: string, to: string, at: string): void {
    this.store.editBoth(from, to, (source, target) => {
      if (source.deleted || target.deleted) throw new Error('a deleted workout holds no sets');
      const moved = source.sets.filter((set) => set.row.id === setId);
      const deletedSets = target.deletedSets.filter((entry) => entry.id !== setId);
      return [
        { ...source, ...releaseSet(source, setId, at) },
        { ...target, sets: [...target.sets, ...moved], deletedSets },
      ];
    });
  }
}
