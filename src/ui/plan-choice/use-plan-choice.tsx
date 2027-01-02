// The open questions, read once for the line on Today and Program and for the page itself.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

import type { PlanChoiceAnswer, PlanChoiceResult, PlanChoiceSource, PlanQuestion } from './types';

export type PlanQuestionsLook =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly retry: () => void }
  | { readonly kind: 'read'; readonly questions: readonly PlanQuestion[] };

interface PlanChoice {
  readonly look: PlanQuestionsLook;
  readonly source: PlanChoiceSource;
}
const PlanChoiceContext = createContext<PlanChoice | null>(null);

export function PlanChoiceProvider({
  source,
  children,
}: {
  source: PlanChoiceSource;
  children: ReactNode;
}): ReactElement {
  const [look, setLook] = useState<PlanQuestionsLook>({ kind: 'loading' });
  useEffect(() => {
    let latest = 0;
    const refresh = (): void => {
      const mine = (latest += 1);
      const show = (next: PlanQuestionsLook): void => {
        if (mine === latest) setLook(next);
      };
      source.read().then(
        (questions) => show({ kind: 'read', questions }),
        () => show({ kind: 'failed', retry: refresh }),
      );
    };
    const stop = source.subscribe(refresh);
    refresh();
    return () => {
      latest = Infinity;
      stop();
    };
  }, [source]);
  const value = useMemo(() => ({ look, source }), [look, source]);
  return <PlanChoiceContext.Provider value={value}>{children}</PlanChoiceContext.Provider>;
}

function usePlanChoice(): PlanChoice {
  const choice = useContext(PlanChoiceContext);
  if (choice === null) throw new Error('A plan question needs a PlanChoiceProvider above it');
  return choice;
}

export const usePlanQuestions = (): PlanQuestionsLook => usePlanChoice().look;

export type PlanSendState = 'idle' | 'sending' | PlanChoiceResult;

/** Sends one answer at a time: a second tap while the first is on its way does nothing. */
export function usePlanAnswer(): {
  readonly state: PlanSendState;
  readonly send: (answer: PlanChoiceAnswer) => void;
} {
  const { source } = usePlanChoice();
  const [state, setState] = useState<PlanSendState>('idle');
  const isSending = useRef(false);
  const send = useCallback(
    (answer: PlanChoiceAnswer) => {
      if (isSending.current) return;
      isSending.current = true;
      setState('sending');
      void source.answer(answer).then((result) => {
        isSending.current = false;
        setState(result);
      });
    },
    [source],
  );
  return { state, send };
}
