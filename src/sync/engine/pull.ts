// Taking in what other devices sent (VW-1304).
//
// A document is applied only when it has one open version and no unsent change here. In every other
// case this device first sends something: its own change, or a merge. That version then arrives in
// the same feed with a higher position, so the document is always met again.

import { compareText } from '../document/canonical-json.js';
import { hashBody } from '../document/version.js';
import { compareByRank, type DocumentHeads, type VersionHeader } from '../protocol.js';
import { type Merged } from '../workout/merge.js';
import { settleByChoice } from './choice.js';
import { createHistory, type History, type OpenedVersion } from './history.js';
import { type ParkReason } from './ports.js';
import { push, seal, sendDocument } from './push.js';
import { StopRun, type Run } from './run.js';

/** How far one kind has read the feed. */
interface Place {
  readonly run: Run<unknown>;
  position: number;
}

/**
 * Takes in every change after the saved positions, this run's own pushes included. The feed is read
 * once for all kinds, from the place of the one furthest behind.
 */
export async function pullChanges(runs: readonly Run<unknown>[]): Promise<void> {
  const places: Place[] = [];
  for (const run of runs) places.push({ run, ...(await run.store.readPosition()) });
  for (;;) {
    const from = Math.min(...places.map(({ position }) => position));
    const page = await runs[0]!.server.changes(from);
    const behind = places.filter(({ position }) => position < page.next);
    for (const document of page.documents) await takeInPulled(runs, behind, document);
    // Everything up to here is applied, parked, or sent again further on. A run that dies earlier
    // reads the page once more, and finds most of it done.
    for (const place of behind) {
      await place.run.store.savePosition(page.next);
      place.position = page.next;
    }
    if (page.next > from) continue;
    if (!page.more) return;
    throw new StopRun('server_error');
  }
}

async function takeInPulled(
  runs: readonly Run<unknown>[],
  behind: readonly Place[],
  document: DocumentHeads,
): Promise<void> {
  const ofItsKind = ({ rules }: Run<unknown>): boolean => rules.type.kind === document.kind;
  const place = behind.find(({ run }) => ofItsKind(run));
  if (place !== undefined) return takeIn(place.run, document);
  if (!runs.some(ofItsKind)) await park(runs[0]!, document, 'unknown_kind');
}

/** Brings one document up to date, or parks it with the reason. */
export async function takeIn<Body>(run: Run<Body>, document: DocumentHeads): Promise<void> {
  const { docId } = document;
  const sent = await sendDocument(run, docId);
  if (sent === 'sent') return;
  if (sent === 'unsent') return park(run, document, 'unsent_edit');
  if (document.heads.some((head) => head.schema > run.rules.type.schema)) {
    return park(run, document, 'newer_schema');
  }
  const heads = [...document.heads].sort(compareByRank);
  const history = createHistory(run.server, run.rules, run.sha256, docId);
  const twins = heads.filter((head) =>
    heads.some((other) => other !== head && sameText(head, other)),
  );
  const mine = twins.filter((head) => closerOf(twins, head) === run.server.deviceId);
  if (mine.length > 0) {
    return closeHeads(
      run,
      document,
      mine.filter((head) => sameText(head, mine[0]!)),
      history,
    );
  }
  // Another device closes the rest. Until it has, the last of each set of twins stands for all.
  const distinct = heads.filter((head, i) => !heads.slice(i + 1).some((x) => sameText(head, x)));
  if (distinct.length > 1) return closeHeads(run, document, distinct, history);
  return applyHead(run, document, distinct[0]!, history);
}

/** Two open versions that say the same. */
const sameText = (a: VersionHeader, b: VersionHeader): boolean =>
  a.bodyHash === b.bodyHash && a.schema === b.schema;

/**
 * The device that merges `head` with its twins: of those that sent them, the one whose id sorts
 * first. If all did, two devices syncing at the same moment would go on merging each other's merges
 * for as long as they stay in step. Should that device never sync again, the twins stay open, which
 * costs nothing: the next real change closes them.
 */
const closerOf = (twins: readonly VersionHeader[], head: VersionHeader): string =>
  twins
    .filter((other) => sameText(head, other))
    .map(({ deviceId }) => deviceId)
    .sort(compareText)[0]!;

export const park = async <Body>(
  run: Run<Body>,
  { kind, docId, heads }: DocumentHeads,
  reason: ParkReason,
): Promise<void> => run.parked.park({ kind, docId, heads, reason, question: null });

/**
 * Merges the first two open versions that can be merged, lowest rank first. With more, the feed
 * brings the rest back. When none can be, the lifter has to choose.
 */
async function closeHeads<Body>(
  run: Run<Body>,
  document: DocumentHeads,
  heads: readonly VersionHeader[],
  history: History<Body>,
): Promise<void> {
  const opened: OpenedVersion<Body>[] = [];
  for (const head of heads) {
    const high = await history.open(head.versionId);
    if (typeof high === 'string') return park(run, document, high);
    for (const low of opened) {
      const merged = run.rules.merge(await history.sharedBody(low, high), low, high);
      if (merged !== null) return sendMerge(run, document, [low, high], merged);
    }
    opened.push(high);
  }
  return settleByChoice(run, { ...document, heads }, opened, history);
}

/** Sends one version made from two open ones, which closes both. */
export async function sendMerge<Body>(
  run: Run<Body>,
  document: DocumentHeads,
  from: readonly { readonly versionId: string }[],
  { body, notes }: Merged<Body>,
): Promise<void> {
  if (run.fetchOnly) return park(run, document, 'unsent_edit');
  const parents = from.map(({ versionId }) => versionId);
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
  if (local.agreed?.versionId === head.versionId) return run.parked.unpark(kind, docId);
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
  if (outcome === 'overlaps') {
    const question = { versions: [opened.version], chosen: null };
    return run.parked.park({ kind, docId, heads: [head], reason: 'overlaps', question });
  }
  run.tally.applied += 1;
}
