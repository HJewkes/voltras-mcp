import { useRef } from 'react';
import type { PlannerAnswer } from '../../../src/ui/planner/types';
import { usePlannerSend, type SendState } from '../../../src/ui/planner/use-planner';

export interface Answering {
  readonly state: SendState;
  /** `after` runs once the answer is saved, also when that took a second try. */
  readonly give: (answer: PlannerAnswer, after?: () => void) => void;
  readonly retry: () => void;
}

/** Sends one answer at a time, so a double tap counts once. */
export function useAnswer(): Answering {
  const { state, send, retry } = usePlannerSend();
  const isBusy = useRef(false);
  const next = useRef<(() => void) | undefined>(undefined);
  const settle = async (deliver: () => ReturnType<typeof send>): Promise<void> => {
    isBusy.current = true;
    const { outcome } = await deliver();
    isBusy.current = false;
    if (outcome === 'done') next.current?.();
  };
  return {
    state,
    give: (answer, after) => {
      if (isBusy.current) return;
      next.current = after;
      void settle(() => send(answer));
    },
    retry: () => {
      if (!isBusy.current) void settle(retry);
    },
  };
}
