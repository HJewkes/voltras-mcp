// The app's version of src/host/timers.ts.

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs `run` once the work in hand is done. Returns what calls it off. */
export function onNextTurn(run: () => void): () => void {
  const pending = setTimeout(run, 0);
  return () => clearTimeout(pending);
}

/** Nothing to do: a timer never keeps an app open, and on a phone it may be a plain number. */
export function quietTimer(timer: ReturnType<typeof setTimeout>): typeof timer {
  return timer;
}
