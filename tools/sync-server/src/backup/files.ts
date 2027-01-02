import { closeSync, openSync } from 'node:fs';
import { open } from 'node:fs/promises';

const PRIVATE_FILE = 0o600;

/** Makes an empty file only its owner can read. @throws `EEXIST` when there is one already. */
export function createPrivate(path: string): void {
  closeSync(openSync(path, 'wx', PRIVATE_FILE));
}

/** Waits until a file, or the names in a folder, would survive a power cut. */
export async function syncToDisk(path: string): Promise<void> {
  const file = await open(path, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}
