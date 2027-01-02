// Bytes as text, a host file (see `ids.ts`).

/** Two lowercase hex digits for each byte. */
export function bytesToHex(data: Uint8Array): string {
  return Buffer.from(data).toString('hex');
}
