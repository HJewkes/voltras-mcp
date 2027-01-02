const pathNow = (): string => window.location.hash.replace(/^#/, '');

/** Typed addresses, and the browser's own Back and Forward. */
export function listenForLinks(onPath: (path: string) => void): () => void {
  const listener = (): void => onPath(pathNow());
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

export const firstPath = (): string => pathNow();

export function showPath(path: string): void {
  if (pathNow() !== path) window.location.hash = path;
}
