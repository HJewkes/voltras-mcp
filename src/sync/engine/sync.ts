// One sync run, from start to finish (VW-1304). The host decides when: at start, after a workout
// ends, on a timer and on request.

import { type Sha256 } from '../document/version.js';
import { SyncRefusedError } from '../version-server.js';
import { sendAnswers } from './choice.js';
import { retryParked } from './owners.js';
import { SyncUnreachableError, type SyncServer, type SyncStore } from './ports.js';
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

export interface SyncParts<Body> {
  readonly store: SyncStore<Body>;
  readonly server: SyncServer;
  readonly rules: DocumentRules<Body>;
  readonly sha256: Sha256;
  /** Kinds that another engine in this app syncs. Any further kind is parked until an update. */
  readonly otherKinds?: readonly string[];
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

export function createSyncEngine<Body>(parts: SyncParts<Body>): SyncEngine {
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

async function runOnce<Body>(parts: SyncParts<Body>, options: SyncOptions): Promise<SyncReport> {
  const tally: Tally = { sent: 0, merged: 0, applied: 0, released: 0, unsent: new Map() };
  const outcome = await untilStopped(() => exchange(parts, options, tally));
  // Documents may have been applied before the network went, so tidy up either way. Not while a
  // workout is open: that waits for the next run.
  if (!(await parts.store.isWorkoutOpen())) await parts.store.tidyUp();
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

async function exchange<Body>(
  parts: SyncParts<Body>,
  options: SyncOptions,
  tally: Tally,
): Promise<void> {
  const { store } = parts;
  if (await store.isWorkoutOpen()) throw new StopRun('workout_open');
  for (let restarts = 0; restarts <= MAX_RESTARTS; restarts += 1) {
    const { epoch, position } = await store.readPosition();
    const current = epoch ?? (await parts.server.changes(position)).epoch;
    if (epoch === null) await store.startEpoch(current);
    try {
      return await exchangeWith(
        {
          ...parts,
          otherKinds: parts.otherKinds ?? [],
          server: forEpoch(parts.server, current),
          tally,
        },
        options,
      );
    } catch (error) {
      if (!(error instanceof EpochChanged)) throw error;
      await store.startEpoch(error.epoch);
    }
  }
  throw new StopRun('server_changed');
}

async function exchangeWith<Body>(run: Run<Body>, options: SyncOptions): Promise<void> {
  if (options.checkNothingMissing === true) await forgetMissing(run);
  for (let before = -1; before !== progress(run); ) {
    before = progress(run);
    await pushMarked(run);
    await sendAnswers(run);
    await pullChanges(run);
    await retryParked(run);
  }
}

const progress = <Body>({ tally }: Run<Body>): number =>
  tally.sent + tally.merged + tally.applied + tally.released;

/** Catches a mark that a fault lost: a document the server never got is sent from the start. */
async function forgetMissing<Body>(run: Run<Body>): Promise<void> {
  const { documents } = await run.server.documents();
  const held = new Set(
    documents.filter(({ kind }) => kind === run.rules.type.kind).map(({ docId }) => docId),
  );
  const missing = (await run.store.documentIds()).filter((docId) => !held.has(docId));
  if (missing.length > 0) await run.store.forgetSent(missing);
}
