// The app's version of src/host/web.ts. React Native and Expo add these to the phone's engine.

import { fetch } from 'expo/fetch';

/** `null` when it is no address. The phone has no `URL.parse`. */
export function parseUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** React Native's own follows a redirect whatever it is told, and a key would go with it. */
export const hostFetch = fetch;

/** Milliseconds that only go up, whatever happens to the clock on the wall. */
export const steadyNow = (): number => performance.now();
