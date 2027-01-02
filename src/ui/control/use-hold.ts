import { useEffect, type HTMLAttributes, type PointerEvent } from 'react';

import { isOffButton, PHONE_MAX_SIDE, useHoldTimer } from './hold-rules';

/**
 * Whether one touch must not be enough, because the device lives in a pocket. Reads the screen
 * and not the window: a phone on its side is as wide as a tablet, and an iPad can show this page
 * in a narrow column.
 */
export function needsHold(): boolean {
  if (typeof window.matchMedia !== 'function') return false;
  const { width, height } = window.screen;
  return (
    window.matchMedia('(any-pointer: coarse)').matches && Math.min(width, height) < PHONE_MAX_SIDE
  );
}

function isOff(event: PointerEvent<HTMLElement>): boolean {
  const finger = { x: event.clientX, y: event.clientY };
  return isOffButton(finger, event.currentTarget.getBoundingClientRect());
}

/**
 * Pointer handlers that call `onHeld` after one second of one unbroken touch. Letting go, sliding
 * off, a second finger, or the page being hidden all start it over. `onHolding` hears whether a
 * finger is down.
 */
export function useHold(
  onHeld: () => void,
  onHolding: (isHolding: boolean) => void,
): HTMLAttributes<HTMLElement> {
  const { start, cancel } = useHoldTimer(onHeld, onHolding);

  useEffect(() => {
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [cancel]);

  return {
    onPointerDown: (event) => {
      cancel();
      if (event.isPrimary) start();
    },
    onPointerMove: (event) => {
      if (isOff(event)) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    // A long press would open the browser's own menu over the button.
    onContextMenu: (event) => event.preventDefault(),
  };
}
