// Apart from `paired-devices.ts` so the pairing page does not import its SQLite lock,
// which a DOM test cannot load on Node 22 (VW-1137).

/** How long a pairing lasts. */
export const PAIRING_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;
