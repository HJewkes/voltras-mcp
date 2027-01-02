// What a browser or Node has for the web and a phone's engine does not, a host file (see `ids.ts`).

/** `null` when it is no address. */
export function parseUrl(text: string): URL | null {
  return URL.parse(text);
}

export const hostFetch = globalThis.fetch.bind(globalThis);

/** Milliseconds that only go up, whatever happens to the clock on the wall. */
export const steadyNow = (): number => performance.now();
