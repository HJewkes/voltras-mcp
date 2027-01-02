// How a screen gets its data and sends an answer. A screen never holds the source itself.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

import type { Reason } from '../../coaching/types';
import type { PlannerSource } from './source';
import type { AnswerResult, PlannerAnswer, PlannerQuery, PlannerRead, ViewOf } from './types';

const SourceContext = createContext<PlannerSource | null>(null);

export function PlannerProvider({
  source,
  children,
}: {
  source: PlannerSource;
  children: ReactNode;
}): ReactElement {
  return <SourceContext.Provider value={source}>{children}</SourceContext.Provider>;
}

function useSource(): PlannerSource {
  const source = useContext(SourceContext);
  if (source === null) throw new Error('A planner screen needs a PlannerProvider above it');
  return source;
}

export type PlannerLook<V> =
  | PlannerRead<V>
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly retry: () => void };

const LOADING = { kind: 'loading' } as const;

/**
 * One view, read again after every change. While it is read again the last view stays, and a
 * different query starts from `loading`, so one day's numbers never stand under another's name.
 */
export function usePlanner<Q extends PlannerQuery>(query: Q): PlannerLook<ViewOf<Q>> {
  const source = useSource();
  const key = JSON.stringify(query);
  const [held, setHeld] = useState<{ key: string; look: PlannerLook<ViewOf<Q>> } | null>(null);
  useEffect(() => {
    let latest = 0;
    const refresh = (): void => {
      const mine = (latest += 1);
      const show = (look: PlannerLook<ViewOf<Q>>): void => {
        if (mine === latest) setHeld({ key, look });
      };
      source.read(JSON.parse(key) as Q).then(show, () => show({ kind: 'failed', retry: refresh }));
    };
    const stop = source.subscribe(refresh);
    refresh();
    return () => {
      latest = Infinity;
      stop();
    };
  }, [source, key]);
  return held?.key === key ? held.look : LOADING;
}

let taps = 0;
/** New for each tap, also after the app is opened again. */
const newAnswerId = (): string =>
  `${Date.now().toString(36)}-${(taps += 1)}-${Math.random().toString(36).slice(2)}`;

export type SendState =
  | { readonly kind: 'idle' | 'sending' | 'unknown' }
  | { readonly kind: 'refused'; readonly why: Reason };

export interface PlannerSend {
  readonly state: SendState;
  /** The same answer again while the first is on its way is a double tap, and goes out once. */
  readonly send: (answer: PlannerAnswer) => Promise<AnswerResult>;
  /** The last answer once more, under its own id, so one that was saved after all counts once. */
  readonly retry: () => Promise<AnswerResult>;
}

interface Sent {
  readonly answer: PlannerAnswer;
  readonly id: string;
}

const stateAfter = (result: AnswerResult): SendState => {
  if (result.outcome === 'refused') return { kind: 'refused', why: result.why };
  return { kind: result.outcome === 'done' ? 'idle' : 'unknown' };
};

/** Sends an answer and says how it went. The screens that show it are read again by themselves. */
export function usePlannerSend(): PlannerSend {
  const source = useSource();
  const [state, setState] = useState<SendState>({ kind: 'idle' });
  const last = useRef<Sent | null>(null);
  const deliver = useCallback(
    async (sent: Sent) => {
      last.current = sent;
      setState({ kind: 'sending' });
      const lost = (): AnswerResult => ({ outcome: 'unknown' });
      const result = await source.answer(sent.answer, sent.id).catch(lost);
      if (last.current === sent) setState(stateAfter(result));
      return result;
    },
    [source],
  );
  const onItsWay = useRef<{ text: string; result: Promise<AnswerResult> } | null>(null);
  const send = useCallback(
    (answer: PlannerAnswer) => {
      const text = JSON.stringify(answer);
      if (onItsWay.current?.text === text) return onItsWay.current.result;
      const result = deliver({ answer, id: newAnswerId() });
      const mine = { text, result };
      onItsWay.current = mine;
      void result.finally(() => {
        if (onItsWay.current === mine) onItsWay.current = null;
      });
      return result;
    },
    [deliver],
  );
  const retry = useCallback(() => {
    if (last.current === null) throw new Error('Nothing was sent yet');
    return deliver({ ...last.current });
  }, [deliver]);
  return { state, send, retry };
}
