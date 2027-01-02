// The lifter's answers about plans that go beyond picking a version (VW-1304). Each works without a
// network, and the next sync run carries it on. Nothing here ever drops a program.

import { type Sha256 } from '../document/version.js';
import { answerQuestion } from '../engine/choice.js';
import { type ParkedDocument } from '../engine/ports.js';
import { copyPlan } from '../plan/choice.js';
import {
  calendarQuestion,
  offerHash,
  planChoice,
  type CalendarQuestion,
  type PlanOffer,
} from '../plan/question.js';
import { PLAN_RULES } from '../plan/rules.js';
import { type PlanSyncStore } from './plan-store.js';

/**
 * Chooses one version and keeps every other as an archived program of its own, named by `nameOf`.
 * Answers `false` when the question has changed or gone since it was shown: show it again.
 */
export async function keepBoth(
  store: PlanSyncStore,
  shown: ParkedDocument,
  chosen: string,
  nameOf: (passedOver: PlanOffer) => string,
  sha256: Sha256,
): Promise<boolean> {
  const choice = await planChoice(shown, sha256);
  if (choice === null) return false;
  // The copies first. If the app dies before the choice is saved, the same copies are made again.
  for (const offer of choice.offers.filter(({ versionId }) => versionId !== chosen)) {
    const copy = await copyPlan({ ...offer, docId: shown.docId }, nameOf(offer), sha256);
    await store.add(copy.docId, copy.body);
  }
  return answerQuestion(store, shown, chosen);
}

/**
 * Settles two programs with the same dates by archiving one side: the program that waits, or all
 * those here that are in its way. The waiting one is then stored by this call or by the next run.
 * Answers `false` when there is nothing to settle any more, or the program has changed here since.
 */
export async function settleOverlap(
  store: PlanSyncStore,
  shown: ParkedDocument,
  archive: 'waiting' | 'here',
  at: string,
  sha256: Sha256,
): Promise<boolean> {
  const question = await calendarQuestion(shown, await store.calendars(), sha256);
  if (question === null || !(await isStillWaiting(store, question))) return false;
  if (archive === 'here') {
    await store.archive([...new Set(question.shared.map(({ other }) => other.programId))], at);
    return true;
  }
  const { docId, offer } = question;
  const { program } = offer.body;
  const archived = { ...offer.body, program: { ...program, archived_at: at } };
  const local = await store.read(docId);
  const outcome = await store.apply({
    docId,
    body: PLAN_RULES.type.arrange(PLAN_RULES.keepForgotten(local.body, archived)),
    agreed: { versionId: offer.versionId, bodyHash: await offerHash(offer, sha256) },
    notes: [],
    resend: true,
    take: [],
  });
  return outcome === 'applied';
}

async function isStillWaiting(
  store: PlanSyncStore,
  { docId, offer }: CalendarQuestion,
): Promise<boolean> {
  const parked = await store.parkedDocuments();
  return parked.some(
    (now) =>
      now.reason === 'overlaps' &&
      now.docId === docId &&
      now.heads.some(({ versionId }) => versionId === offer.versionId),
  );
}
