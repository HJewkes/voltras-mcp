// Sets that two workouts claim (VW-1304). A set belongs to one workout only, but it can be moved,
// and the two workouts then travel as separate documents.

import { hashBody } from '../document/version.js';
import { compareByRank, type DocumentHeads, type VersionHeader } from '../protocol.js';
import { createHistory, type History, type OpenedVersion } from './history.js';
import { type ParkedDocument } from './ports.js';
import { applyHead, takeIn } from './pull.js';
import { push, seal } from './push.js';
import { type RowMoves } from './rules.js';
import { parkedHere, type Run } from './run.js';

/**
 * Tries every parked document of this kind again, now that all others are up to date. Most workouts
 * parked because of a moved set go in here, since the other workout has let go of it by now.
 */
export async function retryParked<Body>(run: Run<Body>): Promise<void> {
  for (const document of await parkedHere(run)) {
    // A choice waits for the lifter, and an answer has gone out already.
    if (document.reason === 'needs_choice') continue;
    await takeIn(run, document);
  }
  if (run.rules.moves === null) return;
  for (const document of await parkedHere(run)) {
    if (document.reason === 'owned_elsewhere') await settleOwners(run, run.rules.moves, document);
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
 *   The workout that got it last keeps it and takes over the edit, and the other lets go. Every
 *   device reads the same history, so all do the same.
 */
async function settleOwners<Body>(
  run: Run<Body>,
  moves: RowMoves<Body>,
  document: ParkedDocument,
): Promise<void> {
  const head = document.heads.at(-1)!;
  const mine = await claimOf(run, document, head.versionId);
  if (mine === null) return;
  const ids = [...run.rules.ownedIds(mine.opened.body)];
  const take: string[] = [];
  const disputes: Dispute<Body>[] = [];
  let unsettled = false;
  const claims = new Map<string, Claim<Body> | null>();
  for (const { id, docId } of await run.store.ownersOf(document.docId, ids)) {
    const theirs = claims.has(docId) ? claims.get(docId)! : await newestClaim(run, docId);
    claims.set(docId, theirs);
    if (theirs === null) unsettled = true;
    else if (!run.rules.ownedIds(theirs.opened.body).has(id)) take.push(id);
    else disputes.push({ id, ...(await pickOwner(mine, theirs, id)) });
  }
  if (run.fetchOnly && disputes.length > 0) return;
  // The edit goes over before the old workout lets go, so no open version ever lacks it.
  await sendCarried(run, moves, disputes);
  await sendReleases(run, moves, disputes);
  if (!unsettled && disputes.length === 0) await applyHead(run, document, head, mine.history, take);
}

interface Dispute<Body> {
  readonly id: string;
  readonly winner: Claim<Body>;
  readonly loser: Claim<Body>;
  /** When the winner got it, by the server's clock. */
  readonly at: string;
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
  const parked = (await parkedHere(run)).find((other) => other.docId === docId);
  if (parked !== undefined && parked.reason !== 'owned_elsewhere') return null;
  const heads: readonly VersionHeader[] = parked?.heads ?? [];
  const versionId = heads.at(-1)?.versionId ?? agreed?.versionId;
  return versionId === undefined ? null : claimOf(run, { kind, docId, heads }, versionId);
}

async function pickOwner<Body>(
  mine: Claim<Body>,
  theirs: Claim<Body>,
  id: string,
): Promise<Omit<Dispute<Body>, 'id'>> {
  const gained = (claim: Claim<Body>) => claim.history.gained(claim.opened.versionId, id);
  // Both hold the set, so each has a version that brought it in.
  const [ours, others] = [(await gained(mine))!, (await gained(theirs))!];
  return compareByRank(ours, others) < 0
    ? { winner: theirs, loser: mine, at: others.receivedAt }
    : { winner: mine, loser: theirs, at: ours.receivedAt };
}

/**
 * Sends each winner with the edits its sets got in the old workout. The old workout's version is
 * named as the second parent: that is where the values in the notes came from. The server counts
 * parents only within one document, so it closes nothing there.
 */
async function sendCarried<Body>(
  run: Run<Body>,
  moves: RowMoves<Body>,
  disputes: readonly Dispute<Body>[],
): Promise<void> {
  for (const { winner, loser, id } of disputes) {
    const ids = disputes.filter((d) => d.winner === winner && d.loser === loser).map((d) => d.id);
    // One version carries every set between the same two workouts.
    if (ids[0] !== id) continue;
    const [to, from] = [winner.opened, loser.opened];
    if (to.version.parents.includes(from.versionId)) continue;
    const kept = await loser.history.keptAgainstDelete(from.versionId, id);
    // That merge ranks by its later side, which may be the move. The edit counts from when it came.
    const { rank, seq } = kept?.mergeId === from.versionId ? kept.holder : from;
    const edited = { ...from, rank, seq };
    const { body, notes } = moves.carry(kept?.base ?? null, to, edited, ids);
    const parents = [to.versionId, from.versionId];
    const version = await seal(run, { docId: winner.document.docId, body, parents, notes });
    if (version === 'invalid') continue;
    const changed = version.bodyHash !== (await hashBody(to.body, run.sha256));
    if (changed || notes.length > 0) await push(run, version);
  }
}

async function sendReleases<Body>(
  run: Run<Body>,
  moves: RowMoves<Body>,
  disputes: readonly Dispute<Body>[],
): Promise<void> {
  for (const loser of new Set(disputes.map((dispute) => dispute.loser))) {
    const lost = disputes.filter((dispute) => dispute.loser === loser);
    const body = lost.reduce((left, { id, at }) => moves.release(left, id, at), loser.opened.body);
    const parents = [loser.opened.versionId];
    const version = await seal(run, { docId: loser.document.docId, body, parents });
    if (version !== 'invalid' && (await push(run, version)) === null) run.tally.released += 1;
  }
}
