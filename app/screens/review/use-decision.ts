import { useState } from 'react';
import type { NextBlockView, ReviewAnswer } from '../../../src/ui/planner/types';
import type { SendState } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import type { Route } from '../../src/frame/routes';
import { useSendOnce, type Outcome } from './use-send-once';

type NextBlockAnswer = Extract<
  ReviewAnswer,
  { kind: 'take_offer' | 'edit_next_block' | 'approve_next_block' }
>;
const PROGRAM: Route = { screen: 'program', at: 'year' };
/** A taken offer leads nowhere: the page itself shows the new proposal. */
const LEADS_TO: Record<NextBlockAnswer['kind'], Route | null> = {
  take_offer: null,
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

const isOffered = ({ offers }: NextBlockView, answer: NextBlockAnswer | null): boolean =>
  answer?.kind === 'take_offer' && offers.some(({ kind }) => kind === answer.offer.kind);

/** The page's one answer at a time, so a block is never approved while another is on its way. */
export function useDecision(view: NextBlockView): Decision {
  const { go } = useNavigation();
  const { state, send, retry } = useSendOnce();
  const [last, setLast] = useState<NextBlockAnswer | null>(null);
  const isLost = state.kind === 'unknown';
  // The reply was lost, but the offer is gone: it was taken after all.
  const isTakenAfterAll = isLost && last?.kind === 'take_offer' && !isOffered(view, last);
  const isOpen = state.kind === 'sending' || (isLost && isOffered(view, last));
  const follow = (answer: NextBlockAnswer, outcome: Outcome): void => {
    const route = LEADS_TO[answer.kind];
    if (outcome === 'done' && route !== null) go(route);
  };
  return {
    failure: isTakenAfterAll ? { kind: 'idle' } : state,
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
