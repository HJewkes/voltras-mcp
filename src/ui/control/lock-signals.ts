/** Calls `leave` when the page is no longer on screen. */
export function onLeave(leave: () => void): void {
  if (typeof document === 'undefined') return;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') leave();
  });
}

/** Calls `touch` for each touch anywhere on the page. */
export function onTouch(touch: () => void): void {
  if (typeof document === 'undefined') return;
  // Capture phase: a react-native-web button stops its own events from bubbling up here.
  document.addEventListener('pointerdown', touch, true);
}

/** For the native version. A page hears its own touches. */
export function reportTouch(): void {}
