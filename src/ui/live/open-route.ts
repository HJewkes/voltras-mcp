import { routeHash, type Route } from '../../dashboard/spa/routing';

/** Shows another page. The browser's own history gets it too. */
export function openRoute(route: Route): void {
  window.location.hash = routeHash(route);
}
