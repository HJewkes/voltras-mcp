// Sync in the app (VW-1304). Pairing turns it on and unpairing turns it off. It runs while the app is
// open and no workout is, and never on practice units.
//
// Errors of the key store are never logged or passed on: one may quote the key.

import { readTextFile, replaceTextFile } from '../../host/text-file.js';
import { log } from '../../logger.js';
import { type AfterSessionEnd } from '../../state/after-session-end.js';
import { type ServerState } from '../../state/server-state.js';
import { SqliteSessionStore } from '../../store/sqlite-store.js';
import { parkedDocuments } from '../store/sync-state.js';
import { countWaiting } from '../store/waiting.js';
import { pairFailure, readServerAddress, redeemCode, type Fetch } from './http-sync-server.js';
import { type SyncKey } from './key.js';
import { lastRunPath, noteRun, readLastRun, type LastRun } from './last-run.js';
import { startSync } from './start-sync.js';
import { type SyncRunner, type SyncTiming } from './sync-runner.js';
import {
  syncView,
  type PairResult,
  type StoredFacts,
  type SyncSource,
  type SyncView,
  type UnpairResult,
} from './sync-view.js';

/** Where a device keeps its key: never in a database, which could be copied. */
export interface KeyStore {
  /** `null` when there is none. Rejects when the device will not say. */
  read(): Promise<SyncKey | null>;
  write(key: SyncKey): Promise<void>;
  remove(): Promise<void>;
}

export interface DeviceSyncOptions {
  readonly keys: KeyStore;
  /** For the small files beside the database. They hold no key. */
  readonly folder: string;
  readonly fetch?: Fetch;
  readonly timing?: SyncTiming;
}

export class DeviceSync implements SyncSource {
  private state: ServerState | undefined;
  private runner: SyncRunner | undefined;
  /** `undefined` until it was read. */
  private key: SyncKey | null | undefined;
  private isAway = false;
  private isUpToDate = false;
  private isSyncing = false;
  private isPairing = false;
  private canKeepKey = true;
  /** One change of state at a time. */
  private turns: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly lastRunFile: string;
  private readonly pairedFile: string;

  constructor(private readonly options: DeviceSyncOptions) {
    this.lastRunFile = lastRunPath(`${options.folder}/`);
    this.pairedFile = `${options.folder}/sync-paired.txt`;
  }

  /** This device's id with the server it is paired with, once the key was read. */
  get deviceId(): string | null {
    return this.key?.deviceId ?? null;
  }

  /** For `buildState`. It only makes the next run come sooner. */
  readonly afterSessionEnd: AfterSessionEnd = () => {
    this.runner?.nudge();
    return Promise.resolve();
  };

  /** The engine is up. Returns at once. */
  started(state: ServerState): void {
    this.state = state;
    void this.inTurn(() => this.begin());
  }

  /** Resolves when sync does not touch the store any more. Call it before the store closes. */
  stopping(): Promise<void> {
    this.state = undefined;
    return this.inTurn(() => this.end());
  }

  /** The app is not on the screen any more, and may be frozen at any moment. */
  left(): Promise<void> {
    this.isAway = true;
    return this.inTurn(() => this.end());
  }

