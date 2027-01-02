import { useWindowDimensions } from 'react-native';

import {
  NARROW_BREAKPOINT_PX,
  PHONE_BREAKPOINT_PX,
  WIDE_BREAKPOINT_PX,
} from './viewport-breakpoints';

/** The same widths as on the web, read from the app's own window. */
export const useIsNarrowViewport = (): boolean =>
  useWindowDimensions().width < NARROW_BREAKPOINT_PX;
export const useIsPhoneViewport = (): boolean => useWindowDimensions().width < PHONE_BREAKPOINT_PX;
export const useIsWideViewport = (): boolean => useWindowDimensions().width >= WIDE_BREAKPOINT_PX;
