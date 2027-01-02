// Sets that two workouts claim (VW-1304). A set belongs to one workout only, but it can be moved,
// and the two workouts then travel as separate documents.

import { compareByRank, type DocumentHeads, type VersionHeader } from '../protocol.js';
import { createHistory, type History, type OpenedVersion } from './history.js';
import { type ParkedDocument } from './ports.js';
import { applyHead, takeIn } from './pull.js';
import { push, seal } from './push.js';
import { type Run } from './run.js';

/**
 * Tries every parked document again, now that all others are up to date. Most workouts parked
 * because of a moved set go in here, since the other workout has let go of it by now.
 */
export async function retryParked<Body>(run: Run<Body>): Promise<void> {
  for (const document of await run.store.parkedDocuments()) await takeIn(run, document);
  for (const document of await run.store.parkedDocuments()) {
    if (document.reason === 'owned_elsewhere') await settleOwners(run, document);
  }
}

/** One workout's newest version, with the history behind it. */
interface Claim<Body> {
  readonly document: DocumentHeads;
  readonly opened: OpenedVersion<Body>;
  readonly history: History<Body>;
}

/**
 * For each set that another workout holds on this device:
 *
 * - The other workout's newest version no longer has it, but is parked too, as when two workouts
 *   swapped sets. Move the set over now.
 * - Both newest versions have it: one device moved it while another edited it in the old workout.
 *   The workout that got it last keeps it, and the other lets go. Every device reads the same
 *   history, so all pick the same one.
 */
async function settleOwners<Body>(run: Run<Body>, document: ParkedDocument): Promise<void> {
  const head = document.heads.at(-1)!;
  const mine = await claimOf(run, document, head.versionId);
  if (mine === null) return;
  const ids = [...run.rules.ownedIds(mine.opened.body)];
  const take: string[] = [];
  const releases = new Map<string, { claim: Claim<Body>; body: Body }>();
  let unsettled = false;
  for (const { id, docId } of await run.store.ownersOf(document.docId, ids)) {
    const theirs = await newestClaim(run, docId);
    if (theirs === null) {
      unsettled = true;
    } else if (!run.rules.ownedIds(theirs.opened.body).has(id)) {
      take.push(id);
    } else {
      const { loser, at } = await pickOwner(mine, theirs, id);
      const body = releases.get(loser.document.docId)?.body ?? loser.opened.body;
      releases.set(loser.document.docId, { claim: loser, body: run.rules.release(body, id, at) });
    }
  }
  for (const { claim, body } of releases.values()) await sendRelease(run, claim, body);
  if (!unsettled && releases.size === 0) {
    await applyHead(run, document, head, mine.history, take);
  }
}

async function claimOf<Body>(
  run: Run<Body>,
  document: DocumentHeads,
  versionId: string,
): Promise<Claim<Body> | null> {
  const history = createHistory(run.server, run.rules, run.sha256, document.docId);
  const opened = await history.open(versionId);
  return typeof opened === 'string' ? null : { document, opened, history };
}

/** `null` while the other workout has something unsent, or is parked for a reason of its own. */
async function newestClaim<Body>(run: Run<Body>, docId: string): Promise<Claim<Body> | null> {
  const { agreed, changes } = await run.store.read(docId);
  if (changes !== null) return null;
  const { kind } = run.rules.type;
  const parked = (await run.store.parkedDocuments()).find(
    (other) => other.kind === kind && other.docId === docId,
  );
  if (parked !== undefined && parked.reason !== 'owned_elsewhere') return null;
  const heads: readonly VersionHeader[] = parked?.heads ?? [];
  const versionId = heads.at(-1)?.versionId ?? agreed?.versionId;
  return versionId === undefined ? null : claimOf(run, { kind, docId, heads }, versionId);
}

async function pickOwner<Body>(
  mine: Claim<Body>,
  theirs: Claim<Body>,
  id: string,
): Promise<{ loser: Claim<Body>; at: string }> {
  const gained = (claim: Claim<Body>) => claim.history.gained(claim.opened.versionId, id);
  // Both hold the set, so each has a version that brought it in.
  const [ours, others] = [(await gained(mine))!, (await gained(theirs))!];
  return compareByRank(ours, others) < 0
    ? { loser: mine, at: others.receivedAt }
    : { loser: theirs, at: ours.receivedAt };
}

async function sendRelease<Body>(run: Run<Body>, claim: Claim<Body>, body: Body): Promise<void> {
  const parents = [claim.opened.versionId];
  const version = await seal(run, { docId: claim.document.docId, body, parents });
  if (version !== 'invalid' && (await push(run, version)) === null) run.tally.released += 1;
}
