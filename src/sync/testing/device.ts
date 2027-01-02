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
import { type WorkoutBody } from '../workout/schema.js';
import { type DeviceStore } from './device-store.js';
import { MemoryStore } from './memory-store.js';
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

export class Device {
  online = true;
  /** How far this device's clock is off, in milliseconds. */
  clockOffset = 0;
  private rules: DocumentRules<WorkoutBody> = WORKOUT_RULES;

  constructor(
    readonly name: string,
    private server: VersionServer,
    private readonly sha256: Sha256,
    readonly store: DeviceStore = new MemoryStore(),
  ) {}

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
    return (this.store.workouts().get(docId) as NextBody).mood;
  }

  setMood(docId: string, mood: string): void {
    this.store.edit(docId, (body) => ({ ...body, mood }) as NextBody);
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
      store: this.store.forEngine,
      server: this.network(hook),
      rules: this.rules,
      sha256: this.sha256,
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
