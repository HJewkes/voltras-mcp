import { useEffect, useRef, type ComponentRef, type RefObject } from 'react';
import {
  AppState,
  Dimensions,
  type GestureResponderEvent,
  type GestureResponderHandlers,
  type View,
} from 'react-native';

import { isOffButton, PHONE_MAX_SIDE, useHoldTimer } from './hold-rules';

/** Whether one touch must not be enough, because the device lives in a pocket. */
export function needsHold(): boolean {
  const { width, height } = Dimensions.get('screen');
  return Math.min(width, height) < PHONE_MAX_SIDE;
}

type Box = Parameters<typeof isOffButton>[1];

/** The same hold as on the web. Leaving the app, or a call over it, also starts it over. */
export function useHold(
  onHeld: () => void,
  onHolding: (isHolding: boolean) => void,
  button: RefObject<ComponentRef<typeof View> | null>,
): GestureResponderHandlers {
  const { start, cancel } = useHoldTimer(onHeld, onHolding);
  const box = useRef<Box | null>(null);

  useEffect(() => {
    const watch = AppState.addEventListener('change', (state) => {
      if (state !== 'active') cancel();
    });
    return () => watch.remove();
  }, [cancel]);

  const isOff = ({ nativeEvent: { pageX: x, pageY: y } }: GestureResponderEvent): boolean =>
    box.current !== null && isOffButton({ x, y }, box.current);

  return {
    // Before the button inside, which would take the touch as a tap.
    onStartShouldSetResponderCapture: () => true,
    onResponderTerminationRequest: () => false,
    onResponderStart: ({ nativeEvent }) => {
      cancel();
      if (nativeEvent.touches.length > 1) return;
      box.current = null;
      button.current?.measureInWindow((left, top, width, height) => {
        box.current = { left, top, right: left + width, bottom: top + height };
      });
      start();
    },
    onResponderMove: (event) => {
      if (isOff(event)) cancel();
    },
    onResponderEnd: cancel,
    onResponderTerminate: cancel,
  };
}
