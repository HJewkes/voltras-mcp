import type { Route } from '../../dashboard/spa/routing';
import { dashboardStore } from '../../dashboard/spa/store';

/** Shows another page. The app reads the route from the store. */
export function openRoute(route: Route): void {
  dashboardStore.getState().setRoute(route);
}
