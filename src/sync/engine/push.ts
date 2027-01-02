// Sending this device's own changes (VW-1304).

import { CanonicalJsonError } from '../document/canonical-json.js';
import {
  InvalidDocumentError,
  sealVersion,
  type DocumentVersion,
  type TypedVersion,
  type VersionInput,
} from '../document/version.js';
import { SyncRefusedError } from '../version-server.js';
import { type AgreedVersion, type LocalDocument } from './ports.js';
import { documentKey, StopRun, stopFor, type Run, type UnsentDocument } from './run.js';

/**
 * - `clean`: nothing to send; the document is not marked any more.
 * - `sent`: the server has it. The pull will meet it again, with any other open version.
 * - `unsent`: it cannot be sent. The mark stays and the tally says why.
 */
export type SendResult = 'clean' | 'sent' | 'unsent';

/** Sends every marked document. One that cannot be sent does not hold up the others. */
export async function pushMarked<Body>(run: Run<Body>): Promise<void> {
  const removing: Removal[] = [];
  for (const docId of await run.store.markedDocuments()) {
    const { body } = await run.store.read(docId);
    const gone = body === null ? new Set<string>() : run.rules.deletedIds(body);
    if (gone.size > 0) removing.push({ docId, gone, live: run.rules.ownedIds(body!) });
    else await sendDocument(run, docId);
  }
  for (const docId of holdersFirst(removing)) await sendDocument(run, docId);
}

interface Removal {
  readonly docId: string;
  readonly gone: ReadonlySet<string>;
  readonly live: ReadonlySet<string>;
}

/**
 * A set moved to another workout is deleted in the old one. The new one is sent first, so that the
 * server always holds the set in some open version, even if this device dies between the two.
 */
function holdersFirst(removals: readonly Removal[]): string[] {
  const waiting = [...removals];
  const order: string[] = [];
  while (waiting.length > 0) {
    const ready = waiting.findIndex(
      ({ docId, gone }) =>
        !waiting.some(
          (other) => other.docId !== docId && [...gone].some((id) => other.live.has(id)),
        ),
    );
    // Sets swapped between two workouts wait for each other; either order will do.
    order.push(waiting.splice(Math.max(ready, 0), 1)[0]!.docId);
  }
  return order;
}

/** Sends one document if it really changed since it was last agreed. */
export async function sendDocument<Body>(run: Run<Body>, docId: string): Promise<SendResult> {
  const { store } = run;
  const { kind } = run.rules.type;
  if (await store.isWorkoutOpen()) throw new StopRun('workout_open');
  if (run.fetchOnly) return compareOnly(run, docId);
  const local = await finishSending(run, docId, await store.read(docId));
  const { body, changes, agreed } = local;
  if (changes === null) return 'clean';
  if (body === null) return clean(run, docId, changes);
  const parents = agreed === null ? [] : [agreed.versionId];
  const version = await seal(run, { docId, body, parents });
  if (typeof version === 'string') return unsent(run, { kind, docId, reason: version });
  if (version.bodyHash === agreed?.bodyHash) return clean(run, docId, changes);
  await store.recordSending(docId, version);
  const refusal = await push(run, version);
  if (refusal !== null) {
    await store.recordSending(docId, null);
    return unsent(run, { kind, docId, reason: refusal });
  }
  await store.recordSent(docId, agreedOn(version), changes);
  run.tally.sent += 1;
  run.tally.unsent.delete(documentKey({ kind, docId }));
  return 'sent';
}

/** The same answer as `sendDocument`, for a device that does not send. */
async function compareOnly<Body>(run: Run<Body>, docId: string): Promise<SendResult> {
  const { body, changes, agreed, sending } = await run.store.read(docId);
  // Whether the server got that version is unknown, and only sending it again would tell.
  if (sending !== null) return 'unsent';
  if (changes === null) return 'clean';
  if (body === null) return clean(run, docId, changes);
  const parents = agreed === null ? [] : [agreed.versionId];
  const version = await seal(run, { docId, body, parents });
  const isSame = version !== 'invalid' && version.bodyHash === agreed?.bodyHash;
  return isSame ? clean(run, docId, changes) : 'unsent';
}

async function clean<Body>(run: Run<Body>, docId: string, changes: number): Promise<SendResult> {
  await run.store.clearMark(docId, changes);
  return 'clean';
}

function unsent<Body>(run: Run<Body>, document: UnsentDocument): SendResult {
  run.tally.unsent.set(documentKey(document), document);
  return 'unsent';
}

/**
 * The last run stopped while sending this. Whether the server got it is unknown, so send the very
 * same version again. Without this, a change undone in the meantime would look like no change at
 * all, and the version the server did get would come back and overwrite the undoing.
 */
async function finishSending<Body>(
  run: Run<Body>,
  docId: string,
  local: LocalDocument<Body>,
): Promise<LocalDocument<Body>> {
  if (local.sending === null) return local;
  const refusal = await push(run, local.sending);
  if (refusal === null) {
    await run.store.recordSent(docId, agreedOn(local.sending), null);
    run.tally.sent += 1;
  } else {
    await run.store.recordSending(docId, null);
  }
  return run.store.read(docId);
}

const agreedOn = ({ versionId, bodyHash }: DocumentVersion): AgreedVersion => ({
  versionId,
  bodyHash,
});

/** Seals a version, or answers `invalid` when the body cannot travel. */
export async function seal<Body>(
  run: Run<Body>,
  input: VersionInput<Body>,
): Promise<TypedVersion<Body> | 'invalid'> {
  try {
    return await sealVersion(run.rules.type, input, run.sha256);
  } catch (error) {
    if (error instanceof InvalidDocumentError || error instanceof CanonicalJsonError) {
      return 'invalid';
    }
    throw error;
  }
}

/** Sends one version. Answers `null` once the server holds it, or why it will not take it. */
export async function push<Body>(
  run: Run<Body>,
  version: DocumentVersion,
): Promise<UnsentDocument['reason'] | null> {
  if (run.fetchOnly) throw new Error('a device that only takes in tried to send');
  try {
    await run.server.push({ version });
    return null;
  } catch (error) {
    if (!(error instanceof SyncRefusedError)) throw error;
    const stop = stopFor(error);
    if (stop !== null) throw stop;
    return error.code;
  }
}