  returned(): void {
    this.isAway = false;
    void this.inTurn(() => this.begin());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  syncNow(): void {
    if (this.runner === undefined) return;
    this.isSyncing = true;
    this.runner.nudge();
    this.changed();
  }

  async tryAgain(): Promise<void> {
    await this.inTurn(() => this.begin());
    this.changed();
  }

  async view(): Promise<SyncView> {
    await this.inTurn(() => this.readKey());
    const facts = {
      server: this.key?.server ?? null,
      canKeepKey: this.canKeepKey,
      isPractice: this.state?.config.adapter === 'mock',
      lastRun: readLastRun(this.lastRunFile),
      stored: await this.readStored(),
      isSyncing: this.isSyncing,
      isUpToDate: this.isUpToDate,
    };
    return syncView(facts, new Date());
  }

  async pair(address: string, code: string, { replace = false } = {}): Promise<PairResult> {
    if (this.isPairing) return { outcome: 'busy', text: 'Pairing is under way.' };
    this.isPairing = true;
    try {
      return await this.fetchKey(address, code, replace);
    } finally {
      this.isPairing = false;
      this.changed();
    }
  }

  async unpair(): Promise<UnpairResult> {
    let result: UnpairResult = { isOk: true, text: 'This device is not paired.' };
    await this.inTurn(async () => {
      await this.readKey();
      if (this.key == null) return;
      const { deviceId } = this.key;
      await this.end();
      if (await this.forgetKey()) {
        result = { isOk: true, text: `Unpaired. ${revokeHint(deviceId)}` };
      } else {
        result = { isOk: false, text: 'The key could not be deleted. Try again.' };
        await this.begin();
      }
    });
    this.changed();
    return result;
  }

  private async fetchKey(address: string, code: string, replace: boolean): Promise<PairResult> {
    const origin = readServerAddress(address.trim());
    if (origin === null) {
      const text = 'That is not an https address, such as https://server.example.ts.net.';
      return { outcome: 'bad_address', text };
    }
    await this.inTurn(() => this.readKey());
    // The person has been told, and asks for a new key in its place.
    if (!this.canKeepKey && !replace) {
      return {
        outcome: 'cannot_keep_key',
        text: 'This device cannot keep a key. Nothing was sent.',
      };
    }
    const old = this.key;
    if (old != null && !replace) {
      const text = `Already paired with ${old.server}. Pairing again replaces its key.`;
      return { outcome: 'already_paired', text };
    }
    // The file names the old key's device also when the key itself cannot be read.
    const oldDevice = old?.deviceId ?? readTextFile(this.pairedFile);
    let key: SyncKey;
    try {
      key = { server: origin, ...(await redeemCode(origin, code, this.options.fetch)) };
    } catch (error) {
      const outcome = pairFailure(error);
      return { outcome, text: PAIR_FAILURES[outcome] };
    }
    if (!(await this.keepKey(key))) {
      const text = `The code was used, but the key could not be saved.\n${revokeHint(key.deviceId)}`;
      return { outcome: 'key_lost', text };
    }
    const hint = oldDevice ? `\n${revokeHint(oldDevice)}` : '';
    return { outcome: 'paired', text: `Paired with ${origin}.${hint}` };
  }

  private async keepKey(key: SyncKey): Promise<boolean> {
    let isKept = false;
    await this.inTurn(async () => {
      await this.end();
      try {
        await this.options.keys.write(key);
        replaceTextFile(this.pairedFile, key.deviceId);
        replaceTextFile(this.lastRunFile, '');
        this.key = key;
        this.canKeepKey = true;
        isKept = true;
      } catch {
        // Whatever is there now is read again.
        this.key = undefined;
      }
      await this.begin();
    });
    return isKept;
  }

  private async forgetKey(): Promise<boolean> {
    try {
      await this.options.keys.remove();
    } catch {
      return false;
    }
    this.key = null;
    replaceTextFile(this.pairedFile, '');
    replaceTextFile(this.lastRunFile, '');
    return true;
  }

  private async readKey(): Promise<void> {
    if (this.key !== undefined) return;
    try {
      const key = await this.options.keys.read();
      this.canKeepKey = true;
      // A phone may keep a key after the app is deleted. Installing the app again must not turn
      // sync on, and the file goes with the app.
      const isLeftOver = key !== null && readTextFile(this.pairedFile) !== key.deviceId;
      if (isLeftOver) await this.options.keys.remove();
      this.key = isLeftOver ? null : key;
    } catch {
      this.canKeepKey = false;
    }
  }

  private async begin(): Promise<void> {
    await this.readKey();
    const { state, key } = this;
    // Any of these may have changed while the key was read.
    if (state === undefined || key == null || this.isAway || this.runner !== undefined) return;
    // Made-up workouts would stay on the server for good, and real ones have no place among them.
    if (state.config.adapter === 'mock') return;
    if (!(state.store instanceof SqliteSessionStore)) return;
    const { server: origin, ...credential } = key;
    this.runner = startSync(
      state,
      state.store,
      { origin, credential },
      {
        timing: this.options.timing,
        fetch: this.options.fetch,
        noteRun: (outcome) => this.noteRun(outcome),
      },
    );
    log.info('sync is on');
    this.changed();
  }

  private async end(): Promise<void> {
    const { runner } = this;
    this.runner = undefined;
    await runner?.stop({ atOnce: true });
    // Others may have trained by the time it runs again.
    this.isUpToDate = false;
    this.isSyncing = false;
    this.changed();
  }

  private noteRun(outcome: LastRun['outcome']): void {
    this.isSyncing = false;
    this.isUpToDate = outcome === 'done';
    try {
      noteRun(this.lastRunFile, outcome, new Date());
    } finally {
      this.changed();
    }
  }

  private async readStored(): Promise<StoredFacts | null> {
    const store = this.state?.store;
    if (!(store instanceof SqliteSessionStore)) return null;
    return store.inSyncTransaction((db) => ({
      waiting: countWaiting(db),
      parked: parkedDocuments(db).length,
      hasSynced: db.prepare('SELECT 1 FROM sync_state LIMIT 1').get() !== undefined,
    }));
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    const turn = this.turns.then(work).catch(() => log.warn('sync could not start or stop'));
    this.turns = turn;
    return turn;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

const PAIR_FAILURES = {
  code_refused: 'That code did not work. Make a new one on the server.',
  no_answer: 'No sync server answered. Check the address and that the server is running.',
  server_refused: 'The server would not pair this device. Its own log says why.',
} as const;

const revokeHint = (deviceId: string): string =>
  `To end the old key too, run this on the server:\nsync-server revoke ${deviceId}`;
