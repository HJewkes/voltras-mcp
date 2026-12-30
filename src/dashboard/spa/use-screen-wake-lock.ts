/**
 * Keeps the screen on while the component that calls it is mounted (VW-1127).
 *
 * The browser drops the lock whenever the page is hidden, so it is requested again when the page
 * comes back. Safari also refuses the first request until the page has been tapped, so a click
 * retries while no lock is held. A missing API (an old browser, or plain HTTP on another host)
 * and a refusal (low power mode) both leave the screen's own timeout in charge, silently.
 */
import { useEffect } from 'react';

function isHeld(lock: WakeLockSentinel | null): boolean {
  return lock !== null && !lock.released;
}

function releaseQuietly(lock: WakeLockSentinel | null): void {
  lock?.release().catch(() => {});
}

function keepScreenAwake(): () => void {
  const api = (navigator as { wakeLock?: WakeLock }).wakeLock;
  if (api === undefined) return () => {};
  let lock: WakeLockSentinel | null = null;
  let stopped = false;

  const acquire = async (): Promise<void> => {
    if (document.visibilityState !== 'visible' || isHeld(lock)) return;
    try {
      const granted = await api.request('screen');
      // The page may have been left, or another request granted, while this one was pending.
      if (stopped || isHeld(lock)) releaseQuietly(granted);
      else lock = granted;
    } catch {
      // Refused: the next click or return to the page tries again.
    }
  };
  const onChange = (): void => void acquire();

  onChange();
  document.addEventListener('visibilitychange', onChange);
  // Capture phase: a react-native-web button stops its click from bubbling up to the document.
  document.addEventListener('click', onChange, true);
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', onChange);
    document.removeEventListener('click', onChange, true);
    releaseQuietly(lock);
  };
}

/** `isWanted` false gives the lock up until it is true again. */
export function useScreenWakeLock(isWanted = true): void {
  useEffect(() => (isWanted ? keepScreenAwake() : undefined), [isWanted]);
}
