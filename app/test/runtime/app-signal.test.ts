import { AppState, type AppStateStatus } from 'react-native';

import { appSignal } from '../../runtime/app-signal';

const listeners = new Set<() => void>();
const phone = AppState as { currentState: string };

function become(...states: string[]): void {
  for (const state of states) {
    phone.currentState = state;
    for (const listener of listeners) listener();
  }
}

describe('whether the app is in front', () => {
  beforeEach(() => {
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      const tell = (): void => listener(AppState.currentState as AppStateStatus);
      listeners.add(tell);
      return { remove: () => listeners.delete(tell) } as never;
    });
    become('active');
  });

  it('tells once that the app was left, and once that it is back', () => {
    const told: boolean[] = [];
    const stop = appSignal.onChange((isInFront) => told.push(isInFront));

    become('inactive', 'background');
    expect(appSignal.isInFront()).toBe(false);
    become('background', 'inactive', 'active');
    expect(appSignal.isInFront()).toBe(true);
    stop();

    expect(told).toEqual([false, true]);
  });

  it('tells nothing for a banner over the app, nor after it was stopped', () => {
    const told: boolean[] = [];
    const stop = appSignal.onChange((isInFront) => told.push(isInFront));

    become('inactive', 'active');
    stop();
    become('background');

    expect(told).toEqual([]);
  });
});
