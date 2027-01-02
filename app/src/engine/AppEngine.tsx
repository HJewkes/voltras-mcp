import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { log } from '../../../src/logger';
import { setScreenSource } from '../../../src/dashboard/spa/source-in-use';
import { useDashboardController } from '../../../src/dashboard/spa/use-dashboard-controller';
import { PlanChoiceProvider } from '../../../src/ui/plan-choice/use-plan-choice';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import { openEngineDoors } from '../../../src/ui/source/engine-doors';
import { createEngineSource } from '../../../src/ui/source/engine-source';
import { appSignal } from '../../runtime/app-signal';
import { DATABASE_NAME } from '../../runtime/real-units';
import { startRuntime, stopRuntime, type Runtime } from '../../runtime/runtime';
import { SyncProvider } from '../../screens/sync/use-sync';
import { appSync } from '../../sync/app-sync';
import { NotOpen, Opening } from './Opening';
import { storeSources, type Sources } from './sources';
import { speak } from './speak';
import { whenFree } from './when-free';

const PARTS = { databaseName: DATABASE_NAME, speak, app: appSignal, sync: appSync };

const RuntimeContext = createContext<Runtime | null>(null);

/** The running engine. Null on a made-up year. */
export const useRuntime = (): Runtime | null => useContext(RuntimeContext);

interface OpenLook {
  kind: 'open';
  runtime: Runtime;
  sources: Sources;
}
type Look = { kind: 'opening' | 'failed' } | OpenLook;

/** Runs the engine for as long as the app is drawn, with its own store behind every page. */
export function AppEngine({ children }: { children: ReactNode }) {
  const { look, tryAgain } = useEngine();
  if (look.kind === 'opening') return <Opening />;
  if (look.kind === 'failed') return <NotOpen onTryAgain={tryAgain} />;
  return (
    <RuntimeContext.Provider value={look.runtime}>
      <LiveScreens />
      <PageSources sources={look.sources}>{children}</PageSources>
    </RuntimeContext.Provider>
  );
}

export function PageSources({ sources, children }: { sources: Sources; children: ReactNode }) {
  return (
    <PlannerProvider source={sources.planner}>
      <SyncProvider source={sources.sync}>
        <PlanChoiceProvider source={sources.planChoices}>{children}</PlanChoiceProvider>
      </SyncProvider>
    </PlannerProvider>
  );
}

/** Keeps what the live screens draw up to date on every page, as the top bar needs it too. */
function LiveScreens() {
  useDashboardController();
  return null;
}

function useEngine(): { look: Look; tryAgain: () => void } {
  const [look, setLook] = useState<Look>({ kind: 'opening' });
  const [tries, setTries] = useState(1);
  useEffect(() => {
    let isGone = false;
    const show = (next: Look): void => {
      if (!isGone) setLook(next);
    };
    startRuntime(PARTS)
      .then((runtime) => runtime !== null && show(open(runtime)))
      .catch((error: unknown) => {
        log.error('the app could not open its store', error);
        show({ kind: 'failed' });
      });
    return () => {
      isGone = true;
      void stopRuntime();
    };
  }, [tries]);
  const tryAgain = (): void => {
    setLook({ kind: 'opening' });
    setTries(tries + 1);
  };
  return { look, tryAgain };
}

function open(runtime: Runtime): Look {
  const { state, units } = runtime;
  const doors = openEngineDoors(state, { connect: units.connect });
  const read = (path: string): Promise<unknown> => whenFree(() => doors.read(path));
  setScreenSource(createEngineSource({ ...doors, read }));
  return { kind: 'open', runtime, sources: storeSources(runtime) };
}
