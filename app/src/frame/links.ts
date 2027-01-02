import { Linking } from 'react-native';

/** `practice-workout://program/block/b9` and `practice-workout:///program/block/b9` are one path. */
const pathIn = (url: string): string => `/${url.replace(/^[^:]+:\/*/, '').replace(/[?#].*$/, '')}`;

/** Links that open the app on a phone. `links.web.ts` does the same with a browser's address. */
export function listenForLinks(onPath: (path: string) => void): () => void {
  const subscription = Linking.addEventListener('url', ({ url }) => onPath(pathIn(url)));
  void Linking.getInitialURL().then(
    (url) => {
      if (url) onPath(pathIn(url));
    },
    () => undefined,
  );
  return () => subscription.remove();
}

/** The path the app opens on. A phone hears of its first link only after it has started. */
export const firstPath = (): string => '/';

/** A phone has no address to keep up to date. */
export const showPath: (path: string) => void = () => undefined;
