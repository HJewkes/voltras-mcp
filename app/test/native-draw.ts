import { screen } from '@testing-library/react-native';
import { AppState, Dimensions, type AppStateStatus } from 'react-native';

/** The one set of methods every view has in a test. None of them answers on its own. */
const { default: viewMethods } = jest.requireActual<{
  default: { measureInWindow: jest.Mock<void, [(...box: number[]) => void]> };
}>('@react-native/jest-preset/jest/MockNativeMethods');

/** Every view then says it is here: left, top, width, height. */
export function placeViews(...box: [number, number, number, number]): void {
  viewMethods.measureInWindow.mockImplementation((tell) => tell(...box));
}

type Drawn = ReturnType<typeof screen.toJSON>;

/** Titan draws its icons and charts with a browser's SVG until its next release (VW-1302). */
const TITAN_DRAWING = 'svg';

/** Every element on screen that only a browser has: native ones start with a capital. */
export function webElements(drawn: Drawn | string = screen.toJSON()): string[] {
  if (drawn === null || typeof drawn === 'string' || drawn.type === TITAN_DRAWING) return [];
  const here = /^[a-z]/.test(drawn.type) ? [drawn.type] : [];
  return [...here, ...(drawn.children ?? []).flatMap((child) => webElements(child as Drawn))];
}

export const IPHONE = { width: 390, height: 844 };
export const IPAD_SIDEWAYS = { width: 1180, height: 820 };
export const IPAD_UPRIGHT = { width: 820, height: 1180 };

export function useDevice(size: { width: number; height: number }): void {
  const window = { ...size, scale: 2, fontScale: 1 };
  Dimensions.set({ window, screen: window });
}

/** Call before the code under test listens. Returns what moves the app in and out of sight. */
export function watchAppState(): (state: AppStateStatus) => void {
  const listeners = new Set<(state: AppStateStatus) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.add(listener);
    return { remove: () => void listeners.delete(listener) } as ReturnType<
      typeof AppState.addEventListener
    >;
  });
  return (state) => listeners.forEach((listener) => listener(state));
}
