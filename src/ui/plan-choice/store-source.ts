// The plan questions of the real store (VW-1304). The host makes one where it makes its sync stores.

import type { Sha256 } from '../../sync/document/version.js';
import { answerQuestion } from '../../sync/engine/choice.js';
import type { ParkedDocument } from '../../sync/engine/ports.js';
import { calendarQuestion, planChoice, type PlanOffer } from '../../sync/plan/question.js';
import { PLAN_KIND } from '../../sync/plan/schema.js';
import { keepBoth, settleOverlap } from '../../sync/store/plan-answers.js';
import type { PlanSyncStore } from '../../sync/store/plan-store.js';
import type {
  PlanChoiceAnswer,
  PlanChoiceResult,
  PlanChoiceSource,
  PlanQuestion,
} from './types.js';
import { datesQuestion, versionsQuestion, type ViewFacts } from './view.js';
import { deviceName } from './words.js';

export interface StorePlanChoicesOptions {
  readonly plans: PlanSyncStore;
  readonly sha256: Sha256;
  readonly facts: ViewFacts;
  /** The time now, as an ISO instant. */
  readonly now: () => string;
  /** Calls back after each sync run. Returns the way to stop. */
  readonly afterSync: (onChange: () => void) => () => void;
  /** An answer is carried on by the next sync run, so ask for one soon. */
  readonly onSaved: () => void;
}

export function createStorePlanChoices(options: StorePlanChoicesOptions): PlanChoiceSource {
  const { plans, sha256, facts } = options;
  const listeners = new Set<() => void>();
  /** What `read` showed last, by question id. An answer is about that, not about what came since. */
  let shown = new Map<string, ParkedDocument>();

  const view = async (parked: ParkedDocument): Promise<PlanQuestion | null> => {
    const choice = await planChoice(parked, sha256);
    if (choice !== null) return versionsQuestion(choice, facts);
    const dates = await calendarQuestion(parked, await plans.calendars(), sha256);
    return dates === null ? null : datesQuestion(dates, facts);
  };
  const save = async (answer: PlanChoiceAnswer): Promise<boolean> => {
    const parked = shown.get(answer.id);
    if (parked === undefined) return false;
    if (answer.kind === 'program') {
      const archive = answer.use === 'here' ? 'waiting' : 'here';
      return settleOverlap(plans, parked, archive, options.now(), sha256);
    }
    const nameOf = (offer: PlanOffer): string => copyName(offer, facts);
    return answer.keepOthers
      ? keepBoth(plans, parked, answer.versionId, nameOf, sha256)
      : answerQuestion(plans, parked, answer.versionId);
  };

  return {
    async read() {
      const parked = (await plans.parkedDocuments()).filter(({ kind }) => kind === PLAN_KIND);
      const views = await Promise.all(parked.map(view));
      shown = new Map(parked.map((document) => [document.docId, document]));
      return views.filter((question) => question !== null);
    },
    subscribe(onChange) {
      listeners.add(onChange);
      const stop = options.afterSync(onChange);
      return () => {
        listeners.delete(onChange);
        stop();
      };
    },
    async answer(answer): Promise<PlanChoiceResult> {
      const saved = await save(answer).catch(() => null);
      listeners.forEach((listener) => listener());
      if (saved === true) options.onSaved();
      return saved === null ? 'failed' : saved ? 'saved' : 'changed';
    },
  };
}

/** `Winter strength (Another device, 2027-01-11)`. */
const copyName = ({ body, deviceId, receivedAt }: PlanOffer, facts: ViewFacts): string =>
  `${body.program.name} (${deviceName(facts.fromOf(deviceId))}, ${facts.localTime(receivedAt).day})`;
