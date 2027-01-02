// A made-up source of plan questions, for the practice build and for tests.

import { calendarClashes } from '../../../sync/plan/calendars.js';
import { compareOffers, type PlanOffer, type SharedDates } from '../../../sync/plan/question.js';
import type { PlanBody } from '../../../sync/plan/schema.js';
import type {
  PlanChoiceAnswer,
  PlanChoiceResult,
  PlanChoiceSource,
  PlanQuestion,
} from '../types.js';
import { datesQuestion, versionsQuestion, type ViewFacts } from '../view.js';
import { madeUpLift, madeUpProgram, startingOn, withCurls, withLift } from './plans.js';

export const MADE_UP_QUESTIONS = [
  'none',
  'two',
  'three',
  'same',
  'dates',
  'both',
  'dumbbells',
] as const;
export type MadeUpQuestion = (typeof MADE_UP_QUESTIONS)[number];

const FACTS: ViewFacts = {
  liftOf: madeUpLift,
  fromOf: (deviceId) =>
    deviceId === 'this' ? { kind: 'this_device' } : { kind: 'named', name: deviceId },
  localTime: (instant) => ({ day: instant.slice(0, 10), time: instant.slice(11, 16) }),
};

const offer = (versionId: string, deviceId: string, at: string, body: PlanBody): PlanOffer => ({
  ...{ versionId, deviceId, body },
  receivedAt: `2027-01-${at}:00.000Z`,
});

const PLAN = madeUpProgram('Winter strength', '2027-01-11');
const IPAD = withLift(PLAN, 'press', { target_sets: 4 }, [1, 2, 3]);
const MAC = startingOn(
  withCurls(withLift(PLAN, 'squat', { target_weight_lbs: 190 }, [3])),
  '2027-01-18',
);
const PHONE = withLift(PLAN, 'row', { rest_sec: 90 });
const EACH = withLift(PLAN, 'split-squat', {
  target_weight_lbs: 50,
  target_load_basis: 'dumbbell_each',
});
const PAIR = withLift(EACH, 'split-squat', {
  target_weight_lbs: 100,
  target_load_basis: 'dumbbell_pair',
});
const PAIR_ONCE_UNSAID = withLift(PAIR, 'split-squat', { target_load_basis: null }, [3]);

function versions(id: string, ...offers: PlanOffer[]): PlanQuestion {
  const comparisons = compareOffers(offers);
  return versionsQuestion({ docId: id, offers, comparisons, chosen: null }, FACTS);
}

function dates(): PlanQuestion {
  const waiting = offer('v-9', 'Mac', '09T18:20', madeUpProgram('Back to basics', '2027-01-25'));
  const here = new Map([['winter', PLAN]]);
  const shared = calendarClashes('basics', waiting.body, here).map((clash): SharedDates => {
    const { startsOn: from, endsOn: to } = clash.block;
    return { ...clash, otherProgram: PLAN.program.name, from, to };
  });
  return datesQuestion({ docId: 'basics', offer: waiting, shared }, FACTS);
}

function questionsFor(which: MadeUpQuestion): PlanQuestion[] {
  const ipad = offer('v-1', 'this', '08T07:40', IPAD);
  const mac = offer('v-2', 'Mac', '09T18:05', MAC);
  switch (which) {
    case 'none':
      return [];
    case 'two':
      return [versions('winter', ipad, mac)];
    case 'three':
      return [versions('winter', ipad, mac, offer('v-3', 'iPhone', '09T20:10', PHONE))];
    case 'same':
      return [versions('winter', ipad, offer('v-4', 'Mac', '09T18:05', IPAD))];
    case 'dates':
      return [dates()];
    case 'both':
      return [versions('winter', ipad, mac), dates()];
    case 'dumbbells':
      return [
        versions(
          'winter',
          offer('v-5', 'this', '08T07:40', EACH),
          offer('v-6', 'Mac', '09T18:05', PAIR_ONCE_UNSAID),
        ),
      ];
  }
}

export interface MadeUpPlanChoices extends PlanChoiceSource {
  /** Every answer, in order. */
  readonly answers: readonly PlanChoiceAnswer[];
  /** What the next answers get. `saved` from the start. */
  result: PlanChoiceResult;
}

/** A version that was chosen waits for the other devices, as it does before a sync run. */
export function createMadeUpPlanChoices(which: MadeUpQuestion): MadeUpPlanChoices {
  let questions = questionsFor(which);
  const listeners = new Set<() => void>();
  const answers: PlanChoiceAnswer[] = [];
  const source: MadeUpPlanChoices = {
    answers,
    result: 'saved',
    read: () => Promise.resolve(questions),
    subscribe(onChange) {
      listeners.add(onChange);
      return () => void listeners.delete(onChange);
    },
    answer(answer) {
      answers.push(answer);
      if (source.result === 'saved') {
        questions = questions.flatMap((one) => (one.id === answer.id ? settled(one, answer) : one));
      }
      listeners.forEach((listener) => listener());
      return Promise.resolve(source.result);
    },
  };
  return source;
}

const settled = (question: PlanQuestion, answer: PlanChoiceAnswer): PlanQuestion[] =>
  question.kind === 'versions' && answer.kind === 'version'
    ? [{ ...question, chosen: answer.versionId }]
    : [];
