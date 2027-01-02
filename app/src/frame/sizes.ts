import { primitiveBreakpoints } from '@titan-design/react-ui';
import { useWindowDimensions } from 'react-native';

/** From here an iPad is held sideways, so a list and its detail fit at full size. */
const WIDE_FROM = 1100;

/**
 * `phone` is where titan's rail becomes a bottom bar. `tall` is an iPad upright, `wide` sideways.
 */
export type FrameSize = 'phone' | 'tall' | 'wide';

export function sizeFor(width: number): FrameSize {
  if (width < primitiveBreakpoints.sm) return 'phone';
  return width < WIDE_FROM ? 'tall' : 'wide';
}

export const useFrameSize = (): FrameSize => sizeFor(useWindowDimensions().width);
