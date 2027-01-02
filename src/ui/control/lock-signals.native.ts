import { AppState } from 'react-native';

/** Calls `leave` when the app is no longer in front. */
export function onLeave(leave: () => void): void {
  AppState.addEventListener('change', (state) => {
    if (state !== 'active') leave();
  });
}

/** A phone has no such signal for the whole app, so the lock comes back sooner, never later. */
export function onTouch(): void {}
