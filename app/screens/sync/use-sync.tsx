import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { SyncSource, SyncView } from '../../../src/sync/host/sync-view';

interface Sync {
  source: SyncSource;
  /** `null` until it was read once. */
  view: SyncView | null;
}
const SyncContext = createContext<Sync | null>(null);

export function SyncProvider(props: { source: SyncSource; children: ReactNode }): ReactElement {
  const { source, children } = props;
  const [view, setView] = useState<SyncView | null>(null);
  useEffect(() => {
    let latest = 0;
    const refresh = (): void => {
      const mine = (latest += 1);
      // A view that cannot be read leaves the last one, and the next change asks again.
      source.view().then(
        (next) => mine === latest && setView(next),
        () => undefined,
      );
    };
    const end = source.subscribe(refresh);
    refresh();
    return () => {
      latest = Infinity;
      end();
    };
  }, [source]);
  return <SyncContext.Provider value={{ source, view }}>{children}</SyncContext.Provider>;
}

export function useSync(): Sync {
  const sync = useContext(SyncContext);
  if (sync === null) throw new Error('This needs a SyncProvider above it');
  return sync;
}

/** One line for the top of a list of workouts, while some of them may not be here. */
export const useListNote = (): string | null => useSync().view?.listNote ?? null;
