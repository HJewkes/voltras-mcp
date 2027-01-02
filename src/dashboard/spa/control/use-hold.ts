import { useCallback, useEffect, useRef, type HTMLAttributes, type PointerEvent } from 'react';

export const HOLD_MS = 1000;
/** A phone is a touch device whose screen is under this on its short side, however it is held. */
const PHONE_MAX_SIDE = 600;
/** How far a finger may roll off the button before it counts as let go (px). */
const SLOP_PX = 16;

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
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  const { clientX: x, clientY: y } = event;
  return x < left - SLOP_PX || x > right + SLOP_PX || y < top - SLOP_PX || y > bottom + SLOP_PX;
}

/**
 * Pointer handlers that call `onHeld` after {@link HOLD_MS} of one unbroken touch. Letting go,
 * sliding off, a second finger, or the page being hidden all start it over. `onHolding` hears
 * whether a finger is down.
 */
export function useHold(
  onHeld: () => void,
  onHolding: (isHolding: boolean) => void,
): HTMLAttributes<HTMLElement> {
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const tell = useRef(onHolding);
  tell.current = onHolding;
  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    tell.current(false);
  }, []);

  useEffect(() => {
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
      cancel();
    };
  }, [cancel]);

  return {
    onPointerDown: (event) => {
      cancel();
      if (!event.isPrimary) return;
      tell.current(true);
      timer.current = setTimeout(() => {
        cancel();
        onHeld();
      }, HOLD_MS);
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
