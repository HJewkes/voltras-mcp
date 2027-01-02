import { closeSync, fsyncSync, openSync } from 'node:fs';

const PRIVATE_FILE = 0o600;

/** Makes an empty file only its owner can read. @throws `EEXIST` when there is one already. */
export function createPrivate(path: string): void {
  closeSync(openSync(path, 'wx', PRIVATE_FILE));
}

/** Waits until a file, or the names in a folder, would survive a power cut. */
export function syncToDisk(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
