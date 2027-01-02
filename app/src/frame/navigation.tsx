import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { firstPath, listenForLinks, showPath } from './links';
import { parentOf, parseRoute, pathOf, type Route } from './routes';

interface Navigation {
  route: Route;
  go: (route: Route) => void;
}
const NavigationContext = createContext<Navigation | null>(null);

export function NavigationProvider({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState<Route>(() => parseRoute(firstPath()));
  useEffect(() => listenForLinks((path) => setRoute(parseRoute(path))), []);
  const go = useCallback((next: Route) => {
    setRoute(next);
    showPath(pathOf(next));
  }, []);
  const value = useMemo(() => ({ route, go }), [route, go]);
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useNavigation(): Navigation {
  const navigation = useContext(NavigationContext);
  if (navigation === null) throw new Error('A screen needs a NavigationProvider above it');
  return navigation;
}

/** One step up from where the app is. `null` on the three places. */
export function useBack(): (() => void) | null {
  const { route, go } = useNavigation();
  const parent = parentOf(route);
  return parent === null ? null : () => go(parent);
}
