// A made-up device that syncs plans, and the person holding it (VW-1304).

import { openVersion, type Sha256 } from '../document/version.js';
import { answerQuestion } from '../engine/choice.js';
import { type ParkedDocument } from '../engine/ports.js';
import { copyPlan } from '../plan/choice.js';
import { PLAN_RULES } from '../plan/rules.js';
import {
  livePlanKeys,
  PLAN_DOCUMENT,
  PLAN_KIND,
  PLAN_PART_NAMES,
  planRowKey,
  planRows,
  type PlanBody,
} from '../plan/schema.js';
import { type VersionServer } from '../version-server.js';
import { SyncingDevice } from './device.js';
import { type DeviceParkedList, type KindStore } from './device-store.js';
import { MemoryStore, type StoreShape } from './memory-store.js';

/** The plans of a made-up device. */
export interface PlanStore extends KindStore<PlanBody> {
  /** Records a plan made here. */
  add(docId: string, body: PlanBody): void;
}

/** One of the plans a question is about. */
export interface OfferedPlan {
  readonly versionId: string;
  readonly receivedAt: string;
  readonly body: PlanBody;
}

const PLAN_SHAPE: StoreShape<PlanBody> = {
  kind: PLAN_KIND,
  isSent: () => true,
  ownedIds: livePlanKeys,
  without: (body, key) => {
    const parts = PLAN_PART_NAMES.map((part) => [
      part,
      planRows(body, part).filter((row) => planRowKey(part, row.id) !== key),
    ]);
    return { ...body, ...Object.fromEntries(parts) } as PlanBody;
  },
};

/** In memory. */
export const planStore = (parked?: DeviceParkedList): PlanStore =>
  new MemoryStore(PLAN_SHAPE, parked);

export class PlanDevice extends SyncingDevice<PlanBody, PlanStore> {
  constructor(
    name: string,
    server: VersionServer,
    private readonly hash: Sha256,
    store: PlanStore = planStore(),
  ) {
    super(name, server, hash, PLAN_RULES, store);
  }

  plan(docId: string): PlanBody | undefined {
    return this.store.documents().get(docId);
  }

  question(docId: string): ParkedDocument | undefined {
    return this.store.parked
      .parkedDocuments()
      .find((parked) => parked.docId === docId && parked.question !== null);
  }

  /** The plans on the choice screen. Needs no network. */
  async offers(question: ParkedDocument): Promise<OfferedPlan[]> {
    return Promise.all(
      question.question!.versions.map(async (version, i) => {
        const opened = await openVersion(PLAN_DOCUMENT, version, this.hash);
        if (!opened.ok) throw new Error(opened.problems.join());
        const { versionId, receivedAt } = question.heads[i]!;
        return { versionId, receivedAt, body: opened.body };
      }),
    );
  }

  choose(question: ParkedDocument, versionId: string): Promise<boolean> {
    return answerQuestion(this.store.parked, question, versionId);
  }

  /** "Keep both": stores the other plan as a program of its own. */
  async keepToo(docId: string, offer: OfferedPlan): Promise<string> {
    const copy = await copyPlan(
      { ...offer, docId },
      `${offer.body.program.name} (other)`,
      this.hash,
    );
    if (this.plan(copy.docId) === undefined) this.store.add(copy.docId, copy.body);
    return copy.docId;
  }
}
