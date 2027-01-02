// Whether the app is in front, from React Native.

import { AppState } from 'react-native';

import type { AppSignal } from './leaving';

/** Only "background" counts as left. iOS says "inactive" for a call banner or the app switcher. */
const isInFront = (): boolean => AppState.currentState !== 'background';

export const appSignal: AppSignal = {
  isInFront,
  onChange(listener) {
    let last = isInFront();
    const subscription = AppState.addEventListener('change', () => {
      const now = isInFront();
      if (now === last) return;
      last = now;
      listener(now);
    });
    return () => subscription.remove();
  },
};
