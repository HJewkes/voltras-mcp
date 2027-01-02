import { useState } from 'react';
import type { NextBlockView, ReviewAnswer } from '../../../src/ui/planner/types';
import type { SendState } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import type { Route } from '../../src/frame/routes';
import { takenOffers } from './offers';
import { useSendOnce, type Outcome } from './use-send-once';

type NextBlockAnswer = Extract<
  ReviewAnswer,
  { kind: 'take_offer' | 'undo_offer' | 'edit_next_block' | 'approve_next_block' }
>;
const PROGRAM: Route = { screen: 'program', at: 'year' };
/** Taking or undoing an offer leads nowhere: the page itself shows the new proposal. */
const LEADS_TO: Record<NextBlockAnswer['kind'], Route | null> = {
  take_offer: null,
  undo_offer: null,
  edit_next_block: { screen: 'build', at: 'draft' },
  approve_next_block: PROGRAM,
};

export interface Decision {
  readonly failure: SendState;
  /** The proposal may be about to change, so nothing else can be decided on it. */
  readonly isOpen: boolean;
  readonly give: (answer: NextBlockAnswer) => void;
  readonly again: () => void;
  readonly seeProgram: () => void;
}

type OfferAnswer = Extract<NextBlockAnswer, { kind: 'take_offer' | 'undo_offer' }>;
const isOfferAnswer = (answer: NextBlockAnswer | null): answer is OfferAnswer =>
  answer?.kind === 'take_offer' || answer?.kind === 'undo_offer';

/** Whether the proposal is still as it was before the offer was taken or undone. */
function isStillAsBefore(view: NextBlockView, { kind, offer }: OfferAnswer): boolean {
  const before = kind === 'take_offer' ? view.offers : takenOffers(view);
  return before.some((one) => one.kind === offer.kind);
}

/** The page's one answer at a time, so a block is never approved while another is on its way. */
export function useDecision(view: NextBlockView): Decision {
  const { go } = useNavigation();
  const { state, send, retry } = useSendOnce();
  const [last, setLast] = useState<NextBlockAnswer | null>(null);
  const isLost = state.kind === 'unknown';
  const isOfferLost = isLost && isOfferAnswer(last);
  // The reply was lost, but the proposal shows the answer: it was saved after all.
  const isSavedAfterAll = isOfferLost && !isStillAsBefore(view, last);
  const isOpen = state.kind === 'sending' || (isOfferLost && !isSavedAfterAll);
  const follow = (answer: NextBlockAnswer, outcome: Outcome): void => {
    const route = LEADS_TO[answer.kind];
    if (outcome === 'done' && route !== null) go(route);
  };
  return {
    failure: isSavedAfterAll ? { kind: 'idle' } : state,
    isOpen,
    give: (answer) => {
      if (isOpen) return;
      setLast(answer);
      void send(answer).then((outcome) => follow(answer, outcome));
    },
    again: () => {
      if (last !== null) void retry().then((outcome) => follow(last, outcome));
    },
    seeProgram: () => go(PROGRAM),
  };
}
