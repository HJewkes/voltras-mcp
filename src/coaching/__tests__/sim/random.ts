// Seeded randomness, so a simulated year repeats exactly.

export type Random = () => number;

/** mulberry32: small, fast, and the same on every machine. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** An independent stream per purpose, so one more draw in one place moves nothing elsewhere. */
export function streamFor(seed: number, purpose: string): Random {
  let hash = 2166136261;
  for (const letter of `${purpose}:${seed}`) {
    hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  }
  return seededRandom(hash);
}

/** A roughly bell-shaped draw around 0, never past 3 spreads. */
export function wobble(random: Random, spread: number): number {
  const sum = random() + random() + random() + random();
  return Math.max(-3, Math.min(3, (sum - 2) * Math.sqrt(3))) * spread;
}
