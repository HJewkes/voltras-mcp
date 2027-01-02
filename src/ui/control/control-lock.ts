import { createStore } from 'zustand/vanilla';

import { hasOpenSet } from '../../dashboard/spa/adapter';
import { dashboardStore } from '../../dashboard/spa/store';
import { onLeave, onTouch } from './lock-signals';
import { needsHold } from './use-hold';

/** An unlocked phone locks again after this long without a touch. */
export const RELOCK_MS = 15_000;

/**
 * Whether the buttons that change a workout answer to a tap (VW-1143). A phone sits in a pocket
 * during a set with this page awake, so it opens locked. No other device has a lock.
 */
export const lockStore = createStore<{ isUnlocked: boolean }>()(() => ({ isUnlocked: false }));

export function isLocked({ isUnlocked }: { isUnlocked: boolean }): boolean {
  return needsHold() && !isUnlocked;
}

let timer: ReturnType<typeof setTimeout> | undefined;

export function lock(): void {
  clearTimeout(timer);
  lockStore.setState({ isUnlocked: false });
}

export function unlock(): void {
  lockStore.setState({ isUnlocked: true });
  waitForTouch();
}

function waitForTouch(): void {
  clearTimeout(timer);
  if (lockStore.getState().isUnlocked) timer = setTimeout(lock, RELOCK_MS);
}

onLeave(lock);
onTouch(waitForTouch);
dashboardStore.subscribe(({ snapshot }) => {
  if (snapshot !== null && hasOpenSet(snapshot) && lockStore.getState().isUnlocked) lock();
});
