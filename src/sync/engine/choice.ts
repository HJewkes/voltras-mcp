// Questions only the lifter can settle (VW-1304): a plan changed on two devices.
//
// Both versions stay open on the server, and every device that meets them holds them as a question.
// Until it is answered a device goes on showing what it showed before. The answer is a new version
// made from the open ones, so it settles the question on every device.

import { compareText } from '../document/canonical-json.js';
import { hashBody, openVersion } from '../document/version.js';
import { type DocumentHeads } from '../protocol.js';
import { type History, type OpenedVersion } from './history.js';
import { type ParkedDocument, type SyncStore } from './ports.js';
import { applyHead, sendMerge } from './pull.js';
import { type Run } from './run.js';

/**
 * Records which version the lifter chose. `shown` is the question as it was on the screen. Answers
 * `false`, and records nothing, when the question has changed or gone since: show it again.
 *
 * Works without a network. The next run sends the answer, and only then does this device show the
 * chosen version, so run sync right after.
 */
export async function answerQuestion<Body>(
  store: Pick<SyncStore<Body>, 'park' | 'parkedDocuments'>,
  shown: ParkedDocument,
  chosen: string,
): Promise<boolean> {
  const now = await findParked(store, shown);
  if (now === undefined || now.question === null || !sameHeads(now, shown)) return false;
  if (!now.heads.some((head) => head.versionId === chosen)) return false;
  await store.park({ ...now, question: { ...now.question, chosen } });
  return true;
}

async function findParked<Body>(
  store: Pick<SyncStore<Body>, 'parkedDocuments'>,
  { kind, docId }: DocumentHeads,
): Promise<ParkedDocument | undefined> {
  const parked = await store.parkedDocuments();
  return parked.find((other) => other.kind === kind && other.docId === docId);
}

function sameHeads(a: DocumentHeads, b: DocumentHeads): boolean {
  const ids = ({ heads }: DocumentHeads): string =>
    heads
      .map((head) => head.versionId)
      .sort(compareText)
      .join();
  return ids(a) === ids(b);
}

/**
 * Sends the lifter's answers, before anything is taken in. An answer given elsewhere in the meantime
 * then stands beside this one as another open version, and if they differ the lifter is asked again.
 */
export async function sendAnswers<Body>(run: Run<Body>): Promise<void> {
  for (const document of await run.store.parkedDocuments()) {
    const answer = await readAnswer(run, document);
    if (answer === null) continue;
    await sendMerge(run, document, answer.shown.slice(0, 2), { body: answer.body, notes: [] });
  }
}

/** Called with open versions that cannot be merged. Goes on with the answer, or asks for one. */
export async function settleByChoice<Body>(
  run: Run<Body>,
  document: DocumentHeads,
  opened: readonly OpenedVersion<Body>[],
  history: History<Body>,
): Promise<void> {
  const asked = await findParked(run.store, document);
  const answer = asked === undefined ? null : await readAnswer(run, asked);
  // An answer about three versions closes two at a time, and so meets its own first half here. Any
  // other version was never on the screen, even if it reads like one that was: it may be the answer
  // somebody else gave.
  const covers = ({ versionId, version }: OpenedVersion<Body>): boolean =>
    version.bodyHash === answer?.bodyHash ||
    answer?.shown.some((other) => other.versionId === versionId) === true;
  if (answer !== null && opened.every(covers)) {
    return sendMerge(run, document, opened.slice(0, 2), { body: answer.body, notes: [] });
  }
  // A device without this document has nothing of its own to go on showing.
  const { body, agreed } = await run.store.read(document.docId);
  if (body === null && agreed === null) {
    await applyHead(run, document, document.heads.at(-1)!, history);
  }
  const versions = opened.map(({ version }) => version);
  const question = { versions, chosen: null };
  const { kind, docId, heads } = document;
  await run.store.park({ kind, docId, heads, reason: 'needs_choice', question });
}

interface Answer<Body> {
  readonly body: Body;
  readonly bodyHash: string;
  /** The versions that were on the screen. */
  readonly shown: readonly (Pick<OpenedVersion<Body>, 'versionId' | 'receivedAt'> & {
    readonly body: Body;
  })[];
}

/** What the lifter's answer stands for, or `null` when there is none to send. */
async function readAnswer<Body>(
  { rules, sha256 }: Run<Body>,
  { heads, question }: ParkedDocument,
): Promise<Answer<Body> | null> {
  if (question === null || question.chosen === null || rules.choose === null) return null;
  const opened = await Promise.all(
    question.versions.map(async (version, i) => {
      const result = await openVersion(rules.type, version, sha256);
      const { versionId, receivedAt } = heads[i]!;
      return result.ok ? { versionId, receivedAt, body: result.body } : null;
    }),
  );
  const shown = opened.filter((version) => version !== null);
  const chosen = shown.find(({ versionId }) => versionId === question.chosen);
  if (chosen === undefined || shown.length < opened.length) return null;
  const body = rules.choose(
    chosen.body,
    shown.filter((version) => version !== chosen),
  );
  return { body, bodyHash: await hashBody(rules.type.arrange(body), sha256), shown };
}
