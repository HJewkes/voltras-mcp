// One sync run, from start to finish (VW-1304). The host decides when: at start, after a workout
// ends, on a timer and on request.

import { type Sha256 } from '../document/version.js';
import { SyncRefusedError } from '../version-server.js';
import { sendAnswers } from './choice.js';
import { retryParked } from './owners.js';
import { SyncUnreachableError, type ParkedList, type SyncServer, type SyncStore } from './ports.js';
import { pullChanges } from './pull.js';
import { pushMarked } from './push.js';
import {
  EpochChanged,
  forEpoch,
  StopRun,
  stopFor,
  type Run,
  type RunOutcome,
  type Tally,
  type UnsentDocument,
} from './run.js';
import { type DocumentRules } from './rules.js';

/** One kind of document this app syncs. Make it with `syncedKind`. */
export interface SyncedKind {
  readonly store: SyncStore<unknown>;
  readonly rules: DocumentRules<unknown>;
}

/** Pairs a kind's rules with its store. What a body holds matters to those two only. */
export const syncedKind = <Body>(rules: DocumentRules<Body>, store: SyncStore<Body>): SyncedKind =>
  ({ rules, store }) as unknown as SyncedKind;

export interface SyncParts {
  /**
   * At least one. Their order does not matter. A document of any further kind is parked until an
   * update of the app adds its kind here.
   */
  readonly kinds: readonly SyncedKind[];
  readonly parked: ParkedList;
  readonly server: SyncServer;
  readonly sha256: Sha256;
  /**
   * Takes in what others sent, and sends nothing. What is changed here stays marked, to be sent by
   * a later run without this. Until then a document changed on both sides, or one that somebody
   * still has to merge, stays parked.
   */
  readonly fetchOnly?: boolean;
}

export interface SyncReport {
  readonly outcome: RunOutcome;
  /** This device's own changes that the server now has. */
  readonly sent: number;
  readonly merged: number;
  /** Documents from other devices written to the store. */
  readonly applied: number;
  /** Changes the server would not take. They stay here, marked. */
  readonly unsent: readonly UnsentDocument[];
}

export interface SyncOptions {
  /** Also compare with the server's own list and send what it lacks. Meant to run weekly. */
  readonly checkNothingMissing?: boolean;
}

export interface SyncEngine {
  /** Runs once. A call made during a run joins that run and gets its report. */
  sync(options?: SyncOptions): Promise<SyncReport>;
}

/** A server replaced more often than this within one run is not worth chasing. */
const MAX_RESTARTS = 2;

export function createSyncEngine(parts: SyncParts): SyncEngine {
  let running: Promise<SyncReport> | null = null;
  return {
    sync(options = {}) {
      running ??= runOnce(parts, options).finally(() => {
        running = null;
      });
      return running;
    },
  };
}

async function runOnce(parts: SyncParts, options: SyncOptions): Promise<SyncReport> {
  const tally: Tally = { sent: 0, merged: 0, applied: 0, released: 0, unsent: new Map() };
  const outcome = await untilStopped(() => exchange(parts, options, tally));
  // Documents may have been applied before the network went, so tidy up either way. Not while a
  // workout is open: that waits for the next run.
  if (!(await isWorkoutOpen(parts))) {
    for (const { store } of parts.kinds) await store.tidyUp();
  }
  const { sent, merged, applied, unsent } = tally;
  return { outcome, sent, merged, applied, unsent: [...unsent.values()] };
}

async function untilStopped(work: () => Promise<void>): Promise<RunOutcome> {
  try {
    await work();
    return 'done';
  } catch (error) {
    if (error instanceof StopRun) return error.outcome;
    if (error instanceof SyncUnreachableError) return 'unreachable';
    const stop = error instanceof SyncRefusedError ? stopFor(error) : null;
    if (stop !== null) return stop.outcome;
    throw error;
  }
}

async function isWorkoutOpen({ kinds }: SyncParts): Promise<boolean> {
  for (const { store } of kinds) if (await store.isWorkoutOpen()) return true;
  return false;
}

async function exchange(parts: SyncParts, options: SyncOptions, tally: Tally): Promise<void> {
  if (await isWorkoutOpen(parts)) throw new StopRun('workout_open');
  let answered: string | null = null;
  for (let restarts = 0; restarts <= MAX_RESTARTS; restarts += 1) {
    const epoch: string = await startEpochs(parts, answered);
    const { parked, sha256, fetchOnly = false } = parts;
    const server = forEpoch(parts.server, epoch);
    const runs = parts.kinds.map((kind) => ({ ...kind, parked, server, sha256, tally, fetchOnly }));
    try {
      return await exchangeWith(runs, options);
    } catch (error) {
      if (!(error instanceof EpochChanged)) throw error;
      answered = error.epoch;
    }
  }
  throw new StopRun('server_changed');
}

/**
 * Starts every kind that does not have the server's epoch yet: all of them on a new server, one
 * that this app has just learned, or those that a run did not get to before it died. `answered` is
 * the epoch the server gave last, if it was asked already.
 */
async function startEpochs(parts: SyncParts, answered: string | null): Promise<string> {
  const saved = new Map<SyncedKind, string | null>();
  for (const kind of parts.kinds) saved.set(kind, (await kind.store.readPosition()).epoch);
  const [first, ...others] = new Set(saved.values());
  const agreed = others.length === 0 ? first : null;
  const epoch = answered ?? agreed ?? (await parts.server.changes(0)).epoch;
  const starting = parts.kinds.filter((kind) => saved.get(kind) !== epoch);
  if (starting.length === 0) return epoch;
  // Their place in the old feed means nothing now. The feed is read from its start for the kinds
  // below, which parks again whatever the server still has.
  for (const { kind, docId } of await parts.parked.parkedDocuments()) {
    if (!parts.kinds.some(({ rules }) => rules.type.kind === kind)) {
      await parts.parked.unpark(kind, docId);
    }
  }
  for (const { store } of starting) await store.startEpoch(epoch);
  return epoch;
}

async function exchangeWith(runs: readonly Run<unknown>[], options: SyncOptions): Promise<void> {
  if (options.checkNothingMissing === true) await forgetMissing(runs);
  const { tally } = runs[0]!;
  for (let before = -1; before !== progress(tally); ) {
    before = progress(tally);
    for (const run of runs) {
      if (run.fetchOnly) break;
      await pushMarked(run);
      await sendAnswers(run);
    }
    await pullChanges(runs);
    for (const run of runs) await retryParked(run);
  }
}

const progress = (tally: Tally): number =>
  tally.sent + tally.merged + tally.applied + tally.released;

/** Catches a mark that a fault lost: a document the server never got is sent from the start. */
async function forgetMissing(runs: readonly Run<unknown>[]): Promise<void> {
  const { documents } = await runs[0]!.server.documents();
  for (const { store, rules } of runs) {
    const held = new Set(
      documents.filter(({ kind }) => kind === rules.type.kind).map(({ docId }) => docId),
    );
    const missing = (await store.documentIds()).filter((docId) => !held.has(docId));
    if (missing.length > 0) await store.forgetSent(missing);
  }
}
