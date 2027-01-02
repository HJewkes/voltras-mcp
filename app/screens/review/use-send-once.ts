import { useRef } from 'react';
import type { AnswerResult, ReviewAnswer } from '../../../src/ui/planner/types';
import { usePlannerSend, type SendState } from '../../../src/ui/planner/use-planner';

/** `ignored`: another answer was still on its way, so nothing was sent. */
export type Outcome = AnswerResult['outcome'] | 'ignored';

export interface SendOnce {
  readonly state: SendState;
  readonly send: (answer: ReviewAnswer) => Promise<Outcome>;
  readonly retry: () => Promise<Outcome>;
}

/** One answer at a time: a tap while the last one is on its way sends nothing. */
export function useSendOnce(): SendOnce {
  const { state, send, retry } = usePlannerSend();
  const isBusy = useRef(false);
  const once = async (deliver: () => Promise<AnswerResult>): Promise<Outcome> => {
    if (isBusy.current) return 'ignored';
    isBusy.current = true;
    const { outcome } = await deliver();
    isBusy.current = false;
    return outcome;
  };
  return { state, send: (answer) => once(() => send(answer)), retry: () => once(retry) };
}
