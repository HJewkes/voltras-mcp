import type { Route } from './routes';

/** In a browser the shared screens change the address, which `links.web.ts` hears. */
export const useSharedRoutes: (go: (route: Route) => void) => void = () => undefined;
