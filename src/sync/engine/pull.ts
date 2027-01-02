// Taking in what other devices sent (VW-1304).
//
// A document is applied only when it has one open version and no unsent change here. In every other
// case this device first sends something: its own change, or a merge. That version then arrives in
// the same feed with a higher position, so the document is always met again.

import { compareText } from '../document/canonical-json.js';
import { hashBody } from '../document/version.js';
import { compareByRank, type DocumentHeads, type VersionHeader } from '../protocol.js';
import { createHistory, type History } from './history.js';
import { type ParkReason } from './ports.js';
import { push, seal, sendDocument } from './push.js';
import { StopRun, type Run } from './run.js';

/** Takes in every change after the saved position, this run's own pushes included. */
export async function pullChanges<Body>(run: Run<Body>): Promise<void> {
  for (;;) {
    const { position } = await run.store.readPosition();
    const page = await run.server.changes(position);
    for (const document of page.documents) await takeIn(run, document);
    // Everything up to here is applied, parked, or sent again further on. A run that dies earlier
    // reads the page once more, and finds most of it done.
    if (page.next > position) await run.store.savePosition(page.next);
    else if (!page.more) return;
    else throw new StopRun('server_error');
  }
}

/** Brings one document up to date, or parks it with the reason. */
export async function takeIn<Body>(run: Run<Body>, document: DocumentHeads): Promise<void> {
  const { kind, docId } = document;
  if (kind !== run.rules.type.kind) return park(run, document, 'unknown_kind');
  const sent = await sendDocument(run, docId);
  if (sent === 'sent') return;
  if (sent === 'unsent') return park(run, document, 'unsent_edit');
  if (document.heads.some((head) => head.schema > run.rules.type.schema)) {
    return park(run, document, 'newer_schema');
  }
  const heads = [...document.heads].sort(compareByRank);
  const history = createHistory(run.server, run.rules, run.sha256, docId);
  if (heads.length > 1 && !othersMerge(heads, run.server.deviceId)) {
    return mergeOldest(run, document, heads, history);
  }
  return applyHead(run, document, heads.at(-1)!, history);
}

/**
 * True when all open versions say the same and closing them is left to another device: of those that
 * sent them, the one whose id sorts first. Two devices syncing at the same moment would otherwise go
 * on merging each other's merges for as long as they stay in step. Should that device never sync
 * again, the versions stay open, which costs nothing: the next real change closes them.
 */
function othersMerge(heads: readonly VersionHeader[], deviceId: string): boolean {
  const same = heads.every(
    ({ bodyHash, schema }) => bodyHash === heads[0]!.bodyHash && schema === heads[0]!.schema,
  );
  return same && heads.map((head) => head.deviceId).sort(compareText)[0] !== deviceId;
}

const park = async <Body>(
  run: Run<Body>,
  { kind, docId, heads }: DocumentHeads,
  reason: ParkReason,
): Promise<void> => run.store.park({ kind, docId, heads, reason });

/** Merges the two open versions of lowest rank. With more, the feed brings the rest back. */
async function mergeOldest<Body>(
  run: Run<Body>,
  document: DocumentHeads,
  heads: readonly VersionHeader[],
  history: History<Body>,
): Promise<void> {
  const low = await history.open(heads[0]!.versionId);
  const high = await history.open(heads[1]!.versionId);
  if (typeof low === 'string') return park(run, document, low);
  if (typeof high === 'string') return park(run, document, high);
  const { body, notes } = run.rules.merge(await history.sharedBody(low, high), low, high);
  const parents = [low.versionId, high.versionId];
  const version = await seal(run, { docId: document.docId, body, parents, notes });
  if (version === 'invalid') return park(run, document, 'merge_failed');
  if ((await push(run, version)) !== null) return park(run, document, 'merge_failed');
  run.tally.merged += 1;
}

/** Applies an open version that stands for all of them. `take` names rows it may move here from another document. */
export async function applyHead<Body>(
  run: Run<Body>,
  document: DocumentHeads,
  head: VersionHeader,
  history: History<Body>,
  take: readonly string[] = [],
): Promise<void> {
  const { store, rules, sha256 } = run;
  const { kind, docId } = document;
  const local = await store.read(docId);
  if (local.agreed?.versionId === head.versionId) return store.unpark(kind, docId);
  const opened = await history.open(head.versionId);
  if (typeof opened === 'string') return park(run, document, opened);
  const body = rules.keepForgotten(local.body, opened.body);
  const bodyHash = await hashBody(rules.type.arrange(opened.body), sha256);
  const outcome = await store.apply({
    docId,
    body: rules.type.arrange(body),
    agreed: { versionId: head.versionId, bodyHash },
    notes: opened.version.notes,
    resend: body !== opened.body,
    take,
  });
  // The lifter changed it while it was being read. Send that first, then look again.
  if (outcome === 'changed') return takeIn(run, document);
  if (outcome === 'workout_open') throw new StopRun('workout_open');
  if (outcome === 'refused') return park(run, document, 'store_refused');
  if (outcome === 'owned_elsewhere') return park(run, document, 'owned_elsewhere');
  run.tally.applied += 1;
}
