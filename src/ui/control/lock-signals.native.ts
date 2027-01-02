import { AppState } from 'react-native';

/** Calls `leave` when the app is no longer in front. */
export function onLeave(leave: () => void): void {
  AppState.addEventListener('change', (state) => {
    if (state !== 'active') leave();
  });
}

const touchListeners = new Set<() => void>();

/** Calls `touch` for each touch the app reports. */
export function onTouch(touch: () => void): void {
  touchListeners.add(touch);
}

/** A phone has no such signal for the whole app, so the view around every page calls this. */
export function reportTouch(): void {
  for (const touch of touchListeners) touch();
}
