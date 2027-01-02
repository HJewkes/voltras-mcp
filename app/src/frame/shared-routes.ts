import { useEffect } from 'react';
import { dashboardStore } from '../../../src/dashboard/spa/store';
import type { Route } from './routes';

/** On a phone the shared screens ask for the summary of a workout through their store. */
export function useSharedRoutes(go: (route: Route) => void): void {
  useEffect(
    () =>
      dashboardStore.subscribe(({ route, setRoute }) => {
        if (route.name !== 'summary') return;
        // Taken up, so that the next workout can ask for the same page again.
        setRoute({ name: 'live' });
        go({ screen: 'progress', at: 'workout', sessionId: route.sessionId });
      }),
    [go],
  );
}
