import { useCallback, useEffect, useRef } from 'react';

export const HOLD_MS = 1000;
/** A phone is a touch device whose screen is under this on its short side, however it is held. */
export const PHONE_MAX_SIDE = 600;
/** How far a finger may roll off the button before it counts as let go (px). */
const SLOP_PX = 16;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function isOffButton({ x, y }: { x: number; y: number }, button: Box): boolean {
  const { left, right, top, bottom } = button;
  return x < left - SLOP_PX || x > right + SLOP_PX || y < top - SLOP_PX || y > bottom + SLOP_PX;
}

/** Calls `onHeld` {@link HOLD_MS} after `start`, unless `cancel` comes first. */
export function useHoldTimer(
  onHeld: () => void,
  onHolding: (isHolding: boolean) => void,
): { start: () => void; cancel: () => void } {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const tell = useRef(onHolding);
  tell.current = onHolding;
  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    tell.current(false);
  }, []);
  useEffect(() => cancel, [cancel]);
  const start = (): void => {
    tell.current(true);
    timer.current = setTimeout(() => {
      cancel();
      onHeld();
    }, HOLD_MS);
  };
  return { start, cancel };
}
